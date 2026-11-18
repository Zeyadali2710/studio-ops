import type { Sql, Tx } from '../db.ts';
import { demoEnabled } from '../demo-adapter/index.ts';
import { audit, digest } from '../db.ts';
import { SetObjectivePlanInput, AddMilestoneInput, SetMilestoneStatusInput, DependencyInput, BriefingInput, type BriefingBody } from '../contracts/executive.ts';
import { type Actor, SvcError, need, parse, idempotent, mapPg } from './shared-b.ts';

/** Executive backend. Founder only. Plans and briefings are records of what was entered or counted; no model writes a date or a figure here. */
const EXEC: Actor['role'][] = ['founder'];
const sydneyToday = (now = new Date()) => now.toLocaleDateString('en-CA', { timeZone: 'Australia/Sydney' });
const addDays = (d: string, k: number) => new Date(Date.parse(d) + k * 86_400_000).toISOString().slice(0, 10);

async function objective(tx: Tx, id: string) {
  const [o] = await tx<{ id: string; status: string; target_date: string | null; progress_pct: number | null; progress_note: string }[]>`SELECT id, status, target_date::text, progress_pct, progress_note FROM objectives WHERE id = ${id} FOR UPDATE`;
  if (!o) throw new SvcError('not_found', 'no such objective');
  return o;
}

/** Sets target date, percent complete and note. Replaying the same values writes and audits nothing. */
export async function setObjectivePlan(sql: Sql, a: Actor, raw: unknown) {
  need(a, EXEC); const i = parse(SetObjectivePlanInput, raw);
  try {
    return await sql.begin(async (tx) => {
      const o = await objective(tx, i.objectiveId);
      const next = { target_date: i.targetDate === undefined ? o.target_date : i.targetDate, progress_pct: i.progressPct === undefined ? o.progress_pct : i.progressPct, progress_note: i.progressNote ?? o.progress_note };
      if (next.target_date === o.target_date && next.progress_pct === o.progress_pct && next.progress_note === o.progress_note) return { id: o.id, changed: false };
      await tx`UPDATE objectives SET target_date = ${next.target_date}, progress_pct = ${next.progress_pct}, progress_note = ${next.progress_note} WHERE id = ${o.id}`;
      await audit(tx, { actor: a.userId, action: 'executive.objective_plan_set', result: 'ok', resource: o.id, detail: { before: { targetDate: o.target_date, progressPct: o.progress_pct }, after: { targetDate: next.target_date, progressPct: next.progress_pct }, role: a.role } });
      return { id: o.id, changed: true };
    }) as { id: string; changed: boolean };
  } catch (e) { return mapPg(e); }
}

export async function addMilestone(sql: Sql, a: Actor, raw: unknown) {
  need(a, EXEC); const i = parse(AddMilestoneInput, raw);
  return idempotent(sql, 'objective_milestones', i.idempotencyKey, async (tx) => {
    await objective(tx, i.objectiveId);
    const [row] = await tx<{ id: string }[]>`INSERT INTO objective_milestones (objective_id, title, due_on, owner_dept, created_by, idem_key)
      VALUES (${i.objectiveId}, ${i.title}, ${i.dueOn}, ${i.ownerDept ?? null}, ${a.userId}, ${i.idempotencyKey}) RETURNING id`;
    await audit(tx, { actor: a.userId, action: 'executive.milestone_added', result: 'ok', resource: row!.id, detail: { objectiveId: i.objectiveId, dueOn: i.dueOn, role: a.role } });
    return row!;
  });
}

export async function setMilestoneStatus(sql: Sql, a: Actor, raw: unknown) {
  need(a, EXEC); const i = parse(SetMilestoneStatusInput, raw);
  try {
    return await sql.begin(async (tx) => {
      const [m] = await tx<{ status: string }[]>`SELECT status FROM objective_milestones WHERE id = ${i.id} FOR UPDATE`;
      if (!m) throw new SvcError('not_found', 'no such milestone');
      if (m.status === i.status) return { id: i.id, changed: false };
      await tx`UPDATE objective_milestones SET status = ${i.status}, completed_at = ${i.status === 'done' ? new Date() : null} WHERE id = ${i.id}`;
      await audit(tx, { actor: a.userId, action: 'executive.milestone_status_set', result: 'ok', resource: i.id, detail: { before: m.status, after: i.status, role: a.role } });
      return { id: i.id, changed: true };
    }) as { id: string; changed: boolean };
  } catch (e) { return mapPg(e); }
}

