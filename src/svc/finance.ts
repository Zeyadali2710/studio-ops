import type { Sql, Tx } from '../db.ts';
import { demoEnabled } from '../demo-adapter/index.ts';
import { audit, digest, sha256 } from '../db.ts';
import { forecast12m, valuation, type Assumptions, type Period as FcPeriod } from '../finance.ts';
import { saveArtifact } from '../engineering.ts';
import { BankBalanceInput, VerifyBalanceInput, RevenueInput, LiabilityInput, SettleLiabilityInput, ScheduledExpenseInput, CancelScheduledInput, ScenarioInput, ValuationInput, AssignExceptionInput, AddEvidenceInput, ExportInput, type MoneyOverview } from '../contracts/finance.ts';
import { type Actor, SvcError, need, parse, idempotent, mapPg, toCsv } from './shared-b.ts';

/**
 * Finance backend. Every mutation: role-gated (founder or accountant), zod-parsed, idempotent on its key, audited in the same transaction.
 * Nothing here moves money or calls a provider. Distinctions are kept in the data: actual, estimate and verified are separate states, and
 * booking value (GMV) is a separate column from platform revenue, never summed with it.
 */
const FIN: Actor['role'][] = ['founder', 'accountant'];
const n = (v: unknown) => Number(v ?? 0);
const BANK_STALE_DAYS = 7;

// ------------------------------------------------------------------ bank balances
export async function recordBankBalance(sql: Sql, a: Actor, raw: unknown) {
  need(a, FIN); const i = parse(BankBalanceInput, raw);
  return idempotent(sql, 'bank_balances', i.idempotencyKey, async (tx) => {
    const [row] = await tx<{ id: string }[]>`INSERT INTO bank_balances (account_label, source, as_of, amount_cents, note, recorded_by, idem_key)
      VALUES (${i.accountLabel}, ${i.source}, ${i.asOf}, ${i.amountCents}, ${i.note}, ${a.userId}, ${i.idempotencyKey}) RETURNING id`;
    await audit(tx, { actor: a.userId, action: 'finance.bank_balance_recorded', result: 'ok', resource: row!.id, detail: { asOf: i.asOf, source: i.source, role: a.role, verified: false } });
    return row!;
  });
}

/** Verification is a separate, named act against a statement; replaying it changes nothing and writes no second audit row. */
export async function verifyBankBalance(sql: Sql, a: Actor, raw: unknown) {
  need(a, FIN); const i = parse(VerifyBalanceInput, raw);
  try {
    return await sql.begin(async (tx) => {
      const [cur] = await tx<{ verified: boolean }[]>`SELECT verified FROM bank_balances WHERE id = ${i.id} FOR UPDATE`;
      if (!cur) throw new SvcError('not_found', 'no such balance');
      if (cur.verified) return { id: i.id, created: false };
      await tx`UPDATE bank_balances SET verified = true, verified_by = ${a.userId}, verified_at = now() WHERE id = ${i.id}`;
      await audit(tx, { actor: a.userId, action: 'finance.bank_balance_verified', result: 'ok', resource: i.id, detail: { role: a.role } });
      return { id: i.id, created: true };
    }) as { id: string; created: boolean };
  } catch (e) { return mapPg(e); }
}

// ------------------------------------------------------------------ revenue and liabilities
export async function recordRevenue(sql: Sql, a: Actor, raw: unknown) {
  need(a, FIN); const i = parse(RevenueInput, raw);
  return idempotent(sql, 'revenue_recognition', i.idempotencyKey, async (tx) => {
    const [row] = await tx<{ id: string }[]>`INSERT INTO revenue_recognition (period, platform_revenue_cents, basis, source, evidence_ref, recorded_by, idem_key)
      VALUES (${i.period}, ${i.platformRevenueCents}, ${i.basis}, ${i.source}, ${i.evidenceRef ?? null}, ${a.userId}, ${i.idempotencyKey}) RETURNING id`;
    await audit(tx, { actor: a.userId, action: 'finance.revenue_recorded', result: 'ok', resource: row!.id, detail: { period: i.period, basis: i.basis, source: i.source, cents: i.platformRevenueCents, role: a.role } });
    return row!;
  });
}

