import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Sql } from '../src/db.ts';
import { freshDb } from './helpers.ts';
import { openCase } from '../src/cases.ts';
import { SvcError, type Actor } from '../src/svc/shared-b.ts';
import * as fin from '../src/svc/finance.ts';
import * as exe from '../src/svc/executive.ts';
import * as sup from '../src/svc/support.ts';
import * as com from '../src/svc/complaints.ts';

let sql: Sql;
const founder: Actor = { userId: 'founder-1', role: 'founder' };
const accountant: Actor = { userId: 'acct-1', role: 'accountant' };
const viewer: Actor = { userId: 'view-1', role: 'viewer' };
const key = (() => { let n = 0; return (p = 'k') => `${p}-${String(++n).padStart(6, '0')}`; })();

before(async () => { process.env.OPS_VAR_DIR = mkdtempSync(join(tmpdir(), 'ops-svc-b-')); sql = await freshDb(); });
after(async () => { await sql.end(); });

const auditCount = async (action: string) => (await sql<{ n: number }[]>`SELECT count(*)::int n FROM audit WHERE action = ${action}`)[0]!.n;
const refused = async (p: Promise<unknown>, code: string) => assert.rejects(p, (e: unknown) => e instanceof SvcError && e.code === code, `expected ${code}`);
const newCase = (kind: string, department: string, n: string, data: Record<string, unknown> = {}) => openCase(sql, { kind, source: 'test', sourceExternalId: `${kind}-${n}`, department, owner: 'owner', title: `${kind} ${n}`, data, actor: 'test' }).then((r) => r.case);

test('migrations 020-022 created the Backend B tables and the money view', async () => {
  const want = ['bank_balances', 'revenue_recognition', 'liabilities', 'scheduled_expenses', 'forecast_scenarios', 'valuation_history', 'exception_assignments', 'exception_evidence', 'report_exports',
    'objective_milestones', 'objective_dependencies', 'briefings', 'ticket_sla_policies', 'csat_responses', 'help_article_stats', 'complaint_state', 'complaint_disputes', 'v_money_monthly'];
  const have = new Set((await sql<{ n: string }[]>`SELECT table_name n FROM information_schema.tables WHERE table_schema = 'public'`).map((r) => r.n));
  for (const t of want) assert.ok(have.has(t), t);
  const cols = (await sql<{ c: string }[]>`SELECT column_name c FROM information_schema.columns WHERE table_name = 'objectives'`).map((r) => r.c);
  for (const c of ['target_date', 'progress_pct', 'progress_note']) assert.ok(cols.includes(c), c);
});

test('constraints reject impossible rows at the database', async () => {
  await assert.rejects(sql`INSERT INTO bank_balances (account_label, source, as_of, amount_cents, verified, recorded_by, idem_key) VALUES ('a', 'manual_statement', '2026-11-01', 1, true, 'x', 'idem-constraint-1')`, /violates check/);
  await assert.rejects(sql`INSERT INTO revenue_recognition (period, platform_revenue_cents, basis, source, recorded_by, idem_key) VALUES ('2026-11', 5, 'actual', 'forecast', 'x', 'idem-constraint-2')`, /violates check/);
  await assert.rejects(sql`INSERT INTO revenue_recognition (period, platform_revenue_cents, basis, source, recorded_by, idem_key) VALUES ('2026-13', 5, 'estimate', 'forecast', 'x', 'idem-constraint-3')`, /violates check/);
  await assert.rejects(sql`INSERT INTO scheduled_expenses (vendor, category, amount_cents, due_on, created_by, idem_key) VALUES ('v', 'c', 0, '2026-11-01', 'x', 'idem-constraint-4')`, /violates check/);
  await assert.rejects(sql`INSERT INTO ticket_sla_policies (severity, first_response_minutes, resolution_minutes, updated_by) VALUES ('P1', 60, 30, 'x')`, /violates check/);
  await assert.rejects(sql`INSERT INTO help_article_stats (slug, day, views, helpful) VALUES ('s', '2026-11-01', 1, 2)`, /violates check/);
  await sql`INSERT INTO audit (actor, action, result) VALUES ('test', 'test.row', 'ok')`;
  await assert.rejects(sql`UPDATE audit SET result = 'x'`, /append-only/);
});

