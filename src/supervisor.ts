/**
 * Supervisor and workers (M1, M3). Everything a worker knows lives in the
 * database: a restarted process re-reads queues, schedules and progress.
 */
import { hostname } from 'node:os';
import type { Sql } from './db.ts';
import { heartbeat, audit, getSetting } from './db.ts';
import { claim, renew, complete, fail, park, release, recoverLeases, LeaseLost, Cancelled, CODING_KINDS, type Lease, type ClaimOpts } from './queue.ts';
import { dispatchOutbox, sweepHandoffs } from './cases.ts';
import { runDueSchedules } from './scheduler.ts';
import { callModel, NoProvider, InvalidOutput, TIER_ESTIMATE_CENTS, type CallSpec, type CallResult } from './agents.ts';
import { useTool, NeedsDecision, ToolDenied, reserve, settle, budgetStatus, type AuthzRequest } from './policy.ts';
import { DEPARTMENTS, RESERVE_DEPARTMENTS } from './org.ts';

export interface Ctx {
  sql: Sql; lease: Lease; wo: Lease['wo']; signal: AbortSignal;
  model<T = string>(s: CallSpec<T>): Promise<CallResult<T>>;
  tool<T>(tool: string, req: Omit<AuthzRequest, 'role' | 'department' | 'tool'> & { integration?: string; action: Record<string, unknown>; impact?: string }, effect: () => Promise<T>): Promise<T>;
}
export type Handler = (ctx: Ctx) => Promise<Record<string, unknown>>;

const handlers = new Map<string, Handler>();
export function registerHandler(kind: string, h: Handler) { handlers.set(kind, h); }
export function handlerKinds() { return [...handlers.keys()]; }

export interface WorkerOpts extends ClaimOpts { id?: string; kind?: 'department' | 'coding'; idleMs?: number; stopSignal?: AbortSignal }

export function workerId(n: number | string) { return `${hostname()}:${process.pid}:${n}`; }

/** Executes one claimed work order. Exported for tests that drive workers step by step. */
export async function execute(sql: Sql, l: Lease, leaseSeconds = 120): Promise<string> {
  const ac = new AbortController();
  let lost = false;
  const timer = setInterval(() => {
    renew(sql, l, leaseSeconds).then((ok) => { if (!ok) ac.abort(new Cancelled(l.wo.id)); })
      .catch((e) => { if (e instanceof LeaseLost) { lost = true; ac.abort(e); } });
  }, Math.max(1000, (leaseSeconds * 1000) / 3));
  let reservation: string | null = null;
  try {
    const h = handlers.get(l.wo.kind);
    if (!h) { await fail(sql, l, `no handler registered for ${l.wo.kind}`, { retryable: false }); return 'failed'; }

    const estimate = Math.max(TIER_ESTIMATE_CENTS[l.wo.tier] ?? 0, l.wo.budget_cents);
    if (estimate > 0) {
      const b = await budgetStatus(sql, l.wo.department);
      const urgent = l.wo.priority < 40 || RESERVE_DEPARTMENTS.includes(l.wo.department);
      if (b.level === 'reduce' && !urgent && l.wo.priority >= 60) {
        await park(sql, l, 'blocked', `budget at ${Math.round(b.ratio * 100)}%: non-urgent scheduled work deferred (spec §15)`);
        return 'blocked';
      }
      reservation = await reserve(sql, l.wo.department, l.wo.id, estimate);
      if (!reservation) {
        await park(sql, l, 'blocked', `budget cap reached for ${l.wo.department} (${b.period}); reservation of ${estimate}c refused`);
        return 'blocked';
      }
    }
    const ctx: Ctx = {
      sql, lease: l, wo: l.wo, signal: ac.signal,
      model: (s) => callModel(sql, l, { ...s, signal: ac.signal }),
      tool: (tool, req, effect) => useTool(sql, l, tool, req, effect),
    };
    const result = await h(ctx);
    if (lost) throw new LeaseLost(l.wo.id);
    const [{ cost }] = await sql<{ cost: number }[]>`SELECT cost_cents AS cost FROM runs WHERE id = ${l.runId}`;
    await complete(sql, l, result);
    if (reservation) await settle(sql, reservation, cost);
    return 'succeeded';
  } catch (e) {
    const actual = reservation ? (await sql<{ cost: number }[]>`SELECT cost_cents AS cost FROM runs WHERE id = ${l.runId}`)[0]!.cost : 0;
    if (reservation) await settle(sql, reservation, actual);
    if (e instanceof LeaseLost || lost) {
      await audit(sql, { actor: l.workerId, action: 'lease.lost', result: 'abandoned', workOrderId: l.wo.id, detail: { token: l.token } }).catch(() => {});
      return 'lease_lost';
    }
    try {
      if (e instanceof Cancelled || ac.signal.reason instanceof Cancelled) { await release(sql, l); return 'cancelled'; }
      if (e instanceof NeedsDecision) { await park(sql, l, 'waiting', `founder decision ${e.decisionId}: ${e.reason}`); return 'waiting'; }
      if (e instanceof ToolDenied) { await fail(sql, l, e.message, { retryable: false, outcome: 'denied' }); return 'denied'; }
      if (e instanceof NoProvider) { await fail(sql, l, e.message, { retryAt: e.retryAt, refundAttempt: true, outcome: 'provider_limited' }); return 'provider_wait'; }
      if (e instanceof InvalidOutput) { await fail(sql, l, e.message, { outcome: 'invalid_output' }); return 'invalid_output'; }
      return await fail(sql, l, String((e as Error)?.stack ?? e).slice(0, 2000));
    } catch (inner) {
      if (inner instanceof LeaseLost) return 'lease_lost';
      throw inner;
    }
  } finally {
    clearInterval(timer);
  }
}

