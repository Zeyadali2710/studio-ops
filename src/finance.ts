/**
 * Deterministic finance (spec §11). Integer cents; rates in basis points or
 * fractions applied with explicit rounding per line. No model ever produces a
 * number here, and nothing writes to Studio's ledger.
 */

export interface Line { source: 'ledger' | 'stripe' | 'bank'; ref: string; kind: string; amountCents: number; occurredOn: string }
export interface ReconException { type: string; ref: string; expectedCents: number; actualCents: number; differenceCents: number; ageDays: number; detail: string }

const daysBetween = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000);

/**
 * Matches by stable provider ids:
 *  - ledger charge/refund/dispute ↔ Stripe line of the same ref and kind
 *  - Stripe payout ↔ bank deposit referencing the payout id (settlement)
 */
export function reconcile(lines: Line[], asOf: string): { matched: number; exceptions: ReconException[]; totals: Record<string, number> } {
  const key = (l: Line) => `${l.kind}:${l.ref}`;
  const by = (src: Line['source']) => new Map(lines.filter((l) => l.source === src).map((l) => [key(l), l]));
  const ledger = by('ledger'); const stripe = by('stripe');
  const bank = new Map(lines.filter((l) => l.source === 'bank').map((l) => [l.ref, l]));
  const exceptions: ReconException[] = [];
  let matched = 0;
  for (const [k, l] of ledger) {
    const s = stripe.get(k);
    if (!s) exceptions.push({ type: 'missing_at_processor', ref: l.ref, expectedCents: l.amountCents, actualCents: 0, differenceCents: -l.amountCents, ageDays: daysBetween(l.occurredOn, asOf), detail: `${l.kind} in ledger, not in Stripe` });
    else if (s.amountCents !== l.amountCents) exceptions.push({ type: 'amount_mismatch', ref: l.ref, expectedCents: l.amountCents, actualCents: s.amountCents, differenceCents: s.amountCents - l.amountCents, ageDays: daysBetween(l.occurredOn, asOf), detail: `${l.kind} amount differs` });
    else matched++;
  }
  for (const [k, s] of stripe) {
    if (s.kind === 'payout') {
      const b = bank.get(s.ref);
      if (!b) exceptions.push({ type: 'missing_settlement', ref: s.ref, expectedCents: s.amountCents, actualCents: 0, differenceCents: -s.amountCents, ageDays: daysBetween(s.occurredOn, asOf), detail: 'Stripe payout has no matching bank deposit' });
      else if (b.amountCents !== s.amountCents) exceptions.push({ type: 'settlement_mismatch', ref: s.ref, expectedCents: s.amountCents, actualCents: b.amountCents, differenceCents: b.amountCents - s.amountCents, ageDays: daysBetween(s.occurredOn, asOf), detail: 'Bank deposit differs from payout' });
      else matched++;
    } else if (s.kind !== 'fee' && !ledger.has(k)) {
      exceptions.push({ type: 'unrecorded_processor_item', ref: s.ref, expectedCents: 0, actualCents: s.amountCents, differenceCents: s.amountCents, ageDays: daysBetween(s.occurredOn, asOf), detail: `${s.kind} in Stripe, not in ledger` });
    }
  }
  for (const [ref, b] of bank) if (!stripe.has(`payout:${ref}`)) exceptions.push({ type: 'unexplained_deposit', ref, expectedCents: 0, actualCents: b.amountCents, differenceCents: b.amountCents, ageDays: daysBetween(b.occurredOn, asOf), detail: 'Bank deposit with no Stripe payout' });
  const sum = (src: string, kind?: string) => lines.filter((l) => l.source === src && (!kind || l.kind === kind)).reduce((a, l) => a + l.amountCents, 0);
  return { matched, exceptions, totals: { ledgerCharges: sum('ledger', 'charge'), stripeCharges: sum('stripe', 'charge'), payouts: sum('stripe', 'payout'), bankDeposits: sum('bank') } };
}

export interface Assumptions {
  openingCashCents: number; reserveCents: number; activeSalons: number; salonsOnboardedPerWeek: number; bookingsPerSalonPerWeek: number;
  completionRate: number; eligibleFirstVisitShare: number; averageBookingCents: number; effectiveCommissionBp: number; collectionRate: number;
  refundRate: number; processorFeeBp: number; processorFixedCents: number; acquisitionSpendPerWeekCents: number; supportCostPerWeekCents: number;
  hostingPerMonthCents: number; aiPerMonthCents: number; fixedPerMonthCents: number;
}

