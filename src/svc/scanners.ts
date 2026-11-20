/**
 * Nightly security scanners (no external service): dependency audit and a tracked-file secret scan.
 * Both run in a clean clone of each configured repo. Commands are spawned with array args (no shell) and never install or run repo scripts.
 * Secret values are never stored: a finding holds rule, file and line only.
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { Sql } from '../db.ts';
import { heartbeat } from '../db.ts';
import { workerEnv } from '../agents.ts';

export type Exec = (cmd: string, args: string[], cwd: string) => Promise<{ code: number; out: string }>;

/** Array-arg spawn, no shell. Output is capped so a huge audit cannot exhaust memory. */
export const defaultExec: Exec = (cmd, args, cwd) => new Promise((resolve) => {
  const child = spawn(cmd, args, { cwd, env: workerEnv({ CI: '1', GIT_TERMINAL_PROMPT: '0' }), shell: false });
  let out = '';
  const t = setTimeout(() => child.kill('SIGTERM'), 5 * 60_000);
  const add = (d: Buffer) => { if (out.length < 20_000_000) out += d; };
  child.stdout.on('data', add); child.stderr.on('data', add);
  child.on('close', (code) => { clearTimeout(t); resolve({ code: code ?? -1, out }); });
  child.on('error', (e) => { clearTimeout(t); resolve({ code: -1, out: String(e) }); });
});

export interface Vuln { ecosystem: 'npm'; package: string; installed: string; fixedIn: string | null; advisory: string; severity: 'P0' | 'P1' | 'P2' | 'P3' }
const SEV: Record<string, Vuln['severity']> = { critical: 'P0', high: 'P1', moderate: 'P2', low: 'P3', info: 'P3' };
const sev = (s: unknown) => SEV[String(s)] ?? 'P3';

/** npm audit --json (v7+) or pnpm audit --json (advisories map). `installed` comes from the lockfile when npm's report omits it. */
export function parseAudit(json: unknown, installedOf: (pkg: string) => string = () => 'unknown'): Vuln[] {
  const j = json as { vulnerabilities?: Record<string, { via?: unknown[] }>; advisories?: Record<string, { module_name: string; severity: string; patched_versions?: string; github_advisory_id?: string; id?: number | string; findings?: { version: string }[] }> };
  const out = new Map<string, Vuln>();
  const add = (v: Vuln) => out.set(`${v.package}|${v.installed}|${v.advisory}`, v);
  for (const v of Object.values(j.vulnerabilities ?? {})) for (const via of v.via ?? []) {
    if (typeof via !== 'object' || !via) continue; // a string names another vulnerable package; its own entry carries the advisory
    const a = via as { source?: number; name: string; url?: string; severity?: string };
    const ghsa = a.url?.match(/GHSA-[\w-]+/)?.[0];
    add({ ecosystem: 'npm', package: a.name, installed: installedOf(a.name), fixedIn: null, advisory: ghsa ?? String(a.source ?? a.url ?? 'unknown'), severity: sev(a.severity) });
  }
  for (const a of Object.values(j.advisories ?? {})) for (const f of a.findings?.length ? a.findings : [{ version: 'unknown' }]) {
    const patched = a.patched_versions && a.patched_versions !== '<0.0.0' ? a.patched_versions : null;
    add({ ecosystem: 'npm', package: a.module_name, installed: f.version, fixedIn: patched, advisory: a.github_advisory_id ?? String(a.id ?? 'unknown'), severity: sev(a.severity) });
  }
  return [...out.values()];
}

export type SecretRule = { rule: string; re: RegExp };
export const SECRET_RULES: SecretRule[] = [
  { rule: 'private-key', re: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY(?: BLOCK)?-----/ },
  { rule: 'aws-access-key', re: /\bAKIA[0-9A-Z]{16}\b/ },
  { rule: 'github-token', re: /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{50,})\b/ },
  { rule: 'slack-token', re: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/ },
  { rule: 'stripe-live-key', re: /\b(?:sk|rk)_live_[0-9A-Za-z]{20,}\b/ },
  { rule: 'anthropic-key', re: /\bsk-ant-[A-Za-z0-9_-]{20,}\b/ },
  { rule: 'resend-key', re: /\bre_[A-Za-z0-9]{8,}_[A-Za-z0-9]{16,}\b/ },
];
const SKIP = /(^|\/)(node_modules|dist|build)\/|(\.lock|-lock\.json|-lock\.yaml|\.min\.js|\.map|\.svg|\.png|\.jpe?g|\.gif|\.webp|\.woff2?|\.ttf|\.pdf)$/i;

