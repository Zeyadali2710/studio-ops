/** M7 scenarios X-02 … X-06 and X-08 (data side). Each test gets a fresh company. */
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import type { Sql } from '../../src/db.ts';
import { setSetting } from '../../src/db.ts';
import { freshDb } from '../../test/helpers.ts';
import { enqueue, claim, recoverLeases, saveProgress } from '../../src/queue.ts';
import { execute, registerHandler, registerWorker, departmentHeartbeats } from '../../src/supervisor.ts';
import { performAction } from '../../src/actions.ts';
import { journal } from '../../src/integrations.ts';
import { runDueSchedules } from '../../src/scheduler.ts';
import { registerProvider, fakeProvider, ProviderLimited, clearProviders } from '../../src/agents.ts';
import { DEPARTMENTS, SCHEDULES } from '../../src/org.ts';
import { makeFixtureRepo, useFixture, installFakes, useFakeRouting, registerAll, drain } from './harness.ts';

let sql: Sql;
beforeEach(async () => { sql = await freshDb(); registerAll(); });
afterEach(async () => { await sql.end(); });

test('X-02 engineering discovers a seeded defect without a customer report and completes the improvement', async () => {
  installFakes(); await useFakeRouting(sql);
  await useFixture(sql, makeFixtureRepo());
  await sql.begin((tx) => enqueue(tx, { idemKey: 'schedule:engineering.plan:t1', department: 'engineering', kind: 'eng.plan', role: 'eng.cto', input: { schedule: 'engineering.plan', period: 't1' } }));
  const outcomes = await drain(sql);
  const [p] = await sql<{ id: string; status: string; data: any; source: string }[]>`SELECT id, status, data, source FROM cases WHERE kind = 'eng_proposal'`;
  assert.ok(p, outcomes.join('\n'));
  assert.equal(p.source, 'eng.failed_check');
  assert.match(p.data.evidence, /closing at 17:00/);
  assert.ok(p.data.benefit && p.data.acceptance.length && p.data.priority, 'proposal carries evidence, benefit, scope, acceptance, priority');
  assert.equal(p.status, 'done', outcomes.join('\n'));
  assert.match(p.data.outcome, /^resolved/, 'post-release re-ran the original failing check');
  const [{ customer }] = await sql<{ customer: number }[]>`SELECT count(*)::int customer FROM cases WHERE kind = 'support'`;
  assert.equal(customer, 0, 'no customer report involved');

  // Dedupe: the next scheduled pass does not repeat completed work, and explains it is idle.
  await sql.begin((tx) => enqueue(tx, { idemKey: 'schedule:engineering.plan:t2', department: 'engineering', kind: 'eng.plan', role: 'eng.cto', input: { schedule: 'engineering.plan', period: 't2' } }));
  await drain(sql);
  const [{ n }] = await sql<{ n: number }[]>`SELECT count(*)::int n FROM cases WHERE kind = 'eng_proposal'`;
  assert.equal(n, 1);
  const [hb] = await sql<{ status: string; detail: any }[]>`SELECT status, detail FROM heartbeats WHERE component = 'eng.planner'`;
  assert.equal(hb!.status, 'idle');
  assert.match(hb!.detail.reason, /No eligible work/);
});

test('rejected proposals are never proposed again', async () => {
  installFakes(); await useFakeRouting(sql);
  await useFixture(sql, makeFixtureRepo());
  await setSetting(sql, 'engineering.auto_approve_proactive', false, 'test');
  await sql.begin((tx) => enqueue(tx, { idemKey: 'p1', department: 'engineering', kind: 'eng.plan', role: 'eng.cto', input: { schedule: 'x' } }));
  await drain(sql);
  await sql`UPDATE cases SET status = 'rejected', closed_at = now() WHERE kind = 'eng_proposal'`;
  await sql.begin((tx) => enqueue(tx, { idemKey: 'p2', department: 'engineering', kind: 'eng.plan', role: 'eng.cto', input: { schedule: 'x' } }));
  await drain(sql);
  const rows = await sql<{ status: string }[]>`SELECT status FROM cases WHERE kind = 'eng_proposal'`;
  assert.deepEqual(rows.map((r) => r.status), ['rejected']);
});

