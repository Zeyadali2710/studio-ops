/**
 * Department advisors (spec §2, §14). An answer is a work order, so it uses the
 * same routing, budget, leases and audit as any other job. Answers are built
 * from current records and cite their IDs. A request to act becomes a
 * structured command with an effect preview; the founder confirms it, and it
 * then runs through the same permission checks as scheduled work.
 */
import { plural } from './ui.ts';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Sql, Tx } from './db.ts';
import { audit, digest } from './db.ts';
import { registerHandler, type Ctx } from './supervisor.ts';
import { companySnapshot } from './departments.ts';
import { repos } from './engineering.ts';
import { DEPARTMENTS } from './org.ts';

export interface Command { op: 'pause' | 'resume' | 'retry' | 'task'; target: string; text?: string; effect: string }

export function parseCommand(q: string): Command | null {
  const t = q.trim();
  let m = t.match(/^(pause|resume)\s+(?:the\s+)?(\w+)(?:\s+department)?$/i);
  if (m && DEPARTMENTS.some((d) => d.id === m![2]!.toLowerCase())) {
    const op = m[1]!.toLowerCase() as 'pause' | 'resume';
    return { op, target: m[2]!.toLowerCase(), effect: op === 'pause' ? `Stop new claims in ${m[2]}; running work receives cancellation; queued work is kept.` : `Let ${m[2]} claim work again.` };
  }
  m = t.match(/^retry\s+([0-9a-f]{8,36})$/i);
  if (m) return { op: 'retry', target: m[1]!, effect: `Requeue work order ${m[1]} with a fresh attempt budget.` };
  m = t.match(/^(?:create|open|add)\s+(?:an?\s+)?(?:engineering\s+)?task:?\s+(.{10,})$/i);
  if (m) return { op: 'task', target: 'engineering', text: m[1]!, effect: `Open an engineering request: "${m[1]!.slice(0, 120)}". The planner scopes it and schedules it under the engineering policy.` };
  return null;
}

async function launchBlockers(sql: Sql): Promise<string[]> {
  const out: string[] = [];
  const obligations = await sql<{ id: string; title: string; responsible: string; studio_ref: string | null }[]>`SELECT id, title, responsible, studio_ref FROM obligations WHERE status <> 'closed' ORDER BY id`;
  for (const o of obligations) out.push(`${o.title} (owner: ${o.responsible}; ${o.studio_ref ?? o.id}) [obligation:${o.id}]`);
  const studio = (await repos(sql)).studio;
  if (studio && existsSync(join(studio.path, 'ai/BLOCKERS.md'))) {
    for (const line of readFileSync(join(studio.path, 'ai/BLOCKERS.md'), 'utf8').split('\n')) {
      const m = line.match(/^\| (B\d+) \| (.+?) \| (EXTERNAL PLATFORM|PRODUCT OWNER|LEGAL\/ACCOUNTING)/);
      if (m && !/CLOSED|DECIDED/.test(line.slice(0, 400)) && !/~~/.test(m[2]!.slice(0, 4))) out.push(`${m[2]!.replace(/\*\*/g, '').slice(0, 140)} (${m[3]}) [Studio ai/BLOCKERS.md ${m[1]}]`);
    }
  }
  const integ = await sql<{ id: string; next_action: string }[]>`SELECT id, next_action FROM integrations WHERE status = 'not_configured' AND next_action IS NOT NULL AND environment = 'production'`;
  for (const i of integ) out.push(`${i.next_action} [integration:${i.id}]`);
  return out;
}

async function costComparison(sql: Sql) {
  return sql<{ department: string; provider: string | null; this_week: number; last_week: number }[]>`
    SELECT w.department, r.provider,
           COALESCE(sum(r.cost_cents) FILTER (WHERE r.started_at > now() - interval '7 days'),0)::int this_week,
           COALESCE(sum(r.cost_cents) FILTER (WHERE r.started_at <= now() - interval '7 days' AND r.started_at > now() - interval '14 days'),0)::int last_week
      FROM runs r JOIN work_orders w ON w.id = r.work_order_id WHERE r.started_at > now() - interval '14 days' GROUP BY 1, 2 ORDER BY 3 DESC`;
}

