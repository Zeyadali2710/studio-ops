/**
 * Cases, chronology, handoffs and the outbox dispatcher (spec §1, §3, §6).
 * A case change and its event commit in one transaction; the dispatcher
 * delivers events at least once and consumers dedupe by event id.
 */
import type { Sql, Tx } from './db.ts';
import { audit, emit } from './db.ts';
import { enqueue } from './queue.ts';
import { KIND_DEPARTMENT, KIND_ROLE, SUBSCRIPTIONS, DEPARTMENTS } from './org.ts';

export class StaleVersion extends Error { constructor(id: string) { super(`case ${id} changed since it was read`); } }

export interface CaseRow {
  id: string; kind: string; source: string; source_external_id: string; fingerprint: string | null; department: string; owner: string;
  status: string; severity: string; sensitivity: string; title: string; summary: string; data: Record<string, any>; next_action: string | null;
  deadline: Date | null; parent_id: string | null; hop_count: number; demo: boolean; version: number; created_at: Date; updated_at: Date; closed_at: Date | null;
}

export interface NewCase {
  kind: string; source: string; sourceExternalId: string; department: string; owner: string; title: string;
  summary?: string; severity?: string; sensitivity?: string; data?: Record<string, unknown>; nextAction?: string; deadline?: Date;
  parentId?: string | null; hopCount?: number; fingerprint?: string | null; demo?: boolean; event?: string; actor: string;
}

/** Idempotent on (source, source_external_id) and on fingerprint: a duplicate returns the existing case, created=false. */
export async function openCase(tx: Tx, c: NewCase): Promise<{ case: CaseRow; created: boolean }> {
  const [row] = await tx<CaseRow[]>`
    INSERT INTO cases (kind, source, source_external_id, fingerprint, department, owner, title, summary, severity, sensitivity, data, next_action, deadline, parent_id, hop_count, demo)
    VALUES (${c.kind}, ${c.source}, ${c.sourceExternalId}, ${c.fingerprint ?? null}, ${c.department}, ${c.owner}, ${c.title}, ${c.summary ?? ''},
            ${c.severity ?? 'P3'}, ${c.sensitivity ?? 'internal'}, ${tx.json((c.data ?? {}) as never)}, ${c.nextAction ?? null}, ${c.deadline ?? null},
            ${c.parentId ?? null}, ${c.hopCount ?? 0}, ${c.demo ?? false})
    ON CONFLICT DO NOTHING RETURNING *`;
  if (!row) {
    const [existing] = await tx<CaseRow[]>`SELECT * FROM cases WHERE (source = ${c.source} AND source_external_id = ${c.sourceExternalId})
      OR (${c.fingerprint ?? null}::text IS NOT NULL AND fingerprint = ${c.fingerprint ?? null}) LIMIT 1`;
    return { case: existing!, created: false };
  }
  await tx`INSERT INTO case_events (case_id, actor, kind, body) VALUES (${row.id}, ${c.actor}, 'opened', ${tx.json({ source: c.source, title: c.title } as never)})`;
  await audit(tx, { actor: c.actor, action: 'case.opened', result: 'ok', caseId: row.id, resource: c.kind });
  if (c.event) await emit(tx, c.event, { caseId: row.id, kind: c.kind }, row.id);
  return { case: row, created: true };
}

/** Optimistic concurrency: the update applies only if `version` still matches. */
export async function updateCase(tx: Tx, id: string, version: number, patch: Partial<Pick<CaseRow, 'status' | 'owner' | 'next_action' | 'severity' | 'summary' | 'department' | 'deadline'>> & { data?: Record<string, unknown> },
  actor: string, note?: string, event?: string): Promise<CaseRow> {
  const closing = patch.status && ['closed', 'resolved', 'done', 'rejected'].includes(patch.status);
  const [row] = await tx<CaseRow[]>`
    UPDATE cases SET status = COALESCE(${patch.status ?? null}, status), owner = COALESCE(${patch.owner ?? null}, owner),
           next_action = CASE WHEN ${patch.next_action !== undefined} THEN ${patch.next_action ?? null} ELSE next_action END,
           severity = COALESCE(${patch.severity ?? null}, severity), summary = COALESCE(${patch.summary ?? null}, summary),
           department = COALESCE(${patch.department ?? null}, department), deadline = COALESCE(${patch.deadline ?? null}, deadline),
           data = data || ${tx.json((patch.data ?? {}) as never)},
           closed_at = CASE WHEN ${!!closing} THEN now() WHEN ${patch.status ?? null}::text IS NOT NULL THEN NULL ELSE closed_at END,
           version = version + 1, updated_at = now()
     WHERE id = ${id} AND version = ${version} RETURNING *`;
  if (!row) throw new StaleVersion(id);
  await tx`INSERT INTO case_events (case_id, actor, kind, body) VALUES (${id}, ${actor}, 'updated', ${tx.json({ ...patch, note: note ?? null } as never)})`;
  if (event) await emit(tx, event, { caseId: id }, id);
  return row;
}

