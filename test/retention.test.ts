import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ERASED, pastRetentionCutoff, redactCustomerContent, type RedactableCustomerCase } from '../src/retention.ts';
import { createHmac } from 'node:crypto';
import { verifyWebhookSignature } from '../src/server.ts';

const fixture = (): RedactableCustomerCase => ({
  case: { title: 'Card charged twice', summary: 'Customer says twice', data: { message: 'Please refund me', contact: { email: 'person@example.test' }, triage: { summary: 'Charged twice', urgency: 'P1' }, studioReference: 'SUP-123' } },
  events: [{ actor: 'customer', kind: 'customer.reply', body: { messageId: 'm1', text: 'Here is my receipt' } }, { actor: 'cx.lead', kind: 'opened', body: { source: 'email', title: 'Card charged twice' } }, { actor: 'cx.lead', kind: 'updated', body: { text: 'internal note' } }],
  artifacts: [{ content: 'customer screenshot quote' }], actions: [{ payload: { template: 'support-ack@1', text: 'Hello', to: 'person@example.test' } }],
  journals: [{ payload: { text: 'Hello', to: 'person@example.test' } }], audit: [{ action: 'case.opened', detail: { count: 1 } }],
});

test('customer redaction preserves structure and audit while replacing customer content', () => {
  const value = fixture(); const auditBefore = structuredClone(value.audit);
  const counts = redactCustomerContent(value, 'erasure', new Date('2026-11-17T00:00:00Z'));
  assert.deepEqual(counts, { cases: 1, events: 2, artifacts: 1, actions: 1, journals: 1 });
  assert.equal(value.case.title, ERASED); assert.equal(value.case.summary, ERASED); assert.equal(value.case.data.message, ERASED); assert.equal(value.case.data.contact, ERASED);
  assert.equal(value.case.data.studioReference, 'SUP-123'); assert.deepEqual(value.case.data.triage, { summary: ERASED, urgency: 'P1' });
  assert.deepEqual(value.events[0]!.body, { messageId: 'm1', text: ERASED }); assert.deepEqual(value.events[1]!.body, { source: 'email', title: ERASED }); assert.equal(value.events[2]!.body.text, 'internal note');
  assert.deepEqual(value.actions[0]!.payload, { template: 'support-ack@1', text: ERASED, to: ERASED });
  assert.deepEqual(value.journals[0]!.payload, { erased: ERASED }); assert.deepEqual(value.audit, auditBefore, 'audit rows are never touched');
});

test('retention cutoff is strict and redaction is idempotent', () => {
  const now = new Date('2026-11-17T12:00:00Z');
  assert.equal(pastRetentionCutoff(new Date('2026-08-19T12:00:00Z'), now), false, 'exactly 90 days is retained');
  assert.equal(pastRetentionCutoff(new Date('2026-08-19T11:59:59.999Z'), now), true, 'older than 90 days is due');
  const value = fixture(); redactCustomerContent(value, 'retention', now);
  const snapshot = structuredClone(value); assert.deepEqual(redactCustomerContent(value, 'retention', new Date('2026-11-18T00:00:00Z')), { cases: 0, events: 0, artifacts: 0, actions: 0, journals: 0 });
  assert.deepEqual(value, snapshot);
});

test('erasure webhook signature requires a configured secret and fresh signed raw body', () => {
  const raw = '{"references":["SUP-123"]}'; const secret = 'test-secret'; const now = Date.parse('2026-11-17T12:00:00Z'); const ts = now / 1000;
  const headers = { 'x-ops-timestamp': String(ts), 'x-ops-signature': createHmac('sha256', secret).update(`${ts}.${raw}`).digest('hex') };
  assert.equal(verifyWebhookSignature(raw, headers, undefined, now), false, 'unset secret refuses every request');
  assert.equal(verifyWebhookSignature(raw, headers, secret, now), true);
  assert.equal(verifyWebhookSignature(raw, { ...headers, 'x-ops-timestamp': String(ts - 301) }, secret, now), false, 'stale request refused');
  assert.equal(verifyWebhookSignature(raw + ' ', headers, secret, now), false, 'signature covers exact bytes');
});