/** Live GitHub state ingested by ingestGithub: open pull requests with their latest checks, and the latest checks on main. */
async function codeState(sql: Sql) {
  const rows = await sql<{ repo: string; pr_number: number; title: string; url: string | null; checks: { name: string; status: string }[] | null }[]>`
    SELECT c.repo, c.pr_number, c.title, c.pr_url AS url,
      (SELECT jsonb_agg(jsonb_build_object('name', b.detail->>'name', 'status', b.status) ORDER BY b.detail->>'name') FROM build_runs b
        WHERE b.source = 'github' AND b.repo = c.repo AND b.detail->>'pr' = c.pr_number::text
          AND b.commit_sha = (SELECT commit_sha FROM build_runs l WHERE l.source = 'github' AND l.repo = c.repo AND l.detail->>'pr' = c.pr_number::text ORDER BY l.started_at DESC LIMIT 1)) AS checks
      FROM code_changes c WHERE c.status = 'open' AND c.pr_number IS NOT NULL ORDER BY c.pr_number`;
  const main = await sql<{ repo: string; name: string; status: string; at: Date }[]>`SELECT DISTINCT ON (repo, detail->>'name') repo, detail->>'name' AS name, status, started_at AS at FROM build_runs WHERE source = 'github' AND detail->>'ref' = 'main' ORDER BY repo, detail->>'name', started_at DESC`;
  const merged = await sql<{ repo: string; pr_number: number; title: string; url: string | null; files: number; add: number; del: number; case_id: string | null }[]>`
    SELECT repo, pr_number, title, pr_url AS url, files_changed AS files, additions AS add, deletions AS del, case_id FROM code_changes WHERE status = 'merged' AND pr_number IS NOT NULL ORDER BY pr_number DESC LIMIT 10`;
  return { recentlyMergedPullRequests: merged.map((m) => ({ repo: m.repo, number: m.pr_number, title: m.title, url: m.url, filesChanged: m.files, additions: m.add, deletions: m.del, case: m.case_id ? `case:${m.case_id.slice(0, 8)}` : null })), openPullRequests: rows.map((r) => ({ repo: r.repo, number: r.pr_number, title: r.title, url: r.url, checks: r.checks ?? [] })), mainBranchChecks: main.map((m) => ({ repo: m.repo, check: m.name, status: m.status, at: m.at })) };
}

/** The records an answer may draw on, with their IDs. */
export async function advisorContext(sql: Sql, dept: string) {
  const snapshot = await companySnapshot(sql);
  const decisions = await sql<{ id: string; title: string; impact: string }[]>`SELECT id, title, impact FROM decisions WHERE status = 'pending' ORDER BY created_at`;
  const complaints = await sql<{ id: string; title: string; status: string; next_action: string | null; created_at: Date }[]>`SELECT id, title, status, next_action, created_at FROM cases WHERE kind = 'complaint' AND closed_at IS NULL`;
  const blocked = await sql<{ id: string; title: string; department: string; next_action: string | null }[]>`SELECT id, title, department, next_action FROM cases WHERE closed_at IS NULL AND status IN ('blocked','escalated','needs_scope','release_held') LIMIT 20`;
  const deptCases = await sql<{ id: string; title: string; status: string; severity: string; next_action: string | null }[]>`SELECT id, title, status, severity, next_action FROM cases WHERE department = ${dept} AND closed_at IS NULL ORDER BY severity, created_at LIMIT 20`;
  const priorities = await sql<{ id: string; title: string; department: string; severity: string }[]>`SELECT id, title, department, severity FROM cases WHERE closed_at IS NULL ORDER BY severity, created_at LIMIT 12`;
  return { snapshot, decisions, complaints, blocked, deptCases, priorities, launchBlockers: await launchBlockers(sql), costs: await costComparison(sql), ...(dept === 'engineering' || dept === 'executive' ? await codeState(sql) : {}) };
}

