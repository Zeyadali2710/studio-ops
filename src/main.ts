/**
 * Entry point.
 *   node src/main.ts all            API + dashboard + supervisor + workers (the service)
 *   node src/main.ts serve|supervisor|worker [--coding]
 *   node src/main.ts migrate        migrations, org, policies, reference data
 *   node src/main.ts user:add <id> <founder|accountant|legal|viewer>
 *   node src/main.ts enqueue <kind> [json-input]
 *   node src/main.ts demo           load labelled demo fixtures
 */
import { accessSync, constants } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { connect } from './db.ts';
import { bootstrap } from './bootstrap.ts';
import { registerDefaultProviders } from './agents.ts';
import { registerEngineering, sweepWorkspaces } from './engineering.ts';
import { registerDepartments } from './departments.ts';
import { registerAdvisor } from './advisor.ts';
import { runSupervisor, runWorker, workerId } from './supervisor.ts';
import { buildServer } from './server.ts';
import { createUser, type Role } from './auth.ts';
import { enqueue } from './queue.ts';
import { KIND_DEPARTMENT, KIND_ROLE } from './org.ts';

const envFile = join(import.meta.dirname, '..', '.env');
// The coding worker runs as a user that cannot read .env (infra/cloud); it gets its env from systemd instead.
// loadEnvFile reports an unreadable file as ENOENT, so check readability first.
const readable = (f: string) => { try { accessSync(f, constants.R_OK); return true; } catch { return false; } };
if (readable(envFile)) process.loadEnvFile(envFile);

const [mode = 'all', ...args] = process.argv.slice(2);
const sql = connect(undefined, Number(process.env.OPS_DB_POOL ?? 12));
const stop = new AbortController();
const tasks: Promise<unknown>[] = [];

function registerAll() { registerDefaultProviders(); registerEngineering(); registerDepartments(); registerAdvisor(); }

async function main() {
  // The coding worker's login cannot migrate or seed (OPS-INFRA-02); the service does that.
  if (mode !== 'worker') await bootstrap(sql);
  if (mode === 'migrate' || mode === 'seed') { console.log('migrated and seeded'); return sql.end(); }
  if (mode === 'user:add') {
    const [id, role] = args as [string, Role];
    if (!id || !['founder', 'accountant', 'legal', 'viewer'].includes(role)) throw new Error('usage: user:add <id> <founder|accountant|legal|viewer>');
    const password = process.env.OPS_NEW_PASSWORD ?? randomBytes(12).toString('base64url');
    const { secret, uri } = await createUser(sql, id, role, password);
    console.log(`user ${id} (${role})\npassword: ${password}\nTOTP secret: ${secret}\nAdd to an authenticator app: ${uri}`);
    return sql.end();
  }
  if (mode === 'enqueue') {
    const kind = args[0]!;
    const wo = await enqueue(sql, { idemKey: `cli:${kind}:${Date.now()}`, department: KIND_DEPARTMENT[kind] ?? 'executive', kind, role: KIND_ROLE[kind] ?? 'exec.reporting', priority: 5, input: args[1] ? JSON.parse(args[1]) : { manual: true } });
    console.log(`enqueued ${wo.id}`);
    return sql.end();
  }
  if (mode === 'backup:report' || mode === 'restore:report') {
    // backup:report <system> <path> [ok|failed]   restore:report <system> <succeeded|failed> <rto_ms> [notes]
    const { statSync } = await import('node:fs');
    if (mode === 'backup:report') {
      const [system, path, status = 'ok'] = args;
      if (!system || !path || !['ok', 'failed'].includes(status)) throw new Error('usage: backup:report <system> <path> [ok|failed]');
      let size: number | null = null; try { size = statSync(path).size; } catch { /* a failed backup may leave no file */ }
      await sql`INSERT INTO backups (system, taken_at, size_bytes, location, retain_until, status, rpo_minutes, rto_minutes) VALUES (${system}, now(), ${size}, ${path}, now() + interval '30 days', ${status}, 1440, 60)`;
    } else {
      const [system, status, ms, notes] = args;
      if (!system || !['succeeded', 'failed'].includes(status ?? '')) throw new Error('usage: restore:report <system> <succeeded|failed> <rto_ms> [notes]');
      await sql`INSERT INTO restore_exercises (backup_id, started_at, finished_at, status, rto_actual_ms, notes)
        VALUES ((SELECT id FROM backups WHERE system = ${system} AND status = 'ok' ORDER BY taken_at DESC LIMIT 1), now() - make_interval(secs => ${Number(ms ?? 0) / 1000}), now(), ${status!}, ${Number(ms ?? 0)}, ${notes ?? null})`;
    }
    console.log(`${mode} recorded`);
    return sql.end();
  }
  if (mode === 'demo') { const { loadDemo } = await import('./demo.ts'); await loadDemo(sql); console.log('demo fixtures loaded (labelled demo)'); return sql.end(); }

  registerAll();
  if (mode === 'all' || mode === 'serve') {
    const app = buildServer(sql, { secureCookies: process.env.OPS_SECURE_COOKIES === '1' });
    await app.listen({ port: Number(process.env.OPS_PORT ?? 4600), host: process.env.OPS_HOST ?? '127.0.0.1' });
    console.log(`dashboard on http://${process.env.OPS_HOST ?? '127.0.0.1'}:${process.env.OPS_PORT ?? 4600}`);
    stop.signal.addEventListener('abort', () => { void app.close(); });
  }
  if (mode === 'all' || mode === 'supervisor') tasks.push(runSupervisor(sql, stop.signal));
  if (mode === 'all') {
    for (let i = 0; i < Number(process.env.OPS_DEPT_WORKERS ?? 3); i++) tasks.push(runWorker(sql, { id: workerId(`dept-${i}`), kind: 'department', stopSignal: stop.signal }));
    for (let i = 0; i < Number(process.env.OPS_CODING_WORKERS ?? 1); i++) tasks.push(runWorker(sql, { id: workerId(`coding-${i}`), kind: 'coding', stopSignal: stop.signal, leaseSeconds: 300 }));
  }
  if (mode === 'worker' && args.includes('--coding')) {
    // Workspaces are owned by the coding worker's user (mode 700), so only this process can remove them.
    const sweep = () => void sweepWorkspaces(sql).catch((e) => console.error('[workspace sweep]', (e as Error).message));
    sweep();
    const timer = setInterval(sweep, 15 * 60_000);
    stop.signal.addEventListener('abort', () => clearInterval(timer));
  }
  if (mode === 'worker') tasks.push(runWorker(sql, { id: workerId(args.includes('--coding') ? 'coding-x' : 'dept-x'), kind: args.includes('--coding') ? 'coding' : 'department', stopSignal: stop.signal, leaseSeconds: args.includes('--coding') ? 300 : 120 }));
}

/** On SIGTERM stop claiming, let running steps reach a fenced write or lose their lease safely, then exit. */
for (const sig of ['SIGTERM', 'SIGINT'] as const) {
  process.on(sig, async () => {
    if (stop.signal.aborted) process.exit(1);
    console.log(`${sig}: stopping`);
    stop.abort();
    await Promise.race([Promise.allSettled(tasks), new Promise((r) => setTimeout(r, 30_000))]);
    await sql.end({ timeout: 5 });
    process.exit(0);
  });
}

main().catch((e) => { console.error(e); process.exit(1); });
