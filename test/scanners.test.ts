import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { freshDb } from './helpers.ts';
import type { Sql } from '../src/db.ts';
import { parseAudit, scanText, scanAll, runScanners, type Exec } from '../src/svc/scanners.ts';
import { ingestGithub, closeResolvedCiCases } from '../src/svc/engineering.ts';
import { openCase } from '../src/cases.ts';
import { advisorContext } from '../src/advisor.ts';

let sql: Sql;
before(async () => { sql = await freshDb(); });
after(async () => { await sql.end(); });

const KEY = '-----BEGIN ' + 'RSA PRIVATE KEY-----';
const AUDIT = { vulnerabilities: { lodash: { via: [{ source: 1, name: 'lodash', url: 'https://github.com/advisories/GHSA-aaaa-bbbb-cccc', severity: 'high' }] } } };

/** Fake exec: "clone" writes a tiny repo into the target dir; audit returns `audit.current`. */
const audit = { current: AUDIT as unknown };
const exec: Exec = async (cmd, args, cwd) => {
  if (cmd === 'git' && args[0] === 'clone') {
    const ws = args[args.length - 1]!; mkdirSync(ws, { recursive: true });
    writeFileSync(join(ws, 'package-lock.json'), JSON.stringify({ packages: { 'node_modules/lodash': { version: '4.17.20' } } }));
    writeFileSync(join(ws, 'config.txt'), `a\n${KEY}\n`);
    return { code: 0, out: '' };
  }
  if (cmd === 'git' && args[0] === 'ls-files') return { code: 0, out: 'package-lock.json\0config.txt\0' };
  if (cmd === 'npm') return { code: 1, out: JSON.stringify(audit.current) };
  return { code: -1, out: `unexpected ${cmd} in ${cwd}` };
};

test('parsers: npm audit and secret rules (value never kept)', () => {
  const v = parseAudit(AUDIT, () => '4.17.20');
  assert.deepEqual(v.map((x) => [x.package, x.installed, x.advisory, x.severity]), [['lodash', '4.17.20', 'GHSA-aaaa-bbbb-cccc', 'P1']]);
  const hits = scanText('f.txt', `x\n${KEY}\n`);
  assert.deepEqual(hits, [{ rule: 'private-key', file: 'f.txt', line: 2 }]);
});

test('scanAll is idempotent, never stores the secret, and resolves what disappears', async () => {
  const root = mkdtempSync(join(tmpdir(), 'scan-test-'));
  const repos = { r1: { path: root } };
  await scanAll(sql, { exec, repos, root });
  await scanAll(sql, { exec, repos, root });
  assert.equal((await sql`SELECT 1 FROM vulnerabilities WHERE repo = 'r1' AND status = 'open'`).length, 1);
  const f = await sql<{ title: string; detail: unknown }[]>`SELECT title, detail FROM security_findings WHERE source = 'secret-scan'`;
  assert.equal(f.length, 1);
  assert.ok(!JSON.stringify(f).includes('BEGIN RSA'), 'secret text must not be stored');
  audit.current = { vulnerabilities: {} };
  await scanAll(sql, { exec, repos, root });
  assert.equal((await sql`SELECT 1 FROM vulnerabilities WHERE repo = 'r1' AND status = 'fixed'`).length, 1);
  audit.current = 'not json';
  await scanAll(sql, { exec: async (c, a, d) => c === 'npm' ? { code: 1, out: 'boom' } : exec(c, a, d), repos, root });
  assert.equal((await sql`SELECT 1 FROM vulnerabilities WHERE status = 'open'`).length, 0, 'a failed audit changes nothing');
});

test('runScanners is gated to once per day', async () => {
  const root = mkdtempSync(join(tmpdir(), 'scan-test-'));
  const o = { exec, repos: { r1: { path: root } }, root };
  assert.equal(await runScanners(sql, o), true);
  assert.equal(await runScanners(sql, o), false);
});

test('ingestGithub upserts PRs and check runs idempotently', async () => {
  const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200 });
  const fetcher = (async (url: string | URL | Request) => {
    const u = String(url);
    if (u.includes('/pulls?')) return json([{ number: 7, html_url: 'https://github.com/o/r/pull/7', head: { sha: 'abc' }, state: 'open' }]);
    if (u.endsWith('/pulls/7')) return json({ number: 7, html_url: 'https://github.com/o/r/pull/7', head: { sha: 'abc', ref: 'ops/x' }, state: 'open', merged: false, title: 'Fix', additions: 5, deletions: 2, changed_files: 1, created_at: '2026-11-01T00:00:00Z' });
    if (u.includes('/commits/main/')) return json({ check_runs: [] });
    if (u.includes('/check-runs')) return json({ check_runs: [{ id: 99, name: 'pnpm typecheck', status: 'completed', conclusion: 'success', started_at: '2026-11-01T00:00:00Z', completed_at: '2026-11-01T00:00:10Z' }] });
    return new Response('{}', { status: 404 });
  }) as typeof fetch;
  const o = { fetcher, token: async () => 'tok', repos: { studio: 'o/r' } };
  assert.deepEqual(await ingestGithub(sql, o), { prs: 1, checks: 1 });
  await ingestGithub(sql, o);
  const [c] = await sql<{ n: number; additions: number }[]>`SELECT count(*)::int n, max(additions)::int additions FROM code_changes WHERE pr_number = 7`;
  assert.deepEqual(c, { n: 1, additions: 5 });
  const b = await sql<{ kind: string; status: string; duration_ms: number }[]>`SELECT kind, status, duration_ms FROM build_runs WHERE source = 'github'`;
  assert.deepEqual(b.map((x) => ({ ...x })), [{ kind: 'typecheck', status: 'passed', duration_ms: 10000 }]);
});

test('a green main closes stale "CI is red" cases, and the advisor sees open PRs with their checks', async () => {
  await sql.begin((tx) => openCase(tx, { kind: 'eng_proposal', source: 'eng.failed_check', sourceExternalId: 'ci:studio:abc:apps/api:test', fingerprint: 'ci:studio:abc:apps/api:test', department: 'engineering', owner: 'eng.cto', title: 'CI is red on main: apps/api test', summary: 's', severity: 'P2', demo: false, data: {}, nextAction: 'x', actor: 'test' }));
  assert.equal(await closeResolvedCiCases(sql, 'other'), 0);
  assert.equal(await closeResolvedCiCases(sql, 'studio'), 1);
  assert.equal(await closeResolvedCiCases(sql, 'studio'), 0);
  const ctx = await advisorContext(sql, 'engineering') as { openPullRequests?: { number: number; checks: { status: string }[] }[] };
  const pr = ctx.openPullRequests?.find((p) => p.number === 7);
  assert.ok(pr && pr.checks.some((c) => c.status === 'passed'), 'PR 7 listed with its passed check');
});
