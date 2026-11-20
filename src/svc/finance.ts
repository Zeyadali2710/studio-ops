import { z } from 'zod';
import type { Sql, Tx } from '../db.ts';
import { demoEnabled } from '../demo-adapter/index.ts';
import { audit, digest, sha256 } from '../db.ts';
import { forecast12m, valuation, type Assumptions, type Period as FcPeriod } from '../finance.ts';
import { saveArtifact } from '../engineering.ts';
import { BankBalanceInput, VerifyBalanceInput, RevenueInput, LiabilityInput, SettleLiabilityInput, ScheduledExpenseInput, CancelScheduledInput, ScenarioInput, ValuationInput, AssignExceptionInput, AddEvidenceInput, ExportInput, type MoneyOverview } from '../contracts/finance.ts';
import { type Actor, SvcError, need, parse, idempotent, mapPg, toCsv } from './shared-b.ts';
import { fetchStripeList, type StripeFetcher } from '../stripe.ts';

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

// ------------------------------------------------------------------ Stripe commission actuals (application fees)
export interface CommissionResult { status: 'ok' | 'unavailable' | 'failed'; reason?: string; periods?: number; changed?: number }
interface FeeTxn { id: string; amount: number; currency: string; created: number; type: string }

/**
 * Read-only. Platform commission actuals from Stripe balance transactions of type application_fee, less application_fee_refund, per UTC month
 * (AUD only), upserted into revenue_recognition as source stripe_application_fee, basis actual. Months with no fee items are never written
 * as zero. A key without balance-transaction read access returns "unavailable"; nothing throws.
 */
export async function syncApplicationFees(sql: Sql, o: { key?: string; fetcher?: StripeFetcher; now?: Date; months?: number } = {}): Promise<CommissionResult> {
  const key = o.key ?? process.env.STRIPE_RESTRICTED_KEY;
  if (!key) return { status: 'unavailable', reason: 'STRIPE_RESTRICTED_KEY is not set' };
  const now = o.now ?? new Date();
  const gte = Math.floor(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - ((o.months ?? 6) - 1), 1) / 1000);
  const net = new Map<string, { cents: number; items: number }>();
  let complete = true;
  for (const type of ['application_fee', 'application_fee_refund']) {
    const r = await fetchStripeList<FeeTxn>(key, 'balance_transactions', { type, 'created[gte]': String(gte) }, o.fetcher);
    if (!r.ok) return { status: r.permission ? 'unavailable' : 'failed', reason: r.permission ? `the Stripe key cannot read balance transactions (${r.message})` : r.message };
    complete &&= r.complete;
    for (const t of r.data) {
      if (t.currency.toLowerCase() !== 'aud' || !Number.isSafeInteger(t.amount)) continue;
      const p = new Date(t.created * 1000).toISOString().slice(0, 7);
      const cur = net.get(p) ?? { cents: 0, items: 0 };
      net.set(p, { cents: cur.cents + t.amount, items: cur.items + 1 }); // refunds carry negative amounts
    }
  }
  const periods = [...net.keys()].sort();
  if (!complete) periods.shift(); // newest first: an incomplete window truncates the oldest month, so it is not written
  const thisMonth = now.toISOString().slice(0, 7);
  try {
    const changed = await sql.begin(async (tx) => {
      const done: { period: string; cents: number }[] = [];
      for (const period of periods) {
        const { cents, items } = net.get(period)!;
        if (cents < 0) continue; // refunds exceed fees in the window: leave to a human, the column cannot hold a negative
        const evidence = `Stripe balance_transactions application_fee less refunds, ${items} items${period === thisMonth ? `, month to ${now.toISOString().slice(0, 10)}` : ''}`;
        const w = await tx`INSERT INTO revenue_recognition (period, platform_revenue_cents, basis, source, evidence_ref, recorded_by, idem_key)
          VALUES (${period}, ${cents}, 'actual', 'stripe_application_fee', ${evidence}, 'finance.stripe_sync', ${`stripe_application_fee:${period}`})
          ON CONFLICT (period, source) DO UPDATE SET platform_revenue_cents = EXCLUDED.platform_revenue_cents, evidence_ref = EXCLUDED.evidence_ref
          WHERE revenue_recognition.platform_revenue_cents IS DISTINCT FROM EXCLUDED.platform_revenue_cents`;
        if (w.count) done.push({ period, cents });
      }
      if (done.length) await audit(tx, { actor: 'finance.stripe_sync', action: 'finance.commission_synced', result: 'ok', detail: { periods: done } });
      return done.length;
    });
    return { status: 'ok', periods: periods.length, changed };
  } catch (e) { return { status: 'failed', reason: String((e as Error).message ?? e).slice(0, 200) }; }
}

// ------------------------------------------------------------------ bank statement import (CSV or OFX, no provider)
export interface StatementLine { occurredOn: string; amountCents: number; description: string; reference: string | null }