// ------------------------------------------------------------------ finance
test('bank balance: idempotent, audited once, unverified until verified, role gated', async () => {
  assert.equal((await fin.moneyOverview(sql, accountant)).bank.state, 'none');
  const k = key('bal'); const input = { accountLabel: 'Operating', source: 'manual_statement', asOf: '2026-11-10', amountCents: 123_456, idempotencyKey: k };
  const a = await fin.recordBankBalance(sql, accountant, input); const b = await fin.recordBankBalance(sql, accountant, input);
  assert.equal(a.created, true); assert.equal(b.created, false); assert.equal(a.row.id, b.row.id);
  assert.equal(await auditCount('finance.bank_balance_recorded'), 1);
  const o = await fin.moneyOverview(sql, founder, new Date('2026-11-12'));
  assert.deepEqual([o.bank.state, o.bank.balanceCents, o.bank.stale, o.bankFeed.connected], ['unverified', 123_456, false, false]);
  assert.equal((await fin.moneyOverview(sql, founder, new Date('2026-12-30'))).bank.stale, true);
  assert.equal((await fin.verifyBankBalance(sql, founder, { id: a.row.id })).created, true);
  assert.equal((await fin.verifyBankBalance(sql, founder, { id: a.row.id })).created, false);
  assert.equal(await auditCount('finance.bank_balance_verified'), 1);
  assert.equal((await fin.moneyOverview(sql, founder)).bank.state, 'verified');
  await refused(fin.recordBankBalance(sql, viewer, { ...input, idempotencyKey: key() }), 'forbidden');
  await refused(fin.moneyOverview(sql, viewer), 'forbidden');
  await refused(fin.recordBankBalance(sql, accountant, { ...input, source: 'bank_feed', idempotencyKey: key() }), 'invalid'); // no feed is connected
  await refused(fin.recordBankBalance(sql, accountant, { ...input, amountCents: 1.5, idempotencyKey: key() }), 'invalid');
  await refused(fin.recordBankBalance(sql, accountant, { ...input, idempotencyKey: key() }), 'conflict'); // same account, day and source
});

test('money split keeps GMV, revenue and liabilities apart and never double counts', async () => {
  const [imp1] = await sql<{ id: string }[]>`INSERT INTO fin_imports (source, period, checksum, rows) VALUES ('ledger', '2026-10', 'cs-1', 3) RETURNING id`;
  const [imp2] = await sql<{ id: string }[]>`INSERT INTO fin_imports (source, period, checksum, rows) VALUES ('ledger', '2026-10', 'cs-2', 1) RETURNING id`;
  const [imps] = await sql<{ id: string }[]>`INSERT INTO fin_imports (source, period, checksum, rows) VALUES ('stripe', '2026-10', 'cs-3', 2) RETURNING id`;
  await sql`INSERT INTO fin_lines (import_id, source, ref, kind, amount_cents, occurred_on) VALUES
    (${imp1!.id}, 'ledger', 'pi_1', 'charge', 10000, '2026-10-05'), (${imp1!.id}, 'ledger', 'pi_2', 'charge', 5000, '2026-10-06'), (${imp1!.id}, 'ledger', 're_1', 'refund', -2000, '2026-10-07'),
    (${imp2!.id}, 'ledger', 'pi_1', 'charge', 10000, '2026-10-05'),
    (${imps!.id}, 'stripe', 'pi_1', 'charge', 10000, '2026-10-05'), (${imps!.id}, 'stripe', 'fee_1', 'fee', -320, '2026-10-05')`;
  let m = (await fin.moneyOverview(sql, founder)).months.find((x) => x.period === '2026-10')!;
  assert.equal(m.bookingValueCents, 15_000, 'pi_1 imported twice counts once; stripe charge is not added to ledger charge');
  assert.deepEqual([m.refundsCents, m.processorFeesCents, m.platformRevenueCents, m.platformRevenueBasis], [2000, 320, null, 'unrecorded']);
  await refused(fin.recordRevenue(sql, accountant, { period: '2026-10', platformRevenueCents: 900, basis: 'actual', source: 'manual_statement', idempotencyKey: key() }), 'invalid'); // no evidence
  await refused(fin.recordRevenue(sql, accountant, { period: '2026-10', platformRevenueCents: 900, basis: 'actual', source: 'forecast', evidenceRef: 'x', idempotencyKey: key() }), 'invalid');
  await fin.recordRevenue(sql, accountant, { period: '2026-10', platformRevenueCents: 700, basis: 'estimate', source: 'forecast', idempotencyKey: key() });
  m = (await fin.moneyOverview(sql, founder)).months.find((x) => x.period === '2026-10')!;
  assert.deepEqual([m.platformRevenueCents, m.platformRevenueBasis], [700, 'estimate']);
  await fin.recordRevenue(sql, accountant, { period: '2026-10', platformRevenueCents: 900, basis: 'actual', source: 'manual_statement', evidenceRef: 'statement 2026-10 line 4', idempotencyKey: key() });
  await fin.recordRevenue(sql, accountant, { period: '2026-10', platformRevenueCents: 950, basis: 'actual', source: 'stripe_application_fee', evidenceRef: 'Stripe report', idempotencyKey: key() });
  m = (await fin.moneyOverview(sql, founder)).months.find((x) => x.period === '2026-10')!;
  assert.deepEqual([m.platformRevenueCents, m.platformRevenueBasis, m.bookingValueCents], [950, 'actual', 15_000], 'highest-ranked actual wins; sources are never summed');
  const lk = key('li'); const l1 = await fin.recordLiability(sql, accountant, { kind: 'salon_payable', counterparty: 'Salon A', amountCents: 8000, idempotencyKey: lk });
  assert.equal((await fin.recordLiability(sql, accountant, { kind: 'salon_payable', counterparty: 'Salon A', amountCents: 8000, idempotencyKey: lk })).created, false);
  await fin.recordLiability(sql, accountant, { kind: 'tax', counterparty: 'ATO', amountCents: 250, idempotencyKey: key() });
  let o = await fin.moneyOverview(sql, founder);
  assert.deepEqual([o.liabilities.openCents, o.liabilities.count, o.liabilities.byKind.salon_payable], [8250, 2, 8000]);
  await fin.settleLiability(sql, accountant, { id: l1.row.id });
  assert.equal((await fin.settleLiability(sql, accountant, { id: l1.row.id })).created, false);
  o = await fin.moneyOverview(sql, founder);
  assert.equal(o.liabilities.openCents, 250);
  assert.equal(await auditCount('finance.liability_settled'), 1);
});

