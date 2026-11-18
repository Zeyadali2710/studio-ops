import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { Sql } from '../src/db.ts';
import { digest } from '../src/db.ts';
import { freshDb } from './helpers.ts';
import { buildServer } from '../src/server.ts';
import { createUser, totp } from '../src/auth.ts';
import { ROLES } from '../src/org.ts';
import { authorize, useTool, ToolDenied, NeedsDecision, requestDecision, decide } from '../src/policy.ts';
import { enqueue, claim } from '../src/queue.ts';
import { registerWorker } from '../src/supervisor.ts';
import { parseCommand, runCommand } from '../src/advisor.ts';
import { toolsDigest, setToolRestriction, revertChange } from '../src/centre/workforce-routes.ts';
import { lifecycleOf, lifecycleView, loadExecutions, type DecisionLike, type ExecData } from '../src/approvals.ts';

let sql: Sql; let app: ReturnType<typeof buildServer>; let cookie = ''; let csrf = '';

before(async () => {
  sql = await freshDb(); app = buildServer(sql);
  const { secret } = await createUser(sql, 'founder', 'founder', 'pw-founder');
  const r = await app.inject({ method: 'POST', url: '/login', payload: `id=founder&password=pw-founder&code=${totp(secret)}`, headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  cookie = String(r.headers['set-cookie']).split(';')[0]!;
  csrf = (await app.inject({ method: 'GET', url: '/overview', headers: { cookie } })).body.match(/name="csrf" value="([^"]+)"/)![1]!;
});
after(async () => { await app.close(); await sql.end(); });

const post = (url: string, o: Record<string, string>) => app.inject({ method: 'POST', url, headers: { cookie, 'content-type': 'application/x-www-form-urlencoded' }, payload: new URLSearchParams({ csrf, ...o }).toString() });

// ---- 1. role/tool restriction is unconditional
test('a role restriction beats an approved exception approval, and revert restores access', async () => {
  // A role/tool the gateway refuses (non-hard) in production, so only an exception approval could let it run.
  let pick: { id: string; dept: string; tool: string } | null = null;
  for (const r of ROLES) for (const t of r.tools.filter((x) => !x.endsWith('.*'))) {
    if (pick) break;
    const a = await authorize(sql, { role: r.id, department: r.dept, tool: t, env: 'production' });
    if (!a.ok && !('hard' in a && a.hard) && 'proposed' in a && a.proposed) pick = { id: r.id, dept: r.dept, tool: t };
  }
  assert.ok(pick, 'a role/tool pair needing an exception exists');
  const { id: role, dept, tool } = pick;
  await registerWorker(sql, 'w-fix1', 'department');
  await enqueue(sql, { idemKey: 'fix1-wo', department: dept, kind: 'test.fix1', role, priority: 0 });
  const lease = await claim(sql, 'w-fix1', { kinds: ['test.fix1'] });
  assert.ok(lease);
  const req = { env: 'production', action: { n: 1 } };
  const dg = digest({ tool, action: req.action, resource: null, env: 'production' });
  const did = await requestDecision(sql, { kind: 'policy_exception', title: 'exc', action: { tool, ...req.action, resource: null, env: 'production' }, digest: dg, impact: 'x', evidence: [], workOrderId: lease.wo.id, requestedBy: role });
  await decide(sql, did, 'founder', true, 'ok');
  let ran = 0;
  const run = () => useTool(sql, lease, tool, req, async () => ++ran);
  assert.equal(await run(), 1, 'the approved exception runs the tool');

  const r = await setToolRestriction(sql, 'founder', { role, removed: [tool], base: toolsDigest([]), idem: 'fix1-restrict-0001' });
  assert.equal(r.changed, true);
  await assert.rejects(run, (e: unknown) => e instanceof ToolDenied && /founder restriction|does not hold/.test((e as ToolDenied).reason));
  assert.equal(ran, 1, 'the effect did not run while restricted');
  const denied = await sql<{ detail: { layer?: string } }[]>`SELECT detail FROM audit WHERE action = ${`tool.${tool}`} AND result = 'denied' AND work_order_id = ${lease.wo.id}`;
  assert.ok(denied.some((d) => d.detail.layer === 'role_tools'), 'the denial is audited');

  const [c] = await sql<{ id: string }[]>`SELECT id FROM workforce_changes WHERE kind = 'tools' ORDER BY id DESC LIMIT 1`;
  await revertChange(sql, 'founder', c!.id);
  // The first approval was consumed by the first run, so after the revert the same call asks again instead of reusing it.
  await assert.rejects(run, (e: unknown) => e instanceof NeedsDecision);
  const [again] = await sql<{ id: string }[]>`SELECT id FROM decisions WHERE status = 'pending' AND action_digest = ${dg} AND work_order_id = ${lease.wo.id}`;
  await decide(sql, again!.id, 'founder', true, 'ok again');
  assert.equal(await run(), 2, 'allowed again after the restriction is reverted and a fresh approval');
});

// ---- 2. completion needs evidence of the actual effect
const now = new Date('2026-11-18T00:00:00Z');
const dec = (o: Partial<DecisionLike> = {}): DecisionLike => ({ id: 'd1', kind: 'refund', status: 'approved', requested_by: 'fin.lead', created_at: now, expires_at: new Date(now.getTime() + 3_600_000), decided_by: 'founder', decided_at: now, note: '', work_order_id: null, ...o });
const decided = [{ at: now, actor: 'founder', action: 'decision.decided', result: 'approved' }];
const exec = (o: Partial<ExecData> = {}): ExecData => ({ wo: null, audit: decided, artifacts: [], policy: null, ...o });

test('kinds whose effect decide() does not perform are never complete on approval alone', () => {
  for (const kind of ['refund', 'runbook_execution', 'spend', 'merge', 'production_release', 'policy_exception']) {
    const L = lifecycleOf(dec({ kind }), exec(), now);
    assert.equal(L.stage, 'authorised_unverified', kind); assert.equal(L.completed, false, kind);
    const view = lifecycleView(null, dec({ kind }), exec(), now).toString();
    assert.match(view, /Authorised, execution unverified/);
    assert.doesNotMatch(view, /Finished /);
  }
  assert.equal(lifecycleOf(dec({ kind: 'legal' }), exec(), now).completed, false, 'a legal decision with no obligation changes nothing');
});

test('effects decide() performs complete only with their own evidence', () => {
  assert.equal(lifecycleOf(dec({ kind: 'policy_activation' }), exec({ policy: { id: 'p', name: 'n', status: 'proposed' } }), now).completed, false);
  assert.equal(lifecycleOf(dec({ kind: 'policy_activation' }), exec(), now).completed, false);
  assert.equal(lifecycleOf(dec({ kind: 'policy_activation' }), exec({ policy: { id: 'p', name: 'n', status: 'active' } }), now).stage, 'in_transaction');
  assert.equal(lifecycleOf(dec({ kind: 'legal', proposed_action: { obligation: 'o1' } }), exec(), now).completed, true);
  assert.equal(lifecycleOf(dec({ kind: 'legal', proposed_action: { obligation: 'o1' } }), exec({ audit: [] }), now).completed, false);
});

test('database and pages show "Authorised, execution unverified" for an approved runbook execution', async () => {
  const id = await requestDecision(sql, { kind: 'runbook_execution', title: 'Run the restore runbook', action: { runbook: 'restore' }, impact: 'x', evidence: [], requestedBy: 'eng.cto' });
  await decide(sql, id, 'founder', true, 'go');
  const [row] = await sql<DecisionLike[]>`SELECT * FROM decisions WHERE id = ${id}`;
  const L = lifecycleOf(row!, (await loadExecutions(sql, [row!])).get(id)!);
  assert.equal(L.stage, 'authorised_unverified'); assert.equal(L.completed, false);
  const page = await app.inject({ method: 'GET', url: '/decisions', headers: { cookie } });
  assert.match(page.body, /Authorised, execution unverified/);
  assert.doesNotMatch(page.body, /Completed, with evidence/);
  const att = await app.inject({ method: 'GET', url: `/attention?tab=decisions&sel=${id}`, headers: { cookie } });
  assert.match(att.body, /Authorised, execution unverified/);
});

// ---- 3. runCommand claims, revalidates and mutates in one transaction
const propose = async (text: string) => {
  const cmd = parseCommand(text)!;
  const [m] = await sql<{ id: string }[]>`INSERT INTO chat_messages (department, author, body, command) VALUES ('executive', 'exec.ceo_advisor', 'Proposed', ${sql.json({ ...cmd, digest: digest(cmd), state: 'proposed' } as never)}) RETURNING id`;
  return m!.id;
};
const cmdState = async (id: string) => (await sql<{ command: any }[]>`SELECT command FROM chat_messages WHERE id = ${id}`)[0]!.command;
const pause = async (v: boolean) => { await sql`UPDATE departments SET paused = ${v} WHERE id = 'growth'`; };

test('two simultaneous confirmations: exactly one executes', async () => {
  await pause(false);
  const id = await propose('pause growth');
  const out = await Promise.all([runCommand(sql, id, 'founder'), runCommand(sql, id, 'founder')]);
  assert.deepEqual(out.slice().sort(), ['executed', 'no pending command']);
  assert.equal((await sql`SELECT 1 FROM audit WHERE action = 'chat.command.pause' AND result = 'ok' AND detail->>'message' = ${String(id)}`).length, 1);
});

test('a target changed by another request between validation and mutation is never reported executed', async () => {
  await pause(false);
  const id = await propose('pause growth');
  const other = sql.begin(async (tx) => {
    await tx`UPDATE departments SET paused = true, pause_reason = 'someone else' WHERE id = 'growth'`;
    await new Promise((r) => setTimeout(r, 400)); // runCommand blocks on the department row until this commits
  });
  await new Promise((r) => setTimeout(r, 100));
  const result = runCommand(sql, id, 'founder');
  await other;
  assert.notEqual(await result, 'executed');
  const c = await cmdState(id);
  assert.notEqual(c.state, 'executed'); assert.ok(c.reason, 'a plain reason is recorded');
  assert.equal((await sql`SELECT 1 FROM audit WHERE action = 'chat.command.pause' AND result = 'ok' AND detail->>'message' = ${String(id)}`).length, 0);
});

test('a retry whose work order was taken by someone else is not reported executed', async () => {
  const wo = await enqueue(sql, { idemKey: 'fix3-wo', department: 'finance', kind: 'test.fix3', role: 'fin.recon', priority: 0 });
  await sql`UPDATE work_orders SET status = 'failed' WHERE id = ${wo.id}`;
  const id = await propose(`retry ${wo.id.slice(0, 8)}`);
  const other = sql.begin(async (tx) => {
    await tx`UPDATE work_orders SET status = 'queued' WHERE id = ${wo.id}`;
    await new Promise((r) => setTimeout(r, 400));
  });
  await new Promise((r) => setTimeout(r, 100));
  const result = runCommand(sql, id, 'founder');
  await other;
  assert.notEqual(await result, 'executed');
  assert.notEqual((await cmdState(id)).state, 'executed');
});

// ---- 4. the confirm route flashes from the real outcome
const flashOf = (r: { headers: Record<string, unknown> }) => /ops_flash=([\w]*)/.exec(String(r.headers['set-cookie'] ?? ''))?.[1];

test('chat confirm flashes success only for executed; every other outcome has its own fixed key', async () => {
  await pause(false);
  const ok = await propose('pause growth');
  const digestOf = (await cmdState(ok)).digest as string;
  assert.equal(flashOf(await post(`/chat/${ok}/confirm`, { digest: 'not-it' })), 'command_changed');
  assert.equal(flashOf(await post(`/chat/${ok}/confirm`, { digest: digestOf })), 'command');
  assert.equal(flashOf(await post(`/chat/${ok}/confirm`, { digest: digestOf })), 'command_duplicate');

  const old = await propose('resume growth');
  await sql`UPDATE chat_messages SET at = now() - interval '2 hours' WHERE id = ${old}`;
  assert.equal(flashOf(await post(`/chat/${old}/confirm`, {})), 'command_expired');

  const stale = await propose('pause growth'); // growth is already paused by the first command
  assert.equal(flashOf(await post(`/chat/${stale}/confirm`, {})), 'command_expired');
  assert.doesNotMatch(String((await post(`/chat/${stale}/confirm`, {})).headers.location ?? ''), /flash|command/i, 'nothing goes in the URL');
});