/** Would adding from -> to make a loop? True when `from` is already reachable from `to` through existing dependencies. */
export function wouldCycle(edges: [string, string][], from: string, to: string): boolean {
  const next = new Map<string, string[]>();
  for (const [o, d] of edges) next.set(o, [...(next.get(o) ?? []), d]);
  const seen = new Set<string>(); const stack = [to];
  while (stack.length) { const x = stack.pop()!; if (x === from) return true; if (seen.has(x)) continue; seen.add(x); stack.push(...(next.get(x) ?? [])); }
  return false;
}

export async function addDependency(sql: Sql, a: Actor, raw: unknown) {
  need(a, EXEC); const i = parse(DependencyInput, raw);
  if (i.objectiveId === i.dependsOnObjectiveId) throw new SvcError('invalid', 'an objective cannot depend on itself');
  try {
    return await sql.begin(async (tx) => {
      await tx`SELECT pg_advisory_xact_lock(hashtext('objective_dependencies'))`;
      await objective(tx, i.objectiveId); await objective(tx, i.dependsOnObjectiveId);
      const [ex] = await tx`SELECT 1 FROM objective_dependencies WHERE objective_id = ${i.objectiveId} AND depends_on_objective_id = ${i.dependsOnObjectiveId}`;
      if (ex) return { id: `${i.objectiveId}>${i.dependsOnObjectiveId}`, changed: false };
      const edges = (await tx<{ objective_id: string; depends_on_objective_id: string }[]>`SELECT objective_id, depends_on_objective_id FROM objective_dependencies`).map((r) => [r.objective_id, r.depends_on_objective_id] as [string, string]);
      if (wouldCycle(edges, i.objectiveId, i.dependsOnObjectiveId)) throw new SvcError('conflict', 'that dependency would create a loop');
      await tx`INSERT INTO objective_dependencies (objective_id, depends_on_objective_id, note, created_by) VALUES (${i.objectiveId}, ${i.dependsOnObjectiveId}, ${i.note}, ${a.userId})`;
      await audit(tx, { actor: a.userId, action: 'executive.dependency_added', result: 'ok', resource: i.objectiveId, detail: { dependsOn: i.dependsOnObjectiveId, role: a.role } });
      return { id: `${i.objectiveId}>${i.dependsOnObjectiveId}`, changed: true };
    }) as { id: string; changed: boolean };
  } catch (e) { return mapPg(e); }
}

export async function removeDependency(sql: Sql, a: Actor, raw: unknown) {
  need(a, EXEC); const i = parse(DependencyInput, raw);
  try {
    return await sql.begin(async (tx) => {
      const r = await tx`DELETE FROM objective_dependencies WHERE objective_id = ${i.objectiveId} AND depends_on_objective_id = ${i.dependsOnObjectiveId}`;
      if (!r.count) return { id: `${i.objectiveId}>${i.dependsOnObjectiveId}`, changed: false };
      await audit(tx, { actor: a.userId, action: 'executive.dependency_removed', result: 'ok', resource: i.objectiveId, detail: { dependsOn: i.dependsOnObjectiveId, role: a.role } });
      return { id: `${i.objectiveId}>${i.dependsOnObjectiveId}`, changed: true };
    }) as { id: string; changed: boolean };
  } catch (e) { return mapPg(e); }
}

/** Objectives with dates, milestones (overdue is derived from today) and dependencies, for the roadmap and timeline. */
export async function objectivePlan(sql: Sql, a: Actor, today = sydneyToday()) {
  need(a, EXEC);
  const objectives = await sql<{ id: string; title: string; status: string; owner_dept: string | null; target_date: string | null; progress_pct: number | null; progress_note: string }[]>`SELECT id, title, status, owner_dept, target_date::text, progress_pct, progress_note FROM objectives ORDER BY created_at DESC LIMIT 200`;
  const ms = await sql<{ id: string; objective_id: string; title: string; due_on: string; status: string; owner_dept: string | null }[]>`SELECT id, objective_id, title, due_on::text, status, owner_dept FROM objective_milestones ORDER BY due_on`;
  const deps = await sql<{ objective_id: string; depends_on_objective_id: string; note: string }[]>`SELECT objective_id, depends_on_objective_id, note FROM objective_dependencies`;
  return {
    today,
    objectives: objectives.map((o) => ({ ...o, overdue: !!o.target_date && o.target_date < today && !['done', 'dropped'].includes(o.status), milestones: ms.filter((m) => m.objective_id === o.id).map((m) => ({ ...m, overdue: m.due_on < today && !['done', 'missed'].includes(m.status) })), dependsOn: deps.filter((d) => d.objective_id === o.id).map((d) => ({ id: d.depends_on_objective_id, note: d.note })) })),
  };
}

