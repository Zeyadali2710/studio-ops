import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Sql } from '../src/db.ts';
import { freshDb } from './helpers.ts';
import { openCase } from '../src/cases.ts';
import type { Actor } from '../src/svc/shared-b.ts';
import * as com from '../src/svc/complaints.ts';
import { createPlanItem, movePlanItem } from '../src/svc/engineering.ts';

let sql: Sql;
const founder: Actor = { userId: 'founder-1', role: 'founder' };

before(async () => { process.env.OPS_VAR_DIR = mkdtempSync(join(tmpdir(), 'ops-consistency-')); sql = await freshDb(); });
after(async () => { await sql.end(); });

test('v_money_monthly excludes demo imports and keeps real ones', async () => {
  const [real] = await sql<{ id: string }[]>`INSERT INTO fin_imports (source, period, checksum, rows, demo) VALUES ('ledger', '2026-10', 'cf-real', 1, false) RETURNING id`;
  const [demo] = await sql<{ id: string }[]>`INSERT INTO fin_imports (source, period, checksum, rows, demo) VALUES ('demo', '2026-09', 'cf-demo', 1, true) RETURNING id`;
  await sql`INSERT INTO fin_lines (import_id, source, ref, kind, amount_cents, occurred_on) VALUES (${real!.id}, 'ledger', 'cf-r1', 'charge', 1000, '2026-10-05'), (${demo!.id}, 'ledger', 'cf-d1', 'charge', 9999, '2026-09-05')`;
  const rows = await sql<{ period: string; booking_value_cents: string }[]>`SELECT period, booking_value_cents FROM v_money_monthly ORDER BY period`;
  assert.deepEqual(rows.map((r) => [r.period, Number(r.booking_value_cents)]), [['2026-10', 1000]]);
});

test('concurrent acknowledge with no complaint_state row changes once and writes one event and one audit', async () => {
  const { case: c } = await openCase(sql, { kind: 'complaint', source: 'test', sourceExternalId: 'cf-complaint-1', department: 'support', owner: 'owner', title: 'complaint', data: {}, actor: 'test' });
  const res = await Promise.all([1, 2, 3, 4].map(() => com.acknowledgeComplaint(sql, founder, { caseId: c.id })));
  assert.equal(res.filter((r) => r.changed).length, 1);
  const [ev] = await sql<{ n: number }[]>`SELECT count(*)::int n FROM case_events WHERE case_id = ${c.id} AND kind = 'complaint.acknowledged'`;
  const [au] = await sql<{ n: number }[]>`SELECT count(*)::int n FROM audit WHERE action = 'complaints.acknowledged' AND case_id = ${c.id}`;
  assert.equal(ev!.n, 1); assert.equal(au!.n, 1);
});

test('concurrent create-dependent and move-prerequisite never leave a dependent starting before its prerequisite ends', async () => {
  const a = await createPlanItem(sql, 'founder', 'founder', { title: 'Pre', start: '2026-03-01', end: '2026-03-10', idempotencyKey: 'cf-plan-pre-1' });
  assert.ok(a.ok); const aId = a.ok ? a.task.id : '';
  const [created, moved] = await Promise.all([
    createPlanItem(sql, 'founder', 'founder', { title: 'Dep', start: '2026-03-10', end: '2026-03-15', dependsOn: [aId], idempotencyKey: 'cf-plan-dep-1' }),
    movePlanItem(sql, 'founder', 'founder', { id: aId, start: '2026-03-01', end: '2026-03-20', idempotencyKey: 'cf-plan-move-1' }),
  ]);
  const bad = await sql<{ n: number }[]>`SELECT count(*)::int n FROM plan_dependencies d JOIN delivery_plan_items p ON p.id = d.depends_on_id JOIN delivery_plan_items i ON i.id = d.item_id WHERE i.start_date < p.end_date`;
  assert.equal(bad[0]!.n, 0, `created=${JSON.stringify(created.ok)} moved=${moved.ok}`);
  // replay returns the stored result
  const again = await createPlanItem(sql, 'founder', 'founder', { title: 'Dep', start: '2026-03-10', end: '2026-03-15', dependsOn: [aId], idempotencyKey: 'cf-plan-dep-1' });
  assert.deepEqual(again, created);
});
