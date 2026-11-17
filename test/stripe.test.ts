import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fetchStripeBalanceTransactions, mapStripeTransaction, uniqueStripeLines, type StripeBalanceTransaction } from '../src/stripe.ts';

const tx = (o: Partial<StripeBalanceTransaction> = {}): StripeBalanceTransaction => ({ id: 'txn_1', amount: 5500, currency: 'aud', created: 1_700_000_000, type: 'charge', source: 'ch_1', ...o });

test('Stripe transactions map to ledger-compatible provider references', () => {
  assert.deepEqual(mapStripeTransaction(tx()), { source: 'stripe', ref: 'ch_1', kind: 'charge', amountCents: 5500, occurredOn: '2023-11-14' });
  assert.equal(mapStripeTransaction(tx({ id: 'txn_2', type: 'refund', source: 're_1', amount: -1200 }))!.ref, 're_1');
  assert.equal(mapStripeTransaction(tx({ id: 'txn_3', type: 'dispute', source: 'dp_1', amount: -5500 }))!.ref, 'dp_1');
  assert.equal(mapStripeTransaction(tx({ id: 'txn_4', type: 'payout', source: 'po_1', amount: -4300 }))!.ref, 'po_1');
  assert.equal(mapStripeTransaction(tx({ currency: 'usd' })), null, 'non-AUD is skipped rather than silently misconverted');
});

test('Stripe pagination uses the injected fetch and repeated results remain idempotent', async () => {
  const urls: string[] = [];
  const fakeFetch = async (input: string | URL | Request) => {
    urls.push(String(input));
    const second = String(input).includes('starting_after=txn_1');
    return new Response(JSON.stringify(second ? { data: [tx({ id: 'txn_2', source: 're_2', type: 'refund', amount: -500 })], has_more: false } : { data: [tx()], has_more: true }), { status: 200 });
  };
  const fetched = await fetchStripeBalanceTransactions('rk_test_secret', {}, fakeFetch, new Date('2026-11-17T00:00:00Z'));
  assert.equal(fetched.pages, 2);
  assert.match(urls[0]!, /limit=100/);
  assert.match(urls[1]!, /starting_after=txn_1/);
  assert.ok(urls.every((u) => !u.includes('rk_test_secret')));
  const existing = new Set<string>();
  const mapped = fetched.transactions.map(mapStripeTransaction).filter((v) => v !== null);
  assert.equal(uniqueStripeLines(mapped, existing).length, 2);
  assert.equal(uniqueStripeLines(mapped, existing).length, 0, 'a rerun cannot produce duplicate provider identities');
});