/** Pure: returns rule + file:line for each match. The matched text is discarded here. */
export function scanText(file: string, text: string): { rule: string; file: string; line: number }[] {
  const hits: { rule: string; file: string; line: number }[] = [];
  text.split('\n').forEach((l, i) => { if (l.length < 4000) for (const r of SECRET_RULES) if (r.re.test(l)) hits.push({ rule: r.rule, file: file, line: i + 1 }); });
  return hits;
}

async function trackedFiles(exec: Exec, ws: string): Promise<string[]> {
  const r = await exec('git', ['ls-files', '-z'], ws);
  return r.code === 0 ? r.out.split('\0').filter((f) => f && !SKIP.test(f)) : [];
}

async function cloneClean(exec: Exec, repoPath: string, repoId: string, root: string): Promise<string | null> {
  const ws = join(root, repoId);
  mkdirSync(root, { recursive: true });
  rmSync(ws, { recursive: true, force: true });
  const r = await exec('git', ['clone', '-q', '--no-hardlinks', repoPath, ws], root);
  return r.code === 0 ? ws : null;
}

/** Idempotent per advisory+package+version; rows for this repo that the scan no longer reports become 'fixed'. Only call after a scan that really ran. */
export async function recordVulnerabilities(sql: Sql, repoId: string, found: Vuln[]): Promise<{ opened: number; fixed: number }> {
  return sql.begin(async (tx) => {
    const keys = new Set<string>(); let opened = 0;
    for (const v of found) {
      keys.add(`${v.package}|${v.installed}|${v.advisory}`);
      const [r] = await tx<{ inserted: boolean }[]>`INSERT INTO vulnerabilities (ecosystem, package, installed, fixed_in, advisory, severity, repo)
        VALUES (${v.ecosystem}, ${v.package}, ${v.installed}, ${v.fixedIn}, ${v.advisory}, ${v.severity}, ${repoId})
        ON CONFLICT (ecosystem, package, installed, advisory) DO UPDATE SET severity = EXCLUDED.severity, fixed_in = COALESCE(EXCLUDED.fixed_in, vulnerabilities.fixed_in), repo = EXCLUDED.repo,
          status = CASE WHEN vulnerabilities.status = 'fixed' THEN 'open' ELSE vulnerabilities.status END
        RETURNING (xmax = 0) AS inserted`;
      if (r?.inserted) opened++;
    }
    const open = await tx<{ id: string; package: string; installed: string; advisory: string }[]>`SELECT id, package, installed, advisory FROM vulnerabilities WHERE repo = ${repoId} AND status IN ('open','upgrade_planned')`;
    const gone = open.filter((o) => !keys.has(`${o.package}|${o.installed}|${o.advisory}`)).map((o) => o.id);
    if (gone.length) await tx`UPDATE vulnerabilities SET status = 'fixed' WHERE id = ANY(${gone}::uuid[])`;
    return { opened, fixed: gone.length };
  });
}

/** Findings keyed (source, repo:rule:file:line). Triage states set by a person (accepted_risk, false_positive, triaged, in_progress) survive; vanished findings auto-resolve; a resolved one that returns reopens. */
export async function recordSecretFindings(sql: Sql, repoId: string, hits: { rule: string; file: string; line: number }[]): Promise<{ opened: number; resolved: number }> {
  return sql.begin(async (tx) => {
    const ids = new Set<string>(); let opened = 0;
    for (const h of hits) {
      const ext = `${repoId}:${h.rule}:${h.file}:${h.line}`; ids.add(ext);
      const [r] = await tx<{ inserted: boolean }[]>`INSERT INTO security_findings (source, external_id, title, severity, area, system, detail)
        VALUES ('secret-scan', ${ext}, ${`Possible ${h.rule} committed in ${h.file}:${h.line}`}, 'P1', 'Secrets', ${repoId}, ${tx.json({ repo: repoId, rule: h.rule, file: h.file, line: h.line } as never)})
        ON CONFLICT (source, external_id) DO UPDATE SET status = CASE WHEN security_findings.status = 'resolved' THEN 'open' ELSE security_findings.status END,
          resolved_at = CASE WHEN security_findings.status = 'resolved' THEN NULL ELSE security_findings.resolved_at END
        RETURNING (xmax = 0) AS inserted`;
      if (r?.inserted) opened++;
    }
    const open = await tx<{ id: string; external_id: string }[]>`SELECT id, external_id FROM security_findings WHERE source = 'secret-scan' AND detail->>'repo' = ${repoId} AND status IN ('open','triaged','in_progress')`;
    const gone = open.filter((o) => !ids.has(o.external_id)).map((o) => o.id);
    if (gone.length) await tx`UPDATE security_findings SET status = 'resolved', resolved_at = now(), version = version + 1 WHERE id = ANY(${gone}::uuid[])`;
    return { opened, resolved: gone.length };
  });
}

