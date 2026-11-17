import test from 'node:test';
import assert from 'node:assert/strict';
import { resendBody } from '../src/integrations.ts';

test('resend body drops the internal template slug and always has a subject', () => {
  const b = resendBody('Studio Support <support@join-studios.com>', { template: 'support-ack@1', text: 'Hello', to: 'a@b.co' });
  assert.deepEqual(b, { from: 'Studio Support <support@join-studios.com>', subject: 'Your message to Studio Support', text: 'Hello', to: 'a@b.co' });
  assert.equal(resendBody('x', { subject: 'Re: hi', text: 't', to: 'a@b.co' }).subject, 'Re: hi');
});