test('X-03 finance detects a seeded reconciliation difference and routes it', async () => {
  const [imp] = await sql<{ id: string }[]>`INSERT INTO fin_imports (source, period, checksum, rows, demo) VALUES ('fixture', '2026-11', 'x', 5, true) RETURNING id`;
  const lines = [['ledger', 'pi_1', 'charge', 5500], ['stripe', 'pi_1', 'charge', 5500], ['stripe', 'po_1', 'payout', 12000], ['bank', 'po_1', 'deposit', 12000], ['stripe', 'po_2', 'payout', 4130]] as const;
  for (const [s, r, k, a] of lines) await sql`INSERT INTO fin_lines (import_id, source, ref, kind, amount_cents, occurred_on) VALUES (${imp!.id}, ${s}, ${r}, ${k}, ${a}, '2026-11-08')`;
  await sql.begin((tx) => enqueue(tx, { idemKey: 'recon', department: 'finance', kind: 'finance.reconcile', role: 'fin.recon', input: { period: '2026-11-13' } }));
  await drain(sql);
  const [c] = await sql<{ status: string; owner: string; data: any; demo: boolean }[]>`SELECT status, owner, data, demo FROM cases WHERE kind = 'finance_exception'`;
  assert.equal(c!.data.type, 'missing_settlement'); assert.equal(c!.data.ref, 'po_2'); assert.equal(c!.data.differenceCents, -4130); assert.equal(c!.data.ageDays, 5);
  assert.equal(c!.status, 'escalated', 'no approved materiality threshold → accountant/founder review');
  assert.equal(c!.owner, 'fin.lead');
  assert.equal(c!.demo, true, 'fixture data is labelled');
  const [d] = await sql<{ kind: string; impact: string }[]>`SELECT kind, impact FROM decisions WHERE status = 'pending'`;
  assert.equal(d!.kind, 'finance_exception'); assert.match(d!.impact, /No ledger change/);

  // With an approved threshold above the amount it is monitored, not escalated.
  const [ex] = await sql<{ id: string }[]>`UPDATE cases SET status = 'open' WHERE kind = 'finance_exception' RETURNING id`;
  await setSetting(sql, 'finance.materiality_cents', 10000, 'accountant');
  await sql.begin((tx) => enqueue(tx, { idemKey: 'route2', department: 'finance', kind: 'finance.route_exception', role: 'fin.lead', caseId: ex!.id }));
  await drain(sql);
  const [m] = await sql<{ status: string }[]>`SELECT status FROM cases WHERE id = ${ex!.id}`;
  assert.equal(m!.status, 'monitoring');
});

test('X-04 a worker crashes mid-task; another resumes without duplicating the external action', async () => {
  const mail = journal(sql, 'email');
  let providerCalls = 0;
  const counting = { ...mail, async send(p: Record<string, unknown>, k: string) { providerCalls++; return mail.send(p, k); } };
  const effect = (woId: string) => performAction(sql, { key: `notify:${woId}`, kind: 'reply.send', target: 'customer', payload: { text: 'hello' }, workOrderId: woId, actor: 'cx.lead' }, counting);
  registerHandler('test.notify', async (ctx) => {
    await saveProgress(sql, ctx.lease, { drafted: true });
    const r = await effect(ctx.wo.id);
    return { summary: 'sent', ref: r.ref, duplicate: r.duplicate };
  });
  const wo = await sql.begin((tx) => enqueue(tx, { idemKey: 'crash', department: 'support', kind: 'test.notify', role: 'cx.lead' }));
  await registerWorker(sql, 'worker-a', 'department'); await registerWorker(sql, 'worker-b', 'department');
  // Worker A claims and performs the external effect, then the process dies before recording completion.
  const a = await claim(sql, 'worker-a', { kinds: ['test.notify'], leaseSeconds: 1 });
  await saveProgress(sql, a!, { drafted: true });
  await effect(a!.wo.id);
  // Its lease expires; the supervisor requeues; worker B resumes.
  await sql`UPDATE work_orders SET lease_expires_at = now() - interval '1 second' WHERE id = ${wo.id}`;
  assert.equal(await recoverLeases(sql), 1);
  const b = await claim(sql, 'worker-b', { kinds: ['test.notify'] });
  assert.equal(b!.wo.progress.drafted, true, 'B sees A\'s progress');
  assert.equal(await execute(sql, b!), 'succeeded');
  const [row] = await sql<{ result: any; status: string }[]>`SELECT result, status FROM work_orders WHERE id = ${wo.id}`;
  assert.equal(row!.result.duplicate, true, 'B found the confirmed action instead of sending again');
  assert.equal(providerCalls, 1, 'exactly one external send');
  // A wakes up late: its fenced writes are refused.
  await assert.rejects(saveProgress(sql, a!, { late: true }), /lease lost/);
  const runs = await sql<{ worker_id: string; outcome: string }[]>`SELECT worker_id, outcome FROM runs WHERE work_order_id = ${wo.id} ORDER BY started_at`;
  assert.deepEqual(runs.map((r) => [r.worker_id, r.outcome]), [['worker-a', 'lease_lost'], ['worker-b', 'succeeded']]);
});

