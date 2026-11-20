/**
 * Workforce controls (closes the write-path gaps listed in RESUME.md). Founder only, CSRF checked, idempotent, audited.
 *   schedule    pause / resume / disable / enable / reschedule       (schedules.paused, .enabled, .cadence_override; scheduler.ts honours them)
 *   restricted  per-role read-only mode                              (roles.restricted; policy.authorize keeps read.* tools only)
 *   cap         per-role daily cost cap in cents, NULL = none         (roles.daily_cap_cents; policy.reserve refuses over-cap work, the supervisor parks it)
 *   tools_add   add a tool org.ts defines to a role                   (settings `role_tool_additions`; a policy must still cover it)
 *   stop        cancel a role's in-flight work, or one work order, without pausing the role (not revertible)
 *   grant mode  one use or time-boxed approval, chosen on a pending policy_exception decision (decisions.grant_mode; policy.decide reads it)
 * Same row-per-change pattern as workforce-routes.ts: a `workforce_changes` row (idempotency key, before, after) in the effect's transaction;
 * a replayed key is "unchanged"; a write on stale state is refused ("stale"); revert is allowed only while the target still holds `after`.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Sql, Tx } from '../db.ts';
import { audit, digest, getSetting, setSetting } from '../db.ts';
import type { Session } from '../auth.ts';
import { ROLES, KNOWN_TOOLS } from '../org.ts';
import { requestCancel } from '../queue.ts';
import { roleDaySpend } from '../policy.ts';
import { WfError, record, lock, type Parsed, type ChangeRow } from './workforce-routes.ts';

type Body = Record<string, string | undefined>;
export type Post = (path: string, back: (b: Body) => string, fn: (s: Session, b: Body) => Promise<{ changed: boolean }>) => void;
export const CONTROL_KINDS = ['schedule', 'restricted', 'cap', 'tools_add'];

// ---------------------------------------------------------------- pure validation

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
/** Cadence string the scheduler understands from form fields: kind, minutes, day, time. */
export function parseCadence(b: Body): Parsed<string> {
  const time = b.time ?? ''; const day = Number(b.kind === 'monthly' || b.kind === 'quarterly' ? b.dom : b.day);
  switch (b.kind) {
    case 'every': { const n = Number(b.minutes); return Number.isInteger(n) && n >= 1 && n <= 1440 ? { ok: true, value: `every:${n * 60}` } : { ok: false, error: 'Minutes must be a whole number from 1 to 1440.' }; }
    case 'daily': return HHMM.test(time) ? { ok: true, value: `daily:${time}` } : { ok: false, error: 'Choose a time (HH:MM, Sydney).' };
    case 'weekly': return Number.isInteger(day) && day >= 1 && day <= 7 && HHMM.test(time) ? { ok: true, value: `weekly:${day}:${time}` } : { ok: false, error: 'Choose a weekday and a time.' };
    case 'monthly': case 'quarterly': return Number.isInteger(day) && day >= 1 && day <= 28 && HHMM.test(time) ? { ok: true, value: `${b.kind}:${day}:${time}` } : { ok: false, error: 'Choose a day of month (1 to 28) and a time.' };
    default: return { ok: false, error: 'Choose how often it runs.' };
  }
}
export const SCHEDULE_OPS = ['pause', 'resume', 'disable', 'enable', 'reschedule'] as const;
export type ScheduleOp = typeof SCHEDULE_OPS[number];
export interface SchedState { paused: boolean; enabled: boolean; cadence: string }
export const schedDigest = (s: SchedState) => digest({ paused: s.paused, enabled: s.enabled, cadence: s.cadence });
/** The state after an operation, or an error when it would change nothing. */
export function applySchedule(before: SchedState, op: ScheduleOp, cadence?: string): Parsed<SchedState> {
  const after = { ...before };
  if (op === 'pause') after.paused = true; else if (op === 'resume') after.paused = false;
  else if (op === 'disable') after.enabled = false; else if (op === 'enable') after.enabled = true;
  else if (!cadence) return { ok: false, error: 'Choose a new cadence.' } as const; else after.cadence = cadence;
  return schedDigest(after) === schedDigest(before) ? { ok: false, error: 'Nothing to change.' } : { ok: true, value: after };
}