export async function recordLiability(sql: Sql, a: Actor, raw: unknown) {
  need(a, FIN); const i = parse(LiabilityInput, raw);
  return idempotent(sql, 'liabilities', i.idempotencyKey, async (tx) => {
    const [row] = await tx<{ id: string }[]>`INSERT INTO liabilities (kind, counterparty, amount_cents, due_on, basis, recorded_by, idem_key)
      VALUES (${i.kind}, ${i.counterparty}, ${i.amountCents}, ${i.dueOn ?? null}, ${i.basis}, ${a.userId}, ${i.idempotencyKey}) RETURNING id`;
    await audit(tx, { actor: a.userId, action: 'finance.liability_recorded', result: 'ok', resource: row!.id, detail: { kind: i.kind, cents: i.amountCents, basis: i.basis, role: a.role } });
    return row!;
  });
}

/** Marks a liability settled in the books. It does not pay anyone; the payment itself happens outside this system. */
export async function settleLiability(sql: Sql, a: Actor, raw: unknown) {
  need(a, FIN); const i = parse(SettleLiabilityInput, raw);
  try {
    return await sql.begin(async (tx) => {
      const [cur] = await tx<{ status: string }[]>`SELECT status FROM liabilities WHERE id = ${i.id} FOR UPDATE`;
      if (!cur) throw new SvcError('not_found', 'no such liability');
      if (cur.status === 'settled') return { id: i.id, created: false };
      if (cur.status !== 'open') throw new SvcError('conflict', `liability is ${cur.status}`);
      await tx`UPDATE liabilities SET status = 'settled', settled_at = now() WHERE id = ${i.id}`;
      await audit(tx, { actor: a.userId, action: 'finance.liability_settled', result: 'ok', resource: i.id, detail: { role: a.role } });
      return { id: i.id, created: true };
    }) as { id: string; created: boolean };
  } catch (e) { return mapPg(e); }
}

// ------------------------------------------------------------------ money overview (actual vs GMV vs liabilities)
const SOURCE_RANK = `CASE source WHEN 'stripe_application_fee' THEN 1 WHEN 'ledger_commission' THEN 2 WHEN 'manual_statement' THEN 3 ELSE 4 END`;

export async function monthRows(sql: Sql, o: { from?: string; to?: string; limit?: number } = {}): Promise<MoneyOverview['months']> {
  const from = o.from?.slice(0, 7) ?? '0000-00', to = o.to?.slice(0, 7) ?? '9999-99';
  const flows = await sql<Record<string, any>[]>`SELECT * FROM v_money_monthly WHERE period BETWEEN ${from} AND ${to} ORDER BY period DESC LIMIT ${o.limit ?? 24}`;
  // One revenue figure per month: the highest-ranked source, so two records for the same month are never added together.
  const rev = await sql<{ period: string; platform_revenue_cents: string; basis: string }[]>`SELECT DISTINCT ON (period) period, platform_revenue_cents::text, basis
    FROM revenue_recognition WHERE period BETWEEN ${from} AND ${to} ORDER BY period, (basis = 'actual') DESC, ${sql.unsafe(SOURCE_RANK)}`;
  const byPeriod = new Map(rev.map((r) => [r.period, r]));
  const periods = new Set([...flows.map((f) => f.period as string), ...rev.map((r) => r.period)]);
  const flow = new Map(flows.map((f) => [f.period as string, f]));
  return [...periods].sort().reverse().slice(0, o.limit ?? 24).map((p) => {
    const f = flow.get(p); const r = byPeriod.get(p);
    return {
      period: p, bookingValueCents: n(f?.booking_value_cents), refundsCents: n(f?.refunds_cents), disputesCents: n(f?.disputes_cents), processorFeesCents: n(f?.processor_fees_cents), payoutsCents: n(f?.payouts_cents),
      platformRevenueCents: r ? n(r.platform_revenue_cents) : null, platformRevenueBasis: (r ? (r.basis === 'actual' ? 'actual' : 'estimate') : 'unrecorded') as 'actual' | 'estimate' | 'unrecorded',
    };
  });
}

