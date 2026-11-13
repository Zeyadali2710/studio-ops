/**
 * Durable work orders (spec §6; founder requirement M3).
 *
 * A worker claims one work order with a lease and a fresh fencing token. Every
 * write it makes afterwards is conditioned on that token, so a worker whose
 * lease expired (and whose work was reassigned) cannot commit anything: its
 * UPDATE matches zero rows and it gets LeaseLost. Progress and completed
 * actions live in the database, so a new worker resumes rather than restarts.
 */
import type { Sql, Tx } from './db.ts';
import { audit, emit, getSetting } from './db.ts';

export class LeaseLost extends Error { constructor(id: string) { super(`lease lost for work order ${id}`); } }
export class Cancelled extends Error { constructor(id: string) { super(`work order ${id} was cancelled`); } }

export interface EnqueueSpec {
  idemKey: string; department: string; kind: string; role: string;
  caseId?: string | null; parentId?: string | null; tier?: string; risk?: 'low' | 'medium' | 'high' | 'critical';
  mission?: string; scope?: Record<string, unknown>; acceptance?: unknown[]; input?: Record<string, unknown>;
  budgetCents?: number; priority?: number; maxAttempts?: number; notBefore?: Date; deadline?: Date; policyVersion?: string;
}

export interface WorkOrder {
  id: string; idem_key: string; case_id: string | null; parent_id: string | null; department: string; kind: string; role: string;
  tier: string; risk: string; mission: string; scope: Record<string, any>; acceptance: unknown[]; input: Record<string, any>;
  budget_cents: number; priority: number; status: string; attempts: number; max_attempts: number; fencing_token: string;
  lease_owner: string | null; lease_expires_at: Date | null; cancel_requested: boolean; progress: Record<string, any>;
  result: Record<string, any> | null; wait_reason: string | null; created_at: Date;
}

export interface Lease { wo: WorkOrder; token: string; workerId: string; runId: string }

/** Coding work runs one at a time by default on the 16 GB host (M3). */
export const CODING_KINDS = ['eng.implement', 'eng.review'];

export async function enqueue(tx: Tx, s: EnqueueSpec): Promise<WorkOrder> {
  const [role] = await tx<{ tier: string }[]>`SELECT tier FROM roles WHERE id = ${s.role}`;
  if (!role) throw new Error(`unknown role ${s.role}`);
  const [row] = await tx<WorkOrder[]>`
    INSERT INTO work_orders (idem_key, case_id, parent_id, department, kind, role, tier, risk, mission, scope, acceptance, input,
                             budget_cents, priority, max_attempts, not_before, deadline, policy_version)
    VALUES (${s.idemKey}, ${s.caseId ?? null}, ${s.parentId ?? null}, ${s.department}, ${s.kind}, ${s.role}, ${s.tier ?? role.tier},
            ${s.risk ?? 'low'}, ${s.mission ?? ''}, ${tx.json((s.scope ?? {}) as never)}, ${tx.json((s.acceptance ?? []) as never)},
            ${tx.json((s.input ?? {}) as never)}, ${s.budgetCents ?? 0}, ${s.priority ?? 50}, ${s.maxAttempts ?? 3},
            COALESCE(${s.notBefore ?? null}::timestamptz, now()), ${s.deadline ?? null}, ${s.policyVersion ?? null})
    ON CONFLICT (idem_key) DO NOTHING RETURNING *`;
  if (row) {
    await audit(tx, { actor: 'queue', action: 'work_order.enqueued', result: 'ok', workOrderId: row.id, caseId: row.case_id, resource: s.kind });
    return row;
  }
  const [existing] = await tx<WorkOrder[]>`SELECT * FROM work_orders WHERE idem_key = ${s.idemKey}`;
  return existing!;
}

export interface ClaimOpts { leaseSeconds?: number; kinds?: string[]; excludeKinds?: string[]; host?: string }

/**
 * Claims the highest-priority eligible work order. Not eligible: global pause,
 * paused department or role, not_before in the future, or (for coding kinds)
 * the coding concurrency limit already reached.
 */
