/**
 * UI gap closure writes. Founder only (anyone else gets the same 404 as a missing page), CSRF checked, audited, idempotent.
 *   POST /objectives/dates  objectiveId, startDate, targetDate ('' clears, absent keeps)   -> objectives.start_date / target_date (migration 055)
 *   POST /org/reports-to    role, reportsTo ('' = department default)                      -> roles.reports_to (migration 056), cycles refused
 * Form posts redirect back with ?b=<fixed word>; nothing from the request is echoed.
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Sql } from './db.ts';
import { audit } from './db.ts';
import { ROLES } from './org.ts';
import { wouldCycle, type ReportsTo } from './centre/org-tree.ts';

type Body = Record<string, string | undefined>;
export type Outcome = 'done' | 'unchanged' | 'invalid' | 'conflict' | 'not_found';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** `undefined` = leave alone, null = clear, string = a real calendar date; anything else is invalid. */
export function parseDate(v: string | undefined): string | null | undefined | 'bad' {
  if (v === undefined) return undefined; if (v === '') return null;
  return /^\d{4}-\d{2}-\d{2}$/.test(v) && new Date(v + 'T00:00:00Z').toISOString().slice(0, 10) === v ? v : 'bad';
}
/** Start may not be after target when both are set. */
export const datesOrdered = (start: string | null, target: string | null) => !start || !target || start <= target;

export async function setObjectiveDates(sql: Sql, actor: string, b: Body): Promise<Outcome> {
  const id = b.objectiveId ?? ''; const sd = parseDate(b.startDate); const td = parseDate(b.targetDate);
  if (!UUID.test(id) || sd === 'bad' || td === 'bad') return 'invalid';
  return sql.begin(async (tx): Promise<Outcome> => {
    const [o] = await tx<{ start_date: string | null; target_date: string | null }[]>`SELECT start_date::text, target_date::text FROM objectives WHERE id = ${id} FOR UPDATE`;
    if (!o) return 'not_found';
    const next = { start: sd === undefined ? o.start_date : sd, target: td === undefined ? o.target_date : td };
    if (!datesOrdered(next.start, next.target)) return 'invalid';
    if (next.start === o.start_date && next.target === o.target_date) return 'unchanged';
    await tx`UPDATE objectives SET start_date = ${next.start}, target_date = ${next.target} WHERE id = ${id}`;
    await audit(tx, { actor, action: 'executive.objective_dates_set', result: 'ok', resource: id, detail: { before: { startDate: o.start_date, targetDate: o.target_date }, after: { startDate: next.start, targetDate: next.target }, role: 'founder' } });
    return 'done';
  });
}

export async function setReportsTo(sql: Sql, actor: string, b: Body): Promise<Outcome> {
  const role = b.role ?? ''; const parent = b.reportsTo ? b.reportsTo : null;
  if (!ROLES.some((r) => r.id === role) || (parent && !ROLES.some((r) => r.id === parent))) return 'invalid';
  return sql.begin(async (tx): Promise<Outcome> => {
    await tx`SELECT pg_advisory_xact_lock(hashtext('roles.reports_to'))`; // serialises the cycle check against a concurrent change
    const rows = await tx<{ id: string; reports_to: string | null }[]>`SELECT id, reports_to FROM roles`;
    const cur = rows.find((r) => r.id === role); if (!cur) return 'not_found';
    if (parent && !rows.some((r) => r.id === parent)) return 'not_found';
    if ((cur.reports_to ?? null) === parent) return 'unchanged';
    const rt: ReportsTo = Object.fromEntries(rows.filter((r) => r.reports_to).map((r) => [r.id, r.reports_to!]));
    if (parent && wouldCycle(rt, role, parent)) return 'conflict';
    await tx`UPDATE roles SET reports_to = ${parent} WHERE id = ${role}`;
    await audit(tx, { actor, action: 'org.reports_to_set', result: 'ok', resource: role, detail: { before: cur.reports_to, after: parent, role: 'founder' } });
    return 'done';
  });
}

export function registerUiGaps(app: FastifyInstance, sql: Sql) {
  const back = (req: FastifyRequest, fallback: string) => { try { const u = new URL(req.headers.referer ?? '', 'http://ops.local'); u.searchParams.delete('b'); return u.origin === 'http://ops.local' && u.pathname !== '/' ? u.pathname + u.search : fallback; } catch { return fallback; } };
  const route = (path: string, fallback: string, run: (actor: string, b: Body) => Promise<Outcome>) => app.post(path, async (req, reply) => {
    const s = req.session; if (!s || s.role !== 'founder') return reply.code(404).send('Not found');
    const b = (req.body ?? {}) as Body; if (!b.csrf || b.csrf !== s.csrf) return reply.code(403).send('CSRF token missing or wrong');
    const r = await run(s.userId, b); const to = back(req, fallback);
    return reply.redirect(`${to}${to.includes('?') ? '&' : '?'}b=${r}`, 303);
  });
  route('/objectives/dates', '/departments/executive?tab=objectives', (a, b) => setObjectiveDates(sql, a, b));
  app.post('/knowledge/:id/approve', async (req, reply) => {
    const s = req.session; if (!s || s.role !== 'founder') return reply.code(404).send('Not found');
    const b = (req.body ?? {}) as Body; if (!b.csrf || b.csrf !== s.csrf) return reply.code(403).send('CSRF token missing or wrong');
    const id = (req.params as { id: string }).id; let r: Outcome = 'invalid';
    if (UUID.test(id)) r = await sql.begin(async (tx): Promise<Outcome> => {
      const [k] = await tx<{ slug: string; version: number; status: string }[]>`SELECT slug, version, status FROM knowledge WHERE id = ${id} FOR UPDATE`;
      if (!k) return 'not_found'; if (k.status !== 'draft') return 'unchanged';
      await tx`UPDATE knowledge SET status = 'approved', approved_by = ${s.userId}, effective_from = now(), checked_at = now() WHERE id = ${id}`;
      await audit(tx, { actor: s.userId, action: 'knowledge.approved', result: 'ok', resource: id, detail: { slug: k.slug, version: k.version, role: 'founder' } });
      return 'done';
    });
    const to = back(req, '/departments/knowledge?tab=change-review');
    return reply.redirect(`${to}${to.includes('?') ? '&' : '?'}b=${r}`, 303);
  });
  route('/org/reports-to', '/workforce?tab=organisation', (a, b) => setReportsTo(sql, a, b));
}
