import { cpSync, mkdtempSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execSync } from 'node:child_process';
import type { Sql } from '../../src/db.ts';
import { setSetting } from '../../src/db.ts';
import { claim, recoverLeases, CODING_KINDS } from '../../src/queue.ts';
import { dispatchOutbox } from '../../src/cases.ts';
import { execute, registerWorker } from '../../src/supervisor.ts';
import { registerProvider, fakeProvider, extractJson, type ModelJob } from '../../src/agents.ts';
import { registerEngineering } from '../../src/engineering.ts';
import { registerDepartments } from '../../src/departments.ts';
import { activatePolicy } from '../../src/policy.ts';
import { workerDb } from '../../test/helpers.ts';

export const FIXTURE = join(import.meta.dirname, '..', 'fixtures', 'sample-app');

/** A fresh git repo from the fixture template. `fixHours` removes the proactive-scenario defect first. */
export function makeFixtureRepo(o: { fixHours?: boolean } = {}): string {
  const dir = mkdtempSync(join(tmpdir(), 'ops-fixture-'));
  cpSync(FIXTURE, dir, { recursive: true });
  if (o.fixHours) writeFileSync(join(dir, 'src/hours.js'), readFileSync(join(dir, 'src/hours.js'), 'utf8').replace('minute <= closeMinute', 'minute < closeMinute'));
  execSync('git init -q -b main && git add -A && git -c user.email=t@t -c user.name=t commit -qm init', { cwd: dir });
  return dir;
}

export async function useFixture(sql: Sql, path: string) {
  process.env.OPS_VAR_DIR ??= mkdtempSync(join(tmpdir(), 'ops-var-'));
  await setSetting(sql, 'repos', { studio: null, fixture: { path, env: 'synthetic', base: 'main', checks: ['node --test'], smoke: 'node scripts/smoke.mjs', discover: [{ id: 'tests', cmd: 'node --test' }], deploy: 'local' } }, 'test');
  await setSetting(sql, 'support.default_repo', 'fixture', 'test');
}

/** Implementer that edits files the way a model would, keyed on what the task is about. */
export function implementer(job: ModelJob): void {
  const cwd = job.cwd!;
  if (/price|\$5500|cents/i.test(job.prompt)) {
    writeFileSync(join(cwd, 'src/price.js'), "export function formatPrice(cents) {\n  return '$' + (cents / 100).toFixed(2);\n}\n");
    if (existsSync(join(cwd, 'test'))) writeFileSync(join(cwd, 'test/price.test.js'), "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\nimport { formatPrice } from '../src/price.js';\ntest('cents are shown as dollars', () => assert.equal(formatPrice(5500), '$55.00'));\n");
  }
  if (/isOpen|closing|17:00/i.test(job.prompt)) writeFileSync(join(cwd, 'src/hours.js'), readFileSync(join(cwd, 'src/hours.js'), 'utf8').replace('minute <= closeMinute', 'minute < closeMinute'));
}

const ok = (text: string) => ({ text, costUsd: 0.01, tokensIn: 100, tokensOut: 50, model: 'fake' });

/** Two families so independent review is exercised. fake-a implements, fake-b reviews. */
export function installFakes(o: { implement?: (job: ModelJob, n: number) => void } = {}) {
  const a = fakeProvider('fake-a', 'fam-a', (job, n) => {
    if (/triage customer support/i.test(job.system ?? '')) {
      const msg = job.prompt;
      return ok(JSON.stringify({ category: /refund/i.test(msg) ? 'complaint' : 'bug', summary: msg.split('<<<')[1]?.split('>>>')[0]?.trim().slice(0, 300) ?? 'x', steps: 'Open a booking', expected: 'Price shows $55.00', urgency: 'P2', language: 'en' }));
    }
    if (/bounded engineering spec/i.test(job.system ?? '')) {
      const owned = /price/i.test(job.prompt) ? ['src/price.js', 'test/price.test.js'] : ['src/hours.js'];
      return ok(JSON.stringify({ owned, acceptance: ['node --test passes'], risk: 'low', rationale: 'smallest change' }));
    }
    if (/independent code reviewer/i.test(job.system ?? '')) return ok(JSON.stringify({ verdict: 'approve', findings: [], summary: 'same family review' }));
    (o.implement ?? implementer)(job, n);
    return ok('done');
  });
  const b = fakeProvider('fake-b', 'fam-b', () => ok(JSON.stringify({ verdict: 'approve', findings: [], summary: 'Minimal, in scope, tests cover it.' })));
  registerProvider(a); registerProvider(b);
  return { a, b };
}

export async function useFakeRouting(sql: Sql) {
  await setSetting(sql, 'routing', {
    local: [{ provider: 'fake-a', model: 'a-small' }], fast: [{ provider: 'fake-a', model: 'a-small' }],
    strong: [{ provider: 'fake-a', model: 'a-large' }], critical: [{ provider: 'fake-a', model: 'a-large' }, { provider: 'fake-b', model: 'b-large' }],
  }, 'test');
}

let registered = false;
export function registerAll() { if (!registered) { registerEngineering(); registerDepartments(); registered = true; } }

/** Runs the company until no work is runnable (or `max` steps). Returns the outcomes executed. */
/** Coding kinds always run on a separate connection as the restricted worker role (OPS-INFRA-02), as on the server. */
export async function drain(sql: Sql, o: { max?: number; worker?: string; skipKinds?: string[]; coding?: Sql } = {}): Promise<string[]> {
  if (!o.coding) {
    const coding = await workerDb(sql);
    try { return await drain(sql, { ...o, coding }); } finally { await coding.end(); }
  }
  const { coding } = o;
  const worker = o.worker ?? 'test-worker';
  await registerWorker(sql, worker, 'department');
  await registerWorker(coding, `${worker}-coding`, 'coding');
  const outcomes: string[] = [];
  for (let i = 0; i < (o.max ?? 200); i++) {
    await dispatchOutbox(sql);
    await recoverLeases(sql);
    const codingKinds = CODING_KINDS.filter((k) => !o.skipKinds?.includes(k));
    const c = codingKinds.length ? await claim(coding, `${worker}-coding`, { kinds: codingKinds }) : null;
    if (c) { outcomes.push(`${c.wo.kind}:${await execute(coding, c, 60)}`); continue; }
    const l = await claim(sql, worker, { excludeKinds: [...(o.skipKinds ?? []), ...CODING_KINDS] });
    if (!l) { if ((await dispatchOutbox(sql)) === 0) break; continue; }
    outcomes.push(`${l.wo.kind}:${await execute(sql, l, 60)}`);
  }
  return outcomes;
}

export async function activate(sql: Sql, name: string) {
  const [p] = await sql<{ id: string }[]>`SELECT id FROM policies WHERE name = ${name} ORDER BY version DESC LIMIT 1`;
  await sql.begin((tx) => activatePolicy(tx, p!.id, 'founder', 'acceptance test'));
}

export { extractJson };
