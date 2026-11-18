import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { Sql } from '../src/db.ts';
import { freshDb } from './helpers.ts';
import { buildServer } from '../src/server.ts';
import { createUser, totp } from '../src/auth.ts';
import { useTool, NeedsDecision, decide, approvalMatchesRequest, retirePolicy, authorize } from '../src/policy.ts';
import { enqueue, claim, type Lease } from '../src/queue.ts';
import { registerWorker } from '../src/supervisor.ts';
import { lifecycleView, retireButton, type DecisionLike, type ExecData } from '../src/approvals.ts';

let sql: Sql; let app: ReturnType<typeof buildServer>; let cookie = ''; let csrf = '';
before(async () => {
  sql = await freshDb(); app = buildServer(sql);
  const { secret } = await createUser(sql, 'founder', 'founder', 'pw-founder');
  const r = await app.inject({ method: 'POST', url: '/login', payload: `id=founder&password=pw-founder&code=${totp(secret)}`, headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  cookie = String(r.headers['set-cookie']).split(';')[0]!;
  csrf = (await app.inject({ method: 'GET', url: '/overview', headers: { cookie } })).body.match(/name="csrf" value="([^"]+)"/)![1]!;
});
after(async () => { await app.close(); await sql.end(); });
const post = (url: string, o: Record<string, string> = { csrf }) => app.inject({ method: 'POST', url, headers: { cookie, 'content-type': 'application/x-www-form-urlencoded' }, payload: new URLSearchParams(o).toString() });

let n = 0;
async function lease(role: string, dept: string): Promise<Lease> {
  const id = ++n; const kind = `test.gap${id}`;
  await registerWorker(sql, `w-gap${id}`, 'department');
  await enqueue(sql, { idemKey: `gap-wo-${id}`, department: dept, kind, role, priority: 0 });
  const l = await claim(sql, `w-gap${id}`, { kinds: [kind] });
  assert.ok(l); return l;
}
/** Run until the gateway files a decision, approve it, and return its id. */
async function approveNext(l: Lease, tool: string, req: Parameters<typeof useTool>[3]): Promise<string> {
  let id = '';
  await assert.rejects(() => useTool(sql, l, tool, req, async () => 0), (e: unknown) => { id = (e as NeedsDecision).decisionId; return e instanceof NeedsDecision; });
  await decide(sql, id, 'founder', true, 'ok');
  return id;
}
const row = async (id: string) => (await sql<{ kind: string; status: string; uses_remaining: number; consumed_at: Date | null }[]>`SELECT kind, status, uses_remaining, consumed_at FROM decisions WHERE id = ${id}`)[0]!;

const rel = { env: 'production', resource: { repo: 'studio' }, action: { commit: 'abc123' }, impact: 'Release abc123' };

test('production_release approval authorises exactly that release once; a replay files a new decision', async () => {
  const l = await lease('eng.release', 'engineering');
  const first = await approveNext(l, 'deploy.production', rel);
  assert.equal((await row(first)).kind, 'production_release');
  assert.equal((await row(first)).uses_remaining, 1);
  let ran = 0;
  assert.equal(await useTool(sql, l, 'deploy.production', rel, async () => ++ran), 1);
  const after1 = await row(first);
  assert.equal(after1.uses_remaining, 0); assert.ok(after1.consumed_at);
  let second = '';
  await assert.rejects(() => useTool(sql, l, 'deploy.production', rel, async () => ++ran), (e: unknown) => { second = (e as NeedsDecision).decisionId; return e instanceof NeedsDecision; });
  assert.notEqual(second, first); assert.equal(ran, 1, 'the replay did not run');
  assert.equal((await row(second)).status, 'pending');
  // idempotent filing: the same replay returns the same pending decision
  await assert.rejects(() => useTool(sql, l, 'deploy.production', rel, async () => 0), (e: unknown) => (e as NeedsDecision).decisionId === second);
});

test('a production_release approval does not cover another commit or another work order', async () => {
  const l = await lease('eng.release', 'engineering');
  await approveNext(l, 'deploy.production', { ...rel, action: { commit: 'def456' } });
  let ran = 0;
  await assert.rejects(() => useTool(sql, l, 'deploy.production', { ...rel, action: { commit: 'other' } }, async () => ++ran), NeedsDecision);
  const l2 = await lease('eng.release', 'engineering');
  await assert.rejects(() => useTool(sql, l2, 'deploy.production', { ...rel, action: { commit: 'def456' } }, async () => ++ran), NeedsDecision);
  assert.equal(ran, 0);
  assert.equal(approvalMatchesRequest({ kind: 'production_release', action_digest: 'a', work_order_id: 'w', proposed_action: { tool: 'deploy.production' } }, 'w', 'deploy.production', 'a'), true);
});

test('an idempotent retry with the same key returns the stored result without a second approval', async () => {
  const l = await lease('eng.release', 'engineering');
  const id = await approveNext(l, 'deploy.production', { ...rel, action: { commit: 'idem1' } });
  const req = { ...rel, action: { commit: 'idem1' }, idemKey: 'idem-key-1' };
  let ran = 0;
  assert.deepEqual(await useTool(sql, l, 'deploy.production', req, async () => ({ run: ++ran })), { run: 1 });
  assert.deepEqual(await useTool(sql, l, 'deploy.production', req, async () => ({ run: ++ran })), { run: 1 }, 'stored result');
  assert.equal(ran, 1);
  assert.equal((await sql`SELECT 1 FROM decisions WHERE work_order_id = ${l.wo.id} AND status = 'pending'`).length, 0, 'no new decision');
  assert.equal((await row(id)).uses_remaining, 0);
  // a different key (or none) is a new call and needs a new approval
  await assert.rejects(() => useTool(sql, l, 'deploy.production', { ...req, idemKey: 'idem-key-2' }, async () => ++ran), NeedsDecision);
  assert.equal(ran, 1);
});

test('a retry whose first attempt never finished its effect re-runs without consuming another use', async () => {
  const l = await lease('eng.release', 'engineering');
  const id = await approveNext(l, 'deploy.production', { ...rel, action: { commit: 'crash1' } });
  const req = { ...rel, action: { commit: 'crash1' }, idemKey: 'crash-key' };
  await assert.rejects(() => useTool(sql, l, 'deploy.production', req, async () => { throw new Error('boom'); }), /boom/);
  assert.equal((await row(id)).uses_remaining, 0);
  assert.equal(await useTool(sql, l, 'deploy.production', req, async () => 'done'), 'done');
});

test('two concurrent identical calls on one approval: exactly one runs', async () => {
  const l = await lease('eng.release', 'engineering');
  const r = { ...rel, action: { commit: 'race1' } };
  await approveNext(l, 'deploy.production', r);
  let ran = 0;
  const out = await Promise.allSettled([useTool(sql, l, 'deploy.production', r, async () => ++ran), useTool(sql, l, 'deploy.production', r, async () => ++ran)]);
  assert.equal(out.filter((o) => o.status === 'fulfilled').length, 1);
  assert.equal(ran, 1);
});

test('the lifecycle view shows remaining uses and consumption', () => {
  const now = new Date('2026-11-18T00:00:00Z');
  const d: DecisionLike = { id: 'd1', kind: 'production_release', status: 'approved', requested_by: 'eng.release', created_at: now, expires_at: new Date(now.getTime() + 3_600_000), decided_by: 'founder', decided_at: now, note: '', work_order_id: null };
  const x = (uses: ExecData['uses']): ExecData => ({ wo: null, audit: [], artifacts: [], policy: null, uses });
  assert.match(lifecycleView(null, d, x({ granted: 1, remaining: 1, consumedAt: null }), now).toString(), /1 of 1 use remaining/);
  assert.match(lifecycleView(null, d, x({ granted: 1, remaining: 0, consumedAt: now }), now).toString(), /Consumed/);
});

// ---- standing policy retire
const mkPolicy = async (name: string, st: string) => (await sql<{ id: string }[]>`INSERT INTO policies (name, version, owner, status, autonomy, departments, tools, environments, effective_from)
  VALUES (${name}, 1, 'founder', ${st}, 'execute', ${['engineering']}, ${['pr.open']}, ${['staging']}, ${st === 'active' ? new Date() : null}) RETURNING id`)[0]!.id;
const status = async (id: string) => (await sql<{ status: string }[]>`SELECT status FROM policies WHERE id = ${id}`)[0]!.status;

test('retire route: founder + CSRF, audited, idempotent, refuses non-active', async () => {
  const id = await mkPolicy('gap-retire', 'active');
  assert.equal((await post(`/policies/${id}/retire`, {})).statusCode, 403, 'CSRF required');
  assert.equal(await status(id), 'active');
  const sim = await app.inject({ method: 'GET', url: `/policies/${id}/simulate`, headers: { cookie } });
  assert.match(sim.body, /Retire policy/);
  assert.equal((await post(`/policies/${id}/retire`)).statusCode, 303);
  assert.equal(await status(id), 'retired');
  assert.equal((await post(`/policies/${id}/retire`)).statusCode, 303, 'second retire is a no-op');
  assert.equal((await sql`SELECT 1 FROM audit WHERE action = 'policy.retired' AND policy = ${id}`).length, 1, 'audited once');
  assert.doesNotMatch((await app.inject({ method: 'GET', url: `/policies/${id}/simulate`, headers: { cookie } })).body, /Retire policy/);
  const proposed = await mkPolicy('gap-proposed', 'proposed');
  assert.ok((await post(`/policies/${proposed}/retire`)).statusCode >= 400);
  assert.equal(await status(proposed), 'proposed');
  await assert.rejects(() => retirePolicy(sql, proposed, 'founder'), /not active/);
});

test('a retired policy no longer authorises new tool calls', async () => {
  const id = await mkPolicy('gap-retire-effect', 'active');
  const q = { role: 'eng.release', department: 'engineering', tool: 'pr.open', env: 'staging' };
  await retirePolicy(sql, id, 'founder');
  const r = await authorize(sql, q);
  assert.ok(!r.ok || r.policy.id !== id);
});

test('retireButton renders only for the founder on an active policy; lifecycle shows retired', () => {
  const p = { id: 'p1', name: 'x', version: 2, status: 'active', departments: ['engineering'], tools: ['pr.open'], environments: ['staging'] };
  const f = { role: 'founder', csrf: 'c' } as never;
  const out = String(retireButton(f, p));
  assert.match(out, /Retire policy/); assert.match(out, /engineering/); assert.match(out, /immediately/);
  assert.equal(retireButton(f, { ...p, status: 'retired' }), '');
  assert.equal(retireButton({ role: 'operator', csrf: 'c' } as never, p), '');
  const now = new Date();
  const d: DecisionLike = { id: 'd', kind: 'policy_activation', status: 'approved', requested_by: 'eng.cto', created_at: now, expires_at: now, decided_by: 'founder', decided_at: now, note: '', work_order_id: null, proposed_action: { policyId: 'p1' } };
  const v = lifecycleView({ role: 'founder', csrf: 'c' } as never, d, { wo: null, audit: [], artifacts: [], policy: { id: 'p1', name: 'x', status: 'retired' } }, now).toString();
  assert.match(v, /is retired/); assert.doesNotMatch(v, /Retire policy/);
});
