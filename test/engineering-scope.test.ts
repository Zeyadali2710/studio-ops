import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { addStudioLedgerCommit, changedFiles, outOfScope, parseStudioTasks, prepareWorkspace } from '../src/engineering.ts';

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

test('release rebases the task onto the latest base, so two PRs that both edit the Studio ledger do not conflict', async () => {
  const sh = (cmd: string, cwd: string) => execSync(cmd, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const root = mkdtempSync(join(tmpdir(), 'ledger-'));
  const src = join(root, 'src'); const rel = join(root, 'rel.git');
  mkdirSync(join(src, 'ai'), { recursive: true });
  sh('git init -q -b main && git config user.email t@t && git config user.name t', src);
  writeFileSync(join(src, 'ai', 'TASKS.md'), '# Open\n\n# Done (compact)\n');
  writeFileSync(join(src, 'ai', 'CHANGELOG.md'), '| Date | Change | Reason | Impact |\n|---|---|---|---|\n');
  sh('git add -A && git commit -q -m base', src);
  sh('git checkout -q -b ops/task', src);
  writeFileSync(join(src, 'code.ts'), 'export const x = 1;\n');
  sh('git add -A && git commit -q -m task', src);
  const reviewed = sh('git rev-parse HEAD', src);
  sh('git checkout -q main', src);
  // another PR merges first and edits the same ledger spot
  writeFileSync(join(src, 'ai', 'TASKS.md'), '# Open\n\n# Done (compact)\n\n## 2026-11-18 — Studio Ops\n\n- OPS-OTHER — earlier PR <!-- studio-ops:other -->\n');
  sh('git commit -q -am other', src);
  const main = sh('git rev-parse HEAD', src);
  sh(`git init -q --bare ${rel}`, root);
  sh(`git fetch -q ${src} '+refs/heads/*:refs/src/*'`, rel);
  assert.equal(sh('git rev-parse refs/src/ops/task', rel), reviewed);
  sh('git update-ref refs/ops/task refs/src/ops/task', rel);
  const head = await addStudioLedgerCommit(rel, 'task', 'anthropic', { id: 'abcdef1234', title: 'T', outcome: 'done.', reviewVerdict: 'approved', checks: ['pnpm lint'], date: '2026-11-18' });
  sh(`git merge-base --is-ancestor ${main} ${head}`, rel); // throws if the latest base is not under the task
  const tasks = sh(`git show ${head}:ai/TASKS.md`, rel);
  assert.match(tasks, /studio-ops:other/);
  assert.match(tasks, /studio-ops:abcdef12/);
  assert.equal(sh(`git show ${head}:code.ts`, rel), 'export const x = 1;');
  assert.equal(sh('git rev-parse refs/ops/task', rel), head);
});