export async function moneyOverview(sql: Sql, a: Actor, today = new Date()): Promise<MoneyOverview> {
  need(a, FIN);
  const [b] = await sql<{ amount_cents: string; as_of: string; account_label: string; verified: boolean }[]>`SELECT amount_cents::text, as_of::text, account_label, verified FROM bank_balances ORDER BY as_of DESC, verified DESC, created_at DESC LIMIT 1`;
  const lia = await sql<{ kind: string; c: string }[]>`SELECT kind, sum(amount_cents)::text c FROM liabilities WHERE status = 'open' GROUP BY 1`;
  const [cnt] = await sql<{ k: number }[]>`SELECT count(*)::int k FROM liabilities WHERE status = 'open'`;
  const stale = b ? (+today - Date.parse(b.as_of)) / 86_400_000 > BANK_STALE_DAYS : false;
  return {
    bank: b ? { state: b.verified ? 'verified' : 'unverified', balanceCents: n(b.amount_cents), asOf: b.as_of, accountLabel: b.account_label, stale } : { state: 'none', balanceCents: null, asOf: null, accountLabel: null, stale: false },
    bankFeed: { connected: false, needs: 'A bank feed provider (for example Basiq or Plaid, with read-only access to the operating account). Until then balances are typed in from a statement.' },
    months: await monthRows(sql, { limit: 12 }),
    liabilities: { openCents: lia.reduce((s, r) => s + n(r.c), 0), byKind: Object.fromEntries(lia.map((r) => [r.kind, n(r.c)])), count: cnt!.k },
    definitions: {
      bookingValue: 'Booking value (GMV): what customers paid for bookings, most of which belongs to salons. It is not Studio revenue and not cash.',
      platformRevenue: 'Platform revenue: Studio commission only. An estimate is labelled as one and never shown as an actual.',
      liabilities: 'Liabilities: recorded amounts Studio owes or holds for others (salon payables, refunds, tax). Kept apart from revenue.',
    },
  };
}

// ------------------------------------------------------------------ scheduled expenses
const addDays = (d: string, k: number) => new Date(Date.parse(d) + k * 86_400_000).toISOString().slice(0, 10);
function addMonths(anchor: string, k: number): string {
  const [y, m, day] = anchor.split('-').map(Number) as [number, number, number];
  const t = m - 1 + k; const yy = y + Math.floor(t / 12); const mm = ((t % 12) + 12) % 12;
  const last = new Date(Date.UTC(yy, mm + 1, 0)).getUTCDate(); // clamp 31 Jan + 1 month to 28/29 Feb, always counting from the anchor day
  return `${yy}-${String(mm + 1).padStart(2, '0')}-${String(Math.min(day, last)).padStart(2, '0')}`;
}
/** Dates (inclusive) on which a scheduled expense falls within [from, to]. */
export function occurrences(e: { dueOn: string; recurrence: string }, from: string, to: string): string[] {
  const out: string[] = [];
  for (let k = 0; k < 800; k++) {
    const d = e.recurrence === 'once' ? e.dueOn : e.recurrence === 'weekly' ? addDays(e.dueOn, 7 * k) : addMonths(e.dueOn, k * (e.recurrence === 'monthly' ? 1 : e.recurrence === 'quarterly' ? 3 : 12));
    if (d > to) break;
    if (d >= from) out.push(d);
    if (e.recurrence === 'once') break;
  }
  return out;
}

export async function scheduleExpense(sql: Sql, a: Actor, raw: unknown) {
  need(a, FIN); const i = parse(ScheduledExpenseInput, raw);
  return idempotent(sql, 'scheduled_expenses', i.idempotencyKey, async (tx) => {
    const [row] = await tx<{ id: string }[]>`INSERT INTO scheduled_expenses (vendor, category, amount_cents, due_on, recurrence, created_by, idem_key)
      VALUES (${i.vendor}, ${i.category}, ${i.amountCents}, ${i.dueOn}, ${i.recurrence}, ${a.userId}, ${i.idempotencyKey}) RETURNING id`;
    await audit(tx, { actor: a.userId, action: 'finance.expense_scheduled', result: 'ok', resource: row!.id, detail: { vendor: i.vendor, cents: i.amountCents, dueOn: i.dueOn, recurrence: i.recurrence, role: a.role } });
    return row!;
  });
}
export async function cancelScheduledExpense(sql: Sql, a: Actor, raw: unknown) {
  need(a, FIN); const i = parse(CancelScheduledInput, raw);
  try {
    return await sql.begin(async (tx) => {
      const [cur] = await tx<{ status: string }[]>`SELECT status FROM scheduled_expenses WHERE id = ${i.id} FOR UPDATE`;
      if (!cur) throw new SvcError('not_found', 'no such scheduled expense');
      if (cur.status === 'cancelled') return { id: i.id, created: false };
      if (cur.status === 'paid') throw new SvcError('conflict', 'already paid');
      await tx`UPDATE scheduled_expenses SET status = 'cancelled' WHERE id = ${i.id}`;
      await audit(tx, { actor: a.userId, action: 'finance.expense_cancelled', result: 'ok', resource: i.id, detail: { role: a.role } });
      return { id: i.id, created: true };
    }) as { id: string; created: boolean };
  } catch (e) { return mapPg(e); }
}

