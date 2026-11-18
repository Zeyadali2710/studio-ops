import type { Sql } from '../db.ts';
import { demoEnabled } from '../demo-adapter/index.ts';
import { audit } from '../db.ts';
import { SlaPolicyInput, CsatInput, ArticleStatsInput, type SlaState } from '../contracts/support.ts';
import { type Actor, SvcError, need, parse, mapPg } from './shared-b.ts';

/** Customer experience backend. Writes are founder only (they hold customer text); reads are open to any signed-in role with customer text masked. */
const FOUNDER: Actor['role'][] = ['founder'];
const MIN = 60_000;

export interface Policy { severity: string; first_response_minutes: number; resolution_minutes: number }
export interface SlaCase { severity: string; created_at: Date; closed_at: Date | null }

/** Pure SLA evaluation for one metric. at_risk = inside the last quarter of the allowance (rounded), breached = past it unmet, met = met in time. */
export function slaState(policy: Policy | undefined, c: SlaCase, kind: 'first_response' | 'resolution', doneAt: Date | null, now = new Date()): { state: SlaState; dueAt: Date | null } {
  if (!policy) return { state: 'no_policy', dueAt: null };
  const allow = (kind === 'first_response' ? policy.first_response_minutes : policy.resolution_minutes) * MIN;
  const dueAt = new Date(+new Date(c.created_at) + allow);
  if (doneAt) return { state: +doneAt <= +dueAt ? 'met' : 'breached', dueAt };
  if (kind === 'first_response' && c.closed_at) return { state: 'no_policy', dueAt }; // closed without a recorded reply: nothing to judge
  if (+now > +dueAt) return { state: 'breached', dueAt };
  return { state: +dueAt - +now <= allow / 4 ? 'at_risk' : 'on_track', dueAt };
}

export async function setSlaPolicy(sql: Sql, a: Actor, raw: unknown) {
  need(a, FOUNDER); const i = parse(SlaPolicyInput, raw);
  try {
    return await sql.begin(async (tx) => {
      const [cur] = await tx<Policy[]>`SELECT severity, first_response_minutes, resolution_minutes FROM ticket_sla_policies WHERE severity = ${i.severity} FOR UPDATE`;
      if (cur && cur.first_response_minutes === i.firstResponseMinutes && cur.resolution_minutes === i.resolutionMinutes) return { id: i.severity, changed: false };
      await tx`INSERT INTO ticket_sla_policies (severity, first_response_minutes, resolution_minutes, updated_by) VALUES (${i.severity}, ${i.firstResponseMinutes}, ${i.resolutionMinutes}, ${a.userId})
        ON CONFLICT (severity) DO UPDATE SET first_response_minutes = EXCLUDED.first_response_minutes, resolution_minutes = EXCLUDED.resolution_minutes, updated_by = EXCLUDED.updated_by, updated_at = now()`;
      await audit(tx, { actor: a.userId, action: 'support.sla_policy_set', result: 'ok', resource: i.severity, detail: { before: cur ?? null, after: { firstResponseMinutes: i.firstResponseMinutes, resolutionMinutes: i.resolutionMinutes }, role: a.role } });
      return { id: i.severity, changed: true };
    }) as { id: string; changed: boolean };
  } catch (e) { return mapPg(e); }
}

/** SLA position of every support ticket against the stored policy. First response comes from the first recorded staff reply event. */
export async function slaReport(sql: Sql, a: Actor, now = new Date()) {
  need(a, FOUNDER); // the Support page is founder only; so are its reports
  const policies = await sql<Policy[]>`SELECT severity, first_response_minutes, resolution_minutes FROM ticket_sla_policies ORDER BY severity`;
  const byProfile = new Map(policies.map((p) => [p.severity, p]));
  const cases = await sql<{ id: string; severity: string; created_at: Date; closed_at: Date | null; first_reply: Date | null }[]>`SELECT c.id, c.severity, c.created_at, c.closed_at, (SELECT min(at) FROM case_events e WHERE e.case_id = c.id AND e.kind = 'reply') first_reply
    FROM cases c WHERE c.kind = 'support' AND (${demoEnabled()} OR NOT c.demo) ORDER BY c.created_at DESC LIMIT 500`;
  const rows = cases.map((c) => ({ id: c.id, severity: c.severity, firstResponse: slaState(byProfile.get(c.severity), c, 'first_response', c.first_reply, now), resolution: slaState(byProfile.get(c.severity), c, 'resolution', c.closed_at, now) }));
  const tally = (pick: (r: typeof rows[number]) => SlaState) => { const t: Record<SlaState, number> = { no_policy: 0, on_track: 0, at_risk: 0, breached: 0, met: 0 }; for (const r of rows) t[pick(r)]++; return t; };
  return { policies, rows, firstResponse: tally((r) => r.firstResponse.state), resolution: tally((r) => r.resolution.state) };
}

