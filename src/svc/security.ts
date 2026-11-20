/** Security data: scanner/threat findings, dependency vulnerabilities, access reviews. Status changes are records only; no scanner or remote system is called. */
import type { Sql } from '../db.ts';
import { audit } from '../db.ts';
import { FindingStatusCmd, AccessReviewCmd, type FindingStatusResult, type AccessReviewResult, type FindingRow, type VulnRow, type ReviewRow } from '../contracts/security.ts';
import { idempotent, requireFounder } from './idem.ts';

/** Role masking: a finding tied to a restricted case hides its title and detail from everyone but the founder. Today only founders reach the module; this is for the day that changes. */
export async function listFindings(sql: Sql, role: string, resolved = false): Promise<FindingRow[]> {
  const rows = await sql<{ id: string; source: string; title: string; severity: string; area: string | null; system: string | null; status: string; case_id: string | null; detected_at: Date; resolved_at: Date | null; detail: Record<string, unknown>; restricted: boolean }[]>`
    SELECT f.id, f.source, f.title, f.severity, f.area, f.system, f.status, f.case_id, f.detected_at, f.resolved_at, f.detail, COALESCE(c.sensitivity = 'restricted', false) AS restricted
      FROM security_findings f LEFT JOIN cases c ON c.id = f.case_id
     WHERE (f.status IN ('resolved','accepted_risk','false_positive')) = ${resolved} ORDER BY f.severity, f.detected_at DESC LIMIT 200`;
  return rows.map((r) => { const mask = role !== 'founder' && (r.restricted || role === 'viewer'); return { id: r.id, source: r.source, title: mask ? 'Restricted finding' : r.title, severity: r.severity, area: r.area, system: r.system, status: r.status, caseId: mask ? null : r.case_id, detectedAt: r.detected_at, resolvedAt: r.resolved_at, detail: mask ? null : r.detail }; });
}

export const listVulnerabilities = (sql: Sql, includeFixed = false) => sql<VulnRow[]>`SELECT id, ecosystem, package, installed, fixed_in AS "fixedIn", advisory, severity, repo, status, first_seen_at AS "firstSeenAt" FROM vulnerabilities
  WHERE (${includeFixed} OR status IN ('open','upgrade_planned')) ORDER BY severity, first_seen_at DESC LIMIT 300`;

/** Review notes are founder-only; other roles see who reviewed and the outcome. */
export async function listAccessReviews(sql: Sql, role: string): Promise<ReviewRow[]> {
  const rows = await sql<ReviewRow[]>`SELECT id, subject_kind AS "subjectKind", subject_id AS "subjectId", reviewer, outcome, notes, reviewed_at AS "reviewedAt" FROM access_reviews ORDER BY reviewed_at DESC LIMIT 300`;
  return rows.map((r) => ({ ...r, notes: role === 'founder' ? r.notes : null }));
}

/** Latest review per subject, for the identity tables. */
export const latestReviews = (sql: Sql) => sql<{ subject_kind: string; subject_id: string; outcome: string; reviewed_at: Date }[]>`SELECT DISTINCT ON (subject_kind, subject_id) subject_kind, subject_id, outcome, reviewed_at FROM access_reviews ORDER BY subject_kind, subject_id, reviewed_at DESC`;

export const scannerSources = (sql: Sql) => sql<{ source: string; last_at: Date }[]>`SELECT source, max(detected_at) AS last_at FROM security_findings GROUP BY source ORDER BY source`;

export async function setFindingStatus(sql: Sql, actor: string, role: string, input: unknown): Promise<FindingStatusResult> {
  requireFounder(role);
  const c = FindingStatusCmd.parse(input);
  return idempotent<FindingStatusResult>(sql, 'security.finding.status', c.idempotencyKey, actor, async (tx) => {
    const [f] = await tx<{ id: string; status: string; case_id: string | null }[]>`SELECT id, status, case_id FROM security_findings WHERE id = ${c.id} FOR UPDATE`;
    if (!f) { await audit(tx, { actor, action: 'security.finding.status', result: 'denied', resource: c.id, detail: { error: 'unknown_finding' } }); return { ok: false, error: 'unknown_finding' }; }
    const closed = ['resolved', 'accepted_risk', 'false_positive'].includes(c.status);
    await tx`UPDATE security_findings SET status = ${c.status}, resolved_at = CASE WHEN ${closed} THEN COALESCE(resolved_at, now()) ELSE NULL END, version = version + 1 WHERE id = ${f.id}`;
    await audit(tx, { actor, action: 'security.finding.status', result: 'ok', caseId: f.case_id, resource: f.id, detail: { from: f.status, to: c.status, note: c.note } });
    return { ok: true, status: c.status };
  });
}

export async function recordAccessReview(sql: Sql, actor: string, role: string, input: unknown): Promise<AccessReviewResult> {
  requireFounder(role);
  const c = AccessReviewCmd.parse(input);
  return idempotent<AccessReviewResult>(sql, 'security.access.review', c.idempotencyKey, actor, async (tx) => {
    const known = c.subjectKind === 'user' ? await tx`SELECT 1 FROM users WHERE id = ${c.subjectId}` : await tx`SELECT 1 FROM roles WHERE id = ${c.subjectId}`;
    if (!known.length) { await audit(tx, { actor, action: 'security.access.review', result: 'denied', resource: c.subjectId, detail: { error: 'unknown_subject' } }); return { ok: false, error: 'unknown_subject' }; }
    const [r] = await tx<{ id: string }[]>`INSERT INTO access_reviews (subject_kind, subject_id, reviewer, outcome, notes) VALUES (${c.subjectKind}, ${c.subjectId}, ${actor}, ${c.outcome}, ${c.notes}) RETURNING id`;
    await audit(tx, { actor, action: 'security.access.review', result: 'ok', resource: c.subjectId, detail: { kind: c.subjectKind, outcome: c.outcome } });
    return { ok: true, reviewId: r!.id };
  });
}

/** When the nightly scanners last ran (heartbeat), or null if never. Findings' detected_at only says when something was first seen. */
export const scannersLastRun = async (sql: Sql): Promise<Date | null> => (await sql<{ at: Date }[]>`SELECT at FROM heartbeats WHERE component = 'scanner:last-run'`)[0]?.at ?? null;