test('scheduled expenses: recurrence math, totals, cancel', async () => {
  assert.deepEqual(fin.occurrences({ dueOn: '2026-01-31', recurrence: 'monthly' }, '2026-01-01', '2026-04-30'), ['2026-01-31', '2026-02-28', '2026-03-31', '2026-04-30']);
  assert.deepEqual(fin.occurrences({ dueOn: '2026-11-02', recurrence: 'weekly' }, '2026-11-10', '2026-11-30'), ['2026-11-16', '2026-11-23', '2026-11-30']);
  assert.deepEqual(fin.occurrences({ dueOn: '2026-11-05', recurrence: 'once' }, '2026-11-06', '2026-12-31'), []);
  const k = key('se'); const input = { vendor: 'Hosting Co', category: 'hosting', amountCents: 5000, dueOn: '2026-11-20', recurrence: 'monthly', idempotencyKey: k };
  const a = await fin.scheduleExpense(sql, accountant, input);
  assert.equal((await fin.scheduleExpense(sql, accountant, input)).row.id, a.row.id);
  const once = await fin.scheduleExpense(sql, accountant, { ...input, vendor: 'Audit', amountCents: 12_000, dueOn: '2026-12-01', recurrence: 'once', idempotencyKey: key() });
  const up = await fin.upcomingExpenses(sql, accountant, { from: '2026-11-15', days: 60 });
  assert.deepEqual(up.items.map((x) => [x.date, x.amountCents]), [['2026-11-20', 5000], ['2026-12-01', 12_000], ['2026-12-20', 5000]]);
  assert.equal(up.totalCents, 22_000);
  await fin.cancelScheduledExpense(sql, accountant, { id: once.row.id });
  assert.equal((await fin.cancelScheduledExpense(sql, accountant, { id: once.row.id })).created, false);
  assert.equal((await fin.upcomingExpenses(sql, accountant, { from: '2026-11-15', days: 60 })).totalCents, 10_000);
  await refused(fin.scheduleExpense(sql, accountant, { ...input, amountCents: 0, idempotencyKey: key() }), 'invalid');
  assert.equal(await auditCount('finance.expense_scheduled'), 2);
});