// ------------------------------------------------------------------ briefings
export async function briefingBody(sql: Sql | Tx, kind: 'daily' | 'weekly', today: string): Promise<BriefingBody> {
  const win = kind === 'daily' ? 1 : 7; const soon = addDays(today, win === 1 ? 7 : 14);
  const [dec] = await sql<{ k: number; oldest: Date | null }[]>`SELECT count(*)::int k, min(expires_at) oldest FROM decisions WHERE status = 'pending'`;
  const [inc] = await sql<{ k: number }[]>`SELECT count(*)::int k FROM cases WHERE kind = 'incident' AND closed_at IS NULL AND (${demoEnabled()} OR NOT demo)`;
  const late = await sql<{ department: string; k: number }[]>`SELECT department, count(*)::int k FROM cases WHERE closed_at IS NULL AND deadline < now() AND (${demoEnabled()} OR NOT demo) GROUP BY 1 ORDER BY 1`;
  const [ob] = await sql<{ proposed: number; approved: number; overdue: number; soon: number }[]>`SELECT count(*) FILTER (WHERE status = 'proposed')::int proposed, count(*) FILTER (WHERE status = 'approved')::int approved,
    count(*) FILTER (WHERE target_date < ${today}::date AND status IN ('proposed','approved'))::int overdue, count(*) FILTER (WHERE target_date BETWEEN ${today}::date AND ${soon}::date AND status IN ('proposed','approved'))::int soon FROM objectives`;
  const [ms] = await sql<{ overdue: number; soon: number }[]>`SELECT count(*) FILTER (WHERE due_on < ${today}::date AND status IN ('planned','in_progress'))::int overdue, count(*) FILTER (WHERE due_on BETWEEN ${today}::date AND ${soon}::date AND status IN ('planned','in_progress'))::int soon FROM objective_milestones`;
  return {
    date: today, kind, decisionsPending: { count: dec!.k, oldestExpiresAt: dec!.oldest ? new Date(dec!.oldest).toISOString() : null }, incidentsOpen: inc!.k,
    overdueCases: Object.fromEntries(late.map((r) => [r.department, r.k])), objectives: { proposed: ob!.proposed, approved: ob!.approved, overdue: ob!.overdue, dueSoon: ob!.soon },
    milestones: { overdue: ms!.overdue, dueSoon: ms!.soon }, windowDays: win,
  };
}
const headline = (b: BriefingBody) => `${b.decisionsPending.count} decisions waiting, ${b.incidentsOpen} open incidents, ${Object.values(b.overdueCases).reduce((s, x) => s + x, 0)} overdue cases`;

/** Stores today's briefing once; asking again returns the stored one unchanged (the state it counted is not re-read). Counts only, no model text. */
export async function generateBriefing(sql: Sql, a: Actor, raw: unknown, now = new Date()) {
  need(a, EXEC); const i = parse(BriefingInput, raw); const today = sydneyToday(now);
  try {
    return await sql.begin(async (tx) => {
      await tx`SELECT pg_advisory_xact_lock(hashtext(${`briefing:${i.kind}:${today}`}))`;
      const [ex] = await tx<{ id: string }[]>`SELECT id FROM briefings WHERE kind = ${i.kind} AND brief_date = ${today}`;
      if (ex) return { id: ex.id, changed: false };
      const body = await briefingBody(tx, i.kind, today);
      const [row] = await tx<{ id: string }[]>`INSERT INTO briefings (kind, brief_date, headline, body, source_digest, generated_by) VALUES (${i.kind}, ${today}, ${headline(body)}, ${tx.json(body as never)}, ${digest(body)}, ${a.userId}) RETURNING id`;
      await audit(tx, { actor: a.userId, action: 'executive.briefing_stored', result: 'ok', resource: row!.id, detail: { kind: i.kind, date: today, role: a.role } });
      return { id: row!.id, changed: true };
    }) as { id: string; changed: boolean };
  } catch (e) { return mapPg(e); }
}
export async function listBriefings(sql: Sql, a: Actor) {
  need(a, EXEC);
  return sql<{ id: string; kind: string; brief_date: string; headline: string; body: BriefingBody; source_digest: string; generated_by: string; created_at: Date }[]>`SELECT id, kind, brief_date::text, headline, body, source_digest, generated_by, created_at FROM briefings ORDER BY brief_date DESC, kind LIMIT 60`;
}
