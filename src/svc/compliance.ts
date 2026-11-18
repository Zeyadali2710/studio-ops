import { randomUUID } from 'node:crypto';
import type { Sql } from '../db.ts';
import { audit } from '../db.ts';
import type { Role } from '../auth.ts';
import { SvcError, forbidden, notFound, type Actor, type Mutation } from './common.ts';
import type { ReviewCreate, ReviewDecision, PrivacyLogEntry, DocumentRegister, DocumentVersionAdd } from '../contracts/compliance.ts';

/**
 * Compliance backend. Rules:
 * - Only a signed-in founder or legal user decides a review; AI-prepared reviews are labelled and never count as confirmed.
 * - The privacy case log is restricted: founder only. Other roles get no rows, no counts and no titles. Audit rows never carry log text.
 * - Documents are shown by access class; hidden classes are filtered in SQL so they never appear in rows, counts or search.
 */

export const DOC_VISIBLE: Record<Role, string[]> = {
  founder: ['public', 'internal', 'legal_only', 'founder_only'], legal: ['public', 'internal', 'legal_only'], accountant: ['public', 'internal'], viewer: ['public'],
};

export async function createReview(sql: Sql, a: Actor, i: ReviewCreate): Promise<Mutation> {
  if (a.role !== 'founder' && a.role !== 'legal') throw forbidden();
  return sql.begin(async (tx) => {
    if (i.idempotencyKey) { const [e] = await tx<{ id: string }[]>`SELECT id FROM compliance_reviews WHERE idem_key = ${i.idempotencyKey}`; if (e) return { ok: true, changed: false, id: e.id } as const; }
    const [r] = await tx<{ id: string }[]>`INSERT INTO compliance_reviews (subject_kind, subject_ref, title, prepared_by, prepared_by_ai, summary, idem_key) VALUES (${i.subjectKind}, ${i.subjectRef}, ${i.title}, ${i.preparedBy}, ${i.preparedByAi}, ${i.summary}, ${i.idempotencyKey ?? null}) RETURNING id`;
    await audit(tx, { actor: a.userId, action: 'compliance.review.created', result: 'ok', resource: r!.id, detail: { subject: i.subjectKind, ai: i.preparedByAi } });
    return { ok: true, changed: true, id: r!.id } as const;
  });
}

/** Record a decision. A repeated key, or the same decision by the same person as the latest one, writes nothing. A later different decision supersedes (history is kept). */
export async function decideReview(sql: Sql, a: Actor, id: string, d: ReviewDecision): Promise<Mutation> {
  if (a.role !== 'founder' && a.role !== 'legal') throw forbidden();
  return sql.begin(async (tx) => {
    if (d.idempotencyKey) { const [e] = await tx<{ review_id: string }[]>`SELECT review_id FROM compliance_review_decisions WHERE idem_key = ${d.idempotencyKey}`; if (e) { if (e.review_id !== id) throw new SvcError('idempotency_conflict', 'That idempotency key belongs to another review.'); return { ok: true, changed: false, id } as const; } }
    const [r] = await tx`SELECT 1 FROM compliance_reviews WHERE id = ${id} FOR UPDATE`; if (!r) throw notFound('Review');
    const [last] = await tx<{ decision: string; decided_by: string }[]>`SELECT decision, decided_by FROM compliance_review_decisions WHERE review_id = ${id} ORDER BY id DESC LIMIT 1`;
    if (last && last.decision === d.decision && last.decided_by === a.userId) return { ok: true, changed: false, id } as const;
    await tx`INSERT INTO compliance_review_decisions (review_id, decision, decided_by, decided_role, note, idem_key) VALUES (${id}, ${d.decision}, ${a.userId}, ${a.role}, ${d.note}, ${d.idempotencyKey ?? null})`;
    await audit(tx, { actor: a.userId, action: 'compliance.review.decided', result: d.decision, resource: id, detail: { role: a.role } });
    return { ok: true, changed: true, id } as const;
  });
}

export const listReviews = (sql: Sql) => sql<{ id: string; subject_kind: string; subject_ref: string; title: string; prepared_by: string; prepared_by_ai: boolean; created_at: Date; decision: string | null; decided_by: string | null; decided_role: string | null; decided_at: Date | null }[]>`
  SELECT r.id, r.subject_kind, r.subject_ref, r.title, r.prepared_by, r.prepared_by_ai, r.created_at, d.decision, d.decided_by, d.decided_role, d.at AS decided_at
  FROM compliance_reviews r LEFT JOIN LATERAL (SELECT * FROM compliance_review_decisions WHERE review_id = r.id ORDER BY id DESC LIMIT 1) d ON true ORDER BY (d.decision IS NULL) DESC, r.created_at DESC LIMIT 100`;

// ---- Privacy case log (founder only)