export async function registerWorker(sql: Sql, id: string, kind: string, detail: Record<string, unknown> = {}) {
  await sql`INSERT INTO workers (id, kind, host, pid, status, detail) VALUES (${id}, ${kind}, ${hostname()}, ${process.pid}, 'idle', ${sql.json(detail as never)})
    ON CONFLICT (id) DO UPDATE SET status = 'idle', last_heartbeat = now(), started_at = now(), pid = EXCLUDED.pid, detail = EXCLUDED.detail`;
}

/** Claims and executes work until stopped. Coding workers claim only coding kinds; department workers everything else. */
export async function runWorker(sql: Sql, o: WorkerOpts = {}): Promise<void> {
  const id = o.id ?? workerId(o.kind ?? 'department');
  const kind = o.kind ?? 'department';
  const opts: ClaimOpts = kind === 'coding' ? { ...o, kinds: CODING_KINDS } : { ...o, excludeKinds: [...(o.excludeKinds ?? []), ...CODING_KINDS] };
  await registerWorker(sql, id, kind);
  while (!o.stopSignal?.aborted) {
    try {
      const l = await claim(sql, id, opts);
      if (!l) {
        await sql`UPDATE workers SET last_heartbeat = now(), status = 'idle' WHERE id = ${id}`;
        await sleep(o.idleMs ?? 1500, o.stopSignal);
        continue;
      }
      await execute(sql, l, o.leaseSeconds ?? 120);
    } catch (e) {
      console.error(`[worker ${id}]`, (e as Error).message);
      await sleep(5000, o.stopSignal);
    }
  }
  await sql`UPDATE workers SET status = 'gone', current_work_order = NULL WHERE id = ${id}`.catch(() => {});
}

/** Housekeeping loops: outbox every second, leases every 15s, schedules every 30s, department heartbeats. */
export async function runSupervisor(sql: Sql, stop?: AbortSignal): Promise<void> {
  let tick = 0;
  while (!stop?.aborted) {
    try {
      await dispatchOutbox(sql);
      if (tick % 15 === 0) await recoverLeases(sql);
      if (tick % 30 === 0) {
        await runDueSchedules(sql);
        await departmentHeartbeats(sql);
        await heartbeat(sql, 'supervisor', 'ok', { pid: process.pid, host: hostname() });
      }
      if (tick % 900 === 0) await sweepHandoffs(sql);
    } catch (e) {
      console.error('[supervisor]', (e as Error).message);
    }
    tick++;
    await sleep(1000, stop);
  }
}

/** Writes one heartbeat per department summarising its queue, so the dashboard can explain each state. */
export async function departmentHeartbeats(sql: Sql): Promise<void> {
  const rows = await sql<{ department: string; queued: number; leased: number; waiting: number; blocked: number; failed: number }[]>`
    SELECT department,
           count(*) FILTER (WHERE status = 'queued')::int AS queued, count(*) FILTER (WHERE status = 'leased')::int AS leased,
           count(*) FILTER (WHERE status = 'waiting')::int AS waiting, count(*) FILTER (WHERE status = 'blocked')::int AS blocked,
           count(*) FILTER (WHERE status = 'failed' AND finished_at > now() - interval '7 days')::int AS failed
      FROM work_orders GROUP BY department`;
  const [{ live }] = await sql<{ live: number }[]>`SELECT count(*)::int AS live FROM workers WHERE kind = 'department' AND last_heartbeat > now() - interval '2 minutes' AND status <> 'gone'`;
  const paused = await getSetting(sql, 'pause.global', false);
  for (const d of DEPARTMENTS) {
    const q = rows.find((r) => r.department === d.id) ?? { queued: 0, leased: 0, waiting: 0, blocked: 0, failed: 0 };
    await heartbeat(sql, `dept:${d.id}`, paused ? 'paused' : live > 0 ? 'ok' : 'no_worker', { ...q, liveWorkers: live }, d.id);
  }
}

export function sleep(ms: number, signal?: AbortSignal) {
  return new Promise<void>((r) => {
    const t = setTimeout(r, ms);
    signal?.addEventListener('abort', () => { clearTimeout(t); r(); }, { once: true });
  });
}