export async function claim(sql: Sql, workerId: string, o: ClaimOpts = {}): Promise<Lease | null> {
  return sql.begin(async (tx) => {
    if (await getSetting(tx, 'pause.global', false)) return null;
    // Serialises claims so the coding-concurrency count cannot race.
    await tx`SELECT pg_advisory_xact_lock(hashtext('ops.claim'))`;
    const limit = await getSetting(tx, 'coding_concurrency', 1);
    const [{ n }] = await tx<{ n: number }[]>`SELECT count(*)::int AS n FROM work_orders WHERE status = 'leased' AND kind = ANY(${CODING_KINDS})`;
    const codingFull = n >= limit;
    const kinds = o.kinds ?? null;
    const exclude = [...(o.excludeKinds ?? []), ...(codingFull ? CODING_KINDS : [])];
    const [wo] = await tx<WorkOrder[]>`
      SELECT w.* FROM work_orders w
        JOIN departments d ON d.id = w.department
        JOIN roles r ON r.id = w.role
       WHERE w.status = 'queued' AND w.not_before <= now() AND NOT d.paused AND NOT r.paused
         AND (${kinds}::text[] IS NULL OR w.kind = ANY(${kinds}::text[]))
         AND NOT (w.kind = ANY(${exclude}::text[]))
       ORDER BY w.priority, w.created_at
       FOR UPDATE OF w SKIP LOCKED LIMIT 1`;
    if (!wo) return null;
    const leaseSeconds = o.leaseSeconds ?? 120;
    const [leased] = await tx<WorkOrder[]>`
      UPDATE work_orders SET status = 'leased', lease_owner = ${workerId}, lease_expires_at = now() + make_interval(secs => ${leaseSeconds}),
             fencing_token = fencing_token + 1, attempts = attempts + 1, updated_at = now()
       WHERE id = ${wo.id} RETURNING *`;
    const [run] = await tx<{ id: string }[]>`
      INSERT INTO runs (work_order_id, worker_id, fencing_token, attempt) VALUES (${wo.id}, ${workerId}, ${leased!.fencing_token}, ${leased!.attempts}) RETURNING id`;
    await tx`UPDATE workers SET status = 'working', current_work_order = ${wo.id}, last_heartbeat = now() WHERE id = ${workerId}`;
    await tx`UPDATE roles SET last_heartbeat = now() WHERE id = ${wo.role}`;
    return { wo: leased!, token: String(leased!.fencing_token), workerId, runId: run!.id };
  });
}

/** Any fenced write. Throws LeaseLost when the token or owner no longer match. */
async function fenced(tx: Tx, l: Lease, patch: (tx: Tx) => Promise<{ count: number }>) {
  const r = await patch(tx);
  if (r.count === 0) throw new LeaseLost(l.wo.id);
}

/** Extends the lease. Returns false if the work order was cancelled (caller must stop). */
export async function renew(sql: Tx, l: Lease, leaseSeconds = 120): Promise<boolean> {
  const rows = await sql<{ cancel_requested: boolean }[]>`
    UPDATE work_orders SET lease_expires_at = now() + make_interval(secs => ${leaseSeconds}), updated_at = now()
     WHERE id = ${l.wo.id} AND fencing_token = ${l.token} AND lease_owner = ${l.workerId} AND status = 'leased'
     RETURNING cancel_requested`;
  if (rows.length === 0) throw new LeaseLost(l.wo.id);
  await sql`UPDATE workers SET last_heartbeat = now() WHERE id = ${l.workerId}`;
  return !rows[0]!.cancel_requested;
}

/** Throws if the lease is gone or cancellation/pause was requested. Call before every external effect (§6). */
export async function assertActive(tx: Tx, l: Lease): Promise<void> {
  const [w] = await tx<{ ok: boolean; cancel: boolean; paused: boolean }[]>`
    SELECT (w.fencing_token = ${l.token} AND w.lease_owner = ${l.workerId} AND w.status = 'leased') AS ok,
           w.cancel_requested AS cancel, (d.paused OR r.paused OR COALESCE((SELECT value::text = 'true' FROM settings WHERE key = 'pause.global'), false)) AS paused
      FROM work_orders w JOIN departments d ON d.id = w.department JOIN roles r ON r.id = w.role WHERE w.id = ${l.wo.id}`;
  if (!w?.ok) throw new LeaseLost(l.wo.id);
  if (w.cancel || w.paused) throw new Cancelled(l.wo.id);
}

export async function saveProgress(tx: Tx, l: Lease, patch: Record<string, unknown>): Promise<void> {
  await fenced(tx, l, (t) => t`UPDATE work_orders SET progress = progress || ${t.json(patch as never)}, updated_at = now()
    WHERE id = ${l.wo.id} AND fencing_token = ${l.token} AND lease_owner = ${l.workerId} AND status = 'leased'`);
  Object.assign(l.wo.progress, patch);
}

