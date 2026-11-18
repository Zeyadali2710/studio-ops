/**
 * Finance demo data. Everything is derived from one deterministic line set so it reconciles:
 *  - Stripe payout = stripe charges + refunds + fees in its batch (fees and refunds are negative);
 *  - each payout has a bank deposit of the same amount, except one (the missing settlement exception);
 *  - the unverified bank balance = the verified opening balance + the sum of the demo bank deposit lines;
 *  - the 13-week and 12-month forecasts and the scenarios are computed by the real forecast functions from the demo assumption version.
 */
import { digest } from '../../src/db.ts';
import { ASSUMPTIONS_V1 } from '../../src/seed.ts';
import { reconcile, forecast13w, forecast12m, valuation, type Assumptions, type Line } from '../../src/finance.ts';
import { type Ctx, SRC, P, key, DAY, day, month, ago, json, mkCase } from './tag.ts';

export const DEMO_OPENING_CENTS = 1_200_000; // A$12,000.00 verified opening balance
const COMMISSION_BP = 1000;

export function buildLines(c: Ctx): { lines: Line[]; payoutRefs: string[]; missingSettlementRef: string } {
  const lines: Line[] = [];
  const amounts = [4500, 5500, 6200, 3800, 7000, 5200, 4800, 6500, 5900, 4100, 8800, 5500, 6100, 4700, 5300, 7400, 3900, 6800, 5000, 4400];
  const payoutRefs: string[] = [];
  let n = 0;
  for (let batch = 0; batch < 4; batch++) {
    let payout = 0;
    const payoutDay = day(c, -(21 - batch * 5)); // two days after the last charge in the batch: 21, 16, 11, 6 days ago
    for (let i = 0; i < 5; i++, n++) {
      const ref = `ch_demo_${String(n + 1).padStart(3, '0')}`;
      const on = day(c, -(27 - n)); // one charge per day, oldest first, never in the future
      const ledgerAmt = amounts[n]!;
      const stripeAmt = n === 6 ? ledgerAmt - 500 : ledgerAmt; // ch_demo_007: amount mismatch exception
      lines.push({ source: 'ledger', ref, kind: 'charge', amountCents: ledgerAmt, occurredOn: on });
      lines.push({ source: 'stripe', ref, kind: 'charge', amountCents: stripeAmt, occurredOn: on });
      const fee = -(Math.round(stripeAmt * 175 / 10_000) + 30);
      lines.push({ source: 'stripe', ref: `fee_demo_${String(n + 1).padStart(3, '0')}`, kind: 'fee', amountCents: fee, occurredOn: on });
      payout += stripeAmt + fee;
      if (n === 3) { // one refund, both sides agree
        lines.push({ source: 'ledger', ref: 're_demo_001', kind: 'refund', amountCents: -3800, occurredOn: on });
        lines.push({ source: 'stripe', ref: 're_demo_001', kind: 'refund', amountCents: -3800, occurredOn: on });
        payout -= 3800;
      }
    }
    const ref = `po_demo_${batch + 1}`;
    payoutRefs.push(ref);
    lines.push({ source: 'stripe', ref, kind: 'payout', amountCents: payout, occurredOn: payoutDay });
    if (batch !== 2) lines.push({ source: 'bank', ref, kind: 'settlement', amountCents: payout, occurredOn: payoutDay }); // po_demo_3 never lands: missing_settlement
  }
  // In the ledger but never sent to the processor: missing_at_processor.
  lines.push({ source: 'ledger', ref: 'ch_demo_missing', kind: 'charge', amountCents: 6000, occurredOn: day(c, -3) });
  return { lines, payoutRefs, missingSettlementRef: 'po_demo_3' };
}

export const bankDepositTotal = (lines: Line[]) => lines.filter((l) => l.source === 'bank').reduce((s, l) => s + l.amountCents, 0);

