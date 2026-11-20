import { createHmac, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { Sql } from '../db.ts';
import { enqueue } from '../queue.ts';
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

// ------------------------------------------------------------------ CSAT survey: signed single-use rating links
/**
 * After a support case resolves, a survey email is requested as a normal `support.reply` work order (template support-csat), so it passes the
 * same policy gate, idempotent action and provider as every other customer reply. Each of the five links is /survey/<id>.<score>.<mac>:
 * `id` is a random survey row id (no case id, no address), the mac is HMAC-SHA256 under a key derived from INBOUND_WEBHOOK_SECRET.
 * Opening a link records that score once (csat_responses, channel email_link); the survey row is then spent.
 */
const SURVEY_TTL_DAYS = 30;
const surveyKey = (secret: string) => createHmac('sha256', secret).update('csat-survey-v1').digest();
const mac = (secret: string, id: string, score: number) => createHmac('sha256', surveyKey(secret)).update(`${id}.${score}`).digest('base64url').slice(0, 32);
export const surveyToken = (secret: string, id: string, score: number) => `${id}.${score}.${mac(secret, id, score)}`;

export function verifySurveyToken(secret: string | undefined, token: string): { id: string; score: number } | null {
  const m = /^([0-9a-f-]{36})\.([1-5])\.([A-Za-z0-9_-]{32})$/.exec(token);
  if (!secret || !m) return null;
  const want = Buffer.from(mac(secret, m[1]!, Number(m[2]))), got = Buffer.from(m[3]!);
  return want.length === got.length && timingSafeEqual(want, got) ? { id: m[1]!, score: Number(m[2]) } : null;
}

export interface SurveyRun { status: 'ok' | 'unavailable'; reason?: string; requested?: number; skipped?: number }

/** Requests survey emails for recently resolved support cases. Suppressed contacts and explicit no-consent contacts are recorded as skipped, never emailed. */
export async function queueSurveys(sql: Sql, o: { env?: NodeJS.ProcessEnv; limit?: number } = {}): Promise<SurveyRun> {
  const env = o.env ?? process.env;
  const secret = env.INBOUND_WEBHOOK_SECRET;
  const base = (env.SURVEY_BASE_URL ?? env.OPS_PUBLIC_URL ?? '').replace(/\/+$/, '');
  if (!secret) return { status: 'unavailable', reason: 'INBOUND_WEBHOOK_SECRET is not set (it signs the rating links)' };
  if (!/^https:\/\//.test(base)) return { status: 'unavailable', reason: 'SURVEY_BASE_URL (or OPS_PUBLIC_URL) must be a public https address customers can reach' };
  if (!env.RESEND_API_KEY) return { status: 'unavailable', reason: 'RESEND_API_KEY is not set, so a survey email would only be journalled, not delivered' };
  const [tpl] = await sql`SELECT 1 FROM knowledge WHERE slug = 'support-csat' AND status = 'approved' LIMIT 1`;
  if (!tpl) return { status: 'unavailable', reason: 'the support-csat template is not approved yet (approve it in Knowledge)' };
  const cases = await sql<{ id: string; email: string }[]>`SELECT c.id, c.data->'contact'->>'email' AS email FROM cases c
    WHERE c.kind = 'support' AND c.status IN ('resolved','done','closed') AND c.closed_at BETWEEN now() - interval '14 days' AND now() - interval '1 hour'
      AND NOT c.demo AND c.sensitivity <> 'restricted' AND c.data->'contact'->>'email' IS NOT NULL AND COALESCE(c.data->'triage'->>'category', '') <> 'complaint'
      AND NOT EXISTS (SELECT 1 FROM csat_survey_sends s WHERE s.case_id = c.id) AND NOT EXISTS (SELECT 1 FROM csat_responses r WHERE r.case_id = c.id)
    ORDER BY c.closed_at LIMIT ${o.limit ?? 25}`;
  let requested = 0, skipped = 0;
  for (const c of cases) {
    const [ct] = await sql<{ suppressed: boolean; consent_basis: string | null }[]>`SELECT suppressed, consent_basis FROM contacts WHERE lower(email) = lower(${c.email})`;
    const skip = !/^[^\s<>,@]+@[^\s<>,@]+\.[^\s<>,@]+$/.test(c.email) ? 'invalid address' : ct?.suppressed ? 'contact is suppressed' : ct?.consent_basis === 'none' ? 'consent recorded as none' : null;
    await sql.begin(async (tx) => {
      const [s] = await tx<{ id: string }[]>`INSERT INTO csat_survey_sends (case_id, skip_reason, expires_at) VALUES (${c.id}, ${skip}, now() + ${SURVEY_TTL_DAYS} * interval '1 day') ON CONFLICT (case_id) DO NOTHING RETURNING id`;
      if (!s) return;
      if (skip) { skipped++; await audit(tx, { actor: 'support.survey', action: 'support.survey_skipped', result: 'skipped', caseId: c.id, detail: { reason: skip } }); return; }
      const link = (n: number) => `${base}/survey/${surveyToken(secret, s.id, n)}`;
      const wo = await enqueue(tx, { idemKey: `support.reply:${c.id}:csat`, department: 'support', kind: 'support.reply', role: 'cx.lead', caseId: c.id, priority: 70,
        input: { template: 'support-csat', vars: { ref: c.id.slice(0, 8), l1: link(1), l2: link(2), l3: link(3), l4: link(4), l5: link(5) } } });
      await tx`UPDATE csat_survey_sends SET work_order_id = ${wo.id} WHERE id = ${s.id}`;
      await audit(tx, { actor: 'support.survey', action: 'support.survey_requested', result: 'ok', caseId: c.id, workOrderId: wo.id });
      requested++;
    });
  }
  return { status: 'ok', requested, skipped };
}

export type SurveyOutcome = { state: 'recorded' | 'already' | 'expired' | 'invalid'; score?: number };

/** Records the rating once. An unknown, forged, spent or skipped link never reveals why, and a manual rating on the case is never overwritten. */
export async function recordSurveyRating(sql: Sql, token: string, env: NodeJS.ProcessEnv = process.env): Promise<SurveyOutcome> {
  const t = verifySurveyToken(env.INBOUND_WEBHOOK_SECRET, token);
  if (!t) return { state: 'invalid' };
  return sql.begin(async (tx) => {
    const [s] = await tx<{ case_id: string; used_at: Date | null; expired: boolean; skip_reason: string | null }[]>`SELECT case_id, used_at, expires_at < now() AS expired, skip_reason FROM csat_survey_sends WHERE id = ${t.id} FOR UPDATE`;
    if (!s || s.skip_reason) return { state: 'invalid' } as SurveyOutcome;
    if (s.used_at) return { state: 'already' } as SurveyOutcome;
    if (s.expired) return { state: 'expired' } as SurveyOutcome;
    await tx`UPDATE csat_survey_sends SET used_at = now() WHERE id = ${t.id}`;
    const [r] = await tx`INSERT INTO csat_responses (case_id, score, comment, channel, recorded_by) VALUES (${s.case_id}, ${t.score}, '', 'email_link', 'customer.email_link') ON CONFLICT (case_id) DO NOTHING RETURNING id`;
    await audit(tx, { actor: 'customer.email_link', action: 'support.csat_recorded', result: r ? 'ok' : 'already_rated', caseId: s.case_id, detail: { score: t.score, channel: 'email_link' } });
    return (r ? { state: 'recorded', score: t.score } : { state: 'already' }) as SurveyOutcome;
  }) as Promise<SurveyOutcome>;
}

const SURVEY_PAGE: Record<SurveyOutcome['state'], [number, string, string]> = {
  recorded: [200, 'Thank you', 'Your rating has been recorded.'], already: [200, 'Already recorded', 'A rating for this request has already been recorded. Nothing more is needed.'],
  expired: [410, 'Link expired', 'This survey link has expired.'], invalid: [404, 'Not found', 'This survey link is not valid.'],
};
const surveyHtml = (title: string, msg: string) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${title}</title><style>body{font:16px/1.5 system-ui,sans-serif;max-width:32rem;margin:15vh auto;padding:0 1rem;color:#222}</style></head><body><h1>${title}</h1><p>${msg}</p></body></html>`;

/**
 * Public GET /survey/:token (no login). HEAD is not served (link scanners often preflight with it) and each client address is limited to
 * 30 requests a minute; a malformed or forged token is rejected before the database is touched.
 * Known limit: a mail scanner that GETs every link can record a rating; the link is single use, so the first click wins.
 */
export function registerSurvey(app: FastifyInstance, sql: Sql) {
  const hits = new Map<string, { n: number; reset: number }>();
  app.get('/survey/:token', { exposeHeadRoute: false }, async (req, reply) => {
    const now = Date.now();
    if (hits.size > 5000) hits.clear();
    const h = hits.get(req.ip); const cur = h && h.reset > now ? h : { n: 0, reset: now + 60_000 }; cur.n++; hits.set(req.ip, cur);
    reply.header('Cache-Control', 'no-store').header('Referrer-Policy', 'no-referrer').header('X-Robots-Tag', 'noindex').type('text/html');
    if (cur.n > 30) return reply.code(429).header('Retry-After', '60').send(surveyHtml('Too many requests', 'Please try again in a minute.'));
    const out = await recordSurveyRating(sql, String((req.params as { token: string }).token).slice(0, 200));
    const [code, title, msg] = SURVEY_PAGE[out.state];
    return reply.code(code).send(surveyHtml(title, msg));
  });
}
