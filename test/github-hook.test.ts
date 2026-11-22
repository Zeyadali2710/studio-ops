import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { verifyGithubSignature, scheduleGithubSync } from '../src/svc/github-hook.ts';

const sig = (body: string, secret: string) => `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;

test('github signature: valid, wrong secret, tampered body, missing header or secret', () => {
  const body = '{"action":"opened"}';
  assert.ok(verifyGithubSignature(body, sig(body, 's3cret'), 's3cret'));
  assert.ok(!verifyGithubSignature(body, sig(body, 'other'), 's3cret'));
  assert.ok(!verifyGithubSignature(body + ' ', sig(body, 's3cret'), 's3cret'));
  assert.ok(!verifyGithubSignature(body, undefined, 's3cret'));
  assert.ok(!verifyGithubSignature(body, sig(body, 's3cret'), undefined));
  assert.ok(!verifyGithubSignature(body, 'sha256=short', 's3cret'));
});

test('a burst of events runs one sync, and one more if events arrived while it ran', async () => {
  let n = 0; let release!: () => void;
  const run = () => { n++; return new Promise<void>((r) => { release = r; }); };
  for (let i = 0; i < 5; i++) scheduleGithubSync({} as never, 10, run);
  await new Promise((r) => setTimeout(r, 40)); assert.equal(n, 1);
  scheduleGithubSync({} as never, 10, run); release();
  await new Promise((r) => setTimeout(r, 60)); assert.equal(n, 2); release();
});