test('scenarios are versioned, reproducible, validated and audited; valuation history is dated', async () => {
  const [{ version }] = await sql<{ version: number }[]>`SELECT max(version)::int version FROM forecast_assumptions`;
  assert.ok(version >= 1, 'bootstrap seeds assumptions v1');
  const k = key('sc');
  const b1 = await fin.createScenario(sql, accountant, { name: 'base', startMonth: '2026-12', idempotencyKey: k });
  assert.equal((await fin.createScenario(sql, accountant, { name: 'base', startMonth: '2026-12', idempotencyKey: k })).row.id, b1.row.id);
  const b2 = await fin.createScenario(sql, accountant, { name: 'base', startMonth: '2026-12', idempotencyKey: key() });
  const cons = await fin.createScenario(sql, accountant, { name: 'conservative', startMonth: '2026-12', overrides: { completionRate: 0.5, activeSalons: 3 }, idempotencyKey: key() });
  assert.deepEqual([b1.row.version, b2.row.version, cons.row.version], [1, 2, 1]);
  await refused(fin.createScenario(sql, accountant, { name: 'optimistic', startMonth: '2026-12', overrides: { nope: 1 }, idempotencyKey: key() }), 'invalid');
  await refused(fin.createScenario(sql, accountant, { name: 'optimistic', startMonth: '2026-12', overrides: { completionRate: 1.5 }, idempotencyKey: key() }), 'invalid');
  await refused(fin.createScenario(sql, accountant, { name: 'optimistic', startMonth: '2026-12', overrides: { activeSalons: 2.5 }, idempotencyKey: key() }), 'invalid');
  await refused(fin.createScenario(sql, viewer, { name: 'base', startMonth: '2026-12', idempotencyKey: key() }), 'forbidden');
  const list = await fin.listScenarios(sql, founder);
  assert.equal(list.length, 3); assert.ok(list.every((s) => s.reproducible && s.estimate.basis === 'estimate'));
  const c = list.find((s) => s.name === 'conservative')!;
  assert.equal(c.assumptions.completionRate, 0.5); assert.deepEqual(c.overrides, { completionRate: 0.5, activeSalons: 3 });
  const base = list.find((s) => s.name === 'base' && s.version === 1)!;
  assert.ok(c.estimate.annualRevenueCents <= base.estimate.annualRevenueCents, 'fewer salons and lower completion cannot raise revenue');
  assert.equal(await auditCount('finance.scenario_created'), 3);

  const vk = key('val');
  const v1 = await fin.recordValuation(sql, accountant, { asOf: '2026-11-15', idempotencyKey: vk });
  assert.equal((await fin.recordValuation(sql, accountant, { asOf: '2026-11-15', idempotencyKey: vk })).created, false);
  const hist = await fin.listValuations(sql, founder);
  assert.deepEqual(hist.map((h) => h.method).sort(), ['dcf', 'revenue_multiple']); assert.ok(v1.row);
  assert.ok(hist.every((h) => h.data_quality === 'low' && h.missing_evidence.length >= 2 && Number(h.low_cents) <= Number(h.high_cents)));
  assert.equal(await auditCount('finance.valuation_recorded'), 1);
});

test('exception assignment and evidence: one current owner, evidence deduped, audited', async () => {
  const exc = await newCase('finance_exception', 'finance', '1', { differenceCents: -4130, type: 'missing_settlement' });
  const other = await newCase('support', 'support', 'not-an-exception');
  const k = key('as');
  const a1 = await fin.assignException(sql, accountant, { caseId: exc.id, assignee: 'Priya', idempotencyKey: k });
  assert.equal((await fin.assignException(sql, accountant, { caseId: exc.id, assignee: 'Priya', idempotencyKey: k })).created, false);
  await fin.assignException(sql, founder, { caseId: exc.id, assignee: 'Sam', dueOn: '2026-11-30', idempotencyKey: key() });
  const d = await fin.exceptionDetail(sql, accountant, exc.id);
  assert.equal(d.assignment?.assignee, 'Sam'); assert.equal(d.history.length, 2); assert.ok(a1.row.id);
  assert.equal(await auditCount('finance.exception_assigned'), 2);
  await refused(fin.assignException(sql, accountant, { caseId: other.id, assignee: 'x', idempotencyKey: key() }), 'not_found');
  await refused(fin.assignException(sql, viewer, { caseId: exc.id, assignee: 'x', idempotencyKey: key() }), 'forbidden');
  const ev = { caseId: exc.id, kind: 'statement', description: 'Bank statement page 2', ref: 'stmt-2026-11', content: 'line 4: PAYOUT 41.30' };
  const e1 = await fin.addExceptionEvidence(sql, accountant, ev); const e2 = await fin.addExceptionEvidence(sql, accountant, ev);
  assert.equal(e1.created, true); assert.equal(e2.created, false); assert.equal(e1.row.id, e2.row.id);
  assert.equal((await sql`SELECT 1 FROM artifacts WHERE kind = 'finance.evidence'`).length, 1, 'replay stores no second file');
  assert.equal(await auditCount('finance.exception_evidence_added'), 1);
  assert.equal((await fin.exceptionDetail(sql, founder, exc.id)).evidence.length, 1);
});

