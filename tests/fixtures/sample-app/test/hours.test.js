import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isOpen } from '../src/hours.js';

test('a salon closing at 17:00 does not accept a 17:00 start', () => {
  assert.equal(isOpen(17 * 60, 9 * 60, 17 * 60), false);
});
test('09:00 is open', () => {
  assert.equal(isOpen(9 * 60, 9 * 60, 17 * 60), true);
});
