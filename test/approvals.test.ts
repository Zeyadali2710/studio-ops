import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { Sql } from '../src/db.ts';
import { digest } from '../src/db.ts';
import { freshDb } from './helpers.ts';
import { requestDecision, decide, approvalMatchesRequest } from '../src/policy.ts';
import { parseCommand, runCommand, commandExpired, COMMAND_TTL_MINUTES } from '../src/advisor.ts';
import { lifecycleOf, lifecycleView, loadExecutions, scopeLabel, isStanding, type DecisionLike, type ExecData } from '../src/approvals.ts';

// ---- pure: lifecycle derivation
const now = new Date('2026-11-18T00:00:00Z');
const dec = (o: Partial<DecisionLike> = {}): DecisionLike => ({ id: 'd1', kind: 'policy_exception', status: 'approved', requested_by: 'eng.cto', created_at: new Date(now.getTime() - 3_600_000), expires_at: new Date(now.getTime() + 3_600_000), decided_by: 'founder', decided_at: now, note: 'ok', work_order_id: 'w1', ...o });
const wo = (status: string, o: Record<string, unknown> = {}) => ({ id: 'w1', kind: 'eng.implement', status, attempts: 1, max_attempts: 3, last_error: null, wait_reason: null, finished_at: null, result: null, ...o });
const x = (w: ReturnType<typeof wo> | null, audit: ExecData['audit'] = []): ExecData => ({ wo: w, audit, artifacts: [], policy: null });
const completedRow = { at: now, actor: 'eng.cto', action: 'eng.implement.completed', result: 'ok' };

test('approval alone never shows completion; the work order must record it', () => {
  assert.equal(lifecycleOf(dec(), x(wo('queued')), now).completed, false);
  assert.equal(lifecycleOf(dec(), x(wo('queued')), now).stage, 'queued');
  assert.equal(lifecycleOf(dec(), x(wo('leased')), now).stage, 'running');
  // succeeded without its completion audit row is "unverified", never complete
  const bare = lifecycleOf(dec(), x(wo('succeeded')), now);
  assert.equal(bare.stage, 'unverified'); assert.equal(bare.completed, false);
  const ok = lifecycleOf(dec(), x(wo('succeeded'), [completedRow]), now);
  assert.equal(ok.stage, 'succeeded'); assert.equal(ok.completed, true);
  assert.equal(lifecycleOf(dec(), x(wo('failed', { last_error: 'boom' })), now).retryable, true);
  assert.equal(lifecycleOf(dec(), x(wo('cancelled')), now).retryable, false);
  assert.equal(lifecycleOf(dec({ status: 'rejected' }), x(null), now).stage, 'none');
  // no work order: only effects decide() performs in its transaction can complete (policy_activation with an applied policy)
  const decided = [{ at: now, actor: 'founder', action: 'decision.decided', result: 'approved' }];
  assert.equal(lifecycleOf(dec({ work_order_id: null }), x(null), now).stage, 'unverified');
  assert.equal(lifecycleOf(dec({ work_order_id: null }), x(null, decided), now).stage, 'authorised_unverified', 'a decision.decided row alone proves nothing about the effect');
  assert.equal(lifecycleOf(dec({ work_order_id: null }), x(null, decided), now).completed, false);
  assert.equal(lifecycleOf(dec({ kind: 'policy_activation', work_order_id: null }), { ...x(null, decided), policy: { id: 'p', name: 'n', status: 'active' } }, now).stage, 'in_transaction');
  assert.equal(lifecycleOf(dec({ kind: 'policy_activation', work_order_id: null }), { ...x(null, decided), policy: { id: 'p', name: 'n', status: 'proposed' } }, now).completed, false);
});

test('an authorised but unexecuted decision shows when its authorisation lapses', () => {
  const live = lifecycleOf(dec(), x(wo('queued')), now);
  assert.equal(live.lapse?.state, 'lapses'); assert.equal(live.expiryGates, true);
  const lapsed = lifecycleOf(dec({ expires_at: new Date(now.getTime() - 1000) }), x(wo('queued')), now);
  assert.equal(lapsed.lapse?.state, 'lapsed');
  assert.equal(lifecycleOf(dec(), x(wo('succeeded'), [completedRow]), now).lapse, null, 'finished work has nothing left to lapse');
  const html = lifecycleView(null, dec(), x(wo('queued')), now).toString();
  assert.match(html, /Authorisation lapses at/);
  const lapsedHtml = lifecycleView(null, dec({ expires_at: new Date(now.getTime() - 1000) }), x(wo('queued')), now).toString();
  assert.match(lapsedHtml, /Authorisation lapsed at/);
  // kinds the worker never re-checks against expires_at do not get a false lapse warning
  assert.doesNotMatch(lifecycleView(null, dec({ kind: 'spend' }), x(wo('queued')), now).toString(), /Authorisation lapses at/);
});

test('failed execution shows cause and a retry action to the founder only', () => {
  const f = x(wo('failed', { last_error: 'git push rejected' }));
  const founder = lifecycleView({ userId: 'f', role: 'founder', csrf: 'tok' } as never, dec(), f, now).toString();
  assert.match(founder, /git push rejected/); assert.match(founder, /action="\/work-orders\/w1\/retry"/);
  const viewer = lifecycleView({ userId: 'v', role: 'viewer', csrf: 'tok' } as never, dec(), f, now).toString();
  assert.match(viewer, /git push rejected/); assert.doesNotMatch(viewer, /\/retry/);
  assert.match(lifecycleView(null, dec(), x(wo('succeeded')), now).toString(), /not shown as complete/);
});

