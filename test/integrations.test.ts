import { test } from 'node:test';
import assert from 'node:assert/strict';
import { probeHttpIntegration } from '../src/integrations.ts';

test('integration HTTP probe decisions use injected fetch and accept send-only Resend keys', async () => {
  const calls: { url: string; authorization: string }[] = [];
  const fakeFetch = async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(input), authorization: String((init?.headers as Record<string, string>)?.Authorization) });
    return new Response('{"name":"restricted_api_key"}', { status: 401 });
  };
  assert.deepEqual(await probeHttpIntegration('resend', fakeFetch, { RESEND_API_KEY: 'secret-test-key' }), { id: 'resend', ok: true });
  assert.deepEqual(calls, [{ url: 'https://api.resend.com/domains', authorization: 'Bearer secret-test-key' }]);
});

test('Stripe probe reports status and provider message without exposing its key', async () => {
  const fakeFetch = async () => new Response(JSON.stringify({ error: { message: 'Permission denied' } }), { status: 403, headers: { 'content-type': 'application/json' } });
  const result = await probeHttpIntegration('stripe-reports', fakeFetch, { STRIPE_RESTRICTED_KEY: 'rk_should_not_leak' });
  assert.deepEqual(result, { id: 'stripe-reports', ok: false, error: 'Stripe HTTP 403: Permission denied' });
  assert.doesNotMatch(result.error!, /rk_should_not_leak/);
});

test('unconfigured HTTP probes leave integration state alone', async () => {
  let called = false;
  const fakeFetch = async () => { called = true; return new Response(); };
  assert.deepEqual(await probeHttpIntegration('resend', fakeFetch, {}), { id: 'resend', ok: false, skip: true });
  assert.equal(called, false);
});