test('report export writes a safe CSV artifact, once per key', async () => {
  await fin.scheduleExpense(sql, accountant, { vendor: '=HYPERLINK("http://x")', category: 'misc', amountCents: 100, dueOn: '2026-11-25', idempotencyKey: key() });
  const k = key('ex');
  const a = await fin.exportReport(sql, accountant, { report: 'scheduled_expenses', idempotencyKey: k });
  const b = await fin.exportReport(sql, accountant, { report: 'scheduled_expenses', idempotencyKey: k });
  assert.equal(a.created, true); assert.equal(b.created, false); assert.equal(a.row.id, b.row.id);
  const [art] = await sql<{ location: string; sha256: string }[]>`SELECT location, sha256 FROM artifacts WHERE id = ${a.row.artifact_id}`;
  const csv = readFileSync(art!.location, 'utf8');
  assert.match(csv.split('\n')[0]!, /^vendor,category,amount_cents,due_on,recurrence,status$/);
  assert.ok(csv.includes(`"'=HYPERLINK(""http://x"")"`), 'formula cell neutralised');
  assert.ok(/,100,2026-11-25,once,scheduled/.test(csv), 'amount is a plain number');
  const [job] = await sql<{ status: string; row_count: number; sha256: string }[]>`SELECT status, row_count, sha256 FROM report_exports WHERE id = ${a.row.id}`;
  assert.deepEqual([job!.status, job!.sha256 === art!.sha256], ['done', true]); assert.ok(job!.row_count! >= 1);
  assert.equal(await auditCount('finance.report_exported'), 1);
  const m = await fin.exportReport(sql, founder, { report: 'money_monthly', idempotencyKey: key() });
  assert.match(readFileSync((await sql<{ location: string }[]>`SELECT location FROM artifacts WHERE id = ${m.row.artifact_id}`)[0]!.location, 'utf8'), /^period,booking_value_cents,/);
  await refused(fin.exportReport(sql, viewer, { report: 'expenses', idempotencyKey: key() }), 'forbidden');
  await refused(fin.exportReport(sql, founder, { report: 'expenses', from: '2026-12-01', to: '2026-01-01', idempotencyKey: key() }), 'invalid');
});

