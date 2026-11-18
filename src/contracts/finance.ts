import { z } from 'zod';
import { ASSUMPTION_FIELDS } from '../finance.ts';
import { IdemKey, IsoDate, Period, Cents, uuid } from '../svc/shared-b.ts';

/** Typed contracts for the finance backend (Backend B). Money is integer AUD cents everywhere. */

/** A balance can only be recorded from a statement; 'bank_feed' is reserved until a feed provider is connected. */
export const BankBalanceInput = z.object({
  accountLabel: z.string().trim().min(1).max(80), source: z.enum(['manual_statement', 'csv_statement']),
  asOf: IsoDate, amountCents: Cents, note: z.string().max(500).default(''), idempotencyKey: IdemKey,
});
export const VerifyBalanceInput = z.object({ id: uuid, idempotencyKey: IdemKey.optional() });

export const RevenueInput = z.object({
  period: Period, platformRevenueCents: Cents.refine((n) => n >= 0, 'cannot be negative'), basis: z.enum(['actual', 'estimate']),
  source: z.enum(['stripe_application_fee', 'manual_statement', 'ledger_commission', 'forecast']), evidenceRef: z.string().trim().max(300).optional(), idempotencyKey: IdemKey,
}).superRefine((v, c) => {
  if (v.basis === 'actual' && v.source === 'forecast') c.addIssue({ code: 'custom', path: ['source'], message: 'a forecast cannot be an actual' });
  if (v.basis === 'actual' && !v.evidenceRef) c.addIssue({ code: 'custom', path: ['evidenceRef'], message: 'an actual needs an evidence reference' });
  if (v.basis === 'estimate' && v.source !== 'forecast') c.addIssue({ code: 'custom', path: ['source'], message: 'an estimate must name source forecast' });
});

export const LiabilityInput = z.object({
  kind: z.enum(['salon_payable', 'refund_payable', 'tax', 'supplier', 'other']), counterparty: z.string().trim().min(1).max(120),
  amountCents: Cents.refine((n) => n > 0, 'must be positive'), dueOn: IsoDate.optional(), basis: z.enum(['actual', 'estimate']).default('actual'), idempotencyKey: IdemKey,
});
export const SettleLiabilityInput = z.object({ id: uuid });

export const ScheduledExpenseInput = z.object({
  vendor: z.string().trim().min(1).max(120), category: z.string().trim().min(1).max(60), amountCents: Cents.refine((n) => n > 0 && n <= 2_000_000_000, 'must be positive'),
  dueOn: IsoDate, recurrence: z.enum(['once', 'weekly', 'monthly', 'quarterly', 'annual']).default('once'), idempotencyKey: IdemKey,
});
export const CancelScheduledInput = z.object({ id: uuid });

export const ScenarioName = z.enum(['base', 'conservative', 'optimistic']);
/** Overrides use the stored units: cents for money, a 0..1 fraction for rates, basis points for *Bp fields. Validated per field below. */
export const ScenarioInput = z.object({
  name: ScenarioName, assumptionVersion: z.number().int().positive().optional(), overrides: z.record(z.string(), z.number()).default({}),
  startMonth: Period, note: z.string().max(500).default(''), idempotencyKey: IdemKey,
}).superRefine((v, c) => {
  for (const [k, n] of Object.entries(v.overrides)) {
    const f = ASSUMPTION_FIELDS.find((x) => x.key === k);
    if (!f) { c.addIssue({ code: 'custom', path: ['overrides', k], message: 'unknown assumption' }); continue; }
    const max = f.unit === 'dollars' ? f.max * 100 : f.unit === 'percent' ? (/Bp$/.test(k) ? f.max * 100 : 1) : f.max;
    if (!Number.isFinite(n) || n < 0 || n > max || ((f.integer || f.unit === 'dollars' || /Bp$/.test(k)) && !Number.isInteger(n))) c.addIssue({ code: 'custom', path: ['overrides', k], message: `outside 0..${max}` });
  }
});

export const ValuationInput = z.object({
  scenarioId: uuid.optional(), asOf: IsoDate,
  multiples: z.object({ low: z.number().positive().max(100), mid: z.number().positive().max(100), high: z.number().positive().max(100), source: z.string().trim().min(3).max(300) }).refine((m) => m.low <= m.mid && m.mid <= m.high, 'low <= mid <= high').optional(),
  idempotencyKey: IdemKey,
});

export const AssignExceptionInput = z.object({ caseId: uuid, assignee: z.string().trim().min(1).max(80), dueOn: IsoDate.optional(), note: z.string().max(500).default(''), idempotencyKey: IdemKey });
export const AddEvidenceInput = z.object({
  caseId: uuid, kind: z.enum(['statement', 'receipt', 'email', 'note', 'link']), description: z.string().trim().min(1).max(2000),
  ref: z.string().trim().max(500).optional(), content: z.string().max(200_000).optional(),
});

export const ExportInput = z.object({
  report: z.enum(['money_monthly', 'bank_balances', 'scheduled_expenses', 'expenses', 'reconciliation_exceptions', 'scenarios']),
  from: IsoDate.optional(), to: IsoDate.optional(), idempotencyKey: IdemKey,
});

/** What the money overview returns; every figure carries its basis so the UI cannot blur actual, estimate and verified. */
export const Basis = z.enum(['actual', 'estimate', 'verified', 'unrecorded']);
export const MoneyOverview = z.object({
  bank: z.object({ state: z.enum(['none', 'unverified', 'verified']), balanceCents: z.number().nullable(), asOf: z.string().nullable(), accountLabel: z.string().nullable(), stale: z.boolean() }),
  bankFeed: z.object({ connected: z.literal(false), needs: z.string() }),
  months: z.array(z.object({
    period: z.string(), bookingValueCents: z.number(), refundsCents: z.number(), disputesCents: z.number(), processorFeesCents: z.number(), payoutsCents: z.number(),
    platformRevenueCents: z.number().nullable(), platformRevenueBasis: Basis,
  })),
  liabilities: z.object({ openCents: z.number(), byKind: z.record(z.string(), z.number()), count: z.number() }),
  definitions: z.object({ bookingValue: z.string(), platformRevenue: z.string(), liabilities: z.string() }),
});
export type MoneyOverview = z.infer<typeof MoneyOverview>;
export type ScenarioInput = z.infer<typeof ScenarioInput>;
