import { test } from 'node:test';
import assert from 'node:assert/strict';
import { demoGantt, demoMove, resetDemo, unavailableGantt } from '../src/demo-adapter/index.ts';

test('moves respect dependencies in both directions and are idempotent', () => {
  resetDemo();
  const g = demoGantt('s'); const refund = g.tasks.find((t) => t.id === 'd3')!; const pay = g.tasks.find((t) => t.id === 'd2')!;
  const early = demoMove('s', { id: 'd3', start: pay.start, end: refund.end, idempotencyKey: 'key-00001' });
  assert.equal(early.error, 'dependency_violation');
  const late = demoMove('s', { id: 'd2', start: pay.start, end: refund.end, idempotencyKey: 'key-00002' });
  assert.equal(late.error, 'dependency_violation', 'cannot end after a dependent starts');
  const ok = demoMove('s', { id: 'd4', start: g.tasks[3]!.start, end: g.tasks[3]!.end, idempotencyKey: 'key-00003' });
  assert.ok(ok.ok && ok.simulated);
  assert.equal(demoMove('s', { id: 'd4', start: '2000-01-01', end: '2000-01-02', idempotencyKey: 'key-00003' }), ok, 'same key, same result');
  assert.equal(demoMove('s', { id: 'zz', start: '2026-01-01', end: '2026-01-02', idempotencyKey: 'key-00004' }).error, 'unknown_task');
  assert.equal(demoMove('s', { id: 'd4', start: '2026-02-02', end: '2026-02-01', idempotencyKey: 'key-00005' }).error, 'invalid_range');
});

test('sessions are isolated and production state is explicit', () => {
  resetDemo();
  const a = demoGantt('a'); demoMove('a', { id: 'd1', start: a.tasks[0]!.start, end: a.tasks[0]!.end, idempotencyKey: 'key-00006' });
  assert.equal(demoGantt('b').tasks.length, a.tasks.length);
  const u = unavailableGantt(); assert.equal(u.state, 'awaiting_backend'); assert.equal(u.tasks.length, 0); assert.equal(u.source, 'live');
});