/** Append to the log of a restricted compliance case. Founder only; the note is stored here and never copied into audit. */
export async function appendPrivacyLog(sql: Sql, a: Actor, e: PrivacyLogEntry): Promise<Mutation> {
  if (a.role !== 'founder') throw forbidden();
  return sql.begin(async (tx) => {
    if (e.idempotencyKey) { const [x] = await tx<{ id: string }[]>`SELECT id::text FROM privacy_case_log WHERE idem_key = ${e.idempotencyKey}`; if (x) return { ok: true, changed: false, id: x.id } as const; }
    const [c] = await tx`SELECT 1 FROM cases WHERE id = ${e.caseId} AND department = 'compliance' AND (sensitivity = 'restricted' OR kind = 'compliance')`;
    if (!c) throw notFound('Privacy case');
    const [r] = await tx<{ id: string }[]>`INSERT INTO privacy_case_log (case_id, actor, kind, note, idem_key) VALUES (${e.caseId}, ${a.userId}, ${e.kind}, ${e.note}, ${e.idempotencyKey ?? null}) RETURNING id::text`;
    await audit(tx, { actor: a.userId, action: 'compliance.privacy_log.appended', result: 'ok', caseId: e.caseId, resource: r!.id, detail: { kind: e.kind, noteChars: e.note.length } });
    return { ok: true, changed: true, id: r!.id } as const;
  });
}
/** Founder only. Anyone else gets null (not an empty list, not a count). */
export async function privacyLog(sql: Sql, a: Actor, caseId: string) {
  if (a.role !== 'founder') return null;
  return sql<{ id: string; at: Date; actor: string; kind: string; note: string }[]>`SELECT id::text, at, actor, kind, note FROM privacy_case_log WHERE case_id = ${caseId} ORDER BY id`;
}
export async function privacyLogCount(sql: Sql, a: Actor): Promise<number | null> {
  if (a.role !== 'founder') return null;
  const [r] = await sql<{ n: number }[]>`SELECT count(*)::int n FROM privacy_case_log`; return r!.n;
}

// ---- Document register

export async function registerDocument(sql: Sql, a: Actor, d: DocumentRegister): Promise<Mutation> {
  if (a.role !== 'founder' && a.role !== 'legal') throw forbidden();
  if (d.accessClass === 'founder_only' && a.role !== 'founder') throw forbidden();
  return sql.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtext(${'document:' + d.ref}))`;
    const [e] = await tx<{ id: string; access_class: string }[]>`SELECT id, access_class FROM document_register WHERE ref = ${d.ref}`;
    if (e && DOC_VISIBLE[a.role].includes(e.access_class)) return { ok: true, changed: false, id: e.id } as const;
    if (e) {
      // A ref held by a document this actor cannot see answers exactly like a fresh registration (new random id, changed:true), so probing reveals nothing.
      // Nothing is written; the founder sees the attempt in the audit log (founder-only action prefix).
      await audit(tx, { actor: a.userId, action: 'security.document_ref_collision', result: 'hidden', resource: e.id });
      return { ok: true, changed: true, id: randomUUID() } as const;
    }
    const [r] = await tx<{ id: string }[]>`INSERT INTO document_register (ref, title, owner, access_class, created_by) VALUES (${d.ref}, ${d.title}, ${d.owner}, ${d.accessClass}, ${a.userId}) RETURNING id`;
    await audit(tx, { actor: a.userId, action: 'compliance.document.registered', result: 'ok', resource: r!.id, detail: { accessClass: d.accessClass } }); // id, not ref or title
    return { ok: true, changed: true, id: r!.id } as const;
  });
}

/** Add an immutable version. The same content hash as the current version is a no-op. Only roles that can see the document may add to it. */
export async function addDocumentVersion(sql: Sql, a: Actor, id: string, v: DocumentVersionAdd): Promise<Mutation & { version: number }> {
  if (a.role !== 'founder' && a.role !== 'legal') throw forbidden();
  return sql.begin(async (tx) => {
    const [d] = await tx<{ access_class: string; current_version: number }[]>`SELECT access_class, current_version FROM document_register WHERE id = ${id} FOR UPDATE`;
    if (!d || !DOC_VISIBLE[a.role].includes(d.access_class)) throw notFound('Document');
    const [cur] = await tx<{ sha256: string }[]>`SELECT sha256 FROM document_versions WHERE document_id = ${id} AND version = ${d.current_version}`;
    if (cur && cur.sha256 === v.sha256) return { ok: true, changed: false, id, version: d.current_version } as const;
    const version = d.current_version + 1;
    await tx`INSERT INTO document_versions (document_id, version, location, sha256, change_note, changed_by) VALUES (${id}, ${version}, ${v.location}, ${v.sha256}, ${v.changeNote}, ${a.userId})`;
    await tx`UPDATE document_register SET current_version = ${version} WHERE id = ${id}`;
    await audit(tx, { actor: a.userId, action: 'compliance.document.versioned', result: 'ok', resource: id, detail: { version } });
    return { ok: true, changed: true, id, version } as const;
  });
}

/** Rows, counts and search are all filtered by the viewer's role in SQL: hidden documents leave no trace. */
export async function listDocuments(sql: Sql, a: Actor, term = '') {
  const vis = DOC_VISIBLE[a.role]; const like = `%${term.trim().slice(0, 80).replace(/[%_\\]/g, '\\$&')}%`;
  return sql<{ id: string; ref: string; title: string; owner: string; access_class: string; current_version: number; retired_at: Date | null; last_changed_at: Date | null }[]>`
    SELECT r.id, r.ref, r.title, r.owner, r.access_class, r.current_version, r.retired_at, (SELECT max(created_at) FROM document_versions WHERE document_id = r.id) last_changed_at
    FROM document_register r WHERE r.access_class = ANY(${vis}) AND (${term.trim() ? sql`(r.title ILIKE ${like} OR r.ref ILIKE ${like})` : sql`true`}) ORDER BY r.ref LIMIT 200`;
}
export async function documentVersions(sql: Sql, a: Actor, id: string) {
  const [d] = await sql<{ access_class: string }[]>`SELECT access_class FROM document_register WHERE id = ${id}`;
  if (!d || !DOC_VISIBLE[a.role].includes(d.access_class)) return null;
  return sql<{ version: number; location: string; sha256: string; change_note: string; changed_by: string; created_at: Date }[]>`SELECT version, location, sha256, change_note, changed_by, created_at FROM document_versions WHERE document_id = ${id} ORDER BY version DESC`;
}