// ------------------------------------------------------------------ executive
test('executive: plan, milestones, dependencies (no loops), stored briefing; founder only', async () => {
  const [o1] = await sql<{ id: string }[]>`INSERT INTO objectives (title, status, owner_dept) VALUES ('Launch pilot', 'approved', 'product') RETURNING id`;
  const [o2] = await sql<{ id: string }[]>`INSERT INTO objectives (title, status) VALUES ('Hire support', 'approved') RETURNING id`;
  const [o3] = await sql<{ id: string }[]>`INSERT INTO objectives (title, status) VALUES ('Open new city', 'proposed') RETURNING id`;
  const p1 = await exe.setObjectivePlan(sql, founder, { objectiveId: o1!.id, targetDate: '2026-11-01', progressPct: 40, progressNote: 'on schedule' });
  assert.equal(p1.changed, true);
  assert.equal((await exe.setObjectivePlan(sql, founder, { objectiveId: o1!.id, targetDate: '2026-11-01', progressPct: 40 })).changed, false);
  assert.equal(await auditCount('executive.objective_plan_set'), 1);
  await refused(exe.setObjectivePlan(sql, founder, { objectiveId: o1!.id, progressPct: 101 }), 'invalid');
  await refused(exe.setObjectivePlan(sql, accountant, { objectiveId: o1!.id, progressPct: 50 }), 'forbidden');
  const k = key('ms');
  const m = await exe.addMilestone(sql, founder, { objectiveId: o1!.id, title: 'Beta users', dueOn: '2026-10-20', idempotencyKey: k });
  assert.equal((await exe.addMilestone(sql, founder, { objectiveId: o1!.id, title: 'Beta users', dueOn: '2026-10-20', idempotencyKey: k })).row.id, m.row.id);
  await exe.addMilestone(sql, founder, { objectiveId: o1!.id, title: 'GA', dueOn: '2027-01-15', idempotencyKey: key() });
  let plan = await exe.objectivePlan(sql, founder, '2026-11-18');
  const pl = plan.objectives.find((o) => o.id === o1!.id)!;
  assert.deepEqual([pl.overdue, pl.milestones.map((x) => x.overdue)], [true, [true, false]]);
  assert.equal((await exe.setMilestoneStatus(sql, founder, { id: m.row.id, status: 'done' })).changed, true);
  assert.equal((await exe.setMilestoneStatus(sql, founder, { id: m.row.id, status: 'done' })).changed, false);
  plan = await exe.objectivePlan(sql, founder, '2026-11-18');
  assert.equal(plan.objectives.find((o) => o.id === o1!.id)!.milestones[0]!.overdue, false, 'a done milestone is not overdue');
  assert.equal((await sql`SELECT completed_at FROM objective_milestones WHERE id = ${m.row.id}`)[0]!.completed_at != null, true);

  assert.equal((await exe.addDependency(sql, founder, { objectiveId: o2!.id, dependsOnObjectiveId: o1!.id })).changed, true);
  assert.equal((await exe.addDependency(sql, founder, { objectiveId: o2!.id, dependsOnObjectiveId: o1!.id })).changed, false);
  await exe.addDependency(sql, founder, { objectiveId: o3!.id, dependsOnObjectiveId: o2!.id });
  await refused(exe.addDependency(sql, founder, { objectiveId: o1!.id, dependsOnObjectiveId: o3!.id }), 'conflict'); // o1 -> o3 -> o2 -> o1
  await refused(exe.addDependency(sql, founder, { objectiveId: o1!.id, dependsOnObjectiveId: o1!.id }), 'invalid');
  assert.equal((await exe.removeDependency(sql, founder, { objectiveId: o3!.id, dependsOnObjectiveId: o2!.id })).changed, true);
  assert.equal((await exe.removeDependency(sql, founder, { objectiveId: o3!.id, dependsOnObjectiveId: o2!.id })).changed, false);
  assert.equal(exe.wouldCycle([['a', 'b'], ['b', 'c']], 'c', 'a'), true); assert.equal(exe.wouldCycle([['a', 'b']], 'a', 'c'), false);

  const now = new Date('2026-11-18T00:00:00Z');
  const b1 = await exe.generateBriefing(sql, founder, { kind: 'daily' }, now); const b2 = await exe.generateBriefing(sql, founder, { kind: 'daily' }, now);
  assert.deepEqual([b1.changed, b2.changed, b1.id === b2.id], [true, false, true]);
  const stored = (await exe.listBriefings(sql, founder))[0]!;
  assert.equal(stored.brief_date, '2026-11-18'); assert.equal(stored.body.objectives.approved, 2); assert.equal(stored.body.milestones.dueSoon, 0); assert.equal(stored.source_digest.length, 64);
  assert.equal(await auditCount('executive.briefing_stored'), 1);
  await refused(exe.generateBriefing(sql, accountant, { kind: 'daily' }, now), 'forbidden');
});

// ------------------------------------------------------------------ support
test('SLA evaluation is pure and honest about missing policy', () => {
  const pol = { severity: 'P1', first_response_minutes: 60, resolution_minutes: 480 };
  const c = { severity: 'P1', created_at: new Date('2026-11-18T00:00:00Z'), closed_at: null };
  const at = (min: number) => new Date(+c.created_at + min * 60_000);
  assert.equal(sup.slaState(undefined, c, 'first_response', null).state, 'no_policy');
  assert.equal(sup.slaState(pol, c, 'first_response', null, at(10)).state, 'on_track');
  assert.equal(sup.slaState(pol, c, 'first_response', null, at(50)).state, 'at_risk');
  assert.equal(sup.slaState(pol, c, 'first_response', null, at(61)).state, 'breached');
  assert.equal(sup.slaState(pol, c, 'first_response', at(30), at(500)).state, 'met');
  assert.equal(sup.slaState(pol, c, 'first_response', at(90), at(500)).state, 'breached');
  assert.equal(sup.slaState(pol, { ...c, closed_at: at(20) }, 'resolution', at(20), at(500)).state, 'met');
});