interface RunInfo { provider?: string; model?: string; costCents?: number; tokensIn?: number; tokensOut?: number; evidence?: unknown[] }

async function endRun(tx: Tx, l: Lease, outcome: string, info: RunInfo = {}, error: string | null = null) {
  await tx`UPDATE runs SET ended_at = now(), outcome = ${outcome}, provider = COALESCE(${info.provider ?? null}, provider), model = COALESCE(${info.model ?? null}, model),
           cost_cents = cost_cents + ${info.costCents ?? 0}, tokens_in = tokens_in + ${info.tokensIn ?? 0}, tokens_out = tokens_out + ${info.tokensOut ?? 0},
           evidence = evidence || ${tx.json((info.evidence ?? []) as never)}, error = ${error} WHERE id = ${l.runId}`;
  await tx`UPDATE workers SET status = 'idle', current_work_order = NULL, last_heartbeat = now() WHERE id = ${l.workerId}`;
}

export async function complete(sql: Sql, l: Lease, result: Record<string, unknown>, info: RunInfo = {}): Promise<void> {
  await sql.begin(async (tx) => {
    await fenced(tx, l, (t) => t`UPDATE work_orders SET status = 'succeeded', result = ${t.json(result as never)}, lease_owner = NULL, lease_expires_at = NULL,
      finished_at = now(), updated_at = now() WHERE id = ${l.wo.id} AND fencing_token = ${l.token} AND lease_owner = ${l.workerId} AND status = 'leased'`);
    await endRun(tx, l, 'succeeded', info);
    await audit(tx, { actor: l.wo.role, action: `${l.wo.kind}.completed`, result: 'ok', workOrderId: l.wo.id, caseId: l.wo.case_id, detail: { summary: result.summary ?? null } });
    // Only freed coding capacity matters to the engineering planner (M2: "when a worker becomes available").
    if (CODING_KINDS.includes(l.wo.kind)) await emit(tx, 'worker.available', { workerId: l.workerId, kind: l.wo.kind }, null);
  });
}

/**
 * Failure: retry with the department's backoff while attempts remain, else
 * mark failed (visible on the dashboard). `retryAt` overrides the backoff, e.g.
 * a provider usage limit that resets at a known time.
 */
export async function fail(sql: Sql, l: Lease, error: string, o: { retryable?: boolean; retryAt?: Date; outcome?: string; info?: RunInfo; refundAttempt?: boolean } = {}): Promise<'retry' | 'failed'> {
  return sql.begin(async (tx) => {
    const [d] = await tx<{ retry_policy: { backoffSeconds: number[] } }[]>`SELECT retry_policy FROM departments WHERE id = ${l.wo.department}`;
    const attempts = l.wo.attempts - (o.refundAttempt ? 1 : 0);
    const retry = (o.retryable ?? true) && attempts < l.wo.max_attempts;
    const backoff = d!.retry_policy.backoffSeconds[Math.min(attempts - 1, d!.retry_policy.backoffSeconds.length - 1)] ?? 60;
    const at = o.retryAt ?? new Date(Date.now() + backoff * 1000);
    await fenced(tx, l, (t) => t`UPDATE work_orders SET status = ${retry ? 'queued' : 'failed'}, last_error = ${error}, attempts = ${attempts},
      not_before = CASE WHEN ${retry} THEN ${at}::timestamptz ELSE now() END, lease_owner = NULL, lease_expires_at = NULL, updated_at = now(),
      finished_at = ${retry ? null : new Date()} WHERE id = ${l.wo.id} AND fencing_token = ${l.token} AND lease_owner = ${l.workerId} AND status = 'leased'`);
    await endRun(tx, l, o.outcome ?? (retry ? 'retry' : 'failed'), o.info, error);
    await audit(tx, { actor: l.wo.role, action: `${l.wo.kind}.failed`, result: retry ? 'retry_scheduled' : 'failed', workOrderId: l.wo.id, caseId: l.wo.case_id, detail: { error: error.slice(0, 500) } });
    // Engineering cases go to blocked so the planner's orphan self-heal does not reschedule a permanent failure forever.
    if (!retry && l.wo.case_id) await tx`UPDATE cases SET next_action = ${`Work order ${l.wo.kind} failed after ${attempts} attempts: ${error.slice(0, 200)}`},
      status = CASE WHEN department = 'engineering' AND status IN ('scheduled','in_review','verified') THEN 'blocked' ELSE status END,
      updated_at = now(), version = version + 1 WHERE id = ${l.wo.case_id}`;
    return retry ? 'retry' : 'failed';
  });
}