export function parseAdditions(roleId: string, q: Body): Parsed<string[]> {
  const role = ROLES.find((r) => r.id === roleId);
  if (!role) return { ok: false, error: 'Unknown role.' };
  return { ok: true, value: KNOWN_TOOLS.filter((t) => !role.tools.includes(t) && q[`add:${t}`] === '1').sort() };
}
export const additionsDigest = (a: string[]) => digest([...a].sort());
/** Dollars text to cents; blank = no cap. */
export function parseCap(dollars: string | undefined): Parsed<number | null> {
  const t = (dollars ?? '').trim();
  if (t === '') return { ok: true, value: null };
  if (!/^\d{1,4}(\.\d{1,2})?$/.test(t)) return { ok: false, error: 'Enter dollars per day, such as 2.50, or leave it blank for no cap.' };
  return { ok: true, value: Math.round(Number(t) * 100) };
}
export function parseGrant(g: string | undefined): Parsed<{ mode: 'one_use' | 'timed'; hours: number | null }> {
  if (g === 'one_use') return { ok: true, value: { mode: 'one_use', hours: null } };
  const m = /^t(\d{1,3})$/.exec(g ?? ''); const h = m ? Number(m[1]) : 0;
  return h >= 1 && h <= 168 ? { ok: true, value: { mode: 'timed', hours: h } } : { ok: false, error: 'Unknown approval type.' };
}

// ---------------------------------------------------------------- readers

export async function additions(tx: Tx): Promise<Record<string, string[]>> { return getSetting<Record<string, string[]>>(tx, 'role_tool_additions', {}); }
const matches = (pattern: string, tool: string) => pattern === tool || (pattern.endsWith('.*') && tool.startsWith(pattern.slice(0, -1)));
export type Coverage = 'covered' | 'decision' | 'none';
/** Does an active standing policy let `dept` use the tool by itself ('covered'), only with a decision each time ('decision'), or not at all ('none')? */
export async function toolCoverage(sql: Sql, dept: string, tools: string[]): Promise<Record<string, Coverage>> {
  const ps = await sql<{ autonomy: string; departments: string[]; tools: string[] }[]>`SELECT autonomy, departments, tools FROM policies WHERE status = 'active' AND (${dept} = ANY(departments) OR '*' = ANY(departments))`;
  return Object.fromEntries(tools.map((t) => {
    const fit = ps.filter((p) => p.tools.some((x) => matches(x, t)));
    return [t, fit.some((p) => p.autonomy === 'execute') ? 'covered' : fit.length ? 'decision' : 'none'];
  })) as Record<string, Coverage>;
}
export interface RoleControl { restricted: boolean; capCents: number | null; spentCents: number; over: boolean; leased: number }
/** Restricted flag, cap, today's spend (Sydney day) and in-flight count for every role. */
export async function roleControls(sql: Sql): Promise<Map<string, RoleControl>> {
  const rows = await sql<{ id: string; restricted: boolean; cap: number | null }[]>`SELECT id, restricted, daily_cap_cents AS cap FROM roles`;
  const spend = await roleDaySpend(sql);
  const leased = new Map((await sql<{ role: string; n: number }[]>`SELECT role, count(*)::int n FROM work_orders WHERE status = 'leased' GROUP BY role`).map((r) => [r.role, r.n]));
  return new Map(rows.map((r) => { const spent = spend.get(r.id) ?? 0; return [r.id, { restricted: r.restricted, capCents: r.cap, spentCents: spent, over: r.cap != null && spent >= r.cap, leased: leased.get(r.id) ?? 0 }]; }));
}
export interface ScheduleRow { id: string; paused: boolean; enabled: boolean; cadence: string; defaultCadence: string }
async function schedRow(tx: Tx, id: string, forUpdate: boolean): Promise<ScheduleRow | undefined> {
  const q = forUpdate
    ? tx<ScheduleRow[]>`SELECT id, paused, enabled, COALESCE(cadence_override, cadence) AS cadence, cadence AS "defaultCadence" FROM schedules WHERE id = ${id} FOR UPDATE`
    : tx<ScheduleRow[]>`SELECT id, paused, enabled, COALESCE(cadence_override, cadence) AS cadence, cadence AS "defaultCadence" FROM schedules WHERE id = ${id}`;
  return (await q)[0];
}

// ---------------------------------------------------------------- writes

