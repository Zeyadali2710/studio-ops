import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { Sql } from '../src/db.ts';
import { freshDb } from './helpers.ts';
import { openCase, updateCase, dispatchOutbox, StaleVersion } from '../src/cases.ts';
import { enqueue, claim, saveProgress, complete, fail, recoverLeases, LeaseLost } from '../src/queue.ts';
import { performAction, AmbiguousError, journalProvider } from '../src/actions.ts';
import { reserve, budgetStatus, authorize, requestDecision, decide } from '../src/policy.ts';
import { currentPeriod, runDueSchedules } from '../src/scheduler.ts';
import { registerWorker } from '../src/supervisor.ts';

let sql: Sql;
before(async () => { sql = await freshDb(); });
after(async () => { await sql.end(); });

test('same support event 10 times: one case, one work order', async () => {
  for (let i = 0; i < 10; i++) {
    await sql.begin((tx) => openCase(tx, { kind: 'support', source: 'studio.support_requests', sourceExternalId: 'req-1', department: 'support', owner: 'cx.triager', title: 't', event: 'support.request.received', actor: 'test' }));
  }
  await dispatchOutbox(sql); await dispatchOutbox(sql);
  const [{ n }] = await sql<{ n: number }[]>`SELECT count(*)::int n FROM cases WHERE source_external_id = 'req-1'`;
  const [{ w }] = await sql<{ w: number }[]>`SELECT count(*)::int w FROM work_orders WHERE kind = 'support.triage'`;
  assert.equal(n, 1); assert.equal(w, 1);
});

test('outbox redelivery after a crash does not duplicate work', async () => {
  const id = (await sql.begin((tx) => openCase(tx, { kind: 'support', source: 's', sourceExternalId: 'req-2', department: 'support', owner: 'cx.triager', title: 't', event: 'support.request.received', actor: 'test' }))).case.id;
  // Simulate a dispatcher that enqueued, then died before marking delivered.
  await dispatchOutbox(sql);
  await sql`UPDATE outbox SET state = 'pending' WHERE case_id = ${id}`;
  await dispatchOutbox(sql);
  const [{ w }] = await sql<{ w: number }[]>`SELECT count(*)::int w FROM work_orders WHERE case_id = ${id}`;
  assert.equal(w, 1);
});

test('optimistic concurrency rejects a stale update', async () => {
  const { case: c } = await sql.begin((tx) => openCase(tx, { kind: 'support', source: 's', sourceExternalId: 'occ', department: 'support', owner: 'cx.triager', title: 't', actor: 'test' }));
  await sql.begin((tx) => updateCase(tx, c.id, c.version, { status: 'triaged' }, 'a'));
  await assert.rejects(sql.begin((tx) => updateCase(tx, c.id, c.version, { status: 'other' }, 'b')), StaleVersion);
});

test('expired lease: reassigned worker owns the result, stale worker cannot commit', async () => {
  await registerWorker(sql, 'w-old', 'department'); await registerWorker(sql, 'w-new', 'department');
  await sql.begin((tx) => enqueue(tx, { idemKey: 'lease-test', department: 'finance', kind: 'finance.reconcile', role: 'fin.recon', priority: 0 }));
  const old = await claim(sql, 'w-old', { leaseSeconds: 1, kinds: ['finance.reconcile'] });
  assert.ok(old);
  await saveProgress(sql, old, { step: 'old-started' });
  await sql`UPDATE work_orders SET lease_expires_at = now() - interval '1 second' WHERE id = ${old.wo.id}`;
  assert.equal(await recoverLeases(sql), 1);
  const fresh = await claim(sql, 'w-new', { kinds: ['finance.reconcile'] });
  assert.ok(fresh);
  assert.equal(fresh.wo.progress.step, 'old-started', 'progress survives reassignment');
  await assert.rejects(complete(sql, old, { by: 'old' }), LeaseLost);
  await complete(sql, fresh, { by: 'new' });
  const [wo] = await sql<{ result: { by: string } }[]>`SELECT result FROM work_orders WHERE id = ${fresh.wo.id}`;
  assert.equal(wo!.result.by, 'new');
});

test('permanent failure blocks the engineering case so self-heal cannot loop it', async () => {
  await registerWorker(sql, 'w-eng', 'department');
  const { case: c } = await sql.begin((tx) => openCase(tx, { kind: 'eng_proposal', source: 's', sourceExternalId: 'perm-fail', department: 'engineering', owner: 'eng.cto', title: 't', actor: 'test' }));
  await sql`UPDATE cases SET status = 'scheduled' WHERE id = ${c.id}`;
  await sql.begin((tx) => enqueue(tx, { idemKey: 'perm-fail', department: 'engineering', kind: 'eng.release', role: 'eng.cto', caseId: c.id }));
  const l = await claim(sql, 'w-eng', { kinds: ['eng.release'] });
  assert.ok(l);
  assert.equal(await fail(sql, l, 'denied', { retryable: false }), 'failed');
  const [row] = await sql<{ status: string; next_action: string }[]>`SELECT status, next_action FROM cases WHERE id = ${c.id}`;
  assert.equal(row!.status, 'blocked');
  assert.match(row!.next_action, /failed after/);
});

