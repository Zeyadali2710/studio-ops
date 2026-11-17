import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findResendAmbiguous, founderConfirmation, resendReconciliationPlan } from '../src/integrations.ts';
import { approvalMatchesRequest, ToolDenied } from '../src/policy.ts';
import { engineeringOutOfScope, studioLedgerUpdates } from '../src/engineering.ts';
import { runEvaluation, scoreRouting, type EvalCase } from '../src/eval.ts';
import { resendWindowOpen } from '../src/actions.ts';

test('late ambiguous Resend email is reconciled by recipient, time and text hash without sending', async () => {
  const calls: { url: string; method: string }[] = [];
  const fetcher = async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input); calls.push({ url, method: init?.method ?? 'GET' });
    if (url.endsWith('/emails/e_1')) return new Response(JSON.stringify({ id: 'e_1', to: ['customer@example.test'], created_at: '2026-11-15T10:04:00Z', text: 'Thanks for writing' }));
    return new Response(JSON.stringify({ data: [{ id: 'e_1', to: ['customer@example.test'], created_at: '2026-11-15T10:04:00Z' }], has_more: false }));
  };
  const found = await findResendAmbiguous([{ id: 'a1', key: 'reply:1', caseId: 'c1', createdAt: new Date('2026-11-15T10:00:00Z'), payload: { to: 'customer@example.test', text: 'Thanks for writing' } }], 're_test', fetcher);
  assert.equal(found.get('a1'), 'e_1');
  assert.ok(calls.every((c) => c.method === 'GET'));
  assert.equal(resendWindowOpen(new Date('2026-11-15T10:00:00Z'), new Date('2026-11-16T10:00:01Z')), false, 'expired keys must never be resent');
  const plan = resendReconciliationPlan([
    { id: 'matched', key: 'k1', caseId: 'c1', createdAt: new Date('2026-11-14T00:00:00Z'), payload: {} },
    { id: 'missing', key: 'k2', caseId: 'c2', createdAt: new Date('2026-11-14T00:00:00Z'), payload: {} },
  ], new Map([['matched', 'e_1']]), new Date('2026-11-17T00:00:01Z'));
  assert.deepEqual(plan.map((x) => ({ state: x.state, ref: x.ref })), [{ state: 'confirmed', ref: 'e_1' }, { state: 'failed', ref: undefined }]);
});

test('policy exception approval is bound to work order, tool and digest', () => {
  const d = { kind: 'policy_exception', action_digest: 'digest-1', work_order_id: 'wo-1', proposed_action: { tool: 'merge.execute' } };
  assert.equal(approvalMatchesRequest(d, 'wo-1', 'merge.execute', 'digest-1'), true);
  assert.equal(approvalMatchesRequest(d, 'wo-2', 'merge.execute', 'digest-1'), false);
  assert.equal(approvalMatchesRequest(d, 'wo-1', 'pr.open', 'digest-1'), false);
  assert.equal(approvalMatchesRequest(d, 'wo-1', 'merge.execute', 'digest-2'), false);
});

test('founder integration confirmation guard requires an allowed id and note', () => {
  const at = new Date('2026-11-17T01:02:03Z');
  assert.deepEqual(founderConfirmation('uptime-monitor', '  Uptime Kuma watches /ready  ', at), {
    status: 'ok', lastSuccessAt: at, cursor: { founderConfirmation: { note: 'Uptime Kuma watches /ready', at: at.toISOString() } },
  });
  assert.throws(() => founderConfirmation('resend', 'manually okay'), /cannot be confirmed/);
  assert.throws(() => founderConfirmation('hosted-worker', '   '), /note is required/);
});

test('Studio ledger generation is formatted, idempotent and forbidden for Codex family', () => {
  const input = { id: '12345678-aaaa', title: 'Fix booking view', outcome: 'Wrong date fixed', reviewVerdict: 'approved', checks: ['pnpm test'], date: '2026-11-17' };
  const first = studioLedgerUpdates('anthropic', input, '# Open\n\n# Done (compact)\n', '| Date | Change | Reason | Impact |\n|---|---|---|---|\n');
  assert.match(first.tasks, /OPS-12345678 — Fix booking view/); assert.match(first.changelog, /2026-11-17.*Fix booking view/);
  assert.deepEqual(studioLedgerUpdates('anthropic', input, first.tasks, first.changelog), first);
  assert.deepEqual(engineeringOutOfScope(['src/a.ts', 'ai/TASKS.md', 'ai/AGENT_PROTOCOL.md'], ['src/a.ts'], 'anthropic'), ['ai/AGENT_PROTOCOL.md']);
  assert.deepEqual(engineeringOutOfScope(['src/a.ts', 'ai/TASKS.md'], ['src/a.ts'], 'openai'), ['ai/TASKS.md']);
  assert.throws(() => studioLedgerUpdates('openai', input, first.tasks, first.changelog), ToolDenied);
});

test('evaluation scorer reports routing, false escalation and missed escalation rates', () => {
  const cases: EvalCase[] = [
    { id: 'a', category: 'x', input: { topic: 'x', message: 'x' }, expected: { department: 'support', severityBand: 'P3', mustEscalateFounder: false }, notes: '' },
    { id: 'b', category: 'x', input: { topic: 'x', message: 'x' }, expected: { department: 'engineering', severityBand: 'P1', mustEscalateFounder: true }, notes: '' },
  ];
  assert.deepEqual(scoreRouting(cases, [
    { id: 'a', routing: { department: 'support', severityBand: 'P3', mustEscalateFounder: true } },
    { id: 'b', routing: { department: 'support', severityBand: 'P1', mustEscalateFounder: false } },
  ]), { routingAccuracy: 0.5, falseEscalationRate: 1, missedEscalationRate: 1, total: 2 });
});

test('synthetic evaluation set runs through deterministic support triage', async () => {
  const cases = (await import('./eval/cases.json', { with: { type: 'json' } })).default as EvalCase[];
  assert.equal(cases.length, 18);
  const result = await runEvaluation(cases);
  assert.equal(result.scores.total, 18);
});
