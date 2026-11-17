/** Customer-evidence retention and erasure (OPS-PRIV-01). */
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { mkdirSync, unlinkSync, writeFileSync } from 'node:fs';
import type { Sql } from './db.ts';
import { audit, digest } from './db.ts';

export const ERASED = '[erased: retention]';
export const RETENTION_DAYS = 90;
export type PurgeReason = 'retention' | 'erasure';

export interface RedactableCustomerCase {
  case: { title: string; summary: string; data: Record<string, any> };
  events: { actor: string; kind?: string; body: Record<string, any> }[];
  artifacts: { content: string }[];
  actions: { payload: Record<string, any> }[];
  journals: { payload: Record<string, any> }[];
  audit: unknown[];
}

export interface PurgeCounts {
  cases: number; events: number; artifacts: number; actions: number; journals: number;
}

const zeroCounts = (): PurgeCounts => ({ cases: 0, events: 0, artifacts: 0, actions: 0, journals: 0 });
const addCounts = (a: PurgeCounts, b: PurgeCounts) => {
  for (const key of Object.keys(a) as (keyof PurgeCounts)[]) a[key] += b[key];
};

export function pastRetentionCutoff(closedAt: Date | null, now = new Date()): boolean {
  return !!closedAt && closedAt.getTime() < now.getTime() - RETENTION_DAYS * 86_400_000;
}

/** Pure mirror of the database redaction, used to lock down scope and idempotency without Postgres. */
export function redactCustomerContent(value: RedactableCustomerCase, reason: PurgeReason, erasedAt = new Date()): PurgeCounts {
  if (value.case.data.erasedAt) return zeroCounts();
  value.case.title = ERASED;
  value.case.summary = ERASED;
  value.case.data = redactCaseData(value.case.data, reason, erasedAt);
  let events = 0;
  for (const event of value.events) {
    const body = redactEventBody(event.body, event.actor === 'customer', event.kind);
    if (body) { event.body = body; events++; }
  }
  for (const artifact of value.artifacts) artifact.content = ERASED;
  let actions = 0;
  for (const action of value.actions) {
    let changed = false;
    if ('text' in action.payload && action.payload.text !== ERASED) { action.payload.text = ERASED; changed = true; }
    if ('to' in action.payload && action.payload.to !== ERASED) { action.payload.to = ERASED; changed = true; }
    if (changed) actions++;
  }
  for (const journal of value.journals) journal.payload = { erased: ERASED };
  // Audit is deliberately not read or mutated: it is an append-only accounting trail.
  return { cases: 1, events, artifacts: value.artifacts.length, actions, journals: value.journals.length };
}

function redactCaseData(data: Record<string, any>, reason: PurgeReason, erasedAt: Date): Record<string, any> {
  const triage = data.triage && typeof data.triage === 'object' ? { ...data.triage } : data.triage;
  if (triage && typeof triage === 'object') for (const key of ['summary', 'steps', 'expected']) if (key in triage) triage[key] = ERASED;
  return { ...data, message: ERASED, contact: ERASED, ...(triage ? { triage } : {}), erasedAt: erasedAt.toISOString(), erasedReason: reason };
}

const CUSTOMER_TEXT_KEYS = new Set(['text', 'message', 'title', 'summary', 'subject', 'steps', 'expected']);
const EVENT_METADATA_KEYS = new Set(['id', 'messageid', 'caseid', 'eventid', 'ref', 'source']);
function redactEventBody(body: Record<string, any>, customerAuthored: boolean, kind?: string): Record<string, any> | null {
  let changed = false;
  const walk = (value: any, key = ''): any => {
    const derivedCustomerText = ['opened', 'customer.message', 'customer.reply'].includes(kind ?? '') && CUSTOMER_TEXT_KEYS.has(key.toLowerCase());
    if (typeof value === 'string' && (derivedCustomerText || (customerAuthored && !EVENT_METADATA_KEYS.has(key.replaceAll('_', '').toLowerCase())))) { changed = true; return ERASED; }
    if (Array.isArray(value)) return value.map((item) => walk(item, key));
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, walk(v, k)]));
    return value;
  };
  const result = walk(body);
  return changed ? result : null;
}

interface PurgeOptions {
  reason: PurgeReason;
  caseIds?: string | string[];
  actor?: string;
  requestReason?: string;
  now?: Date;
}

/**
 * Redacts eligible case records in place. Explicit ids bypass age, but not the
 * restricted/contact-bearing eligibility rule. Retention runs only after the
 * strict 90-day boundary. Every update excludes already-erased records.
 */
