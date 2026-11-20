/**
 * AI Workforce management writes (GAP G-WF-1). Founder only, CSRF checked, audited, idempotent, revertible.
 *   POST /workforce/routing   tier model order (settings key `routing`, read by agents.candidates)
 *   POST /workforce/tools     role tool restriction (settings key `role_tool_restrictions`; can only REMOVE tools org.ts gives a role; enforced in policy.authorize)
 *   POST /workforce/reassign  case owner or queued work-order role, same department only
 *   POST /workforce/revert    undo one of the above while the target still holds the value the change set
 * Every write inserts a `workforce_changes` row (idempotency key, before, after) in the same transaction as the effect.
 * Replaying a key is a no-op ("unchanged"). A write built on stale state is refused ("stale"), never merged.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Sql, Tx } from '../db.ts';
import { audit, digest, getSetting, setSetting } from '../db.ts';
import type { Session } from '../auth.ts';
import { ROLES } from '../org.ts';
import { DEFAULT_ROUTING, type Candidate } from '../agents.ts';
import { mutateCase, updateCase } from '../cases.ts';
import { CONTROL_KINDS, revertControl, registerControls } from './workforce-controls.ts';

export const KNOWN_PROVIDERS = ['claude-cli', 'anthropic-api', 'codex-cli', 'ollama'];
export const EDITABLE_TIERS = ['local', 'fast', 'strong', 'critical'];
const MAX_CANDIDATES = 4;
const CLOSED = ['closed', 'resolved', 'done', 'rejected'];
type Body = Record<string, string | undefined>;

export class WfError extends Error { code: 'invalid' | 'stale' | 'notfound'; constructor(code: WfError['code'], msg: string) { super(msg); this.code = code; } }
export type Parsed<T> = { ok: true; value: T } | { ok: false; error: string };

// ---------------------------------------------------------------- pure validation

/** Candidates from fields p1..p4 (provider) and m1..m4 (model); blank rows are skipped. */
export function parseRouting(tier: string, q: Body): Parsed<Candidate[]> {
  if (!EDITABLE_TIERS.includes(tier)) return { ok: false, error: 'This tier cannot be routed (rules runs no model).' };
  const out: Candidate[] = [];
  for (let i = 1; i <= MAX_CANDIDATES; i++) {
    const provider = (q[`p${i}`] ?? '').trim(); const model = (q[`m${i}`] ?? '').trim();
    if (!provider && !model) continue;
    if (!KNOWN_PROVIDERS.includes(provider)) return { ok: false, error: `Row ${i}: choose a known provider (${KNOWN_PROVIDERS.join(', ')}).` };
    if (!/^[A-Za-z0-9][\w.:-]{0,63}$/.test(model)) return { ok: false, error: `Row ${i}: model must be 1 to 64 letters, digits, dots, colons, dashes or underscores.` };
    if (out.some((c) => c.provider === provider && c.model === model)) return { ok: false, error: `Row ${i}: ${provider}/${model} is already in the list.` };
    out.push({ provider, model });
  }
  if (!out.length) return { ok: false, error: 'Keep at least one model, or the tier could not run.' };
  return { ok: true, value: out };
}

/** Tools to remove from a role: every tool org.ts gives it whose `tool:<name>` field is not "1". */
export function parseTools(roleId: string, q: Body): Parsed<string[]> {
  const role = ROLES.find((r) => r.id === roleId);
  if (!role) return { ok: false, error: 'Unknown role.' };
  return { ok: true, value: role.tools.filter((t) => q[`tool:${t}`] !== '1').sort() };
}