test('provider accepts then times out: reconciliation prevents a duplicate send', async () => {
  const journal = new Map<string, string>();
  let sends = 0;
  const flaky = { ...journalProvider('mail', journal), async send(_p: Record<string, unknown>, key: string) { sends++; journal.set(key, 'mail:1'); throw new AmbiguousError('timeout after accept'); } };
  const spec = { key: 'ack:req-9', kind: 'reply.send', target: 'customer', payload: { text: 'hi' }, actor: 'cx.lead' };
  await assert.rejects(performAction(sql, spec, flaky), AmbiguousError);
  const r = await performAction(sql, spec, journalProvider('mail', journal));
  assert.equal(sends, 1); assert.equal(r.reconciled, true); assert.equal(r.ref, 'mail:1');
  const again = await performAction(sql, spec, journalProvider('mail', journal));
  assert.equal(again.duplicate, true);
});

test('concurrent reservations cannot exceed the department cap', async () => {
  const s = await budgetStatus(sql, 'support');
  const wo = await sql.begin((tx) => enqueue(tx, { idemKey: 'budget', department: 'support', kind: 'support.triage', role: 'cx.triager' }));
  const per = Math.ceil(s.capCents / 4);
  const results = await Promise.all(Array.from({ length: 10 }, () => reserve(sql, 'support', wo.id, per)));
  const granted = results.filter(Boolean).length;
  assert.ok(granted <= 4, `granted ${granted}`);
  const after = await budgetStatus(sql, 'support');
  assert.ok(after.reservedCents <= after.capCents);
});

test('DST: Sydney 07:00 daily runs once per business day across the October transition', () => {
  // DST starts 2026-10-04 02:00 AEST -> 03:00 AEDT.
  const before = currentPeriod('daily:07:00', new Date('2026-10-03T21:30:00Z'), 'Australia/Sydney'); // 04 Oct 07:30 AEST? no: 07:30 AEDT
  assert.equal(before.key, '2026-10-04');
  assert.equal(before.dueAt.toISOString(), '2026-10-03T20:00:00.000Z', '07:00 AEDT = 20:00Z');
  const prev = currentPeriod('daily:07:00', new Date('2026-10-02T22:00:00Z'), 'Australia/Sydney');
  assert.equal(prev.dueAt.toISOString(), '2026-10-02T21:00:00.000Z', '07:00 AEST = 21:00Z');
  assert.equal(currentPeriod('weekly:1:08:00', new Date('2026-11-12T00:00:00Z'), 'Australia/Sydney').key, 'W2026-11-09');
});

test('schedules fire once per period even when run repeatedly', async () => {
  const at = new Date('2026-11-13T00:00:00Z'); // 11:00 Sydney
  const a = await runDueSchedules(sql, at);
  const b = await runDueSchedules(sql, new Date(at.getTime() + 5000));
  assert.ok(a.includes('finance.reconcile'));
  assert.ok(!b.includes('finance.reconcile'));
});

test('authorization ignores case text and denies tools a role lacks', async () => {
  const r = await authorize(sql, { role: 'cx.triager', department: 'support', tool: 'deploy.production', env: 'production' });
  assert.equal(r.ok, false);
  const ok = await authorize(sql, { role: 'cx.triager', department: 'support', tool: 'case.update', env: 'internal' });
  assert.equal(ok.ok, true);
  const proposed = await authorize(sql, { role: 'cx.lead', department: 'support', tool: 'reply.send', env: 'production', resource: { template: 'ack' } });
  assert.equal(proposed.ok, false);
  assert.ok(!proposed.ok && proposed.proposed?.name === 'customer-replies');
});

test('audit is append-only', async () => {
  await assert.rejects(sql`DELETE FROM audit`, /append-only/);
});

test('approving a legal obligation decision confirms the obligation with the note as evidence', async () => {
  await sql`UPDATE obligations SET status = 'awaiting_founder' WHERE id = 'OBL-GST'`;
  const d = await sql.begin((tx) => requestDecision(tx, { kind: 'legal', title: 't', action: { obligation: 'OBL-GST' }, impact: 'i', evidence: [], requestedBy: 'lc.lead' }));
  await decide(sql, d, 'founder', true, 'accountant: register from day one');
  const [o] = await sql<{ status: string; evidence: string }[]>`SELECT status, evidence FROM obligations WHERE id = 'OBL-GST'`;
  assert.equal(o!.status, 'confirmed');
  assert.match(o!.evidence, /register from day one/);
});
