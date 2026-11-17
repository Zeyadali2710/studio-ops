import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getPullRequest } from '../src/github.ts';
import { decidePullRequest, parsePullRequestUrl } from '../src/engineering-reconcile.ts';

test('PR reconciliation decisions distinguish open, merged and closed-without-merge', () => {
  assert.deepEqual(decidePullRequest({ state: 'open', merged: false, merge_commit_sha: null }), { kind: 'open' });
  assert.deepEqual(decidePullRequest({ state: 'closed', merged: true, merge_commit_sha: 'abc123' }), { kind: 'merged', sha: 'abc123' });
  assert.deepEqual(decidePullRequest({ state: 'closed', merged: true, merge_commit_sha: null }), { kind: 'open' }, 'retry until GitHub supplies the merge SHA');
  assert.deepEqual(decidePullRequest({ state: 'closed', merged: false, merge_commit_sha: null }), { kind: 'closed' });
  assert.deepEqual(parsePullRequestUrl('https://github.com/acme/studio/pull/42'), { repo: 'acme/studio', number: 42 });
  assert.equal(parsePullRequestUrl('https://example.com/acme/studio/pull/42'), null);
});

test('PR lookup uses injected fetch with the GitHub App installation token', async () => {
  let call: { url: string; auth: string | null } | undefined;
  const pr = await getPullRequest('acme/studio', 'installation-token', 42, async (input, init) => {
    const headers = new Headers(init?.headers);
    call = { url: String(input), auth: headers.get('authorization') };
    return new Response(JSON.stringify({ number: 42, html_url: 'https://github.com/acme/studio/pull/42', head: { sha: 'head' }, state: 'closed', merged: true, merge_commit_sha: 'merge' }), { status: 200 });
  });
  assert.deepEqual(call, { url: 'https://api.github.com/repos/acme/studio/pulls/42', auth: 'token installation-token' });
  assert.equal(pr.merge_commit_sha, 'merge');
});