function csvRows(text: string): string[][] {
  const rows: string[][] = []; let row: string[] = []; let cell = ''; let q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (q) { if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(cell.trim()); cell = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cell.trim()); if (row.some((x) => x)) rows.push(row); row = []; cell = ''; }
    else cell += c;
  }
  row.push(cell.trim()); if (row.some((x) => x)) rows.push(row);
  return rows;
}
function toCents(v: string): number | null {
  let t = v.replace(/[$,\s]/g, ''); let neg = false;
  if (/^\(.*\)$/.test(t)) { neg = true; t = t.slice(1, -1); }
  const m = /^([+-])?(\d+)(?:\.(\d{1,2}))?$/.exec(t); if (!m) return null;
  const c = Number(m[2]) * 100 + Number(((m[3] ?? '') + '00').slice(0, 2));
  return Number.isSafeInteger(c) ? (neg !== (m[1] === '-') ? -c : c) : null;
}
function toDate(v: string): string | null {
  const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(v); const au = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(v);
  const s = iso ? `${iso[1]}-${iso[2]}-${iso[3]}` : au ? `${au[3]}-${au[2]!.padStart(2, '0')}-${au[1]!.padStart(2, '0')}` : null;
  return s && !Number.isNaN(Date.parse(s)) && new Date(s).toISOString().slice(0, 10) === s ? s : null;
}

/** CSV headers (any order): date, amount (or debit and credit), description, reference. Dates YYYY-MM-DD or DD/MM/YYYY. One bad row rejects the file. */
export function parseStatementCsv(text: string): { lines: StatementLine[]; errors: string[] } {
  const [head, ...rows] = csvRows(text); const errors: string[] = []; const lines: StatementLine[] = [];
  const h = (head ?? []).map((x) => x.toLowerCase());
  const at = (...names: string[]) => h.findIndex((x) => names.includes(x));
  const [iD, iA, iDr, iCr, iDesc, iRef] = [at('date', 'posted', 'transaction date'), at('amount'), at('debit'), at('credit'), at('description', 'memo', 'details', 'narrative'), at('reference', 'ref', 'id', 'fitid', 'transaction id')];
  if (iD < 0 || (iA < 0 && iDr < 0 && iCr < 0)) return { lines, errors: ['header must include date and amount (or debit and credit)'] };
  rows.forEach((c, i) => {
    const date = toDate(c[iD] ?? '');
    const cents = iA >= 0 ? toCents(c[iA] ?? '') : (() => { const cr = c[iCr] ? toCents(c[iCr]!) : 0; const dr = c[iDr] ? toCents(c[iDr]!) : 0; return cr == null || dr == null ? null : cr - Math.abs(dr); })();
    if (!date) errors.push(`row ${i + 2}: date must be YYYY-MM-DD or DD/MM/YYYY`);
    else if (cents == null || cents === 0) errors.push(`row ${i + 2}: amount must be a non-zero decimal with at most 2 places`);
    else lines.push({ occurredOn: date, amountCents: cents, description: (c[iDesc] ?? '').slice(0, 300), reference: (c[iRef] ?? '').slice(0, 120) || null });
  });
  return { lines, errors };
}

/** OFX 1.x (SGML) or 2.x (XML): one line per STMTTRN (DTPOSTED, TRNAMT, FITID, NAME/MEMO). Balances in the file are not read. */
export function parseStatementOfx(text: string): { lines: StatementLine[]; errors: string[] } {
  const errors: string[] = []; const lines: StatementLine[] = [];
  const blocks = [...text.matchAll(/<STMTTRN>([\s\S]*?)(?:<\/STMTTRN>|(?=<STMTTRN>)|<\/BANKTRANLIST>|$)/gi)].map((m) => m[1]!);
  if (!blocks.length) return { lines, errors: ['no transactions (STMTTRN) found in the OFX file'] };
  const tag = (b: string, t: string) => new RegExp(`<${t}>([^<\\r\\n]*)`, 'i').exec(b)?.[1]?.trim() ?? '';
  blocks.forEach((b, i) => {
    const d = tag(b, 'DTPOSTED').slice(0, 8); const date = /^\d{8}$/.test(d) ? toDate(`${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}`) : null;
    const cents = toCents(tag(b, 'TRNAMT'));
    if (!date) errors.push(`transaction ${i + 1}: DTPOSTED is not a date`);
    else if (cents == null || cents === 0) errors.push(`transaction ${i + 1}: TRNAMT must be a non-zero decimal with at most 2 places`);
    else lines.push({ occurredOn: date, amountCents: cents, description: [tag(b, 'NAME'), tag(b, 'MEMO')].filter(Boolean).join(' ').slice(0, 300), reference: tag(b, 'FITID').slice(0, 120) || null });
  });
  return { lines, errors };
}

export const parseStatement = (text: string) => /<OFX|<STMTTRN>/i.test(text) ? { format: 'ofx' as const, ...parseStatementOfx(text) } : { format: 'csv' as const, ...parseStatementCsv(text) };