export const workerKindOf = (tools: string[]): 'coding' | 'department' => tools.includes('repo.write.owned') || tools.includes('review.write') ? 'coding' : 'department';
/** Roles that may take work from `fromRole`: same department, same worker kind, not itself. */
export function reassignTargets(fromRole: string): { id: string; title: string }[] {
  const from = ROLES.find((r) => r.id === fromRole); if (!from) return [];
  return ROLES.filter((r) => r.dept === from.dept && r.id !== from.id && workerKindOf(r.tools) === workerKindOf(from.tools)).map((r) => ({ id: r.id, title: r.title }));
}
export const routingDigest = (c: Candidate[]) => digest(c);
export const toolsDigest = (removed: string[]) => digest([...removed].sort());
export const idemOk = (k: unknown): k is string => typeof k === 'string' && /^[A-Za-z0-9-]{8,64}$/.test(k);

// ---------------------------------------------------------------- state readers (used by the preview and the writes)

export async function currentRouting(tx: Tx, tier: string): Promise<Candidate[]> { return (await getSetting<Record<string, Candidate[]>>(tx, 'routing', DEFAULT_ROUTING))[tier] ?? []; }
export async function restrictions(tx: Tx): Promise<Record<string, string[]>> { return getSetting<Record<string, string[]>>(tx, 'role_tool_restrictions', {}); }

/** Who a routing change reaches: roles on the tier and unfinished work orders already assigned to that tier. */
export async function routingImpact(sql: Sql, tier: string): Promise<{ roles: number; open: number }> {
  const [r] = await sql<{ n: number }[]>`SELECT count(*)::int n FROM work_orders WHERE tier = ${tier} AND status IN ('queued','waiting','leased')`;
  return { roles: ROLES.filter((x) => x.tier === tier).length, open: r!.n };
}
/** Who a tool change reaches: unfinished work orders for the role, and how often each removed tool was used in 30 days. */
export async function toolsImpact(sql: Sql, roleId: string, removed: string[]): Promise<{ open: number; used: Record<string, number> }> {
  const [r] = await sql<{ n: number }[]>`SELECT count(*)::int n FROM work_orders WHERE role = ${roleId} AND status IN ('queued','waiting','leased')`;
  const rows = removed.length ? await sql<{ action: string; n: number }[]>`SELECT action, count(*)::int n FROM audit WHERE actor = ${roleId} AND result = 'allowed' AND action = ANY(${removed.map((t) => `tool.${t}`)}) AND at > now() - interval '30 days' GROUP BY action` : [];
  return { open: r!.n, used: Object.fromEntries(rows.map((x) => [x.action.slice(5), x.n])) };
}
export interface ChangeRow { id: string; kind: string; target: string; before: any; after: any; actor: string; at: Date; reverted_by: string | null }
export async function recentChanges(sql: Sql, kinds: string[], limit = 10): Promise<ChangeRow[]> {
  return sql<ChangeRow[]>`SELECT id, kind, target, before, after, actor, at, reverted_by FROM workforce_changes WHERE kind = ANY(${kinds}) OR (kind = 'revert' AND target LIKE ANY(${kinds.map((k) => `${k}:%`)})) ORDER BY id DESC LIMIT ${limit}`;
}

// ---------------------------------------------------------------- writes

/** Inserts the change row; null means this idempotency key was already used (the caller returns "unchanged"). */
export async function record(tx: Tx, key: string, kind: string, target: string, before: unknown, after: unknown, actor: string): Promise<string | null> {
  const [r] = await tx<{ id: string }[]>`INSERT INTO workforce_changes (idem_key, kind, target, before, after, actor) VALUES (${key}, ${kind}, ${target}, ${tx.json(before as never)}, ${tx.json(after as never)}, ${actor})
    ON CONFLICT (idem_key) DO NOTHING RETURNING id`;
  return r?.id ?? null;
}
export const lock = (tx: Tx, k: string) => tx`SELECT pg_advisory_xact_lock(hashtext(${`workforce:${k}`}))`;