export const ASSUMPTION_FIELDS: { key: keyof Assumptions; label: string; unit: 'dollars' | 'percent' | 'number'; max: number; integer?: boolean }[] = [
  { key: 'openingCashCents', label: 'Opening cash', unit: 'dollars', max: 1_000_000_000 }, { key: 'reserveCents', label: 'Cash reserve', unit: 'dollars', max: 1_000_000_000 },
  { key: 'activeSalons', label: 'Active salons', unit: 'number', max: 1_000_000, integer: true }, { key: 'salonsOnboardedPerWeek', label: 'Salons onboarded per week', unit: 'number', max: 100_000 },
  { key: 'bookingsPerSalonPerWeek', label: 'Bookings per salon per week', unit: 'number', max: 100_000 }, { key: 'completionRate', label: 'Completion rate', unit: 'percent', max: 100 },
  { key: 'eligibleFirstVisitShare', label: 'Eligible first-visit share', unit: 'percent', max: 100 }, { key: 'averageBookingCents', label: 'Average booking', unit: 'dollars', max: 1_000_000 },
  { key: 'effectiveCommissionBp', label: 'Effective commission', unit: 'percent', max: 100 }, { key: 'collectionRate', label: 'Collection rate', unit: 'percent', max: 100 },
  { key: 'refundRate', label: 'Refund rate', unit: 'percent', max: 100 }, { key: 'processorFeeBp', label: 'Processor fee', unit: 'percent', max: 100 },
  { key: 'processorFixedCents', label: 'Processor fixed fee', unit: 'dollars', max: 10_000 }, { key: 'acquisitionSpendPerWeekCents', label: 'Acquisition spend per week', unit: 'dollars', max: 100_000_000 },
  { key: 'supportCostPerWeekCents', label: 'Support cost per week', unit: 'dollars', max: 100_000_000 }, { key: 'hostingPerMonthCents', label: 'Hosting per month', unit: 'dollars', max: 100_000_000 },
  { key: 'aiPerMonthCents', label: 'AI per month', unit: 'dollars', max: 100_000_000 }, { key: 'fixedPerMonthCents', label: 'Other fixed costs per month', unit: 'dollars', max: 100_000_000 },
];

export function parseAssumptions(raw: Record<string, string>): { ok: true; value: Assumptions } | { ok: false; error: string } {
  const value: Partial<Assumptions> = {};
  for (const f of ASSUMPTION_FIELDS) {
    const text = String(raw[f.key] ?? '').trim();
    if (!/^(?:\d+|\d*\.\d+)$/.test(text)) return { ok: false, error: `${f.label} must be a number` };
    const shown = Number(text);
    if (!Number.isFinite(shown) || shown < 0 || shown > f.max || (f.integer && !Number.isInteger(shown))) return { ok: false, error: `${f.label} is outside its allowed range` };
    const stored = f.unit === 'dollars' ? Math.round(shown * 100) : f.unit === 'percent' ? (/Bp$/.test(f.key) ? Math.round(shown * 100) : shown / 100) : shown;
    (value as Record<string, number>)[f.key] = stored;
  }
  return { ok: true, value: value as Assumptions };
}

export interface Period { index: number; label: string; salons: number; bookings: number; gmvCents: number; revenueCents: number; receiptsCents: number; paymentsCents: number; contributionCents: number; openingCents: number; closingCents: number }

const WEEKS_PER_MONTH = 52 / 12;

/**
 * One forecast period. Revenue = eligible collected booking value × effective
 * commission, reduced for refunds (spec §11). Studio's processor cost is its
 * commission share of the Stripe fee (fee netted before the split, Studio DEC-026).
 * GMV is shown separately and never treated as revenue or cash.
 */
function period(a: Assumptions, index: number, label: string, weeks: number, salons: number, opening: number): Period {
  const bookings = Math.round(salons * a.bookingsPerSalonPerWeek * weeks * a.completionRate);
  const gmvCents = bookings * a.averageBookingCents;
  const eligibleCents = Math.round(gmvCents * a.eligibleFirstVisitShare);
  const revenueCents = Math.round((eligibleCents * a.effectiveCommissionBp) / 10_000 * (1 - a.refundRate));
  const eligibleBookings = Math.round(bookings * a.eligibleFirstVisitShare);
  const processorCents = Math.round(((eligibleCents * a.processorFeeBp) / 10_000 + eligibleBookings * a.processorFixedCents) * a.effectiveCommissionBp / 10_000);
  const receiptsCents = Math.round(revenueCents * a.collectionRate);
  const variable = processorCents + Math.round(a.supportCostPerWeekCents * weeks);
  const fixed = Math.round(((a.hostingPerMonthCents + a.aiPerMonthCents + a.fixedPerMonthCents) / WEEKS_PER_MONTH) * weeks) + Math.round(a.acquisitionSpendPerWeekCents * weeks);
  const paymentsCents = variable + fixed;
  return { index, label, salons, bookings, gmvCents, revenueCents, receiptsCents, paymentsCents, contributionCents: revenueCents - variable, openingCents: opening, closingCents: opening + receiptsCents - paymentsCents };
}