export async function seedFinance(c: Ctx): Promise<void> {
  const tx = c.tx;
  const { lines } = buildLines(c);
  const asOf = day(c, 0);

  // Import + lines (demo = true, so v_money_monthly ignores them; migration 023).
  const checksum = digest({ seed: SRC, kind: 'finance-lines', lines });
  const [imp] = await tx<{ id: string }[]>`INSERT INTO fin_imports (source, period, checksum, rows, demo) VALUES (${SRC}, ${month(c, 0)}, ${checksum}, ${lines.length}, true)
    ON CONFLICT (source, checksum) DO NOTHING RETURNING id`;
  if (imp) for (const l of lines) await tx`INSERT INTO fin_lines (import_id, source, ref, kind, amount_cents, occurred_on) VALUES (${imp.id}, ${l.source}, ${l.ref}, ${l.kind}, ${l.amountCents}, ${l.occurredOn}) ON CONFLICT DO NOTHING`;

  // Reconciliation by the real function; its exceptions become finance_exception cases.
  const recon = reconcile(lines, asOf);
  await tx`INSERT INTO financial_snapshots (kind, source_period, recon_status, assumption_version, body, demo)
    VALUES ('reconciliation', ${asOf}, ${recon.exceptions.length ? 'exceptions' : 'matched'}, 0, ${json(c, { ...recon, demoSeed: true })}, true)
    ON CONFLICT (kind, source_period, assumption_version) DO NOTHING`;
  for (const e of recon.exceptions) {
    const caseId = await mkCase(c, {
      k: `fin-exc-${e.type}-${e.ref}`, kind: 'finance_exception', dept: 'finance', owner: 'fin.lead', severity: Math.abs(e.differenceCents) >= 5000 ? 'P2' : 'P3',
      status: e.type === 'amount_mismatch' ? 'monitoring' : 'escalated', title: `${e.detail} (${e.ref})`, summary: `${e.type}: expected ${e.expectedCents}, actual ${e.actualCents}.`,
      data: { type: e.type, ref: e.ref, expectedCents: e.expectedCents, actualCents: e.actualCents, differenceCents: e.differenceCents, ageDays: e.ageDays },
      next: e.type === 'missing_settlement' ? 'Check the bank statement for the payout deposit' : 'Re-check after the next import', createdAgo: e.ageDays * DAY,
    });
    if (e.type === 'missing_settlement') {
      await tx`INSERT INTO exception_assignments (case_id, assignee, due_on, note, assigned_by, idem_key) VALUES (${caseId}, 'Demo Accountant', ${day(c, 4)}, ${P + 'Chase the bank for the deposit'}, ${SRC}, ${key('exc-assign', e.ref)}) ON CONFLICT DO NOTHING`;
      const note = `${P}Statement shows no deposit for ${e.ref}; bank contacted.`;
      await tx`INSERT INTO exception_evidence (case_id, kind, description, ref, added_by, digest) VALUES (${caseId}, 'statement', ${note}, ${'demo-statement-' + e.ref}, ${SRC}, ${digest({ caseId, note })}) ON CONFLICT DO NOTHING`;
      await tx`INSERT INTO exception_evidence (case_id, kind, description, added_by, digest) VALUES (${caseId}, 'note', ${P + 'Payout created by the processor; deposit expected within 3 business days.'}, ${SRC}, ${digest({ caseId, n: 2 })}) ON CONFLICT DO NOTHING`;
    }
  }

  // Bank balances: a verified opening balance, then the current unverified one that reconciles to the bank lines.
  const earliest = lines.map((l) => l.occurredOn).sort()[0]!;
  const openingOn = new Date(Date.parse(earliest) - DAY).toISOString().slice(0, 10);
  const current = DEMO_OPENING_CENTS + bankDepositTotal(lines);
  await tx`INSERT INTO bank_balances (account_label, source, as_of, amount_cents, verified, verified_by, verified_at, note, recorded_by, idem_key)
    VALUES (${P + 'Operating account'}, 'csv_statement', ${openingOn}, ${DEMO_OPENING_CENTS}, true, ${SRC}, ${ago(c, 20 * DAY)}, ${P + 'Opening balance confirmed against the statement'}, ${SRC}, ${key('bank', 'opening')}) ON CONFLICT DO NOTHING`;
  await tx`INSERT INTO bank_balances (account_label, source, as_of, amount_cents, verified, note, recorded_by, idem_key)
    VALUES (${P + 'Operating account'}, 'manual_statement', ${asOf}, ${current}, false, ${P + `Opening ${DEMO_OPENING_CENTS} + bank deposit lines ${bankDepositTotal(lines)}. Not yet verified against a statement.`}, ${SRC}, ${key('bank', 'current')}) ON CONFLICT DO NOTHING`;

  // Expenses (demo = true) for the previous and current month, plus scheduled expenses and liabilities.
  const exp: [string, string, number, number][] = [['Hosting', 'hosting', 6000, 0], ['Claude subscription', 'ai', 30000, 0], ['Domain renewal', 'hosting', 2200, 0], ['Contract designer', 'contractor', 45000, 0], ['Accounting software', 'software', 3500, 0]];
  const [{ n: haveExp }] = await tx<{ n: number }[]>`SELECT count(*)::int n FROM expenses WHERE source = ${SRC}`;
  if (!haveExp) for (const m of [-1, 0]) for (const [vendor, cat, cents] of exp)
    await tx`INSERT INTO expenses (vendor, category, amount_cents, incurred_on, source, demo) VALUES (${P + vendor}, ${cat}, ${cents}, ${m === 0 ? day(c, -2) : day(c, -32)}, ${SRC}, true)`;
  for (const [k, vendor, cat, cents, due, rec] of [
    ['hosting', 'Hosting', 'hosting', 6000, 5, 'monthly'], ['ai', 'Claude subscription', 'ai', 30000, 9, 'monthly'], ['insurance', 'Public liability insurance', 'insurance', 120000, 21, 'annual'], ['audit', 'Accountant quarterly review', 'professional', 90000, 33, 'quarterly'],
  ] as const)
    await tx`INSERT INTO scheduled_expenses (vendor, category, amount_cents, due_on, recurrence, created_by, idem_key) VALUES (${P + vendor}, ${cat}, ${cents}, ${day(c, due)}, ${rec}, ${SRC}, ${key('sched', k)}) ON CONFLICT DO NOTHING`;
  for (const [k, kind, who, cents, due, status, basis] of [
    ['salon-payable', 'salon_payable', 'Demo Salon Group', 184_000, 6, 'open', 'actual'], ['gst', 'tax', 'Tax office (estimate)', 42_000, 28, 'open', 'estimate'], ['refund', 'refund_payable', 'Demo customer refund', 3_800, -10, 'settled', 'actual'],
  ] as const)
    await tx`INSERT INTO liabilities (kind, counterparty, amount_cents, due_on, status, basis, settled_at, recorded_by, idem_key)
      VALUES (${kind}, ${P + who}, ${cents}, ${day(c, due)}, ${status}, ${basis}, ${status === 'settled' ? ago(c, 10 * DAY) : null}, ${SRC}, ${key('liability', k)}) ON CONFLICT DO NOTHING`;

  // Revenue months: actuals for closed months (10% of booked value where the demo lines cover it), estimates for the open one and the next.
  const ledgerByMonth = new Map<string, number>();
  for (const l of lines) if (l.source === 'ledger' && l.kind === 'charge') ledgerByMonth.set(l.occurredOn.slice(0, 7), (ledgerByMonth.get(l.occurredOn.slice(0, 7)) ?? 0) + l.amountCents);
  const commission = (cents: number) => Math.round(cents * COMMISSION_BP / 10_000);
  for (const [off, basis, source, hand] of [[-3, 'actual', 'ledger_commission', 18_400], [-2, 'actual', 'ledger_commission', 31_200], [-1, 'actual', 'ledger_commission', null], [0, 'estimate', 'forecast', null], [1, 'estimate', 'forecast', 52_000]] as const) {
    const p = month(c, off);
    const cents = hand ?? (commission(ledgerByMonth.get(p) ?? 0) || 24_000);
    await tx`INSERT INTO revenue_recognition (period, platform_revenue_cents, basis, source, evidence_ref, recorded_by, idem_key)
      VALUES (${p}, ${cents}, ${basis}, ${source}, ${basis === 'actual' ? 'demo-seed ledger commission' : null}, ${SRC}, ${key('rev', p)}) ON CONFLICT DO NOTHING`;
  }

  // Forecast: a demo assumption version (opening cash = the unverified balance), then 13-week, 12-month, scenarios and valuation computed from it.
  const [existingA] = await tx<{ version: number }[]>`SELECT version FROM forecast_assumptions WHERE created_by = ${SRC} LIMIT 1`;
  let version = existingA?.version;
  const a = { ...ASSUMPTIONS_V1, openingCashCents: current, reserveCents: 250_000, activeSalons: 12, salonsOnboardedPerWeek: 2, bookingsPerSalonPerWeek: 24, acquisitionSpendPerWeekCents: 15_000, supportCostPerWeekCents: 8_000 } as Assumptions & { currency: string; note: string };
  a.note = P + 'Demonstration assumptions, not pilot data.';
  if (version === undefined) {
    const [{ v }] = await tx<{ v: number }[]>`SELECT COALESCE(max(version), 0)::int + 1 AS v FROM forecast_assumptions`;
    version = v;
    await tx`INSERT INTO forecast_assumptions (version, body, note, created_by) VALUES (${version}, ${json(c, a)}, ${P + 'Demonstration assumption version'}, ${SRC})`;
    const nextMonday = new Date(c.now.getTime() + (((8 - (c.now.getUTCDay() || 7)) % 7) || 7) * DAY).toISOString().slice(0, 10);
    const nextMonth = month(c, 1);
    const w = forecast13w(a, nextMonday);
    const m12 = forecast12m(a, nextMonth);
    const tag = { demoSeed: true };
    await tx`INSERT INTO financial_snapshots (kind, source_period, assumption_version, body, demo) VALUES ('forecast13w', ${nextMonday}, ${version}, ${json(c, { ...w, ...tag })}, true) ON CONFLICT DO NOTHING`;
    await tx`INSERT INTO financial_snapshots (kind, source_period, assumption_version, body, demo) VALUES ('forecast12m', ${nextMonth}, ${version}, ${json(c, { ...m12, ...tag })}, true) ON CONFLICT DO NOTHING`;
    const val = valuation(m12.periods, { asOf });
    await tx`INSERT INTO financial_snapshots (kind, source_period, assumption_version, body, demo) VALUES ('valuation', ${asOf}, ${version}, ${json(c, { ...val, ...tag })}, true) ON CONFLICT DO NOTHING`;
    const prev = month(c, -1);
    const sumStripe = (kind: string) => lines.filter((l) => l.source === 'stripe' && l.kind === kind && l.occurredOn.startsWith(prev)).reduce((s, l) => s + l.amountCents, 0);
    const [{ spent }] = await tx<{ spent: string }[]>`SELECT COALESCE(sum(amount_cents), 0)::text spent FROM expenses WHERE source = ${SRC} AND to_char(incurred_on, 'YYYY-MM') = ${prev}`;
    await tx`INSERT INTO financial_snapshots (kind, source_period, assumption_version, body, demo) VALUES ('close', ${prev}, 0,
      ${json(c, { period: prev, charges: sumStripe('charge'), refunds: sumStripe('refund'), payouts: sumStripe('payout'), deposits: lines.filter((l) => l.source === 'bank' && l.occurredOn.startsWith(prev)).reduce((s, l) => s + l.amountCents, 0), expenses: Number(spent), openExceptions: recon.exceptions.length, ...tag })}, true) ON CONFLICT DO NOTHING`;

    for (const [name, overrides] of [['base', {}], ['conservative', { salonsOnboardedPerWeek: 1, bookingsPerSalonPerWeek: 18 }], ['optimistic', { salonsOnboardedPerWeek: 3, bookingsPerSalonPerWeek: 28 }]] as const) {
      const resolved = { ...a, ...overrides };
      const result = forecast12m(resolved, nextMonth);
      const [{ sv }] = await tx<{ sv: number }[]>`SELECT COALESCE(max(version), 0)::int + 1 AS sv FROM forecast_scenarios WHERE name = ${name}`;
      const [sc] = await tx<{ id: string }[]>`INSERT INTO forecast_scenarios (name, version, assumption_version, overrides, assumptions, start_month, result, result_digest, note, created_by, idem_key)
        VALUES (${name}, ${sv}, ${version}, ${json(c, overrides)}, ${json(c, resolved)}, ${nextMonth}, ${json(c, result)}, ${digest(result)}, ${P + 'Demonstration scenario'}, ${SRC}, ${key('scenario', name)}) RETURNING id`;
      if (name === 'base') {
        const v = valuation(result.periods, { asOf });
        const dcf = v.dcf.map((d) => d.valueCents).sort((x, y) => x - y);
        const inputs = { scenario: { id: sc!.id, name, version: sv }, multiples: v.revenueMultiple.multiples, annualRevenueCents: v.annualRevenueCents, annualContributionCents: v.annualContributionCents, basis: 'estimate', demoSeed: true };
        await tx`INSERT INTO valuation_history (as_of, scenario_id, method, low_cents, mid_cents, high_cents, data_quality, missing_evidence, inputs, created_by, idem_key)
          VALUES (${asOf}, ${sc!.id}, 'revenue_multiple', ${v.revenueMultiple.lowCents}, ${v.revenueMultiple.midCents}, ${v.revenueMultiple.highCents}, ${v.dataQuality}, ${json(c, v.missingEvidence)}, ${json(c, inputs)}, ${SRC}, ${key('valuation', 'multiple')})`;
        await tx`INSERT INTO valuation_history (as_of, scenario_id, method, low_cents, mid_cents, high_cents, data_quality, missing_evidence, inputs, created_by, idem_key)
          VALUES (${asOf}, ${sc!.id}, 'dcf', ${dcf[0]!}, ${dcf[1]!}, ${dcf[2]!}, ${v.dataQuality}, ${json(c, v.missingEvidence)}, ${json(c, inputs)}, ${SRC}, ${key('valuation', 'dcf')})`;
      }
    }
  }
  c.ids.set('assumption-version', String(version));
}