export async function setRouting(sql: Sql, actor: string, i: { tier: string; candidates: Candidate[]; base: string; idem: string }): Promise<{ changed: boolean }> {
  const p = parseRouting(i.tier, Object.fromEntries(i.candidates.flatMap((c, n) => [[`p${n + 1}`, c.provider], [`m${n + 1}`, c.model]])));
  if (!p.ok) throw new WfError('invalid', p.error);
  return sql.begin(async (tx) => {
    await lock(tx, 'routing');
    const routing = await getSetting<Record<string, Candidate[]>>(tx, 'routing', DEFAULT_ROUTING);
    const before = routing[i.tier] ?? [];
    if (!(await record(tx, `wf:${i.idem}`, 'routing', i.tier, before, p.value, actor))) return { changed: false };
    if (routingDigest(before) !== i.base) throw new WfError('stale', 'Routing changed since the preview. Review it again.'); // rolls back the change row
    if (routingDigest(before) === routingDigest(p.value)) throw new WfError('invalid', 'Nothing to change.');
    await setSetting(tx, 'routing', { ...routing, [i.tier]: p.value }, actor);
    await audit(tx, { actor, action: 'workforce.routing', result: 'ok', resource: i.tier, detail: { before, after: p.value, idem: i.idem } });
    return { changed: true };
  });
}

export async function setToolRestriction(sql: Sql, actor: string, i: { role: string; removed: string[]; base: string; idem: string }): Promise<{ changed: boolean }> {
  const role = ROLES.find((r) => r.id === i.role);
  if (!role) throw new WfError('notfound', 'Unknown role.');
  const removed = [...new Set(i.removed)].sort();
  if (removed.some((t) => !role.tools.includes(t))) throw new WfError('invalid', 'A restriction can only remove tools the role already has.');
  return sql.begin(async (tx) => {
    await lock(tx, 'tools');
    const map = await restrictions(tx);
    const before = [...(map[i.role] ?? [])].sort();
    if (!(await record(tx, `wf:${i.idem}`, 'tools', i.role, before, removed, actor))) return { changed: false };
    if (toolsDigest(before) !== i.base) throw new WfError('stale', 'This role changed since the preview. Review it again.');
    if (toolsDigest(before) === toolsDigest(removed)) throw new WfError('invalid', 'Nothing to change.');
    const next = { ...map }; if (removed.length) next[i.role] = removed; else delete next[i.role];
    await setSetting(tx, 'role_tool_restrictions', next, actor);
    await audit(tx, { actor, action: 'workforce.tools', result: 'ok', resource: i.role, detail: { before, after: removed, idem: i.idem } });
    return { changed: true };
  });
}

async function targetRole(tx: Tx, to: string): Promise<{ id: string; department_id: string; tier: string; tools: string[] }> {
  const [t] = await tx<{ id: string; department_id: string; tier: string; tools: string[] }[]>`SELECT id, department_id, tier, tools FROM roles WHERE id = ${to}`;
  if (!t) throw new WfError('notfound', 'Unknown target role.');
  return t;
}

/** Same semantics as POST /cases/:id/assign (mutateCase, version checked, case event), limited to a role in the case's department. */
export async function reassignCase(sql: Sql, actor: string, i: { caseId: string; to: string; base: string; idem: string }): Promise<{ changed: boolean }> {
  const done = { changed: false };
  await mutateCase(sql, i.caseId, async (c, tx) => {
    if (!c) throw new WfError('notfound', 'Unknown case.');
    const t = await targetRole(tx, i.to);
    if (!(await record(tx, `wf:${i.idem}`, 'reassign_case', i.caseId, { owner: c.owner }, { owner: t.id }, actor))) return null;
    if (c.owner !== i.base) throw new WfError('stale', 'The case owner changed. Review it again.');
    if (CLOSED.includes(c.status)) throw new WfError('invalid', 'A closed case cannot be reassigned.');
    if (t.department_id !== c.department) throw new WfError('invalid', 'The new owner must be in the case department.');
    if (t.id === c.owner) throw new WfError('invalid', 'Nothing to change.');
    await audit(tx, { actor, action: 'workforce.reassign_case', result: 'ok', caseId: c.id, resource: c.id, detail: { before: c.owner, after: t.id, idem: i.idem } });
    done.changed = true;
    return { owner: t.id };
  }, actor, `reassigned by founder to ${i.to}`);
  return done;
}

