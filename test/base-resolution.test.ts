import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { changedFiles } from '../src/engineering.ts';

const git = (cwd: string, ...a: string[]) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...a], { cwd, encoding: 'utf8' }).trim();

test('scope check compares against upstream/main, not a stale local main', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'base-'));
  const src = join(dir, 'src'); git(dir, 'init', '-q', '-b', 'main', src);
  writeFileSync(join(src, 'a.txt'), 'a'); git(src, 'add', '.'); git(src, 'commit', '-qm', 'one');
  const ws = join(dir, 'ws'); git(dir, 'clone', '-q', src, ws);
  writeFileSync(join(src, 'upstream-change.txt'), 'u'); git(src, 'add', '.'); git(src, 'commit', '-qm', 'merged upstream since the clone');
  git(ws, 'fetch', '-q', src, 'main:refs/remotes/upstream/main');
  git(ws, 'checkout', '-q', '-b', 'ops/task', 'upstream/main');
  assert.deepEqual(await changedFiles(ws, 'main'), [], 'an untouched workspace has no changes');
  writeFileSync(join(ws, 'mine.txt'), 'm'); git(ws, 'add', '.'); git(ws, 'commit', '-qm', 'mine');
  assert.deepEqual(await changedFiles(ws, 'main'), ['mine.txt']);
});