test('support: SLA policy, CSAT (one per case, comment masked), article stats', async () => {
  assert.equal((await sup.setSlaPolicy(sql, founder, { severity: 'P2', firstResponseMinutes: 60, resolutionMinutes: 1440 })).changed, true);
  assert.equal((await sup.setSlaPolicy(sql, founder, { severity: 'P2', firstResponseMinutes: 60, resolutionMinutes: 1440 })).changed, false);
  assert.equal((await sup.setSlaPolicy(sql, founder, { severity: 'P2', firstResponseMinutes: 30, resolutionMinutes: 1440 })).changed, true);
  assert.equal(await auditCount('support.sla_policy_set'), 2);
  await refused(sup.setSlaPolicy(sql, founder, { severity: 'P2', firstResponseMinutes: 100, resolutionMinutes: 50 }), 'invalid');
  await refused(sup.setSlaPolicy(sql, accountant, { severity: 'P3', firstResponseMinutes: 5, resolutionMinutes: 50 }), 'forbidden');

  const t = await newCase('support', 'support', 'sla-1'); // default severity P3, no policy for it
  await sql`INSERT INTO case_events (case_id, actor, kind, body) VALUES (${t.id}, 'cx.lead', 'reply', '{}')`;
  const rep = await sup.slaReport(sql, founder);
  const row = rep.rows.find((r) => r.id === t.id)!;
  assert.equal(row.firstResponse.state, 'no_policy'); assert.equal(rep.policies.length, 1);

  assert.equal((await sup.recordCsat(sql, founder, { caseId: t.id, score: 4, comment: 'Quick reply, thanks' })).changed, true);
  assert.equal((await sup.recordCsat(sql, founder, { caseId: t.id, score: 4 })).changed, false);
  await refused(sup.recordCsat(sql, founder, { caseId: t.id, score: 2 }), 'conflict');
  await refused(sup.recordCsat(sql, founder, { caseId: t.id, score: 6 }), 'invalid');
  const other = await newCase('complaint', 'complaints', 'csat-wrong-kind');
  await refused(sup.recordCsat(sql, founder, { caseId: other.id, score: 3 }), 'not_found');
  await refused(sup.recordCsat(sql, viewer, { caseId: t.id, score: 3 }), 'forbidden');
  assert.equal(await auditCount('support.csat_recorded'), 1);
  const f = await sup.csatSummary(sql, founder);
  assert.deepEqual([f.responses, f.average, f.satisfiedShare, f.recent[0]!.comment], [1, 4, 1, 'Quick reply, thanks']);
  await refused(sup.csatSummary(sql, viewer), 'forbidden'); // support data is founder-only (Codex review finding 2)

  const stats = { slug: 'support-ack', day: '2026-11-17', views: 40, helpful: 10, unhelpful: 5, deflections: 12 };
  assert.equal((await sup.recordArticleStats(sql, founder, stats)).changed, true);
  assert.equal((await sup.recordArticleStats(sql, founder, stats)).changed, false);
  assert.equal((await sup.recordArticleStats(sql, founder, { ...stats, views: 50 })).changed, true);
  await refused(sup.recordArticleStats(sql, founder, { ...stats, helpful: 60 }), 'invalid');
  await refused(sup.recordArticleStats(sql, founder, { ...stats, slug: 'no-such-article' }), 'not_found');
  assert.equal(await auditCount('support.article_stats_recorded'), 2);
  await refused(sup.articleStats(sql, viewer, 365), 'forbidden'); // founder-only (Codex review finding 2)
  const [a] = await sup.articleStats(sql, founder, 365);
  assert.deepEqual([a!.slug, a!.views, a!.helpfulShare], ['support-ack', 50, 10 / 15]);
});