/** Queued or waiting work only (never leased), to a role in the same department with the same worker kind; tier follows the new role. */
export async function reassignWorkOrder(sql: Sql, actor: string, i: { id: string; to: string; base: string; idem: string }): Promise<{ changed: boolean }> {
  return sql.begin(async (tx) => {
    const [w] = await tx<{ id: string; role: string; tier: string; department: string; status: string; case_id: string | null }[]>`SELECT id, role, tier, department, status, case_id FROM work_orders WHERE id = ${i.id} FOR UPDATE`;
    if (!w) throw new WfError('notfound', 'Unknown work order.');
    const t = await targetRole(tx, i.to);
    if (!(await record(tx, `wf:${i.idem}`, 'reassign_wo', w.id, { role: w.role, tier: w.tier }, { role: t.id, tier: t.tier }, actor))) return { changed: false };
    if (w.role !== i.base) throw new WfError('stale', 'The work order changed. Review it again.');
    if (!['queued', 'waiting'].includes(w.status)) throw new WfError('invalid', 'Only queued or waiting work can be reassigned; running work finishes first.');
    if (t.department_id !== w.department) throw new WfError('invalid', 'The new role must be in the same department.');
    const [cur] = await tx<{ tools: string[] }[]>`SELECT tools FROM roles WHERE id = ${w.role}`;
    if (workerKindOf(cur?.tools ?? []) !== workerKindOf(t.tools)) throw new WfError('invalid', 'The new role runs on a different kind of worker.');
    if (t.id === w.role) throw new WfError('invalid', 'Nothing to change.');
    await tx`UPDATE work_orders SET role = ${t.id}, tier = ${t.tier}, updated_at = now() WHERE id = ${w.id}`;
    await audit(tx, { actor, action: 'workforce.reassign_work_order', result: 'ok', workOrderId: w.id, caseId: w.case_id, resource: w.id, detail: { before: { role: w.role, tier: w.tier }, after: { role: t.id, tier: t.tier }, idem: i.idem } });
    return { changed: true };
  });
}

/** Restores `before` when the target still holds `after`; otherwise refuses (someone changed it since). A change is reverted once. */
export async function revertChange(sql: Sql, actor: string, id: string): Promise<{ changed: boolean }> {
  return sql.begin(async (tx) => {
    const [c] = await tx<ChangeRow[]>`SELECT id, kind, target, before, after, actor, at, reverted_by FROM workforce_changes WHERE id = ${id} FOR UPDATE`;
    if (!c) throw new WfError('notfound', 'Unknown change.');
    if (c.kind === 'revert') throw new WfError('invalid', 'A revert cannot be reverted; make the change again instead.');
    if (c.reverted_by) return { changed: false };
    if (c.kind === 'stop') throw new WfError('invalid', 'Stopped work cannot be restarted by a revert; requeue it from the work order instead.');
    const rid = await record(tx, `wf:revert:${c.id}`, 'revert', `${c.kind}:${c.target}`, c.after, c.before, actor);
    if (!rid) return { changed: false };
    const stale = () => new WfError('stale', 'It has changed again since, so reverting would overwrite newer work.');
    if (c.kind === 'routing') {
      await lock(tx, 'routing');
      const routing = await getSetting<Record<string, Candidate[]>>(tx, 'routing', DEFAULT_ROUTING);
      if (routingDigest(routing[c.target] ?? []) !== routingDigest(c.after)) throw stale();
      await setSetting(tx, 'routing', { ...routing, [c.target]: c.before }, actor);
    } else if (c.kind === 'tools') {
      await lock(tx, 'tools');
      const map = await restrictions(tx);
      if (toolsDigest(map[c.target] ?? []) !== toolsDigest(c.after)) throw stale();
      const next = { ...map }; if ((c.before as string[]).length) next[c.target] = c.before; else delete next[c.target];
      await setSetting(tx, 'role_tool_restrictions', next, actor);
    } else if (CONTROL_KINDS.includes(c.kind)) {
      await revertControl(tx, c, stale);
    } else if (c.kind === 'reassign_case') {
      const [k] = await tx<{ owner: string; version: number; status: string }[]>`SELECT owner, version, status FROM cases WHERE id = ${c.target} FOR UPDATE`;
      if (!k || k.owner !== c.after.owner || CLOSED.includes(k.status)) throw stale();
      await updateCase(tx, c.target, k.version, { owner: c.before.owner }, actor, `reassignment reverted by founder to ${c.before.owner}`);
    } else {
      const [w] = await tx<{ role: string; status: string }[]>`SELECT role, status FROM work_orders WHERE id = ${c.target} FOR UPDATE`;
      if (!w || w.role !== c.after.role || !['queued', 'waiting'].includes(w.status)) throw stale();
      await tx`UPDATE work_orders SET role = ${c.before.role}, tier = ${c.before.tier}, updated_at = now() WHERE id = ${c.target}`;
    }
    await tx`UPDATE workforce_changes SET reverted_by = ${rid} WHERE id = ${c.id}`;
    await audit(tx, { actor, action: `workforce.revert.${c.kind}`, result: 'ok', resource: c.target, detail: { change: c.id, before: c.after, after: c.before } });
    return { changed: true };
  });
}