test('X-05 provider hits a usage limit; the task resumes through an eligible fallback', async () => {
  clearProviders();
  const reset = new Date(Date.now() + 3600_000);
  const limited = fakeProvider('primary', 'fam-a', () => { throw new ProviderLimited('primary', reset, 'Claude AI usage limit reached'); });
  const fallback = fakeProvider('fallback', 'fam-b', () => ({ text: 'fallback answer', costUsd: 0.02, tokensIn: 10, tokensOut: 5, model: 'b' }));
  registerProvider(limited); registerProvider(fallback);
  await setSetting(sql, 'routing', { fast: [{ provider: 'primary', model: 'a' }, { provider: 'fallback', model: 'b' }] }, 'test');
  registerHandler('test.think', async (ctx) => {
    await saveProgress(sql, ctx.lease, { stepOneDone: true });
    const r = await ctx.model({ label: 'think', tier: 'fast', prompt: 'hi' });
    return { summary: r.text, provider: r.provider };
  });
  const wo = await sql.begin((tx) => enqueue(tx, { idemKey: 'limit', department: 'support', kind: 'test.think', role: 'cx.knowledge' }));
  await drain(sql);
  const [row] = await sql<{ status: string; result: any; progress: any }[]>`SELECT status, result, progress FROM work_orders WHERE id = ${wo.id}`;
  assert.equal(row!.status, 'succeeded'); assert.equal(row!.result.provider, 'fallback');
  assert.deepEqual(row!.progress['calls.think'].map((c: any) => c.outcome), ['limited', 'ok']);
  const [ph] = await sql<{ status: string; until: Date }[]>`SELECT status, until FROM provider_health WHERE provider = 'primary'`;
  assert.equal(ph!.status, 'limited'); assert.equal(ph!.until.getTime(), reset.getTime());

  // With no eligible fallback the task is preserved and waits for the reset, without spending an attempt.
  const only = await sql.begin((tx) => enqueue(tx, { idemKey: 'limit2', department: 'support', kind: 'test.think', role: 'cx.knowledge' }));
  await setSetting(sql, 'routing', { fast: [{ provider: 'primary', model: 'a' }] }, 'test');
  await drain(sql);
  const [w] = await sql<{ status: string; attempts: number; not_before: Date; progress: any }[]>`SELECT status, attempts, not_before, progress FROM work_orders WHERE id = ${only.id}`;
  assert.equal(w!.status, 'queued'); assert.equal(w!.attempts, 0); assert.equal(w!.not_before.getTime(), reset.getTime());
  assert.equal(w!.progress.stepOneDone, true, 'completed work preserved');
});

test('X-06 restart: every department recovers its queue and schedules', async () => {
  // Simulate a running company: one work order per department, one mid-lease, schedules fired.
  for (const d of DEPARTMENTS) await sql.begin((tx) => enqueue(tx, { idemKey: `q:${d.id}`, department: d.id, kind: 'test.noop', role: d.lead }));
  await registerWorker(sql, 'dying', 'department');
  const l = await claim(sql, 'dying', { kinds: ['test.noop'], leaseSeconds: 1 });
  assert.ok(l);
  await runDueSchedules(sql, new Date('2026-11-13T00:00:00Z'));
  // "Restart": the old process is gone. A new process recovers leases and re-reads state.
  await sql`UPDATE work_orders SET lease_expires_at = now() - interval '1 second' WHERE status = 'leased'`;
  await sql`UPDATE workers SET last_heartbeat = now() - interval '10 minutes'`;
  registerHandler('test.noop', async () => ({ summary: 'ok' }));
  await recoverLeases(sql);
  const fired = await runDueSchedules(sql, new Date('2026-11-13T00:00:30Z'));
  assert.equal(fired.filter((f) => !f.startsWith('reliability') && !f.startsWith('support') && !f.startsWith('executive.handoff') && !f.startsWith('engineering')).length, 0, 'no business schedule fires twice in a period');
  const outcomes = await drain(sql, { max: 400 });
  const noop = await sql<{ department: string; status: string }[]>`SELECT department, status FROM work_orders WHERE kind = 'test.noop'`;
  assert.equal(noop.length, DEPARTMENTS.length);
  assert.ok(noop.every((n) => n.status === 'succeeded'), JSON.stringify(noop));
  const scheduled = await sql<{ id: string; next_run_at: Date }[]>`SELECT id, next_run_at FROM schedules`;
  assert.equal(scheduled.length, SCHEDULES.length);
  assert.ok(scheduled.every((s) => s.next_run_at), 'every schedule has its next run');
  await departmentHeartbeats(sql);
  const hb = await sql<{ component: string }[]>`SELECT component FROM heartbeats WHERE component LIKE 'dept:%'`;
  assert.equal(hb.length, DEPARTMENTS.length);
  assert.ok(outcomes.length > 0);
});