export async function changeSchedule(sql: Sql, actor: string, i: { id: string; op: ScheduleOp; cadence?: string; base: string; idem: string }): Promise<{ changed: boolean }> {
  return sql.begin(async (tx) => {
    const cur = await schedRow(tx, i.id, true);
    if (!cur) throw new WfError('notfound', 'Unknown schedule.');
    if ((await tx`SELECT 1 FROM workforce_changes WHERE idem_key = ${`wf:${i.idem}`}`).length) return { changed: false };
    const before: SchedState = { paused: cur.paused, enabled: cur.enabled, cadence: cur.cadence };
    const a = applySchedule(before, i.op, i.cadence);
    if (!a.ok) throw new WfError('invalid', a.error);
    if (!(await record(tx, `wf:${i.idem}`, 'schedule', i.id, before, a.value, actor))) return { changed: false };
    if (schedDigest(before) !== i.base) throw new WfError('stale', 'This schedule changed since you opened it. Review it again.');
    await writeSchedule(tx, cur, a.value);
    await audit(tx, { actor, action: `workforce.schedule.${i.op}`, result: 'ok', resource: i.id, detail: { before, after: a.value, idem: i.idem } });
    return { changed: true };
  });
}
const writeSchedule = (tx: Tx, cur: ScheduleRow, s: SchedState) => tx`UPDATE schedules SET paused = ${s.paused}, enabled = ${s.enabled},
  cadence_override = ${s.cadence === cur.defaultCadence ? null : s.cadence}, next_run_at = NULL WHERE id = ${cur.id}`; // next_run_at refilled by the next scheduler tick

export async function setRestricted(sql: Sql, actor: string, i: { role: string; restricted: boolean; base: string; idem: string }): Promise<{ changed: boolean }> {
  return sql.begin(async (tx) => {
    await lock(tx, `role:${i.role}`);
    const [r] = await tx<{ restricted: boolean }[]>`SELECT restricted FROM roles WHERE id = ${i.role} FOR UPDATE`;
    if (!r) throw new WfError('notfound', 'Unknown role.');
    if (r.restricted === i.restricted) throw new WfError('invalid', 'Nothing to change.');
    if (!(await record(tx, `wf:${i.idem}`, 'restricted', i.role, { restricted: r.restricted }, { restricted: i.restricted }, actor))) return { changed: false };
    if (String(r.restricted) !== i.base) throw new WfError('stale', 'This role changed since you opened it. Review it again.');
    await tx`UPDATE roles SET restricted = ${i.restricted} WHERE id = ${i.role}`;
    await audit(tx, { actor, action: i.restricted ? 'workforce.restricted.on' : 'workforce.restricted.off', result: 'ok', resource: i.role, detail: { before: r.restricted, after: i.restricted, idem: i.idem } });
    return { changed: true };
  });
}

export async function setCap(sql: Sql, actor: string, i: { role: string; capCents: number | null; base: string; idem: string }): Promise<{ changed: boolean }> {
  return sql.begin(async (tx) => {
    await lock(tx, `role:${i.role}`);
    const [r] = await tx<{ cap: number | null }[]>`SELECT daily_cap_cents AS cap FROM roles WHERE id = ${i.role} FOR UPDATE`;
    if (!r) throw new WfError('notfound', 'Unknown role.');
    if (r.cap === i.capCents) throw new WfError('invalid', 'Nothing to change.');
    if (!(await record(tx, `wf:${i.idem}`, 'cap', i.role, { cap: r.cap }, { cap: i.capCents }, actor))) return { changed: false };
    if (String(r.cap ?? 'none') !== i.base) throw new WfError('stale', 'This cap changed since you opened it. Review it again.');
    await tx`UPDATE roles SET daily_cap_cents = ${i.capCents} WHERE id = ${i.role}`;
    await audit(tx, { actor, action: 'workforce.cap', result: 'ok', resource: i.role, detail: { before: r.cap, after: i.capCents, idem: i.idem } });
    return { changed: true };
  });
}

export async function setToolAdditions(sql: Sql, actor: string, i: { role: string; added: string[]; base: string; idem: string }): Promise<{ changed: boolean }> {
  const role = ROLES.find((r) => r.id === i.role);
  if (!role) throw new WfError('notfound', 'Unknown role.');
  const added = [...new Set(i.added)].sort();
  if (added.some((t) => !KNOWN_TOOLS.includes(t) || role.tools.includes(t))) throw new WfError('invalid', 'Only tools defined in org.ts that the role does not already have can be added.');
  return sql.begin(async (tx) => {
    await lock(tx, 'tools');
    const map = await additions(tx);
    const before = [...(map[i.role] ?? [])].sort();
    if (additionsDigest(before) === additionsDigest(added)) throw new WfError('invalid', 'Nothing to change.');
    if (!(await record(tx, `wf:${i.idem}`, 'tools_add', i.role, before, added, actor))) return { changed: false };
    if (additionsDigest(before) !== i.base) throw new WfError('stale', 'This role changed since the preview. Review it again.');
    const next = { ...map }; if (added.length) next[i.role] = added; else delete next[i.role];
    await setSetting(tx, 'role_tool_additions', next, actor);
    await audit(tx, { actor, action: 'workforce.tools_add', result: 'ok', resource: i.role, detail: { before, after: added, idem: i.idem } });
    return { changed: true };
  });
}

