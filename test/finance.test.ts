import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reconcile, forecast13w, forecast12m, parseBankCsv, valuation, type Line } from '../src/finance.ts';
import { ASSUMPTIONS_V1 } from '../src/seed.ts';

const L = (source: Line['source'], ref: string, kind: string, amountCents: number, occurredOn = '2026-11-10'): Line => ({ source, ref, kind, amountCents, occurredOn });

test('missing settlement: exact exception amount and affected id (hand-calculated)', () => {
  const r = reconcile([
    L('ledger', 'pi_1', 'charge', 5500), L('stripe', 'pi_1', 'charge', 5500),
    L('ledger', 'pi_2', 'charge', 8000), L('stripe', 'pi_2', 'charge', 8000),
    L('stripe', 'po_1', 'payout', 12000), L('bank', 'po_1', 'deposit', 12000),
    L('stripe', 'po_2', 'payout', 4130, '2026-11-08'), // no bank deposit: seeded difference
  ], '2026-11-13');
  assert.equal(r.matched, 3);
  assert.equal(r.exceptions.length, 1);
  assert.deepEqual(r.exceptions[0], { type: 'missing_settlement', ref: 'po_2', expectedCents: 4130, actualCents: 0, differenceCents: -4130, ageDays: 5, detail: 'Stripe payout has no matching bank deposit' });
});

test('amount mismatch and unrecorded processor items are separate exceptions', () => {
  const r = reconcile([L('ledger', 'pi_1', 'charge', 5500), L('stripe', 'pi_1', 'charge', 5000), L('stripe', 're_9', 'refund', -2000)], '2026-11-10');
  assert.deepEqual(r.exceptions.map((e) => [e.type, e.differenceCents]), [['amount_mismatch', -500], ['unrecorded_processor_item', -2000]]);
});

test('13-week forecast: first week matches a hand calculation', () => {
  const { periods } = forecast13w(ASSUMPTIONS_V1, '2026-11-16');
  const w1 = periods[0]!;
  // 5 salons × 20 bookings × 0.9 = 90 bookings; GMV 90 × 5500 = 495000
  assert.equal(w1.bookings, 90); assert.equal(w1.gmvCents, 495_000);
  // eligible 148500 × 10% × 0.98 = 14553
  assert.equal(w1.revenueCents, 14_553);
  // receipts 14553 × 0.98 = 14262
  assert.equal(w1.receiptsCents, 14_262);
  // processor: (148500 × 1.75% + 27 × 30) × 10% = (2598.75 + 810) × 0.1 = 340.875 → 341
  // fixed: (6000 + 30000 + 20000) / 4.3333 = 12923.08 → 12923
  assert.equal(w1.paymentsCents, 341 + 12_923);
  assert.equal(w1.closingCents, 500_000 + 14_262 - 13_264);
  assert.equal(periods.length, 13);
});

test('forecast recalculation is reproducible for the same assumption version', () => {
  assert.deepEqual(forecast12m(ASSUMPTIONS_V1, '2026-12'), forecast12m(ASSUMPTIONS_V1, '2026-12'));
  const changed = forecast12m({ ...ASSUMPTIONS_V1, effectiveCommissionBp: 1500 }, '2026-12');
  assert.notEqual(changed.periods[0]!.revenueCents, forecast12m(ASSUMPTIONS_V1, '2026-12').periods[0]!.revenueCents);
});

test('valuation reports missing evidence', () => {
  const v = valuation(forecast12m(ASSUMPTIONS_V1, '2026-12').periods, { asOf: '2026-11-13' });
  assert.equal(v.dataQuality, 'low');
  assert.ok(v.missingEvidence.some((m) => m.includes('comparables')));
});

test('bank CSV parses decimals exactly and rejects bad rows', () => {
  const ok = parseBankCsv('date,description,amount,reference\n2026-11-10,Stripe payout,41.30,po_2\n2026-11-11,Fee,-0.05,fee_1');
  assert.deepEqual(ok.lines.map((l) => l.amountCents), [4130, -5]);
  assert.equal(parseBankCsv('date,amount,reference\n10/11/2026,1,x').errors.length, 1);
});