test('standing and one-time are labelled differently', () => {
  assert.ok(isStanding('policy_activation')); assert.ok(!isStanding('refund'));
  assert.match(scopeLabel('policy_activation'), /Standing: applies to future work/);
  assert.match(scopeLabel('refund'), /One-time/);
  assert.match(lifecycleView(null, dec({ kind: 'policy_activation', work_order_id: null }), x(null), now).toString(), /Standing — applies to future work/);
});

test('an approval is bound to its digest, tool and work order', () => {
  const d = { kind: 'policy_exception', action_digest: 'abc', work_order_id: 'w1', proposed_action: { tool: 'repo.write' } };
  assert.equal(approvalMatchesRequest(d, 'w1', 'repo.write', 'abc'), true);
  assert.equal(approvalMatchesRequest(d, 'w2', 'repo.write', 'abc'), false, 'another work order cannot reuse it');
  assert.equal(approvalMatchesRequest(d, 'w1', 'repo.write', 'xyz'), false, 'a different action needs a new decision');
  assert.equal(approvalMatchesRequest(d, 'w1', 'deploy.production', 'abc'), false);
  assert.equal(approvalMatchesRequest({ ...d, kind: 'policy_activation' }, 'w1', 'repo.write', 'abc'), false, 'a standing-policy decision is not a one-time grant');
});

test('command proposals expire after the constant time limit', () => {
  assert.equal(COMMAND_TTL_MINUTES, 30);
  assert.equal(commandExpired(new Date(now.getTime() - 29 * 60_000), now), false);
  assert.equal(commandExpired(new Date(now.getTime() - 31 * 60_000), now), true);
});

// ---- database
let sql: Sql;
before(async () => { sql = await freshDb(); });
after(async () => { await sql.end(); });

const propose = async (text: string, ageMinutes = 0) => {
  const cmd = parseCommand(text)!;
  const [m] = await sql<{ id: string }[]>`INSERT INTO chat_messages (department, author, body, command, at) VALUES ('executive', 'exec.ceo_advisor', 'Proposed', ${sql.json({ ...cmd, digest: digest(cmd), state: 'proposed' } as never)}, now() - make_interval(mins => ${ageMinutes})) RETURNING id`;
  return m!.id;
};
const state = async (id: string) => (await sql<{ command: any }[]>`SELECT command FROM chat_messages WHERE id = ${id}`)[0]!.command;
const paused = async () => (await sql<{ paused: boolean }[]>`SELECT paused FROM departments WHERE id = 'growth'`)[0]!.paused;

test('advisor: a proposal older than the limit is refused and marked expired', async () => {
  const id = await propose('pause growth', COMMAND_TTL_MINUTES + 1);
  assert.equal(await runCommand(sql, id, 'founder'), 'expired');
  assert.equal(await paused(), false, 'nothing ran');
  assert.equal((await state(id)).state, 'expired');
  const [sys] = await sql<{ body: string }[]>`SELECT body FROM chat_messages WHERE author = 'system' ORDER BY id DESC LIMIT 1`;
  assert.match(sys!.body, /Not run: this proposal was made more than 30 minutes ago/);
});

test('advisor: confirmation is bound to the exact digest', async () => {
  const id = await propose('pause growth');
  assert.equal(await runCommand(sql, id, 'founder', 'not-the-digest'), 'command changed since preview');
  assert.equal(await paused(), false);
  assert.equal((await state(id)).state, 'proposed', 'a wrong digest leaves the proposal untouched');
  await sql`UPDATE chat_messages SET command = jsonb_set(command, '{target}', '"sales"') WHERE id = ${id}`;
  assert.equal(await runCommand(sql, id, 'founder'), 'command changed since preview', 'an edited proposal never runs');
});

test('advisor: success is reported only with evidence read back from the records', async () => {
  const id = await propose('pause growth');
  assert.equal(await runCommand(sql, id, 'founder'), 'executed');
  assert.equal(await paused(), true);
  const c = await state(id);
  assert.equal(c.state, 'executed'); assert.match(c.evidence, /growth is now paused/);
  const [sys] = await sql<{ body: string }[]>`SELECT body FROM chat_messages WHERE author = 'system' ORDER BY id DESC LIMIT 1`;
  assert.match(sys!.body, /^Done: .*Evidence: growth is now paused/);
  assert.equal((await sql`SELECT 1 FROM audit WHERE action = 'chat.command.pause' AND result = 'ok'`).length, 1);
});

test('advisor: a stale proposal is refused against current state', async () => {
  const id = await propose('pause growth'); // growth is already paused by the previous test
  assert.equal(await runCommand(sql, id, 'founder'), 'expired');
  const c = await state(id);
  assert.equal(c.state, 'expired'); assert.match(c.reason, /already paused/);
  const r = await propose('retry deadbeef');
  assert.equal(await runCommand(sql, r, 'founder'), 'expired', 'no matching work order is refused, not reported done');
  assert.match((await state(r)).reason, /no work order matches/);
});

test('decision lifecycle from the database: approval resets the window and is complete only with evidence of its effect', async () => {
  const id = await requestDecision(sql, { kind: 'spend', title: 'Raise cap', action: { cap: 1 }, impact: 'More spend', evidence: [], requestedBy: 'finance.lead' });
  await decide(sql, id, 'founder', true, 'ok');
  const [row] = await sql<DecisionLike[]>`SELECT * FROM decisions WHERE id = ${id}`;
  const hours = (new Date(row!.expires_at).getTime() - Date.now()) / 3_600_000;
  assert.ok(hours > 23 && hours <= 24, 'approval sets a 24 hour window');
  const ex = (await loadExecutions(sql, [row!])).get(id)!;
  const L = lifecycleOf(row!, ex);
  assert.equal(L.stage, 'authorised_unverified'); assert.equal(L.completed, false, 'spend is not applied by decide(), so approval alone is not completion');
  assert.equal(L.standing, false);
});