export interface RecordRef { kind: 'case' | 'decision'; id: string }
/** Parses `case:<uuid>` / `decision:<uuid>`; anything else is no context. */
export function parseRef(v: unknown): RecordRef | null {
  const m = String(v ?? '').match(/^(case|decision):([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/i);
  return m ? { kind: m[1] as RecordRef['kind'], id: m[2]!.toLowerCase() } : null;
}

/** Current facts of the referenced record, masked for the asker's role (restricted case text is founder-only). */
export async function recordFacts(sql: Sql, ref: RecordRef, role: string): Promise<string | null> {
  if (ref.kind === 'case') {
    const [c] = await sql<{ id: string; title: string; status: string; severity: string; kind: string; department: string; sensitivity: string; next_action: string | null; summary: string | null }[]>`SELECT id, title, status, severity, kind, department, sensitivity, next_action, summary FROM cases WHERE id = ${ref.id}`;
    if (!c) return null;
    if (c.sensitivity === 'restricted' && role !== 'founder') return `Case [case:${c.id.slice(0, 8)}] is restricted; its details are not available to this role.`;
    return `Referenced case [case:${c.id.slice(0, 8)}]: ${c.title}. Status ${c.status}, severity ${c.severity}, kind ${c.kind}, department ${c.department}. Next action: ${c.next_action ?? 'none'}.${c.summary ? ` Summary: ${c.summary.slice(0, 400)}` : ''}`;
  }
  const [d] = await sql<{ id: string; title: string; status: string; impact: string; kind: string }[]>`SELECT id, title, status, impact, kind FROM decisions WHERE id = ${ref.id}`;
  return d ? `Referenced decision [decision:${d.id.slice(0, 8)}]: ${d.title}. Status ${d.status}, kind ${d.kind}. Impact: ${d.impact}` : null;
}

const money = (c: number) => `A$${(c / 100).toFixed(2)}`;

/** Deterministic answers to the founder's standard questions; used when no model is available and as the model's grounding. */
export function groundedAnswer(q: string, c: Awaited<ReturnType<typeof advisorContext>>): string | null {
  if (/block(ing|s)? launch/i.test(q)) return `As of ${c.snapshot.asOf}, ${plural(c.launchBlockers.length, 'item')} block launch:\n${c.launchBlockers.map((b) => `- ${b}`).join('\n')}${c.decisions.length ? `\n\nDecisions waiting on you: ${c.decisions.map((d) => `${d.title} [decision:${d.id.slice(0, 8)}]`).join('; ')}` : ''}`;
  if (/cost|spend/i.test(q)) {
    const tw = c.costs.reduce((a, r) => a + r.this_week, 0); const lw = c.costs.reduce((a, r) => a + r.last_week, 0);
    const top = c.costs.filter((r) => r.this_week > r.last_week).slice(0, 5);
    return `AI spend: ${money(tw)} in the last 7 days vs ${money(lw)} the 7 days before (source: runs.cost_cents, as of ${c.snapshot.asOf}).${top.length ? `\nLargest increases:\n${top.map((r) => `- ${r.department} via ${r.provider ?? 'rules'}: ${money(r.last_week)} → ${money(r.this_week)}`).join('\n')}` : '\nNo department increased.'}`;
  }
  if (/complaint/i.test(q)) return c.complaints.length ? `${plural(c.complaints.length, 'unresolved complaint')}:\n${c.complaints.map((x) => `- ${x.title} — ${x.status}; next: ${x.next_action ?? 'none'} [case:${x.id.slice(0, 8)}]`).join('\n')}` : `No unresolved complaints (as of ${c.snapshot.asOf}).`;
  if (/priorit/i.test(q)) return `Proposed priorities for next week (you approve objectives):\n${c.priorities.map((p, i) => `${i + 1}. [${p.severity}] ${p.department}: ${p.title} [case:${p.id.slice(0, 8)}]`).join('\n')}${c.decisions.length ? `\nFirst, ${plural(c.decisions.length, 'decision')} are waiting on you.` : ''}`;
  return null;
}

async function answer(ctx: Ctx): Promise<Record<string, unknown>> {
  const { sql, wo } = ctx;
  const q = String(wo.input.question);
  const cmd = parseCommand(q);
  if (cmd) {
    await sql`INSERT INTO chat_messages (department, author, body, command) VALUES (${wo.department}, ${wo.role}, ${`Proposed action: ${cmd.effect}\nConfirm below to run it under the usual permission checks.`}, ${sql.json({ ...cmd, digest: digest(cmd), state: 'proposed' } as never)})`;
    return { summary: `command preview: ${cmd.op} ${cmd.target}` };
  }
  const c = await advisorContext(sql, wo.department);
  const cx = wo.input.context as { kind?: string; id?: string } | undefined;
  const ref = cx ? parseRef(`${cx.kind}:${cx.id}`) : null;
  const [u] = ref ? await sql<{ role: string }[]>`SELECT role FROM users WHERE id = ${String(wo.input.asker ?? '')}` : [];
  const asker = u?.role ?? 'viewer';
  const facts = ref ? await recordFacts(sql, ref, asker) : null;
  let body = groundedAnswer(q, c) ?? facts;
  let by = 'records';
  try {
    const r = await ctx.model({ label: 'advisor', tier: wo.department === 'executive' ? 'strong' : 'fast', allowedTools: [], permissionMode: 'plan',
      system: `You are the ${wo.department} advisor for Studio, a salon booking marketplace. Answer only from the records provided. Cite every fact with its bracketed id, e.g. [case:1a2b3c4d]. If the records do not answer the question, say so. You cannot act yourself, but the founder can: typing 'create task: <what to do>' opens an engineering request the planner scopes and runs (it can read and change the Studio codebase and open a PR); 'retry <work order id>', 'pause <department>' and 'resume <department>' also work, each confirmed before it runs. When the question asks for an action, name the exact command to type instead of saying you cannot help. Merged pull requests close their Studio Ops case automatically; recentlyMergedPullRequests lists what merged.`,
      prompt: `Question: ${q}\n\nRecords (as of ${c.snapshot.asOf}):\n${JSON.stringify({ ...c, grounded: body }, null, 1).slice(0, 40_000)}` });
    body = r.text; by = `${r.provider}/${r.model}`;
  } catch (e) {
    if (!/no eligible provider/i.test((e as Error).message)) throw e;
  }
  body ??= `I could not answer that from current records, and no model is available right now. Records I can read: ${plural(c.deptCases.length, `open ${wo.department} case`)}, ${plural(c.decisions.length, 'pending decision')}.`;
  const refs = [...body.matchAll(/\[(case|decision|obligation|integration):([\w-]+)\]/g)].map((m) => ({ [m[1]!]: m[2] }));
  await sql`INSERT INTO chat_messages (department, author, body, refs) VALUES (${wo.department}, ${wo.role}, ${`${body}\n\n— ${by}, as of ${c.snapshot.asOf}`}, ${sql.json(refs as never)})`;
  return { summary: `answered (${by})`, refs: refs.length };
}

/** A proposed command stops being confirmable this long after it was proposed (chat_messages.at). */
export const COMMAND_TTL_MINUTES = 30;
export const commandExpired = (at: Date | string, now = new Date()) => now.getTime() - new Date(at).getTime() > COMMAND_TTL_MINUTES * 60_000;

type Stored = Command & { digest: string; state: string; reason?: string };
const previewOf = (c: Stored): Command => { const { digest: _d, state: _s, reason: _r, ...p } = c; return p as Command; };
const workOrderMatches = (sql: Tx, prefix: string, lock = false) => sql<{ id: string; status: string }[]>`SELECT id, status FROM work_orders WHERE id::text LIKE ${prefix.toLowerCase() + '%'} ${lock ? sql`FOR UPDATE` : sql``} LIMIT 2`;

/** Re-checks the proposal against the current records (locking the target rows). Returns why it no longer applies, or null. */
async function staleReason(sql: Tx, c: Command): Promise<string | null> {
  if (c.op === 'pause' || c.op === 'resume') {
    const [d] = await sql<{ paused: boolean }[]>`SELECT paused FROM departments WHERE id = ${c.target} FOR UPDATE`;
    if (!d) return `department ${c.target} no longer exists`;
    if (c.op === 'pause' && d.paused) return `${c.target} is already paused`;
    if (c.op === 'resume' && !d.paused) return `${c.target} is not paused`;
  }
  if (c.op === 'retry') {
    const w = await workOrderMatches(sql, c.target, true);
    if (!w.length) return `no work order matches ${c.target}`;
    if (w.length > 1) return `${c.target} matches more than one work order`;
    if (!['failed', 'blocked', 'waiting'].includes(w[0]!.status)) return `work order ${c.target} is ${w[0]!.status}, which cannot be retried`;
  }
  return null;
}

/**
 * Applies the command inside the caller's transaction (target already locked and revalidated). Evidence is the row the
 * conditional mutation RETURNED with the expected before-state; null means it changed nothing.
 */
async function execute(tx: Tx, c: Command, messageId: number | string, by: string): Promise<string | null> {
  if (c.op === 'pause' || c.op === 'resume') {
    const want = c.op === 'pause';
    const [d] = await tx<{ paused: boolean }[]>`UPDATE departments SET paused = ${want}, pause_reason = ${want ? `chat command by ${by}` : null} WHERE id = ${c.target} AND paused = ${!want} RETURNING paused`;
    return d && d.paused === want ? `${c.target} is now ${want ? 'paused' : 'running'}` : null;
  }
  if (c.op === 'retry') {
    const [w] = await workOrderMatches(tx, c.target, true);
    const [after] = await tx<{ status: string }[]>`UPDATE work_orders SET status = 'queued', wait_reason = NULL, not_before = now(), updated_at = now()
      WHERE id = ${w!.id} AND status IN ('waiting','blocked','failed') RETURNING status`;
    if (!after) return null;
    await audit(tx, { actor: by, action: 'work_order.resumed', result: 'ok', workOrderId: w!.id });
    return `work order ${w!.id.slice(0, 8)} is now ${after.status}`;
  }
  const { openCase } = await import('./cases.ts');
  const r = await openCase(tx, { kind: 'engineering', source: 'chat', sourceExternalId: `chat:${messageId}`, department: 'engineering', owner: 'eng.cto', title: c.text!.slice(0, 140), summary: c.text!,
    data: { repo: 'studio', evidence: `Founder request via chat: ${c.text}`, acceptance: ['As described by the founder'], risk: 'low', source: 'department_request' }, event: 'engineering.request.accepted', actor: by });
  return `case ${r.case.id.slice(0, 8)} ${r.created ? 'opened' : 'already existed'}`;
}

const say = (sql: Tx, department: string, body: string) => sql`INSERT INTO chat_messages (department, author, body) VALUES (${department}, 'system', ${body})`;

/**
 * Runs a confirmed command. Called from the dashboard with the founder's identity. Confirmation binds to the stored digest
 * (and to `expectedDigest` when the form supplied one), expires after COMMAND_TTL_MINUTES, and is re-checked against current
 * state. Claim (row lock), target lock, revalidation and the conditional mutation share ONE transaction, and 'executed' is
 * written only when that mutation RETURNED a row. Returns: executed | expired (also stale) | failed | 'no pending command' |
 * 'command changed since preview'.
 */
export async function runCommand(sql: Sql, messageId: string, by: string, expectedDigest?: string): Promise<string> {
  let failure: { c: Stored; department: string; reason: string } | null = null;
  return sql.begin(async (tx) => {
    // The row lock is the claim: a concurrent confirmation waits here, then sees a non-proposed state.
    const [m] = await tx<{ id: string; department: string; at: Date; command: Stored | null }[]>`SELECT id, department, at, command FROM chat_messages WHERE id = ${messageId} FOR UPDATE`;
    if (!m?.command || m.command.state !== 'proposed') return 'no pending command';
    const c = m.command;
    const finish = async (state: 'expired' | 'failed', reason: string, result: string) => {
      await tx`UPDATE chat_messages SET command = command || ${tx.json({ state, reason } as never)} WHERE id = ${m.id}`;
      await audit(tx, { actor: by, action: `chat.command.${c.op}`, result, resource: c.target, detail: { reason, message: m.id } });
      await say(tx, m.department, `Not run: ${reason}. Nothing was changed. Ask again for a fresh proposal.`);
      return state === 'expired' ? 'expired' : 'failed';
    };
    if (digest(previewOf(c)) !== c.digest) return 'command changed since preview';
    if (expectedDigest && expectedDigest !== c.digest) return 'command changed since preview';
    if (commandExpired(m.at)) return finish('expired', `this proposal was made more than ${COMMAND_TTL_MINUTES} minutes ago`, 'expired');
    const stale = await staleReason(tx, previewOf(c));
    if (stale) return finish('expired', `the proposal is stale: ${stale}`, 'refused');
    let evidence: string | null;
    try { evidence = await execute(tx, previewOf(c), m.id, by); }
    catch (e) { failure = { c, department: m.department, reason: (e as Error).message.slice(0, 300) }; throw e; }
    if (!evidence) return finish('failed', 'the target was already changed by someone else', 'failed');
    await tx`UPDATE chat_messages SET command = command || ${tx.json({ state: 'executed', evidence } as never)} WHERE id = ${m.id}`;
    await audit(tx, { actor: by, action: `chat.command.${c.op}`, result: 'ok', resource: c.target, detail: { evidence, message: m.id } });
    await say(tx, m.department, `Done: ${c.effect} Evidence: ${evidence}.`);
    return 'executed';
  }).catch(async (e) => {
    if (!failure) throw e;
    // The mutation threw and rolled back; record the failure outside the rolled-back transaction.
    const { c, department, reason } = failure as { c: Stored; department: string; reason: string };
    await sql`UPDATE chat_messages SET command = command || ${sql.json({ state: 'failed', reason } as never)} WHERE id = ${messageId} AND command->>'state' = 'proposed'`;
    await audit(sql, { actor: by, action: `chat.command.${c.op}`, result: 'failed', resource: c.target, detail: { reason, message: messageId } });
    await say(sql, department, `Failed: ${c.effect} It did not complete: ${reason}.`);
    return 'failed';
  });
}

export function registerAdvisor() {
  registerHandler('advisor.answer', answer);
}