export function forecast13w(a: Assumptions, startMonday: string): { periods: Period[]; runwayWeek: number | null } {
  const periods: Period[] = []; let cash = a.openingCashCents;
  for (let w = 0; w < 13; w++) {
    const p = period(a, w + 1, new Date(Date.parse(startMonday) + w * 7 * 86_400_000).toISOString().slice(0, 10), 1, a.activeSalons + a.salonsOnboardedPerWeek * w, cash);
    periods.push(p); cash = p.closingCents;
  }
  const runway = periods.find((p) => p.closingCents < a.reserveCents);
  return { periods, runwayWeek: runway ? runway.index : null };
}

export function forecast12m(a: Assumptions, startMonth: string): { periods: Period[]; runwayMonth: number | null } {
  const periods: Period[] = []; let cash = a.openingCashCents;
  const [y, m] = startMonth.split('-').map(Number) as [number, number];
  for (let i = 0; i < 12; i++) {
    const mm = ((m - 1 + i) % 12) + 1; const yy = y + Math.floor((m - 1 + i) / 12);
    const salons = Math.round(a.activeSalons + a.salonsOnboardedPerWeek * WEEKS_PER_MONTH * i);
    const p = period(a, i + 1, `${yy}-${String(mm).padStart(2, '0')}`, WEEKS_PER_MONTH, salons, cash);
    periods.push(p); cash = p.closingCents;
  }
  const runway = periods.find((p) => p.closingCents < a.reserveCents);
  return { periods, runwayMonth: runway ? runway.index : null };
}

/** CAC with the denominator named, as the spec requires. */
export const cac = (spendCents: number, acquired: number, denominator: 'salons' | 'customers') => ({ cacCents: acquired ? Math.round(spendCents / acquired) : null, denominator });

/**
 * Dated scenario valuation. Revenue multiples are placeholders until sourced
 * comparables are recorded; the report says so instead of hiding it.
 */
export function valuation(m12: Period[], o: { asOf: string; multiples?: { low: number; mid: number; high: number; source: string | null }; discountRates?: number[] }) {
  const annualRevenue = m12.reduce((s, p) => s + p.revenueCents, 0);
  const annualContribution = m12.reduce((s, p) => s + p.contributionCents, 0);
  const mult = o.multiples ?? { low: 1, mid: 3, high: 6, source: null };
  const rates = o.discountRates ?? [0.25, 0.35, 0.45];
  // Single-year contribution discounted mid-year, then a terminal value at 3× contribution: deliberately simple, sensitivity shown.
  const dcf = rates.map((r) => ({ rate: r, valueCents: Math.round((annualContribution / Math.pow(1 + r, 0.5)) + (annualContribution * 3) / Math.pow(1 + r, 1)) }));
  const missing = [
    ...(mult.source ? [] : ['Revenue multiples are placeholders: no sourced comparables recorded']),
    'Forecast inputs are placeholders until the pilot produces actuals',
    'No dilution or cap-table data recorded',
  ];
  return {
    asOf: o.asOf, annualRevenueCents: annualRevenue, annualContributionCents: annualContribution,
    revenueMultiple: { lowCents: annualRevenue * mult.low, midCents: annualRevenue * mult.mid, highCents: annualRevenue * mult.high, multiples: mult },
    dcf, dataQuality: missing.length > 1 ? 'low' : 'medium', missingEvidence: missing,
  };
}

/** Parses a bank CSV: date,description,amount,reference. Validates every row; rejects the whole file on error. */
export function parseBankCsv(text: string): { lines: Line[]; errors: string[] } {
  const rows = text.trim().split(/\r?\n/);
  const header = rows.shift()?.toLowerCase().split(',').map((h) => h.trim()) ?? [];
  const idx = (n: string) => header.indexOf(n);
  const errors: string[] = []; const lines: Line[] = [];
  if (idx('date') < 0 || idx('amount') < 0 || idx('reference') < 0) return { lines, errors: ['header must include date, amount, reference'] };
  rows.forEach((r, i) => {
    const c = r.split(',').map((x) => x.trim());
    const date = c[idx('date')]!; const amount = c[idx('amount')]!; const ref = c[idx('reference')]!;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) { errors.push(`row ${i + 2}: date must be YYYY-MM-DD`); return; }
    if (!/^-?\d+(\.\d{1,2})?$/.test(amount)) { errors.push(`row ${i + 2}: amount must be a decimal with at most 2 places`); return; }
    if (!ref) { errors.push(`row ${i + 2}: reference is required`); return; }
    const [whole, frac = ''] = amount.replace('-', '').split('.') as [string, string?];
    const cents = (Number(whole) * 100 + Number((frac + '00').slice(0, 2))) * (amount.startsWith('-') ? -1 : 1);
    lines.push({ source: 'bank', ref, kind: 'deposit', amountCents: cents, occurredOn: date });
  });
  return { lines, errors };
}
