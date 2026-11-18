import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { changedFiles, outOfScope, parseStudioTasks, prepareWorkspace } from '../src/engineering.ts';

function repo(files: Record<string, string>) {
  const dir = mkdtempSync(join(tmpdir(), 'scope-'));
  for (const [file, body] of Object.entries(files)) {
    mkdirSync(join(dir, file, '..'), { recursive: true });
    writeFileSync(join(dir, file), body);
  }
  execSync('git init -q -b main && git add -A && git -c user.email=t@t -c user.name=t commit -qm init', { cwd: dir });
  return dir;
}

test('ignored install output is filtered while real tracked out-of-scope edits remain', async () => {
  const source = repo({ '.gitignore': 'generated/\n', 'owned/a.ts': 'a', 'docs/design/spec.md': 'original' });
  process.env.OPS_WORKSPACE_DIR = mkdtempSync(join(tmpdir(), 'scope-ws-'));
  const ws = await prepareWorkspace({ path: source, env: 'synthetic', checks: [], deploy: 'local' }, 'filter', 'ops/filter', 'main');
  for (const path of ['.pnpm-store/v11/files/x', 'node_modules/pkg/index.js', 'generated/cache']) {
    mkdirSync(join(ws, path, '..'), { recursive: true });
    writeFileSync(join(ws, path), 'generated');
  }
  writeFileSync(join(ws, 'docs/design/spec.md'), 'changed');
  const changed = await changedFiles(ws, 'main');
  assert.deepEqual(changed, ['docs/design/spec.md']);
  assert.deepEqual(outOfScope(changed, ['owned/']), ['docs/design/spec.md']);
});

import { workspaceDone, WORKSPACE_MIN_AGE_MS } from '../src/engineering.ts';
test('workspace sweep: only old workspaces of cases that left the pipeline with no active work orders', () => {
  const old = WORKSPACE_MIN_AGE_MS + 1;
  assert.equal(workspaceDone(old, 'done', 0), true);
  assert.equal(workspaceDone(old, 'blocked', 0), true);
  assert.equal(workspaceDone(old, 'in_review', 0), false); // review/QA/release still read it
  assert.equal(workspaceDone(old, 'verified', 0), false);
  assert.equal(workspaceDone(old, 'done', 1), false);       // a retry or later stage is queued
  assert.equal(workspaceDone(1000, 'done', 0), false);      // too fresh
});

test('a Studio task scope written as dir/** becomes a directory prefix that matches its files', () => {
  const [t] = parseStudioTasks('- **QA-002** `READY` · MEDIUM · VERIFY-001 — Audit `apps/api/test/**` and `docs/a.md`. Accept: suite passes.');
  assert.deepEqual(t!.scope, ['apps/api/test/', 'docs/a.md']);
  assert.deepEqual(outOfScope(['apps/api/test/x.test.ts', 'apps/api/src/y.ts'], t!.scope), ['apps/api/src/y.ts']);
});
