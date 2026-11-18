/** Reliability data: probe samples and summaries, maintenance, backups, restore exercises, runbooks. Requests never execute anything. */
import type { Sql } from '../db.ts';
import { audit } from '../db.ts';
import { requestDecision } from '../policy.ts';
import { RunbookRequest, ProbeSample, type RunbookRequestResult, type ProbeSummary, type BackupSummary } from '../contracts/reliability.ts';
import { idempotent, requireFounder } from './idem.ts';

/** Ingest one sample from a prober. The prober itself is external (see GAP-REGISTER G-REL-1); nothing here makes a network call. */
export async function recordProbeSample(sql: Sql, probeId: string, sample: unknown): Promise<void> {
  const s = ProbeSample.parse(sample);
  await sql`INSERT INTO service_metrics (probe_id, up, latency_ms, status_code, error) VALUES (${probeId}, ${s.up}, ${s.latencyMs}, ${s.statusCode}, ${s.error})`;
}

export const probeSummaries = (sql: Sql) => sql<{ probe_id: string; service_id: string; name: string; kind: string; interval_s: number; enabled: boolean; last_at: Date | null; last_up: boolean | null; samples_24h: number; uptime_pct_24h: number | null; avg_latency_ms_24h: number | null }[]>`
  SELECT p.id AS probe_id, p.service_id, p.name, p.kind, p.interval_s, p.enabled, l.at AS last_at, l.up AS last_up, COALESCE(a.n, 0)::int AS samples_24h,
         round(a.up_pct::numeric, 2)::float8 AS uptime_pct_24h, round(a.avg_ms::numeric)::int AS avg_latency_ms_24h
    FROM service_probes p
    LEFT JOIN LATERAL (SELECT at, up FROM service_metrics m WHERE m.probe_id = p.id ORDER BY at DESC LIMIT 1) l ON true
    LEFT JOIN LATERAL (SELECT count(*) AS n, 100.0 * count(*) FILTER (WHERE up) / NULLIF(count(*), 0) AS up_pct, avg(latency_ms) AS avg_ms FROM service_metrics m WHERE m.probe_id = p.id AND m.at > now() - interval '24 hours') a ON true
   ORDER BY p.service_id, p.name`.then((rows): ProbeSummary[] => rows.map((r) => ({ probeId: r.probe_id, serviceId: r.service_id, name: r.name, kind: r.kind, intervalS: r.interval_s, enabled: r.enabled, lastAt: r.last_at, lastUp: r.last_up, samples24h: r.samples_24h, uptimePct24h: r.uptime_pct_24h, avgLatencyMs24h: r.avg_latency_ms_24h })));

export const listMaintenance = (sql: Sql, limit = 30) => sql<{ id: string; service_id: string | null; title: string; starts_at: Date; ends_at: Date; status: string; notes: string | null }[]>`SELECT id, service_id, title, starts_at, ends_at, status, notes FROM maintenance_windows WHERE status <> 'cancelled' AND ends_at > now() - interval '7 days' ORDER BY starts_at LIMIT ${limit}`;

/** Newest backup per system, with its age; failed or expired rows are kept visible. */
export const latestBackups = (sql: Sql) => sql<{ system: string; taken_at: Date; status: string; size_bytes: string | null; location: string; retain_until: Date | null; rto_minutes: number | null; rpo_minutes: number | null; age_minutes: number }[]>`SELECT DISTINCT ON (system) system, taken_at, status, size_bytes, location, retain_until, rto_minutes, rpo_minutes, (extract(epoch FROM now() - taken_at) / 60)::int AS age_minutes FROM backups ORDER BY system, taken_at DESC`
  .then((rows): BackupSummary[] => rows.map((r) => ({ system: r.system, takenAt: r.taken_at, status: r.status, sizeBytes: r.size_bytes === null ? null : Number(r.size_bytes), location: r.location, retainUntil: r.retain_until, rtoMinutes: r.rto_minutes, rpoMinutes: r.rpo_minutes, ageMinutes: r.age_minutes })));

export const listRestoreExercises = (sql: Sql, limit = 10) => sql<{ id: string; started_at: Date; finished_at: Date | null; status: string; rto_actual_ms: string | null; notes: string | null; system: string | null }[]>`SELECT e.id, e.started_at, e.finished_at, e.status, e.rto_actual_ms, e.notes, b.system FROM restore_exercises e LEFT JOIN backups b ON b.id = e.backup_id ORDER BY e.started_at DESC LIMIT ${limit}`;

export const listRunbooks = (sql: Sql) => sql<{ id: string; slug: string; title: string; service_id: string | null; steps: { title: string; detail?: string }[]; risk: string; version: number; reviewed_at: Date | null; last_request: Date | null }[]>`SELECT r.id, r.slug, r.title, r.service_id, r.steps, r.risk, r.version, r.reviewed_at, (SELECT max(created_at) FROM runbook_executions x WHERE x.runbook_id = r.id) AS last_request FROM runbooks r ORDER BY r.title`;

/**
 * Asks the founder to approve running a runbook. Opens a policy decision and a request row; nothing executes.
 * Execution tooling does not exist yet, so approval records intent only (external: an executor per runbook step).
 */
export async function requestRunbookExecution(sql: Sql, actor: string, role: string, input: unknown): Promise<RunbookRequestResult> {
  requireFounder(role);
  const c = RunbookRequest.parse(input);
  return idempotent<RunbookRequestResult>(sql, 'runbook.request', c.idempotencyKey, actor, async (tx) => {
    const [rb] = await tx<{ id: string; title: string; risk: string }[]>`SELECT id, title, risk FROM runbooks WHERE id = ${c.runbookId}`;
    if (!rb) { await audit(tx, { actor, action: 'reliability.runbook.request', result: 'denied', resource: c.runbookId, detail: { error: 'unknown_runbook' } }); return { ok: false, error: 'unknown_runbook' }; }
    const [ex] = await tx<{ id: string }[]>`INSERT INTO runbook_executions (runbook_id, case_id, requested_by, reason) VALUES (${rb.id}, ${c.caseId}, ${actor}, ${c.reason}) RETURNING id`;
    const decisionId = await requestDecision(tx, { kind: 'runbook_execution', title: `Run runbook: ${rb.title}`, action: { runbook: rb.id, execution: ex!.id }, impact: `Request to execute the "${rb.title}" runbook (${rb.risk} risk). Approval records intent; no step runs automatically.`, evidence: [{ reason: c.reason }], caseId: c.caseId, requestedBy: actor });
    await tx`UPDATE runbook_executions SET decision_id = ${decisionId} WHERE id = ${ex!.id}`;
    await audit(tx, { actor, action: 'reliability.runbook.request', result: 'ok', caseId: c.caseId, resource: rb.id, detail: { execution: ex!.id, decision: decisionId } });
    return { ok: true, executionId: ex!.id, decisionId };
  });
}