// ---------------------------------------------------------------- routes

export function registerWorkforce(app: FastifyInstance, sql: Sql) {
  const post = (path: string, back: (b: Body) => string, fn: (s: Session, b: Body) => Promise<{ changed: boolean }>) => app.post(path, async (req: FastifyRequest, reply: FastifyReply) => {
    const s = req.session; const b = (req.body ?? {}) as Body;
    if (!s || s.role !== 'founder') return reply.code(404).send('Not found');
    if (!b.csrf || b.csrf !== s.csrf) return reply.code(403).send('CSRF token missing or wrong');
    let code: string;
    try { code = (await fn(s, b)).changed ? 'done' : 'unchanged'; } catch (e) { if (!(e instanceof WfError)) throw e; code = e.code; }
    return reply.redirect(`${back(b)}&wf=${code}`, 303);
  });
  const idem = (b: Body) => { if (!idemOk(b.idem)) throw new WfError('invalid', 'Missing idempotency key.'); return b.idem; };
  const MP = '/workforce?tab=models-and-permissions';
  const tab = (b: Body) => b.tab === 'schedules' ? '/settings?tab=schedules' : `/workforce?tab=${b.tab === 'employees' ? 'employees' : 'models-and-permissions'}`;

  post('/workforce/routing', () => MP, async (s, b) => {
    const p = parseRouting(String(b.tier), b); if (!p.ok) throw new WfError('invalid', p.error);
    return setRouting(sql, s.userId, { tier: String(b.tier), candidates: p.value, base: String(b.base), idem: idem(b) });
  });
  post('/workforce/tools', () => MP, async (s, b) => {
    const p = parseTools(String(b.role), b); if (!p.ok) throw new WfError('notfound', p.error);
    return setToolRestriction(sql, s.userId, { role: String(b.role), removed: p.value, base: String(b.base), idem: idem(b) });
  });
  post('/workforce/reassign', () => '/workforce?tab=employees', async (s, b) => {
    const i = { to: String(b.to), base: String(b.base), idem: idem(b) };
    if (b.kind === 'case') return reassignCase(sql, s.userId, { caseId: String(b.id), ...i });
    if (b.kind === 'work_order') return reassignWorkOrder(sql, s.userId, { id: String(b.id), ...i });
    throw new WfError('invalid', 'Unknown kind.');
  });
  registerControls(app, post, idem, sql);
  post('/workforce/revert', tab, async (s, b) => {
    if (!/^\d{1,18}$/.test(String(b.id))) throw new WfError('invalid', 'Bad change id.');
    return revertChange(sql, s.userId, String(b.id));
  });
}