/** Same line in the same account hashes the same; genuinely repeated identical lines in one file are told apart by their order. */
export function statementHashes(account: string, lines: StatementLine[]): string[] {
  const seen = new Map<string, number>();
  return lines.map((l) => {
    const base = [account.toLowerCase(), l.occurredOn, l.amountCents, l.description.toLowerCase().replace(/\s+/g, ' '), l.reference ?? ''].join('|');
    const k = seen.get(base) ?? 0; seen.set(base, k + 1);
    return sha256(`${base}#${k}`);
  });
}

const BankImportInput = z.object({ text: z.string().min(1).max(1_500_000), account: z.string().trim().min(1).max(80).default('Operating account') });
const MAX_STATEMENT_LINES = 2000;

/**
 * Founder or accountant. Parses a pasted CSV or OFX statement and adds only lines not seen before (by line hash, and never a second fin_lines
 * row for the same bank reference). Re-importing a file, or an overlapping one, changes nothing and writes no audit row. Reconciliation
 * reads these through fin_lines, source 'bank'. No bank-feed provider is involved.
 */
export async function importBankStatement(sql: Sql, a: Actor, raw: unknown) {
  need(a, FIN);
  const r = (raw ?? {}) as { text?: unknown; statement?: unknown; account?: unknown };
  const i = parse(BankImportInput, { text: r.text ?? r.statement, account: r.account || undefined });
  const p = parseStatement(i.text);
  if (p.errors.length || !p.lines.length || p.lines.length > MAX_STATEMENT_LINES) {
    const why = p.errors.length ? p.errors.slice(0, 5) : [p.lines.length ? `at most ${MAX_STATEMENT_LINES} lines per import` : 'no lines found'];
    await audit(sql, { actor: a.userId, action: 'finance.bank_statement_imported', result: 'rejected', detail: { format: p.format, errors: why, role: a.role } });
    throw new SvcError('invalid', why.join('; '));
  }
  const hashes = statementHashes(i.account, p.lines);
  try {
    return await sql.begin(async (tx) => {
      await tx`SELECT pg_advisory_xact_lock(hashtext('bank_statement_import'))`;
      const known = new Set((await tx<{ line_hash: string }[]>`SELECT line_hash FROM bank_statement_lines WHERE line_hash = ANY(${hashes})`).map((x) => x.line_hash));
      const refOf = (l: StatementLine, h: string) => l.reference ?? `bank:${h.slice(0, 16)}`;
      const kindOf = (l: StatementLine) => l.amountCents > 0 ? 'deposit' : 'withdrawal';
      const refs = p.lines.map((l, k) => refOf(l, hashes[k]!));
      const haveRef = new Set((await tx<{ k: string }[]>`SELECT ref || '|' || kind AS k FROM fin_lines WHERE source = 'bank' AND ref = ANY(${refs})`).map((x) => x.k));
      const fresh: { l: StatementLine; h: string; ref: string }[] = [];
      p.lines.forEach((l, k) => { const h = hashes[k]!; const ref = refs[k]!; const rk = `${ref}|${kindOf(l)}`; if (known.has(h) || haveRef.has(rk)) return; haveRef.add(rk); fresh.push({ l, h, ref }); });
      const counts = { format: p.format, rows: p.lines.length, inserted: fresh.length, skipped: p.lines.length - fresh.length };
      if (!fresh.length) return { id: 'none', changed: false, counts };
      const [imp] = await tx<{ id: string }[]>`INSERT INTO fin_imports (source, period, checksum, rows) VALUES ('bank', ${fresh[0]!.l.occurredOn.slice(0, 7)}, ${sha256(fresh.map((f) => f.h).sort().join('\n'))}, ${fresh.length})
        ON CONFLICT (source, checksum) DO UPDATE SET rows = EXCLUDED.rows RETURNING id`;
      for (const f of fresh) {
        const [fl] = await tx<{ id: string }[]>`INSERT INTO fin_lines (import_id, source, ref, kind, amount_cents, occurred_on) VALUES (${imp!.id}, 'bank', ${f.ref}, ${kindOf(f.l)}, ${f.l.amountCents}, ${f.l.occurredOn}) ON CONFLICT DO NOTHING RETURNING id`;
        await tx`INSERT INTO bank_statement_lines (line_hash, account, occurred_on, amount_cents, description, reference, fin_line_id, import_id, imported_by) VALUES (${f.h}, ${i.account}, ${f.l.occurredOn}, ${f.l.amountCents}, ${f.l.description}, ${f.l.reference}, ${fl?.id ?? null}, ${imp!.id}, ${a.userId}) ON CONFLICT DO NOTHING`;
      }
      await audit(tx, { actor: a.userId, action: 'finance.bank_statement_imported', result: 'ok', resource: imp!.id, detail: { ...counts, account: i.account, role: a.role } });
      return { id: imp!.id, changed: true, counts };
    }) as { id: string; changed: boolean; counts: { format: string; rows: number; inserted: number; skipped: number } };
  } catch (e) { return mapPg(e); }
}