// ------------------------------------------------------------------ CSAT
/** One rating per case. The same score again is a no-op; a different score is a conflict (ratings are not silently rewritten). */
export async function recordCsat(sql: Sql, a: Actor, raw: unknown) {
  need(a, FOUNDER); const i = parse(CsatInput, raw);
  try {
    return await sql.begin(async (tx) => {
      const [c] = await tx<{ kind: string }[]>`SELECT kind FROM cases WHERE id = ${i.caseId} FOR UPDATE`;
      if (!c || c.kind !== 'support') throw new SvcError('not_found', 'not a support case');
      const [ex] = await tx<{ id: string; score: number }[]>`SELECT id, score FROM csat_responses WHERE case_id = ${i.caseId}`;
      if (ex) { if (ex.score === i.score) return { id: ex.id, changed: false }; throw new SvcError('conflict', 'this case already has a different rating'); }
      const [row] = await tx<{ id: string }[]>`INSERT INTO csat_responses (case_id, score, comment, channel, recorded_by) VALUES (${i.caseId}, ${i.score}, ${i.comment}, 'manual', ${a.userId}) RETURNING id`;
      await audit(tx, { actor: a.userId, action: 'support.csat_recorded', result: 'ok', caseId: i.caseId, resource: row!.id, detail: { score: i.score, hasComment: i.comment.length > 0, role: a.role } });
      return { id: row!.id, changed: true };
    }) as { id: string; changed: boolean };
  } catch (e) { return mapPg(e); }
}

export async function csatSummary(sql: Sql, a: Actor) {
  need(a, FOUNDER);
  const rows = await sql<{ case_id: string; score: number; comment: string; created_at: Date }[]>`SELECT case_id, score, comment, created_at FROM csat_responses ORDER BY created_at DESC LIMIT 500`;
  const dist = [1, 2, 3, 4, 5].map((s) => ({ score: s, count: rows.filter((r) => r.score === s).length }));
  return {
    responses: rows.length, average: rows.length ? Math.round(rows.reduce((s, r) => s + r.score, 0) / rows.length * 100) / 100 : null,
    satisfiedShare: rows.length ? rows.filter((r) => r.score >= 4).length / rows.length : null, distribution: dist, basis: 'recorded ratings, not a sample of all customers',
    recent: rows.slice(0, 20).map((r) => ({ caseId: r.case_id, score: r.score, at: r.created_at, comment: a.role === 'founder' ? r.comment : null })), // customer text: founder only
  };
}

// ------------------------------------------------------------------ help article analytics
export async function recordArticleStats(sql: Sql, a: Actor, raw: unknown) {
  need(a, FOUNDER); const i = parse(ArticleStatsInput, raw);
  try {
    return await sql.begin(async (tx) => {
      const [k] = await tx`SELECT 1 FROM knowledge WHERE slug = ${i.slug} AND kind IN ('article','template') LIMIT 1`;
      if (!k) throw new SvcError('not_found', 'no such article');
      const [cur] = await tx<{ views: number; helpful: number; unhelpful: number; deflections: number }[]>`SELECT views, helpful, unhelpful, deflections FROM help_article_stats WHERE slug = ${i.slug} AND day = ${i.day} FOR UPDATE`;
      if (cur && cur.views === i.views && cur.helpful === i.helpful && cur.unhelpful === i.unhelpful && cur.deflections === i.deflections) return { id: `${i.slug}@${i.day}`, changed: false };
      await tx`INSERT INTO help_article_stats (slug, day, views, helpful, unhelpful, deflections) VALUES (${i.slug}, ${i.day}, ${i.views}, ${i.helpful}, ${i.unhelpful}, ${i.deflections})
        ON CONFLICT (slug, day) DO UPDATE SET views = EXCLUDED.views, helpful = EXCLUDED.helpful, unhelpful = EXCLUDED.unhelpful, deflections = EXCLUDED.deflections`;
      await audit(tx, { actor: a.userId, action: 'support.article_stats_recorded', result: 'ok', resource: `${i.slug}@${i.day}`, detail: { views: i.views, role: a.role } });
      return { id: `${i.slug}@${i.day}`, changed: true };
    }) as { id: string; changed: boolean };
  } catch (e) { return mapPg(e); }
}

export async function articleStats(sql: Sql, a: Actor, days = 30) {
  need(a, FOUNDER);
  const rows = await sql<{ slug: string; views: string; helpful: string; unhelpful: string; deflections: string }[]>`SELECT slug, sum(views)::text views, sum(helpful)::text helpful, sum(unhelpful)::text unhelpful, sum(deflections)::text deflections
    FROM help_article_stats WHERE day >= current_date - ${days}::int GROUP BY slug ORDER BY sum(views) DESC`;
  return rows.map((r) => { const h = Number(r.helpful), u = Number(r.unhelpful); return { slug: r.slug, views: Number(r.views), helpful: h, unhelpful: u, deflections: Number(r.deflections), helpfulShare: h + u ? h / (h + u) : null }; });
}