/**
 * Stops in-flight work without pausing the role. A role: every leased work order gets cancellation (the worker releases the lease, marks it
 * cancelled and audits at its next check, queue.release); a lease already expired is cancelled here. Queued work is kept. One work order:
 * queue.requestCancel semantics (queued, waiting, blocked become cancelled; leased gets cancellation).
 */
export async function stopWork(sql: Sql, actor: string, i: { role?: string; id?: string; idem: string }): Promise<{ changed: boolean }> {
  return sql.begin(async (tx) => {
    const target = i.role ? `role:${i.role}` : `work_order:${i.id}`;
    const wos = i.role
      ? await tx<{ id: string; status: string; case_id: string | null; expired: boolean }[]>`SELECT id, status, case_id, (lease_expires_at < now()) AS expired FROM work_orders WHERE role = ${i.role} AND status = 'leased' ORDER BY created_at FOR UPDATE`
      : await tx<{ id: string; status: string; case_id: string | null; expired: boolean }[]>`SELECT id, status, case_id, (lease_expires_at < now()) AS expired FROM work_orders WHERE id = ${i.id!} FOR UPDATE`;
    if (i.role && !ROLES.some((r) => r.id === i.role)) throw new WfError('notfound', 'Unknown role.');
    if (i.id && !wos.length) throw new WfError('notfound', 'Unknown work order.');
    const open = wos.filter((w) => ['leased', 'queued', 'waiting', 'blocked'].includes(w.status));
    if (!open.length) throw new WfError('invalid', i.role ? 'Nothing is running for this role.' : 'That work order is not running or waiting.');
    if (!(await record(tx, `wf:${i.idem}`, 'stop', target, { open: open.map((w) => ({ id: w.id, status: w.status })) }, { stopped: open.map((w) => w.id) }, actor))) return { changed: false };
    for (const w of open) {
      if (w.status === 'leased' && w.expired) {
        await tx`UPDATE work_orders SET status = 'cancelled', cancel_requested = true, lease_owner = NULL, lease_expires_at = NULL, wait_reason = 'stopped by founder', finished_at = now(), updated_at = now() WHERE id = ${w.id}`;
        await tx`UPDATE runs SET ended_at = now(), outcome = 'cancelled' WHERE work_order_id = ${w.id} AND ended_at IS NULL`;
      } else await requestCancel(tx, w.id, actor);
      await audit(tx, { actor, action: 'workforce.stop', result: w.status === 'leased' && !w.expired ? 'cancel_requested' : 'cancelled', workOrderId: w.id, caseId: w.case_id, resource: i.role ?? w.id, detail: { was: w.status, role: i.role ?? null, idem: i.idem } });
    }
    return { changed: true };
  });
}

/** Called by revertChange for the control kinds: restores `before` while the target still holds `after`. */
export async function revertControl(tx: Tx, c: ChangeRow, stale: () => WfError): Promise<void> {
  if (c.kind === 'schedule') {
    const cur = await schedRow(tx, c.target, true);
    if (!cur || schedDigest({ paused: cur.paused, enabled: cur.enabled, cadence: cur.cadence }) !== schedDigest(c.after)) throw stale();
    await writeSchedule(tx, cur, c.before);
  } else if (c.kind === 'restricted') {
    const [r] = await tx<{ restricted: boolean }[]>`SELECT restricted FROM roles WHERE id = ${c.target} FOR UPDATE`;
    if (!r || r.restricted !== c.after.restricted) throw stale();
    await tx`UPDATE roles SET restricted = ${c.before.restricted} WHERE id = ${c.target}`;
  } else if (c.kind === 'cap') {
    const [r] = await tx<{ cap: number | null }[]>`SELECT daily_cap_cents AS cap FROM roles WHERE id = ${c.target} FOR UPDATE`;
    if (!r || r.cap !== c.after.cap) throw stale();
    await tx`UPDATE roles SET daily_cap_cents = ${c.before.cap} WHERE id = ${c.target}`;
  } else {
    await lock(tx, 'tools');
    const map = await additions(tx);
    if (additionsDigest(map[c.target] ?? []) !== additionsDigest(c.after)) throw stale();
    const next = { ...map }; if ((c.before as string[]).length) next[c.target] = c.before; else delete next[c.target];
    await setSetting(tx, 'role_tool_additions', next, c.actor);
  }
}

