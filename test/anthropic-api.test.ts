import test from 'node:test';
import assert from 'node:assert/strict';
import { anthropicApi, ProviderLimited, DEFAULT_ROUTING } from '../src/agents.ts';

const real = globalThis.fetch;
test.afterEach(() => { globalThis.fetch = real; delete process.env.OPS_ANTHROPIC_API_KEY; });

test('anthropic-api: text only, cost from usage, key gates availability', async () => {
  const p = anthropicApi();
  assert.equal(await p.available(), false);
  process.env.OPS_ANTHROPIC_API_KEY = 'k';
  assert.equal(await p.available(), true);
  let sent: any;
  globalThis.fetch = (async (_u: any, init: any) => { sent = JSON.parse(init.body); return new Response(JSON.stringify({ content: [{ type: 'thinking' }, { type: 'text', text: 'hi' }], stop_reason: 'end_turn', usage: { input_tokens: 1_000_000, output_tokens: 1_000_000 } })); }) as any;
  const r = await p.run({ prompt: 'x', model: 'haiku' });
  assert.equal(sent.model, 'claude-haiku-5-5');
  assert.equal(r.text, 'hi');
  assert.equal(r.costUsd, 0.6); // $0.10 in + $0.50 out per million
});

test('anthropic-api: 429 and a spent workspace cap read as limited', async () => {
  process.env.OPS_ANTHROPIC_API_KEY = 'k';
  globalThis.fetch = (async () => new Response('{}', { status: 429, headers: { 'retry-after': '60' } })) as any;
  await assert.rejects(anthropicApi().run({ prompt: 'x', model: 'sonnet' }), ProviderLimited);
  globalThis.fetch = (async () => new Response('workspace api usage limits reached', { status: 400 })) as any;
  await assert.rejects(anthropicApi().run({ prompt: 'x', model: 'sonnet' }), ProviderLimited);
});

test('routing: small work tries the API key first, coding and review stay on the subscription', () => {
  assert.equal(DEFAULT_ROUTING.fast![0]!.provider, 'anthropic-api');
  assert.equal(DEFAULT_ROUTING.strong![0]!.provider, 'claude-cli');
  assert.deepEqual(DEFAULT_ROUTING.critical!.map((c) => c.provider), ['claude-cli', 'codex-cli']);
});
