import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { changedFiles, outOfScope, prepareWorkspace } from '../src/engineering.ts';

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