export async function upcomingExpenses(sql: Sql, a: Actor, o: { from?: string; days?: number } = {}) {
  need(a, FIN);
  const from = o.from ?? new Date().toISOString().slice(0, 10); const to = addDays(from, o.days ?? 30);
  const rows = await sql<{ id: string; vendor: string; category: string; amount_cents: number; due_on: string; recurrence: string }[]>`SELECT id, vendor, category, amount_cents, due_on::text, recurrence FROM scheduled_expenses WHERE status = 'scheduled'`;
  const items = rows.flatMap((r) => occurrences({ dueOn: r.due_on, recurrence: r.recurrence }, from, to).map((date) => ({ id: r.id, vendor: r.vendor, category: r.category, amountCents: r.amount_cents, date, recurrence: r.recurrence }))).sort((x, y) => x.date.localeCompare(y.date));
  return { from, to, items, totalCents: items.reduce((s, x) => s + x.amountCents, 0), basis: 'scheduled' as const };
}

// ------------------------------------------------------------------ named forecast scenarios
export const resolveAssumptions = (base: Assumptions, overrides: Record<string, number>): Assumptions => ({ ...base, ...overrides } as Assumptions);

export async function createScenario(sql: Sql, a: Actor, raw: unknown) {
  need(a, FIN); const i = parse(ScenarioInput, raw);
  return idempotent(sql, 'forecast_scenarios', i.idempotencyKey, async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtext(${'scenario:' + i.name}))`;
    const [base] = i.assumptionVersion
      ? await tx<{ version: number; body: Assumptions }[]>`SELECT version, body FROM forecast_assumptions WHERE version = ${i.assumptionVersion}`
      : await tx<{ version: number; body: Assumptions }[]>`SELECT version, body FROM forecast_assumptions ORDER BY version DESC LIMIT 1`;
    if (!base) throw new SvcError('not_found', 'no forecast assumption version to base the scenario on');
    const resolved = resolveAssumptions(base.body, i.overrides);
    const result = forecast12m(resolved, i.startMonth);
    const [v] = await tx<{ v: number }[]>`SELECT COALESCE(max(version), 0)::int + 1 AS v FROM forecast_scenarios WHERE name = ${i.name}`;
    const [row] = await tx<{ id: string; version: number }[]>`INSERT INTO forecast_scenarios (name, version, assumption_version, overrides, assumptions, start_month, result, result_digest, note, created_by, idem_key)
      VALUES (${i.name}, ${v!.v}, ${base.version}, ${tx.json(i.overrides as never)}, ${tx.json(resolved as never)}, ${i.startMonth}, ${tx.json(result as never)}, ${digest(result)}, ${i.note}, ${a.userId}, ${i.idempotencyKey}) RETURNING id, version`;
    await audit(tx, { actor: a.userId, action: 'finance.scenario_created', result: 'ok', resource: row!.id, detail: { name: i.name, version: row!.version, assumptionVersion: base.version, overrides: i.overrides, role: a.role } });
    return row!;
  });
}

export async function listScenarios(sql: Sql, a: Actor) {
  need(a, FIN);
  const rows = await sql<{ id: string; name: string; version: number; assumption_version: number; overrides: Record<string, number>; assumptions: Assumptions; start_month: string; result: { periods: FcPeriod[]; runwayMonth: number | null }; result_digest: string; note: string; created_by: string; created_at: Date }[]>`SELECT id, name, version, assumption_version, overrides, assumptions, start_month, result, result_digest, note, created_by, created_at FROM forecast_scenarios ORDER BY name, version DESC`;
  return rows.map((r) => ({ ...r, reproducible: digest(forecast12m(r.assumptions, r.start_month)) === r.result_digest, estimate: { annualRevenueCents: r.result.periods.reduce((s, p) => s + p.revenueCents, 0), runwayMonth: r.result.runwayMonth, basis: 'estimate' as const } }));
}

// ------------------------------------------------------------------ valuation history
export async function recordValuation(sql: Sql, a: Actor, raw: unknown) {
  need(a, FIN); const i = parse(ValuationInput, raw);
  return idempotent(sql, 'valuation_history', `${i.idempotencyKey}:revenue_multiple`, async (tx) => {
    const [sc] = i.scenarioId
      ? await tx<{ id: string; name: string; version: number; result: { periods: FcPeriod[] } }[]>`SELECT id, name, version, result FROM forecast_scenarios WHERE id = ${i.scenarioId}`
      : await tx<{ id: string; name: string; version: number; result: { periods: FcPeriod[] } }[]>`SELECT id, name, version, result FROM forecast_scenarios WHERE name = 'base' ORDER BY version DESC LIMIT 1`;
    if (!sc) throw new SvcError('not_found', 'no scenario to value; create a scenario first');
    const v = valuation(sc.result.periods, { asOf: i.asOf, multiples: i.multiples ? { ...i.multiples } : undefined });
    const dcf = v.dcf.map((d) => d.valueCents).sort((x, y) => x - y);
    const inputs = { scenario: { id: sc.id, name: sc.name, version: sc.version }, multiples: v.revenueMultiple.multiples, discountRates: v.dcf.map((d) => d.rate), annualRevenueCents: v.annualRevenueCents, annualContributionCents: v.annualContributionCents, basis: 'estimate' };
    const ins = (method: string, lo: number, mid: number, hi: number, key: string) => tx<{ id: string }[]>`INSERT INTO valuation_history (as_of, scenario_id, method, low_cents, mid_cents, high_cents, data_quality, missing_evidence, inputs, created_by, idem_key)
      VALUES (${i.asOf}, ${sc.id}, ${method}, ${lo}, ${mid}, ${hi}, ${v.dataQuality}, ${tx.json(v.missingEvidence as never)}, ${tx.json(inputs as never)}, ${a.userId}, ${key}) RETURNING id`;
    const [rm] = await ins('revenue_multiple', v.revenueMultiple.lowCents, v.revenueMultiple.midCents, v.revenueMultiple.highCents, `${i.idempotencyKey}:revenue_multiple`);
    const [dc] = await ins('dcf', dcf[0]!, dcf[1]!, dcf[2]!, `${i.idempotencyKey}:dcf`);
    await audit(tx, { actor: a.userId, action: 'finance.valuation_recorded', result: 'ok', resource: rm!.id, detail: { asOf: i.asOf, scenario: sc.id, dcfId: dc!.id, dataQuality: v.dataQuality, role: a.role } });
    return rm!;
  });
}
export async function listValuations(sql: Sql, a: Actor) {
  need(a, FIN);
  return sql<{ id: string; as_of: string; method: string; low_cents: string; mid_cents: string; high_cents: string; data_quality: string; missing_evidence: string[]; inputs: any; created_by: string; created_at: Date }[]>`SELECT id, as_of::text, method, low_cents::text, mid_cents::text, high_cents::text, data_quality, missing_evidence, inputs, created_by, created_at FROM valuation_history ORDER BY as_of DESC, created_at DESC, method LIMIT 100`;
}

// ------------------------------------------------------------------ reconciliation exceptions: owner and evidence
async function exceptionCase(tx: Tx, id: string, role: Actor['role']) {
  const [c] = await tx<{ id: string; kind: string; sensitivity: string }[]>`SELECT id, kind, sensitivity FROM cases WHERE id = ${id} FOR UPDATE`;
  if (!c || c.kind !== 'finance_exception' || (c.sensitivity === 'restricted' && role !== 'founder')) throw new SvcError('not_found', 'not a finance exception');
}

/** Assigning replaces the current owner and keeps the earlier rows as history. */
export async function assignException(sql: Sql, a: Actor, raw: unknown) {
  need(a, FIN); const i = parse(AssignExceptionInput, raw);
  return idempotent(sql, 'exception_assignments', i.idempotencyKey, async (tx) => {
    await exceptionCase(tx, i.caseId, a.role);
    await tx`SELECT pg_advisory_xact_lock(hashtext(${'exc:' + i.caseId}))`;
    await tx`UPDATE exception_assignments SET is_current = false WHERE case_id = ${i.caseId} AND is_current`;
    const [row] = await tx<{ id: string }[]>`INSERT INTO exception_assignments (case_id, assignee, due_on, note, assigned_by, idem_key)
      VALUES (${i.caseId}, ${i.assignee}, ${i.dueOn ?? null}, ${i.note}, ${a.userId}, ${i.idempotencyKey}) RETURNING id`;
    await audit(tx, { actor: a.userId, action: 'finance.exception_assigned', result: 'ok', caseId: i.caseId, resource: row!.id, detail: { assignee: i.assignee, dueOn: i.dueOn ?? null, role: a.role } });
    return row!;
  });
}

/** Evidence is content-addressed per case: attaching the same item twice returns the first row. Pasted content goes to the artifact store. */
export async function addExceptionEvidence(sql: Sql, a: Actor, raw: unknown) {
  need(a, FIN); const i = parse(AddEvidenceInput, raw);
  const dg = sha256(JSON.stringify([i.kind, i.description, i.ref ?? '', i.content ?? '']));
  try {
    return await sql.begin(async (tx) => {
      await tx`SELECT pg_advisory_xact_lock(hashtext(${`evidence:${i.caseId}:${dg}`}))`;
      await exceptionCase(tx, i.caseId, a.role);
      const [ex] = await tx<{ id: string }[]>`SELECT id FROM exception_evidence WHERE case_id = ${i.caseId} AND digest = ${dg}`;
      if (ex) return { row: ex, created: false };
      const artifactId = i.content ? await saveArtifact(tx, { caseId: i.caseId, kind: 'finance.evidence', body: i.content }) : null;
      const [row] = await tx<{ id: string }[]>`INSERT INTO exception_evidence (case_id, kind, description, ref, artifact_id, added_by, digest)
        VALUES (${i.caseId}, ${i.kind}, ${i.description}, ${i.ref ?? null}, ${artifactId}, ${a.userId}, ${dg}) RETURNING id`;
      await audit(tx, { actor: a.userId, action: 'finance.exception_evidence_added', result: 'ok', caseId: i.caseId, resource: row!.id, detail: { kind: i.kind, artifactId, role: a.role } });
      return { row: row!, created: true };
    }) as { row: { id: string }; created: boolean };
  } catch (e) { return mapPg(e); }
}

export async function exceptionDetail(sql: Sql, a: Actor, caseId: string) {
  need(a, FIN);
  const [hid] = await sql`SELECT 1 FROM cases WHERE id = ${caseId} AND sensitivity = 'restricted' AND ${a.role !== 'founder'}`;
  if (hid) return { assignment: null, history: [], evidence: [] }; // restricted case: no owner or evidence leaks to non-founders
  const [assignment] = await sql<{ id: string; assignee: string; due_on: string | null; note: string; assigned_by: string; created_at: Date }[]>`SELECT id, assignee, due_on::text, note, assigned_by, created_at FROM exception_assignments WHERE case_id = ${caseId} AND is_current`;
  const history = await sql<{ assignee: string; assigned_by: string; created_at: Date }[]>`SELECT assignee, assigned_by, created_at FROM exception_assignments WHERE case_id = ${caseId} ORDER BY created_at DESC`;
  const evidence = await sql<{ id: string; kind: string; description: string; ref: string | null; artifact_id: string | null; added_by: string; created_at: Date }[]>`SELECT id, kind, description, ref, artifact_id, added_by, created_at FROM exception_evidence WHERE case_id = ${caseId} ORDER BY created_at`;
  return { assignment: assignment ?? null, history, evidence };
}

// ------------------------------------------------------------------ report exports
async function reportRows(tx: Tx, report: string, role: Actor['role'], from?: string, to?: string): Promise<{ cols: string[]; rows: Record<string, unknown>[] }> {
  const lo = from ?? '0001-01-01', hi = to ?? '9999-12-31';
  switch (report) {
    case 'money_monthly': {
      const m = await monthRows(tx as Sql, { from, to, limit: 600 });
      return { cols: ['period', 'booking_value_cents', 'refunds_cents', 'disputes_cents', 'processor_fees_cents', 'payouts_cents', 'platform_revenue_cents', 'platform_revenue_basis'],
        rows: m.map((r) => ({ period: r.period, booking_value_cents: r.bookingValueCents, refunds_cents: r.refundsCents, disputes_cents: r.disputesCents, processor_fees_cents: r.processorFeesCents, payouts_cents: r.payoutsCents, platform_revenue_cents: r.platformRevenueCents ?? '', platform_revenue_basis: r.platformRevenueBasis })) };
    }
    case 'bank_balances': return { cols: ['account_label', 'source', 'as_of', 'amount_cents', 'verified', 'verified_by', 'recorded_by'], rows: await tx`SELECT account_label, source, as_of::text, amount_cents::int8 AS amount_cents, verified, verified_by, recorded_by FROM bank_balances WHERE as_of BETWEEN ${lo} AND ${hi} ORDER BY as_of` as never };
    case 'scheduled_expenses': return { cols: ['vendor', 'category', 'amount_cents', 'due_on', 'recurrence', 'status'], rows: await tx`SELECT vendor, category, amount_cents, due_on::text, recurrence, status FROM scheduled_expenses WHERE due_on BETWEEN ${lo} AND ${hi} ORDER BY due_on` as never };
    case 'expenses': return { cols: ['vendor', 'category', 'amount_cents', 'incurred_on', 'source'], rows: await tx`SELECT vendor, category, amount_cents, incurred_on::text, source FROM expenses WHERE incurred_on BETWEEN ${lo} AND ${hi} AND (${demoEnabled()} OR NOT demo) ORDER BY incurred_on` as never };
    case 'reconciliation_exceptions': return { cols: ['case_id', 'title', 'status', 'type', 'difference_cents', 'assignee', 'created_at'], rows: await tx`SELECT c.id AS case_id, c.title, c.status, c.data->>'type' AS type, c.data->>'differenceCents' AS difference_cents, a.assignee, c.created_at, c.sensitivity
      FROM cases c LEFT JOIN exception_assignments a ON a.case_id = c.id AND a.is_current WHERE c.kind = 'finance_exception' AND (${role === 'founder'} OR c.sensitivity <> 'restricted') AND (${demoEnabled()} OR NOT c.demo) AND c.created_at::date BETWEEN ${lo} AND ${hi} ORDER BY c.created_at` as never };
    default: return { cols: ['name', 'version', 'assumption_version', 'start_month', 'basis', 'annual_revenue_cents', 'result_digest', 'created_by', 'created_at'], rows: (await tx<{ name: string; version: number; assumption_version: number; start_month: string; result: { periods: FcPeriod[] }; result_digest: string; created_by: string; created_at: Date }[]>`SELECT name, version, assumption_version, start_month, result, result_digest, created_by, created_at FROM forecast_scenarios WHERE created_at::date BETWEEN ${lo} AND ${hi} ORDER BY name, version`)
      .map((r) => ({ name: r.name, version: r.version, assumption_version: r.assumption_version, start_month: r.start_month, basis: 'estimate', annual_revenue_cents: r.result.periods.reduce((s, p) => s + p.revenueCents, 0), result_digest: r.result_digest, created_by: r.created_by, created_at: r.created_at })) };
  }
}

/** Builds the CSV synchronously and records the job as done with its artifact and digest. A replayed key returns the same job and file. */
export async function exportReport(sql: Sql, a: Actor, raw: unknown) {
  need(a, FIN); const i = parse(ExportInput, raw);
  if (i.from && i.to && i.from > i.to) throw new SvcError('invalid', 'from is after to');
  return idempotent(sql, 'report_exports', i.idempotencyKey, async (tx) => {
    const { cols, rows } = await reportRows(tx, i.report, a.role, i.from, i.to);
    const body = toCsv(cols, rows);
    const classification = rows.some((r) => r.sensitivity === 'restricted') ? 'restricted' : 'internal'; // a founder export holding restricted titles stays founder-only
    const artifactId = await saveArtifact(tx, { kind: 'report.csv', body, classification });
    const [row] = await tx<{ id: string; artifact_id: string }[]>`INSERT INTO report_exports (report, params, status, artifact_id, row_count, sha256, requested_by, idem_key, completed_at)
      VALUES (${i.report}, ${tx.json({ from: i.from ?? null, to: i.to ?? null } as never)}, 'done', ${artifactId}, ${rows.length}, ${sha256(body)}, ${a.userId}, ${i.idempotencyKey}, now()) RETURNING id, artifact_id`;
    await audit(tx, { actor: a.userId, action: 'finance.report_exported', result: 'ok', resource: row!.id, detail: { report: i.report, rows: rows.length, artifactId, role: a.role } });
    return row!;
  });
}
export async function listExports(sql: Sql, a: Actor) {
  need(a, FIN);
  return sql<{ id: string; report: string; params: any; status: string; artifact_id: string | null; row_count: number | null; requested_by: string; created_at: Date }[]>`SELECT id, report, params, status, artifact_id, row_count, requested_by, created_at FROM report_exports ORDER BY created_at DESC LIMIT 50`;
}