// ------------------------------------------------------------------ complaints
test('complaints: acknowledge once with a case event, categorise, role gated', async () => {
  const c = await newCase('complaint', 'complaints', 'ack-1', { refs: ['pi_abc123'] });
  assert.equal((await com.acknowledgeComplaint(sql, founder, { caseId: c.id })).changed, true);
  assert.equal((await com.acknowledgeComplaint(sql, founder, { caseId: c.id })).changed, false);
  assert.equal(await auditCount('complaints.acknowledged'), 1);
  assert.equal((await sql`SELECT 1 FROM case_events WHERE case_id = ${c.id} AND kind = 'complaint.acknowledged'`).length, 1);
  assert.equal((await sql`SELECT 1 FROM outbox WHERE case_id = ${c.id} AND type LIKE '%reply%'`).length, 0, 'acknowledging sends nothing to the customer');
  assert.equal((await sql`SELECT 1 FROM actions WHERE case_id = ${c.id}`).length, 0);
  assert.equal((await com.categoriseComplaint(sql, founder, { caseId: c.id, category: 'payment' })).changed, true);
  assert.equal((await com.categoriseComplaint(sql, founder, { caseId: c.id, category: 'payment' })).changed, false);
  assert.equal((await com.categoriseComplaint(sql, founder, { caseId: c.id, category: 'safety' })).changed, true);
  const st = (await com.complaintStates(sql, [c.id])).get(c.id)!;
  assert.deepEqual([st.category, st.acknowledgedBy, !!st.acknowledgedAt], ['safety', 'founder-1', true]);
  await refused(com.acknowledgeComplaint(sql, accountant, { caseId: c.id }), 'forbidden');
  await refused(com.categoriseComplaint(sql, founder, { caseId: c.id, category: 'nonsense' }), 'invalid');
  const s = await newCase('support', 'support', 'not-complaint');
  await refused(com.acknowledgeComplaint(sql, founder, { caseId: s.id }), 'not_found');
  // categorising first, acknowledging later keeps both
  const c2 = await newCase('complaint', 'complaints', 'ack-2');
  await com.categoriseComplaint(sql, founder, { caseId: c2.id, category: 'booking' });
  assert.equal((await com.acknowledgeComplaint(sql, founder, { caseId: c2.id })).changed, true);
  const st2 = (await com.complaintStates(sql, [c2.id])).get(c2.id)!;
  assert.deepEqual([st2.category, !!st2.acknowledgedAt], ['booking', true]);
});

test('disputes: not connected without a key; sync is read-only, links, and is idempotent', async () => {
  const saved = process.env.STRIPE_RESTRICTED_KEY; delete process.env.STRIPE_RESTRICTED_KEY;
  try {
    assert.equal(await com.syncDisputes(sql, founder), null, 'no key: integration not connected, nothing invented');
    assert.equal((await com.listDisputes(sql, founder)).length, 0);
    const c = (await sql<{ id: string }[]>`SELECT id FROM cases WHERE source_external_id = 'complaint-ack-1'`)[0]!;
    const calls: string[] = [];
    const fetcher = async (url: string | URL | Request, init?: RequestInit) => {
      calls.push(`${(init?.method ?? 'GET')} ${String(url)}`);
      return new Response(JSON.stringify({ has_more: false, data: [
        { id: 'dp_1', amount: 5500, currency: 'aud', reason: 'fraudulent', status: 'needs_response', payment_intent: 'pi_abc123', evidence_details: { due_by: 1_795_000_000 } },
        { id: 'dp_2', amount: 900, currency: 'usd', reason: 'general', status: 'won' },
        { id: 'dp_3', amount: 1200, currency: 'aud', reason: 'general', status: 'won', charge: 'ch_unknown' }] }), { status: 200 });
    };
    const r1 = await com.syncDisputes(sql, accountant, { key: 'sk_test_x', fetcher });
    assert.deepEqual(r1, { seen: 2, changed: 2, linked: 1, skipped: 1 });
    const r2 = await com.syncDisputes(sql, accountant, { key: 'sk_test_x', fetcher });
    assert.deepEqual(r2, { seen: 2, changed: 0, linked: 1, skipped: 1 }, 'replay changes nothing');
    assert.ok(calls.every((x) => x.startsWith('GET https://api.stripe.com/v1/disputes')), 'only reads');
    const rows = await com.listDisputes(sql, accountant);
    const d1 = rows.find((d) => d.dispute_ref === 'dp_1')!;
    assert.deepEqual([d1.case_id, d1.amount_cents, d1.evidence_due_on != null, d1.outcome], [c.id, '5500', true, null]);
    assert.equal(rows.find((d) => d.dispute_ref === 'dp_3')!.outcome, 'won');
    assert.equal(await auditCount('complaints.disputes_synced'), 2);
    const c3 = await newCase('complaint', 'complaints', 'link-1');
    assert.equal((await com.linkDispute(sql, founder, { disputeRef: 'dp_3', caseId: c3.id })).changed, true);
    assert.equal((await com.linkDispute(sql, founder, { disputeRef: 'dp_3', caseId: c3.id })).changed, false);
    await refused(com.linkDispute(sql, founder, { disputeRef: 'dp_999', caseId: c3.id }), 'not_found');
    await refused(com.syncDisputes(sql, viewer, { key: 'sk_test_x', fetcher }), 'forbidden');
    const failing = async () => new Response('{}', { status: 403 });
    await refused(com.syncDisputes(sql, founder, { key: 'sk_test_x', fetcher: failing }), 'conflict');
  } finally { if (saved) process.env.STRIPE_RESTRICTED_KEY = saved; }
});