/** Parks the work order (waiting on a decision, a dependency or budget). Other work keeps flowing. */
export async function park(sql: Sql, l: Lease, status: 'waiting' | 'blocked', reason: string, info: RunInfo = {}): Promise<void> {
  await sql.begin(async (tx) => {
    await fenced(tx, l, (t) => t`UPDATE work_orders SET status = ${status}, wait_reason = ${reason}, lease_owner = NULL, lease_expires_at = NULL,
      attempts = attempts - 1, updated_at = now() WHERE id = ${l.wo.id} AND fencing_token = ${l.token} AND lease_owner = ${l.workerId} AND status = 'leased'`);
    await endRun(tx, l, status, info, reason);
    await audit(tx, { actor: l.wo.role, action: `${l.wo.kind}.${status}`, result: status, workOrderId: l.wo.id, caseId: l.wo.case_id, detail: { reason } });
  });
}

export async function release(sql: Sql, l: Lease, outcome = 'cancelled'): Promise<void> {
  await sql.begin(async (tx) => {
    const r = await tx`UPDATE work_orders SET status = 'cancelled', lease_owner = NULL, lease_expires_at = NULL, finished_at = now(), updated_at = now()
      WHERE id = ${l.wo.id} AND fencing_token = ${l.token} AND status = 'leased'`;
    if (r.count) await endRun(tx, l, outcome);
    await audit(tx, { actor: l.workerId, action: 'work_order.cancelled', result: 'cancelled', workOrderId: l.wo.id, caseId: l.wo.case_id });
  });
}

/** Moves a parked work order back to the queue (decision approved, dependency resolved, budget freed). */
export async function resume(tx: Tx, id: string, by: string, input: Record<string, unknown> = {}): Promise<void> {
  await tx`UPDATE work_orders SET status = 'queued', wait_reason = NULL, not_before = now(), input = input || ${tx.json(input as never)}, updated_at = now()
    WHERE id = ${id} AND status IN ('waiting','blocked','failed')`;
  await audit(tx, { actor: by, action: 'work_order.resumed', result: 'ok', workOrderId: id });
}

export async function requestCancel(tx: Tx, id: string, by: string): Promise<void> {
  await tx`UPDATE work_orders SET cancel_requested = true, status = CASE WHEN status IN ('queued','waiting','blocked') THEN 'cancelled' ELSE status END,
    updated_at = now() WHERE id = ${id}`;
  await audit(tx, { actor: by, action: 'work_order.cancel_requested', result: 'ok', workOrderId: id });
}

/** Expired leases go back to the queue; the crashed worker's run is closed as lease_lost. */
export async function recoverLeases(sql: Sql): Promise<number> {
  return sql.begin(async (tx) => {
    const rows = await tx<{ id: string; lease_owner: string; fencing_token: string; case_id: string | null }[]>`
      UPDATE work_orders SET status = 'queued', lease_owner = NULL, lease_expires_at = NULL, not_before = now(), updated_at = now()
       WHERE status = 'leased' AND lease_expires_at < now()
       RETURNING id, (SELECT lease_owner FROM work_orders x WHERE x.id = work_orders.id) AS lease_owner, fencing_token, case_id`;
    for (const r of rows) {
      await tx`UPDATE runs SET ended_at = now(), outcome = 'lease_lost' WHERE work_order_id = ${r.id} AND ended_at IS NULL`;
      await audit(tx, { actor: 'supervisor', action: 'lease.recovered', result: 'requeued', workOrderId: r.id, caseId: r.case_id });
    }
    await tx`UPDATE workers SET status = 'gone', current_work_order = NULL WHERE last_heartbeat < now() - interval '5 minutes' AND status <> 'gone'`;
    return rows.length;
  });
}

/**
 * First statement of every handler transaction that writes state: locks the
 * work order row and proves this worker still holds the lease. A worker that
 * slept past its lease (laptop lid closed) gets LeaseLost before it writes.
 */
export async function fence(tx: Tx, l: Lease): Promise<void> {
  const [w] = await tx<{ ok: boolean }[]>`SELECT (fencing_token = ${l.token} AND lease_owner = ${l.workerId} AND status = 'leased') AS ok FROM work_orders WHERE id = ${l.wo.id} FOR UPDATE`;
  if (!w?.ok) throw new LeaseLost(l.wo.id);
}