/** Saves the approval type on a pending decision; policy.decide applies it when the founder approves. Setting the same value again is a no-op. */
export async function setGrantMode(sql: Sql, actor: string, id: string, g: { mode: 'one_use' | 'timed'; hours: number | null }): Promise<{ changed: boolean }> {
  return sql.begin(async (tx) => {
    const [d] = await tx<{ status: string; kind: string; grant_mode: string; grant_hours: number | null }[]>`SELECT status, kind, grant_mode, grant_hours FROM decisions WHERE id = ${id} FOR UPDATE`;
    if (!d) throw new WfError('notfound', 'Unknown decision.');
    if (d.status !== 'pending') throw new WfError('invalid', 'The approval type can only change while the decision is pending.');
    if (g.mode === 'timed' && d.kind !== 'policy_exception') throw new WfError('invalid', 'Only a policy exception can be time-boxed. Releases and standing policies stay one use or standing.');
    if (d.grant_mode === g.mode && d.grant_hours === g.hours) return { changed: false };
    await tx`UPDATE decisions SET grant_mode = ${g.mode}, grant_hours = ${g.hours} WHERE id = ${id}`;
    await audit(tx, { actor, action: 'decision.grant_mode', result: 'ok', detail: { decision: id, before: { mode: d.grant_mode, hours: d.grant_hours }, after: g } });
    return { changed: true };
  });
}

// ---------------------------------------------------------------- routes

export function registerControls(app: FastifyInstance, post: Post, idem: (b: Body) => string, sql: Sql) {
  app.post('/decisions/:id/grant-mode', async (req: FastifyRequest, reply: FastifyReply) => {
    const s = req.session; const b = (req.body ?? {}) as Body; const id = String((req.params as { id: string }).id);
    if (!s || s.role !== 'founder') return reply.code(404).send('Not found');
    if (!b.csrf || b.csrf !== s.csrf) return reply.code(403).send('CSRF token missing or wrong');
    const p = parseGrant(b.grant);
    try {
      if (!/^[0-9a-f-]{36}$/.test(id) || !p.ok) throw new WfError('invalid', 'Bad request.');
      await setGrantMode(sql, s.userId, id, p.value);
    } catch (e) { if (!(e instanceof WfError)) throw e; }
    return reply.redirect(/^\/decisions\/[0-9a-f-]{36}$/.test(b.back ?? '') ? b.back! : '/attention?tab=approvals', 303);
  });
  const SET = '/settings?tab=schedules';
  const WF = (b: Body) => `/workforce?tab=${b.tab === 'live-activity' ? 'live-activity' : b.tab === 'employees' ? 'employees' : 'models-and-permissions'}`;
  post('/workforce/schedule', () => SET, async (s, b) => {
    const op = SCHEDULE_OPS.find((x) => x === b.op); if (!op) throw new WfError('invalid', 'Unknown operation.');
    let cadence: string | undefined;
    if (op === 'reschedule') { const p = parseCadence(b); if (!p.ok) throw new WfError('invalid', p.error); cadence = p.value; }
    return changeSchedule(sql, s.userId, { id: String(b.id), op, cadence, base: String(b.base), idem: idem(b) });
  });
  post('/workforce/restricted', WF, async (s, b) => setRestricted(sql, s.userId, { role: String(b.role), restricted: b.restricted === '1', base: String(b.base), idem: idem(b) }));
  post('/workforce/cap', WF, async (s, b) => {
    const p = parseCap(b.dollars); if (!p.ok) throw new WfError('invalid', p.error);
    return setCap(sql, s.userId, { role: String(b.role), capCents: p.value, base: String(b.base), idem: idem(b) });
  });
  post('/workforce/tools/add', () => '/workforce?tab=models-and-permissions', async (s, b) => {
    const p = parseAdditions(String(b.role), b); if (!p.ok) throw new WfError('notfound', p.error);
    return setToolAdditions(sql, s.userId, { role: String(b.role), added: p.value, base: String(b.base), idem: idem(b) });
  });
  post('/workforce/stop', WF, async (s, b) => {
    if (b.role) return stopWork(sql, s.userId, { role: String(b.role), idem: idem(b) });
    if (b.id && /^[0-9a-f-]{36}$/.test(b.id)) return stopWork(sql, s.userId, { id: b.id, idem: idem(b) });
    throw new WfError('invalid', 'Choose a role or a work order.');
  });
}