export async function note(tx: Tx, caseId: string, actor: string, kind: string, body: Record<string, unknown>): Promise<void> {
  await tx`INSERT INTO case_events (case_id, actor, kind, body) VALUES (${caseId}, ${actor}, ${kind}, ${tx.json(body as never)})`;
}

/** Re-reads and retries an update on a version conflict (bounded). */
export async function mutateCase(sql: Sql, id: string, fn: (c: CaseRow, tx: Tx) => Promise<Parameters<typeof updateCase>[3] | null>, actor: string, noteText?: string, event?: string) {
  for (let i = 0; i < 5; i++) {
    try {
      return await sql.begin(async (tx) => {
        const [c] = await tx<CaseRow[]>`SELECT * FROM cases WHERE id = ${id}`;
        const patch = await fn(c!, tx);
        if (!patch) return c!;
        return updateCase(tx, id, c!.version, patch, actor, noteText, event);
      });
    } catch (e) { if (!(e instanceof StaleVersion)) throw e; }
  }
  throw new StaleVersion(id);
}

// ---------------------------------------------------------------- handoffs

const MAX_HOPS = 4;
const COALESCE = new Set(['eng.plan']);

/**
 * A department asks another to do linked work while keeping its parent case
 * (spec §2, §3). Refused beyond MAX_HOPS so cases cannot bounce forever.
 */
export async function proposeHandoff(tx: Tx, h: { parentCaseId: string; from: string; to: string; kind: string; request: Record<string, unknown>; deadlineHours?: number; actor: string }): Promise<string> {
  const [parent] = await tx<CaseRow[]>`SELECT * FROM cases WHERE id = ${h.parentCaseId}`;
  if (!parent) throw new Error('unknown parent case');
  if (parent.hop_count + 1 > MAX_HOPS) throw new Error(`hop limit reached for case ${parent.id}`);
  const [row] = await tx<{ id: string }[]>`
    INSERT INTO handoffs (parent_case, from_dept, to_dept, kind, request, deadline)
    VALUES (${h.parentCaseId}, ${h.from}, ${h.to}, ${h.kind}, ${tx.json(h.request as never)}, now() + make_interval(hours => ${h.deadlineHours ?? 4})) RETURNING id`;
  await note(tx, h.parentCaseId, h.actor, 'handoff.proposed', { handoff: row!.id, to: h.to, kind: h.kind });
  await emit(tx, 'handoff.proposed', { handoffId: row!.id, to: h.to, kind: h.kind }, h.parentCaseId);
  return row!.id;
}

export async function acceptHandoff(tx: Tx, handoffId: string, child: Omit<NewCase, 'parentId' | 'hopCount' | 'source' | 'sourceExternalId'>): Promise<string> {
  const [h] = await tx<{ id: string; parent_case: string; to_dept: string; status: string }[]>`SELECT * FROM handoffs WHERE id = ${handoffId} FOR UPDATE`;
  if (!h || h.status !== 'proposed') throw new Error('handoff is not open');
  const [parent] = await tx<CaseRow[]>`SELECT * FROM cases WHERE id = ${h.parent_case}`;
  const { case: c } = await openCase(tx, { ...child, source: 'handoff', sourceExternalId: handoffId, parentId: parent!.id, hopCount: parent!.hop_count + 1, demo: parent!.demo });
  await tx`UPDATE handoffs SET status = 'accepted', child_case = ${c.id}, decided_at = now() WHERE id = ${handoffId}`;
  await note(tx, parent!.id, child.actor, 'handoff.accepted', { handoff: handoffId, childCase: c.id });
  return c.id;
}

export async function rejectHandoff(tx: Tx, handoffId: string, reason: string, actor: string): Promise<void> {
  const [h] = await tx<{ parent_case: string; to_dept: string; from_dept: string }[]>`UPDATE handoffs SET status = 'rejected', reason = ${reason}, decided_at = now()
    WHERE id = ${handoffId} AND status = 'proposed' RETURNING parent_case, to_dept, from_dept`;
  if (!h) throw new Error('handoff is not open');
  await note(tx, h.parent_case, actor, 'handoff.rejected', { handoff: handoffId, reason });
  await emit(tx, 'handoff.rejected', { handoffId, from: h.from_dept, reason }, h.parent_case);
}