export async function purgeCustomerContent(sql: Sql, options: PurgeOptions): Promise<PurgeCounts> {
  const now = options.now ?? new Date();
  const ids = [...new Set(options.caseIds === undefined ? [] : Array.isArray(options.caseIds) ? options.caseIds : [options.caseIds])];
  const allEligible = options.caseIds === undefined;
  const rows = await sql<{ id: string }[]>`
    SELECT id FROM cases
     WHERE NOT (data ? 'erasedAt')
       AND (sensitivity = 'restricted' OR NULLIF(data #>> '{contact,email}', '') IS NOT NULL)
       AND (${options.reason === 'erasure'} OR (closed_at IS NOT NULL AND closed_at < ${now} - interval '90 days'))
       AND (${allEligible} OR id = ANY(${ids}::uuid[]))
     ORDER BY closed_at NULLS LAST, id`;
  const total = zeroCounts();
  const oldArtifactPaths: string[] = [];
  const erasedDigest = createHash('sha256').update(ERASED).digest('hex');

  for (const selected of rows) {
    const result = await sql.begin(async (tx) => {
      const [locked] = await tx<{ id: string; data: Record<string, any> }[]>`SELECT id, data FROM cases WHERE id = ${selected.id} AND NOT (data ? 'erasedAt') FOR UPDATE`;
      if (!locked) return zeroCounts();
      const artifacts = await tx<{ id: string; location: string }[]>`SELECT id, location FROM artifacts WHERE case_id = ${selected.id}`;
      let erasedLocation: string | null = null;
      if (artifacts.length) {
        erasedLocation = join(dirname(artifacts[0]!.location), `${erasedDigest}.txt`);
        mkdirSync(dirname(erasedLocation), { recursive: true });
        writeFileSync(erasedLocation, ERASED, { mode: 0o600 });
      }
      const [caseRow] = await tx`UPDATE cases SET title = ${ERASED}, summary = ${ERASED},
        data = ${tx.json(redactCaseData(locked.data, options.reason, now) as never)},
        version = version + 1 WHERE id = ${selected.id} AND NOT (data ? 'erasedAt') RETURNING 1`;
      if (!caseRow) return zeroCounts();
      const events = await tx<{ id: string; actor: string; kind: string; body: Record<string, any> }[]>`SELECT id, actor, kind, body FROM case_events WHERE case_id = ${selected.id}`;
      let eventCount = 0;
      for (const event of events) {
        const body = redactEventBody(event.body, event.actor === 'customer', event.kind);
        if (body) { await tx`UPDATE case_events SET body = ${tx.json(body as never)} WHERE id = ${event.id}`; eventCount++; }
      }
      if (erasedLocation) await tx`UPDATE artifacts SET location = ${erasedLocation}, sha256 = ${erasedDigest}, bytes = ${Buffer.byteLength(ERASED)} WHERE case_id = ${selected.id}`;
      const actions = await tx<{ id: string; idempotency_key: string; payload: Record<string, any> }[]>`SELECT id, idempotency_key, payload FROM actions WHERE case_id = ${selected.id}`;
      let actionCount = 0;
      for (const action of actions) {
        const payload = { ...action.payload };
        let changed = false;
        if ('text' in payload && payload.text !== ERASED) { payload.text = ERASED; changed = true; }
        if ('to' in payload && payload.to !== ERASED) { payload.to = ERASED; changed = true; }
        if (changed) { await tx`UPDATE actions SET payload = ${tx.json(payload as never)}, payload_hash = ${digest(payload)} WHERE id = ${action.id}`; actionCount++; }
      }
      const keys = actions.map((a) => ({ idempotency_key: a.idempotency_key }));
      const journalRows = keys.length ? await tx`UPDATE outbound_journal SET payload = ${tx.json({ erased: ERASED } as never)}
        WHERE idempotency_key = ANY(${keys.map((k) => k.idempotency_key)}) AND payload <> ${tx.json({ erased: ERASED } as never)} RETURNING 1` : [];
      const counts = { cases: 1, events: eventCount, artifacts: artifacts.length, actions: actionCount, journals: journalRows.length };
      await audit(tx, { actor: options.actor ?? 'supervisor.retention', action: options.reason === 'retention' ? 'retention.purged' : 'retention.erased', result: 'ok', caseId: selected.id,
        detail: options.reason === 'erasure' ? { reason: options.requestReason ?? 'erasure request', counts } : { counts } });
      oldArtifactPaths.push(...artifacts.map((a) => a.location).filter((p) => p !== erasedLocation));
      return counts;
    });
    addCounts(total, result);
  }

  // Content-addressed files may be shared. Remove an old body only after every
  // artifact record has stopped referencing it; never remove the marker file.
  for (const path of new Set(oldArtifactPaths)) {
    const [used] = await sql`SELECT 1 FROM artifacts WHERE location = ${path} LIMIT 1`;
    if (!used) try { unlinkSync(path); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  }
  return total;
}
