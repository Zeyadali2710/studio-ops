import { test } from 'node:test';
import assert from 'node:assert/strict';
import { probeHttpIntegration, resend } from '../src/integrations.ts';
import { PermanentError } from '../src/actions.ts';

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

test('Resend refuses a missing recipient before fetch and includes safe JSON errors', async () => {
  const original = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => { calls++; return new Response(JSON.stringify({ name: 'validation_error', message: 'recipient is invalid' }), { status: 422 }); };
  try {
    const provider = resend('re_secret_must_not_leak', 'Support <support@example.test>');
    await assert.rejects(provider.send({ text: 'hello' }, 'missing'), (e: unknown) => e instanceof PermanentError && e.message === 'resend recipient is missing');
    assert.equal(calls, 0);
    await assert.rejects(provider.send({ to: 'person@example.test', text: 'hello' }, 'invalid'), (e: unknown) => {
      assert.ok(e instanceof PermanentError);
      assert.equal(e.message, 'resend HTTP 422: validation_error: recipient is invalid');
      assert.doesNotMatch(e.message, /re_secret/);
      return true;
    });
    assert.equal(calls, 1);
  } finally { globalThis.fetch = original; }
});