/** The receiving department returns its result and evidence to the requester (M2). */
export async function completeHandoff(tx: Tx, handoffId: string, result: Record<string, unknown>, actor: string): Promise<void> {
  const [h] = await tx<{ parent_case: string; from_dept: string }[]>`UPDATE handoffs SET status = 'completed', result = ${tx.json(result as never)}, decided_at = now()
    WHERE id = ${handoffId} AND status = 'accepted' RETURNING parent_case, from_dept`;
  if (!h) return;
  await note(tx, h.parent_case, actor, 'handoff.completed', { handoff: handoffId, result });
  await emit(tx, 'handoff.completed', { handoffId, from: h.from_dept }, h.parent_case);
}

/**
 * Every 15 minutes (spec §3): unaccepted handoffs past deadline escalate to the
 * receiving lead, and are marked so the founder view shows them as overdue.
 */
export async function sweepHandoffs(tx: Tx): Promise<number> {
  const rows = await tx<{ id: string; parent_case: string; to_dept: string }[]>`
    UPDATE handoffs SET escalated_at = now() WHERE status = 'proposed' AND deadline < now() AND escalated_at IS NULL RETURNING id, parent_case, to_dept`;
  for (const r of rows) {
    const lead = DEPARTMENTS.find((d) => d.id === r.to_dept)?.lead ?? 'exec.ceo_advisor';
    await note(tx, r.parent_case, 'executive.handoff_sweep', 'handoff.escalated', { handoff: r.id, to: lead });
    await audit(tx, { actor: 'exec.reporting', action: 'handoff.escalated', result: 'overdue', caseId: r.parent_case, detail: { handoff: r.id, lead } });
  }
  return rows.length;
}

// ---------------------------------------------------------------- outbox dispatcher

/**
 * Delivers pending events: one work order per subscribed kind, idem key
 * `<eventId>:<kind>`, and an event_receipt per consumer. A crash between steps
 * is safe: on retry, enqueue and receipts are no-ops for what already happened.
 */
export async function dispatchOutbox(sql: Sql, batch = 50): Promise<number> {
  const events = await sql<{ id: string; type: string; case_id: string | null; payload: Record<string, any>; attempts: number }[]>`
    SELECT id, type, case_id, payload, attempts FROM outbox WHERE state = 'pending' AND next_attempt_at <= now() ORDER BY occurred_at LIMIT ${batch}`;
  let delivered = 0;
  for (const ev of events) {
    try {
      await sql.begin(async (tx) => {
        for (const kind of SUBSCRIPTIONS[ev.type] ?? []) {
          const dept = targetDepartment(kind, ev);
          const [seen] = await tx`INSERT INTO event_receipts (consumer, event_id) VALUES (${kind}, ${ev.id}) ON CONFLICT DO NOTHING RETURNING 1`;
          if (!seen) continue;
          // Planner triggers coalesce: one queued planning pass covers every trigger that arrived meanwhile.
          if (COALESCE.has(kind)) {
            const [pending] = await tx`SELECT 1 FROM work_orders WHERE kind = ${kind} AND status = 'queued' LIMIT 1`;
            if (pending) continue;
          }
          const [c] = ev.case_id ? await tx<{ severity: string }[]>`SELECT severity FROM cases WHERE id = ${ev.case_id}` : [];
          await enqueue(tx, {
            idemKey: `${ev.id}:${kind}`, department: dept, kind, role: roleFor(kind, dept), caseId: ev.case_id,
            input: { event: ev.type, eventId: ev.id, ...ev.payload }, priority: c?.severity === 'P0' ? 1 : c?.severity === 'P1' ? 10 : 40,
          });
        }
        await tx`UPDATE outbox SET state = 'delivered', delivered_at = now(), attempts = attempts + 1 WHERE id = ${ev.id}`;
      });
      delivered++;
    } catch (e) {
      const attempts = ev.attempts + 1;
      await sql`UPDATE outbox SET attempts = ${attempts}, last_error = ${String((e as Error).message).slice(0, 500)},
        state = ${attempts >= 10 ? 'dead' : 'pending'}, next_attempt_at = now() + make_interval(secs => ${Math.min(2 ** attempts, 600)}) WHERE id = ${ev.id}`;
    }
  }
  return delivered;
}

/** handoff.* events go to the department named in the payload; everything else to the kind's owner. */
function targetDepartment(kind: string, ev: { type: string; payload: Record<string, any> }): string {
  if (kind === 'handoff.review') return ev.payload.to;
  if (kind === 'handoff.result') return ev.payload.from;
  return KIND_DEPARTMENT[kind] ?? 'executive';
}
function roleFor(kind: string, dept: string): string {
  if (kind === 'handoff.review' || kind === 'handoff.result') return DEPARTMENTS.find((d) => d.id === dept)!.lead;
  return KIND_ROLE[kind] ?? DEPARTMENTS.find((d) => d.id === dept)!.lead;
}