async function auditRepo(sql: Sql, repoId: string, ws: string, exec: Exec): Promise<string> {
  const pnpm = existsSync(join(ws, 'pnpm-lock.yaml')); const npm = existsSync(join(ws, 'package-lock.json'));
  if (!pnpm && !npm) return 'no lockfile';
  const r = pnpm ? await exec('pnpm', ['audit', '--json'], ws) : await exec('npm', ['audit', '--json', '--package-lock-only'], ws);
  let json: unknown;
  try { json = JSON.parse(r.out.slice(r.out.indexOf('{'))); } catch { return `audit output not readable (exit ${r.code})`; } // exit 1 just means vulnerabilities exist
  if ((json as { error?: unknown }).error) return 'audit service returned an error';
  const lock = npm ? JSON.parse(readFileSync(join(ws, 'package-lock.json'), 'utf8')) as { packages?: Record<string, { version?: string }> } : {};
  const res = await recordVulnerabilities(sql, repoId, parseAudit(json, (p) => lock.packages?.[`node_modules/${p}`]?.version ?? 'unknown'));
  return `${res.opened} new, ${res.fixed} resolved`;
}

async function secretsRepo(sql: Sql, repoId: string, ws: string, exec: Exec): Promise<string> {
  const hits: { rule: string; file: string; line: number }[] = [];
  for (const f of await trackedFiles(exec, ws)) {
    const p = join(ws, f);
    try {
      if (!statSync(p).isFile() || statSync(p).size > 1_000_000) continue;
      const buf = readFileSync(p);
      if (buf.includes(0)) continue; // binary
      hits.push(...scanText(f, buf.toString('utf8')));
    } catch { /* unreadable file: skip */ }
  }
  const res = await recordSecretFindings(sql, repoId, hits);
  return `${hits.length} hits, ${res.opened} new, ${res.resolved} resolved`;
}

/** Runs both scanners over every configured repo. A repo that cannot be cloned or audited changes nothing (no false "all clear"); the outcome is in the heartbeat detail. */
export async function scanAll(sql: Sql, o: { exec?: Exec; repos?: Record<string, { path: string }>; root?: string } = {}): Promise<Record<string, Record<string, string>>> {
  const exec = o.exec ?? defaultExec;
  const eng = o.repos && o.root ? null : await import('../engineering.ts'); // lazy: engineering.ts imports the supervisor
  const repos = o.repos ?? await eng!.repos(sql);
  const root = o.root ?? join(eng!.varDir(), 'scan');
  const result: Record<string, Record<string, string>> = {};
  for (const [id, repo] of Object.entries(repos)) {
    const r: Record<string, string> = {}; result[id] = r;
    if (!existsSync(repo.path)) { r.status = 'repository checkout missing'; continue; }
    const ws = await cloneClean(exec, repo.path, id, root);
    if (!ws) { r.status = 'clone failed'; continue; }
    try {
      r.dependencies = await auditRepo(sql, id, ws, exec).catch((e) => `failed: ${(e as Error).message.slice(0, 120)}`);
      r.secrets = await secretsRepo(sql, id, ws, exec).catch((e) => `failed: ${(e as Error).message.slice(0, 120)}`);
    } finally { rmSync(ws, { recursive: true, force: true }); }
  }
  await heartbeat(sql, 'scanner:last-run', 'ok', { repos: result });
  return result;
}

/** Database gate (like runResendReconciliationHourly): at most one run per ~day across restarts and instances. */
export async function runScanners(sql: Sql, o: Parameters<typeof scanAll>[1] = {}): Promise<boolean> {
  const [claimed] = await sql`INSERT INTO heartbeats (component, status, detail) VALUES ('scanners', 'running', '{}')
    ON CONFLICT (component) DO UPDATE SET at = now(), status = 'running'
      WHERE heartbeats.at <= now() - interval '23 hours' RETURNING 1`;
  if (!claimed) return false;
  try { await scanAll(sql, o); await heartbeat(sql, 'scanners', 'ok'); } catch (e) { await heartbeat(sql, 'scanners', 'error', { error: (e as Error).message.slice(0, 200) }); throw e; }
  return true;
}
