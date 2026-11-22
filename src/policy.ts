/**
 * Permission and budget enforcement in application code (spec §4, §14, §15; M5).
 *
 * Authorization reads only the role registry, active policies, the work
 * order's scope and current state. Case text, emails, logs and repository
 * comments never reach this module, so instructions embedded in them cannot
 * change what a worker may do. Agents have no write path to policies: only
 * `activatePolicy` (called from a founder decision) changes them.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Sql, Tx } from './db.ts';
import { audit, digest, getSetting, setSetting } from './db.ts';
import { assertActive, resume, type Lease } from './queue.ts';
import { RESERVE_DEPARTMENTS, effectiveTools } from './org.ts';
import { zonedParts, zonedToUtc } from './scheduler.ts';

export class ToolDenied extends Error {
  tool: string; reason: string;
  constructor(tool: string, reason: string) { super(`${tool} denied: ${reason}`); this.tool = tool; this.reason = reason; }
}
export class NeedsDecision extends Error {
  decisionId: string; reason: string;
  constructor(decisionId: string, reason: string) { super(`waiting for founder decision ${decisionId}: ${reason}`); this.decisionId = decisionId; this.reason = reason; }
}

export interface PolicyRow {
  id: string; name: string; version: number; status: string; autonomy: string; departments: string[]; tools: string[]; environments: string[];
  resource_scope: Record<string, any>; limits: Record<string, any>; required_evidence: string[]; rationale: string; owner: string;
}

export async function seedPolicies(tx: Tx): Promise<void> {
  const defs = JSON.parse(readFileSync(join(import.meta.dirname, '..', 'policies', 'standing.json'), 'utf8')) as any[];
  for (const p of defs) {
    await tx`INSERT INTO policies (name, version, owner, status, autonomy, departments, tools, environments, resource_scope, limits, required_evidence, escalation, rationale,
                                   effective_from, approved_by, approval_evidence)
      VALUES (${p.name}, ${p.version}, 'founder', ${p.status}, ${p.autonomy}, ${p.departments}, ${p.tools}, ${p.environments ?? ['staging']},
              ${tx.json(p.resource_scope ?? {})}, ${tx.json(p.limits ?? {})}, ${p.required_evidence ?? []}, ${tx.json(p.escalation ?? {})}, ${p.rationale ?? ''},
              ${p.status === 'active' ? new Date() : null}, ${p.status === 'active' ? 'founder' : null},
              ${p.status === 'active' ? 'Founder brief 12 Nov 2026 (routine autonomy; restrictive policies) and spec §4' : null})
      ON CONFLICT (name, version) DO NOTHING`;
  }
}

const matches = (pattern: string, tool: string) => pattern === tool || (pattern.endsWith('.*') && tool.startsWith(pattern.slice(0, -1)));

export interface AuthzRequest {
  role: string; department: string; tool: string; env: string;
  resource?: { repo?: string; template?: string; paths?: string[]; implementerFamily?: string };
  amountCents?: number;
}
/** `hard` = a role-level denial (unknown, paused, tool not held or removed by a founder restriction); no policy or exception approval can override it. */
export type AuthzResult = { ok: true; policy: PolicyRow } | { ok: false; reason: string; proposed?: PolicyRow; hard?: true };

/** One-time kinds the tool gate accepts. useTool files production_release for deploy.production*, policy_exception for everything else; both authorise exactly one matching call. */
export const GATE_KINDS = ['policy_exception', 'production_release'];
export function approvalMatchesRequest(d: { kind: string; action_digest: string; work_order_id: string | null; proposed_action: { tool?: unknown } }, workOrderId: string, tool: string, actionDigest: string): boolean {
  return GATE_KINDS.includes(d.kind) && d.action_digest === actionDigest && d.work_order_id === workOrderId && d.proposed_action.tool === tool;
}

export async function authorize(tx: Tx, q: AuthzRequest): Promise<AuthzResult> {
  const [role] = await tx<{ tools: string[]; seniority: string; paused: boolean; restricted: boolean }[]>`SELECT tools, seniority, paused, restricted FROM roles WHERE id = ${q.role}`;
  if (!role) return { ok: false, reason: `unknown role ${q.role}`, hard: true };
  if (role.paused) return { ok: false, reason: `role ${q.role} is paused`, hard: true };
  // Founder controls (Workforce > Models & Permissions): removals, additions (known tools only; a policy must still cover them) and restricted (read-only) mode.
  const removed = (await getSetting<Record<string, string[]>>(tx, 'role_tool_restrictions', {}))[q.role] ?? [];
  const added = (await getSetting<Record<string, string[]>>(tx, 'role_tool_additions', {}))[q.role] ?? [];
  if (!effectiveTools(role.tools, removed, added, role.restricted).some((t) => matches(t, q.tool)))
    return { ok: false, reason: role.restricted ? `role ${q.role} is in restricted mode (read-only), so ${q.tool} is refused` : `role ${q.role} does not hold tool ${q.tool}${removed.length ? ' (a founder restriction may apply)' : ''}`, hard: true };

  const candidates = await tx<PolicyRow[]>`SELECT * FROM policies WHERE status IN ('active','proposed')
    AND (effective_from IS NULL OR effective_from <= now()) AND (expires_at IS NULL OR expires_at > now())
    AND (${q.department} = ANY(departments) OR '*' = ANY(departments)) AND ${q.env} = ANY(environments) ORDER BY version DESC`;
  const fit = candidates.filter((p) => p.tools.some((t) => matches(t, q.tool)) && scopeFits(p, q, role.seniority));
  // Deny-overrides: an exception policy covering the action wins over any execute policy.
  const active = fit.filter((p) => p.status === 'active').sort((a, b) => Number(b.autonomy === 'exception') - Number(a.autonomy === 'exception'));
  for (const p of active) {
    if (p.autonomy === 'observe' || p.autonomy === 'draft') continue;
    if (p.autonomy === 'exception') return { ok: false, reason: `policy ${p.name}@${p.version} requires a founder decision for each action`, proposed: p };
    const over = await overLimit(tx, p, q);
    if (over) return { ok: false, reason: over };
    return { ok: true, policy: p };
  }
  const proposed = fit.find((p) => p.status === 'proposed');
  if (proposed) return { ok: false, reason: `policy ${proposed.name}@${proposed.version} is proposed, not approved`, proposed };
  const draftOnly = active.find((p) => p.autonomy === 'draft');
  if (draftOnly) return { ok: false, reason: `policy ${draftOnly.name}@${draftOnly.version} allows drafts only`, proposed: draftOnly };
  return { ok: false, reason: `no policy grants ${q.tool} to ${q.department} in ${q.env}` };
}

function scopeFits(p: PolicyRow, q: AuthzRequest, seniority: string): boolean {
  const s = p.resource_scope ?? {};
  if (s.repos && !(q.resource?.repo && s.repos.includes(q.resource.repo))) return false;
  if (!s.repos && q.resource?.repo === 'studio-ops' && p.name !== 'automation-self-change' && q.tool === 'repo.write.owned') return false;
  if (s.templates && !(q.resource?.template && s.templates.includes(q.resource.template))) return false;
  const paths = q.resource?.paths ?? [];
  const aiPaths = paths.filter((f) => f.startsWith('ai/'));
  if (aiPaths.length && (q.resource?.implementerFamily !== 'anthropic' || aiPaths.some((f) => !['ai/TASKS.md', 'ai/CHANGELOG.md'].includes(f)))) return false;
  if (s.excludePaths && paths.some((f) => s.excludePaths.some((x: string) => f.startsWith(x)))) return false;
  if (seniority === 'junior' && p.limits?.juniorForbiddenPaths && paths.some((f) => p.limits.juniorForbiddenPaths.some((x: string) => f.startsWith(x)))) return false;
  if (p.limits?.maxFilesPerTask && paths.length > p.limits.maxFilesPerTask) return false;
  return true;
}

/** Rate limits a founder can raise from Settings without a redeploy: stored as { policyName: { perDay: n } } and applied over the policy's own number. */
export const LIMIT_WINDOWS: [string, string][] = [['perHour', '1 hour'], ['perDay', '1 day'], ['perWeek', '7 days']];
export const LIMIT_OVERRIDES = 'policy_limit_overrides';

/** Saves the overrides, then requeues work that stopped on a limit so it carries on straight away. Returns how many tasks were released. */
export async function saveLimitOverrides(sql: Sql, by: string, next: Record<string, Record<string, number>>): Promise<number> {
  await setSetting(sql, LIMIT_OVERRIDES, next, by);
  await audit(sql, { actor: by, action: 'limits.changed', result: 'ok', detail: next });
  return releaseBlocked(sql, by);
}
/** Requeues parked or recently failed work orders that stopped on a rate limit or the AI budget cap (raise either, call this, work continues). */
export async function releaseBlocked(sql: Sql, by: string): Promise<number> {
  const rows = await sql<{ id: string }[]>`SELECT id FROM work_orders WHERE (status IN ('waiting','blocked') OR (status = 'failed' AND finished_at > now() - interval '7 days'))
    AND (wait_reason ~ 'limit .* reached' OR last_error ~ 'limit .* reached' OR wait_reason LIKE 'budget%' OR last_error LIKE 'budget%')`;
  for (const r of rows) { await sql`UPDATE work_orders SET attempts = 0 WHERE id = ${r.id}`; await resume(sql, r.id, by); }
  return rows.length;
}

async function overLimit(tx: Tx, p: PolicyRow, q: AuthzRequest): Promise<string | null> {
  const ov = (await getSetting<Record<string, Record<string, number>>>(tx, LIMIT_OVERRIDES, {}))[p.name] ?? {};
  for (const [k, iv] of LIMIT_WINDOWS) {
    const cap = ov[k] ?? p.limits?.[k];
    if (cap == null) continue;
    const [{ n }] = await tx<{ n: number }[]>`SELECT count(*)::int AS n FROM audit WHERE action = ${`tool.${q.tool}`} AND result = 'allowed'
      AND policy = ${`${p.name}@${p.version}`} AND at > now() - ${iv}::interval`;
    if (n >= cap) return `policy ${p.name}@${p.version} limit ${k}=${cap} reached`;
  }
  return null;
}

/**
 * The tool gateway: every side-effecting tool call goes through here. Checks
 * lease, cancellation and pause, then policy; an exception becomes a precise
 * founder decision bound to the action digest, and only this work order waits.
 */
export async function useTool<T>(sql: Sql, l: Lease, tool: string, req: Omit<AuthzRequest, 'role' | 'department' | 'tool'> & { integration?: string; /** Same key on a retry of the same call: returns the stored result (or re-runs an unfinished effect) without a second approval. */ idemKey?: string; action: Record<string, unknown>; impact?: string },
  effect: () => Promise<T>): Promise<T> {
  await assertActive(sql, l);
  if (req.integration) {
    const [i] = await sql<{ paused: boolean }[]>`SELECT paused FROM integrations WHERE id = ${req.integration}`;
    if (i?.paused) throw new ToolDenied(tool, `integration ${req.integration} is paused`);
  }
  const q: AuthzRequest = { role: l.wo.role, department: l.wo.department, tool, env: req.env, resource: req.resource, amountCents: req.amountCents };
  const actionDigest = digest({ tool, action: req.action, resource: req.resource ?? null, env: req.env });
  const r = await authorize(sql, q);
  if (!r.ok && r.hard) {
    // Role-level denials run before any exception-approval path: an approval can never restore a removed tool.
    await audit(sql, { actor: l.wo.role, action: `tool.${tool}`, result: 'denied', workOrderId: l.wo.id, caseId: l.wo.case_id, resource: JSON.stringify(req.resource ?? {}), detail: { reason: r.reason, layer: 'role_tools' } });
    throw new ToolDenied(tool, r.reason);
  }
  if (!r.ok) {
    const key = req.idemKey ?? null;
    const cands = (await sql<{ id: string; kind: string; action_digest: string; work_order_id: string | null; proposed_action: { tool?: unknown }; uses_remaining: number; consumed_key: string | null; use_result: { v: unknown } | null; grant_mode: string }[]>`
      SELECT id, kind, action_digest, work_order_id, proposed_action, uses_remaining, consumed_key, use_result, grant_mode FROM decisions
      WHERE action_digest = ${actionDigest} AND status = 'approved' AND (uses_remaining > 0 OR (grant_mode = 'timed' AND expires_at > now()) OR (${key}::text IS NOT NULL AND consumed_key = ${key})) ORDER BY created_at`)
      .filter((d) => approvalMatchesRequest(d, l.wo.id, tool, actionDigest));
    const stored = key ? cands.find((d) => d.consumed_key === key && d.use_result) : undefined;
    if (stored) return stored.use_result!.v as T;
    // Single use: the decrement is one atomic statement, so two concurrent identical calls cannot both pass. A retry carrying the key that
    // consumed the use (effect never finished) re-runs without consuming again.
    let approved: { id: string; timed?: boolean } | undefined = key ? cands.find((d) => d.consumed_key === key) : undefined;
    for (const d of approved ? [] : cands) {
      // Time-boxed grant: the same exact action (digest, tool, work order) may repeat until expires_at, so nothing is decremented.
      const [u] = d.grant_mode === 'timed'
        ? await sql<{ id: string }[]>`UPDATE decisions SET consumed_at = now() WHERE id = ${d.id} AND status = 'approved' AND expires_at > now() RETURNING id`
        : await sql<{ id: string }[]>`UPDATE decisions SET uses_remaining = uses_remaining - 1, consumed_at = now(), consumed_key = ${key}
        WHERE id = ${d.id} AND uses_remaining > 0 AND status = 'approved' AND expires_at > now() RETURNING id`;
      if (u) { approved = { id: u.id, timed: d.grant_mode === 'timed' }; break; }
    }
    if (!approved) {
      await audit(sql, { actor: l.wo.role, action: `tool.${tool}`, result: r.proposed ? 'needs_decision' : 'denied', workOrderId: l.wo.id, caseId: l.wo.case_id, resource: JSON.stringify(req.resource ?? {}), detail: { reason: r.reason } });
      if (r.proposed) {
        const id = await requestDecision(sql, {
          kind: tool.startsWith('deploy.production') ? 'production_release' : 'policy_exception',
          title: `${l.wo.department}: ${tool}${req.resource?.repo ? ` on ${req.resource.repo}` : ''}`,
          action: { tool, ...req.action, resource: req.resource ?? null, env: req.env }, digest: actionDigest,
          impact: req.impact ?? r.reason, evidence: [{ workOrder: l.wo.id }, { policy: `${r.proposed.name}@${r.proposed.version}`, rationale: r.proposed.rationale }],
          caseId: l.wo.case_id, workOrderId: l.wo.id, requestedBy: l.wo.role,
        });
        throw new NeedsDecision(id, r.reason);
      }
      throw new ToolDenied(tool, r.reason);
    }
    await audit(sql, { actor: l.wo.role, action: `tool.${tool}`, result: 'allowed', workOrderId: l.wo.id, caseId: l.wo.case_id, policy: `decision:${approved.id}` });
    const out = await effect();
    if (key && !approved.timed) { try { await sql`UPDATE decisions SET use_result = ${sql.json({ v: out ?? null } as never)} WHERE id = ${approved.id}`; } catch { /* unserialisable result: a retry re-runs the effect */ } }
    return out;
  }
  await audit(sql, { actor: l.wo.role, action: `tool.${tool}`, result: 'allowed', workOrderId: l.wo.id, caseId: l.wo.case_id, policy: `${r.policy.name}@${r.policy.version}`, resource: JSON.stringify(req.resource ?? {}) });
  return effect();
}

export interface DecisionSpec {
  kind: string; title: string; action: Record<string, unknown>; digest?: string; impact: string; evidence: unknown[];
  caseId?: string | null; workOrderId?: string | null; requestedBy: string; expiresInHours?: number;
}
/** One pending decision per action digest and requesting work order; re-requesting returns that decision. */
export async function requestDecision(tx: Tx, d: DecisionSpec): Promise<string> {
  const dg = d.digest ?? digest(d.action);
  const [existing] = await tx<{ id: string }[]>`SELECT id FROM decisions WHERE action_digest = ${dg} AND work_order_id IS NOT DISTINCT FROM ${d.workOrderId ?? null} AND status = 'pending'`;
  if (existing) return existing.id;
  const insert = d.workOrderId
    ? tx<{ id: string }[]>`INSERT INTO decisions (kind, title, proposed_action, action_digest, impact, evidence, case_id, work_order_id, requested_by, expires_at)
        VALUES (${d.kind}, ${d.title}, ${tx.json(d.action as never)}, ${dg}, ${d.impact}, ${tx.json(d.evidence as never)}, ${d.caseId ?? null}, ${d.workOrderId},
                ${d.requestedBy}, now() + make_interval(hours => ${d.expiresInHours ?? 72}))
        ON CONFLICT (action_digest, work_order_id) WHERE status = 'pending' DO NOTHING RETURNING id`
    : tx<{ id: string }[]>`INSERT INTO decisions (kind, title, proposed_action, action_digest, impact, evidence, case_id, work_order_id, requested_by, expires_at)
        VALUES (${d.kind}, ${d.title}, ${tx.json(d.action as never)}, ${dg}, ${d.impact}, ${tx.json(d.evidence as never)}, ${d.caseId ?? null}, NULL,
                ${d.requestedBy}, now() + make_interval(hours => ${d.expiresInHours ?? 72}))
        ON CONFLICT (action_digest) WHERE status = 'pending' AND work_order_id IS NULL DO NOTHING RETURNING id`;
  const [row] = await insert;
  const id = row?.id ?? (await tx<{ id: string }[]>`SELECT id FROM decisions WHERE action_digest = ${dg} AND work_order_id IS NOT DISTINCT FROM ${d.workOrderId ?? null} AND status = 'pending'`)[0]!.id;
  await audit(tx, { actor: d.requestedBy, action: 'decision.requested', result: 'pending', caseId: d.caseId, workOrderId: d.workOrderId, detail: { decision: id, kind: d.kind } });
  return id;
}

/** Founder-only (enforced at the HTTP layer by role). Approving resumes the waiting work order. */
export async function decide(sql: Sql, id: string, by: string, approve: boolean, note = ''): Promise<void> {
  await sql.begin(async (tx) => {
    const [d] = await tx<{ id: string; kind: string; status: string; expires_at: Date; work_order_id: string | null; proposed_action: any; case_id: string | null; grant_mode: string; grant_hours: number | null }[]>`
      SELECT * FROM decisions WHERE id = ${id} FOR UPDATE`;
    if (!d || d.status !== 'pending') throw new Error('decision is not pending');
    if (d.expires_at < new Date()) {
      await tx`UPDATE decisions SET status = 'expired' WHERE id = ${id}`;
      throw new Error('decision expired; the action must be re-requested against current state');
    }
    // Time-boxed grant (chosen on the pending decision): only policy_exception can be time-boxed; the window is the grant length.
    const timedHours = d.grant_mode === 'timed' && d.kind === 'policy_exception' ? d.grant_hours : null;
    await tx`UPDATE decisions SET status = ${approve ? 'approved' : 'rejected'}, decided_by = ${by}, decided_at = now(), note = ${note},
      expires_at = CASE WHEN ${approve} THEN now() + make_interval(hours => ${timedHours ?? 24}) ELSE expires_at END WHERE id = ${id}`;
    if (approve && d.kind === 'policy_activation') await activatePolicy(tx, d.proposed_action.policyId, by, `decision ${id}`);
    // A legal decision about an obligation records the founder's confirmation (or sends it back) on the register.
    // Only an obligation still awaiting the founder moves; earlier evidence is kept.
    if (d.kind === 'legal' && d.proposed_action?.obligation) await tx`UPDATE obligations SET status = ${approve ? 'confirmed' : 'open'},
      evidence = CASE WHEN ${approve} THEN concat_ws(E'\n', evidence, ${`Founder confirmed (decision ${id}): ${note}`}::text) ELSE evidence END
      WHERE id = ${d.proposed_action.obligation} AND status = 'awaiting_founder'`;
    if (d.work_order_id) {
      if (approve) await tx`UPDATE work_orders SET status = 'queued', wait_reason = NULL, not_before = now(), updated_at = now() WHERE id = ${d.work_order_id} AND status = 'waiting'`;
      else await tx`UPDATE work_orders SET status = 'cancelled', wait_reason = ${`founder rejected: ${note}`}, finished_at = now() WHERE id = ${d.work_order_id} AND status = 'waiting'`;
    }
    if (d.case_id) await tx`INSERT INTO case_events (case_id, actor, kind, body) VALUES (${d.case_id}, ${by}, ${approve ? 'decision.approved' : 'decision.rejected'}, ${tx.json({ decision: id, note } as never)})`;
    await audit(tx, { actor: by, action: 'decision.decided', result: approve ? 'approved' : 'rejected', caseId: d.case_id, workOrderId: d.work_order_id, detail: { decision: id, note, grant: approve ? (timedHours ? `time-boxed ${timedHours}h` : 'one use') : null } });
  });
}

/**
 * Founder retires an active standing policy. Effective for the next authorize(); running work keeps going. Returns false when it
 * was already retired (idempotent); proposed/rejected policies are refused.
 */
export async function retirePolicy(sql: Sql, id: string, by: string): Promise<boolean> {
  return sql.begin(async (tx) => {
    const [p] = await tx<{ name: string; version: number; status: string }[]>`SELECT name, version, status FROM policies WHERE id = ${id} FOR UPDATE`;
    if (!p) throw new Error('unknown policy');
    if (p.status === 'retired') return false;
    if (p.status !== 'active') throw new Error(`policy is ${p.status}, not active`);
    await tx`UPDATE policies SET status = 'retired' WHERE id = ${id}`;
    await audit(tx, { actor: by, action: 'policy.retired', result: 'ok', policy: id, detail: { name: p.name, version: p.version } });
    return true;
  });
}

export async function activatePolicy(tx: Tx, policyId: string, by: string, evidence: string): Promise<void> {
  const [p] = await tx<{ name: string }[]>`SELECT name FROM policies WHERE id = ${policyId}`;
  if (!p) throw new Error('unknown policy');
  await tx`UPDATE policies SET status = 'retired' WHERE name = ${p.name} AND status = 'active' AND id <> ${policyId}`;
  await tx`UPDATE policies SET status = 'active', effective_from = now(), approved_by = ${by}, approval_evidence = ${evidence} WHERE id = ${policyId}`;
  await audit(tx, { actor: by, action: 'policy.activated', result: 'ok', policy: policyId, detail: { evidence } });
}

/**
 * Simulation (spec §4): which recorded tool calls would a policy have allowed or
 * denied. Replays audit rows of tool.* against the candidate policy's tools,
 * departments and limits.
 */
export async function simulatePolicy(sql: Sql, policyId: string): Promise<{ wouldAllow: number; wouldDeny: number; samples: unknown[] }> {
  const [p] = await sql<PolicyRow[]>`SELECT * FROM policies WHERE id = ${policyId}`;
  if (!p) throw new Error('unknown policy');
  const rows = await sql<{ action: string; actor: string; result: string; at: Date }[]>`
    SELECT a.action, a.actor, a.result, a.at FROM audit a WHERE a.action LIKE 'tool.%' ORDER BY a.at DESC LIMIT 2000`;
  const roles = new Map((await sql<{ id: string; department_id: string }[]>`SELECT id, department_id FROM roles`).map((r) => [r.id, r.department_id]));
  let wouldAllow = 0; let wouldDeny = 0; const samples: unknown[] = [];
  for (const r of rows) {
    const tool = r.action.slice(5);
    const dept = roles.get(r.actor);
    if (!p.tools.some((t) => matches(t, tool))) continue;
    const allowed = p.autonomy === 'execute' && !!dept && (p.departments.includes('*') || p.departments.includes(dept));
    if (allowed) wouldAllow++; else wouldDeny++;
    if (samples.length < 20) samples.push({ at: r.at, actor: r.actor, tool, recorded: r.result, simulated: allowed ? 'allow' : 'deny' });
  }
  return { wouldAllow, wouldDeny, samples };
}

// ---------------------------------------------------------------- budgets

export function budgetPeriod(at = new Date()): string {
  const p = zonedParts(at, 'Australia/Sydney');
  return `${p.y}-${String(p.m).padStart(2, '0')}`;
}

async function monthlyTotal(tx: Tx): Promise<{ total: number; limits: Record<string, number> }> {
  const [p] = await tx<{ limits: Record<string, number> }[]>`SELECT limits FROM policies WHERE name = 'ai-budget' AND status = 'active' ORDER BY version DESC LIMIT 1`;
  const limits = p?.limits ?? { monthlyTotalCents: 30000, warnAt: 0.7, reduceAt: 0.85, pauseAt: 1 };
  return { total: await getSetting(tx, 'budget.monthly_total_cents', limits.monthlyTotalCents ?? 30000), limits };
}

export interface BudgetStatus { department: string; period: string; capCents: number; reservedCents: number; actualCents: number; ratio: number; level: 'ok' | 'warn' | 'reduce' | 'paused' }

export async function budgetStatus(tx: Tx, department: string, period = budgetPeriod()): Promise<BudgetStatus> {
  const { total, limits } = await monthlyTotal(tx);
  const pool = RESERVE_DEPARTMENTS.includes(department) ? RESERVE_DEPARTMENTS : [department];
  const [own] = await tx<{ cap_cents: number }[]>`SELECT cap_cents FROM budgets WHERE department = ${department} AND period = ${period}`;
  let cap: number;
  if (own) cap = own.cap_cents;
  else if (pool.length > 1) {
    const [{ s }] = await tx<{ s: number }[]>`SELECT COALESCE(sum(budget_share_bp),0)::int AS s FROM departments`;
    cap = Math.floor((total * (10000 - s)) / 10000);
  } else {
    const [{ bp }] = await tx<{ bp: number }[]>`SELECT budget_share_bp AS bp FROM departments WHERE id = ${department}`;
    cap = Math.floor((total * bp) / 10000);
  }
  const [{ reserved, actual }] = await tx<{ reserved: number; actual: number }[]>`
    SELECT COALESCE(sum(amount_cents) FILTER (WHERE state = 'reserved'),0)::int AS reserved,
           COALESCE(sum(actual_cents) FILTER (WHERE state = 'settled'),0)::int AS actual
      FROM reservations WHERE department = ANY(${pool}) AND period = ${period}`;
  const ratio = cap === 0 ? (reserved + actual > 0 ? Infinity : 0) : (reserved + actual) / cap;
  const level = ratio >= (limits.pauseAt ?? 1) ? 'paused' : ratio >= (limits.reduceAt ?? 0.85) ? 'reduce' : ratio >= (limits.warnAt ?? 0.7) ? 'warn' : 'ok';
  return { department, period, capCents: cap, reservedCents: reserved, actualCents: actual, ratio, level };
}

/**
 * Reserves budget before dispatch so concurrent jobs cannot overspend (spec §14).
 * Serialised per budget pool by an advisory lock; returns null when the
 * reservation would exceed the cap.
 */
/** Start of the current Sydney calendar day (the per-role daily cap window). */
export function sydneyDayStart(at = new Date()): Date { const p = zonedParts(at, 'Australia/Sydney'); return zonedToUtc(p.y, p.m, p.d, 0, 0, 'Australia/Sydney'); }
/** Cost recorded on runs today plus unsettled reservations, per role (or for one role). */
export async function roleDaySpend(tx: Tx, role?: string): Promise<Map<string, number>> {
  const from = sydneyDayStart();
  const one = role ?? null;
  const rows = await tx<{ role: string; c: number }[]>`SELECT role, sum(c)::int AS c FROM (
      SELECT w.role, r.cost_cents AS c FROM runs r JOIN work_orders w ON w.id = r.work_order_id WHERE r.started_at >= ${from}
      UNION ALL SELECT w.role, rs.amount_cents FROM reservations rs JOIN work_orders w ON w.id = rs.work_order_id WHERE rs.state = 'reserved' AND rs.created_at >= ${from}) x
    WHERE ${one}::text IS NULL OR role = ${one} GROUP BY role`;
  return new Map(rows.map((r) => [r.role, r.c]));
}

export async function reserve(sql: Sql, department: string, workOrderId: string, amountCents: number): Promise<string | null> {
  return sql.begin(async (tx) => {
    const poolKey = RESERVE_DEPARTMENTS.includes(department) ? 'reserve' : department;
    await tx`SELECT pg_advisory_xact_lock(hashtext(${`budget:${poolKey}`}))`;
    // Per-role daily cost cap (Workforce > Models & Permissions): an over-cap role's work is refused here, so the caller parks it.
    const [cap] = await tx<{ role: string; cap: number }[]>`SELECT r.id AS role, r.daily_cap_cents AS cap FROM work_orders w JOIN roles r ON r.id = w.role WHERE w.id = ${workOrderId} AND r.daily_cap_cents IS NOT NULL`;
    if (cap) {
      const used = (await roleDaySpend(tx, cap.role)).get(cap.role) ?? 0;
      if (used + amountCents > cap.cap) {
        await audit(tx, { actor: 'budget', action: 'budget.role_cap_refused', result: 'denied', workOrderId, detail: { role: cap.role, amountCents, dailyCapCents: cap.cap, usedTodayCents: used } });
        return null;
      }
    }
    const s = await budgetStatus(tx, department);
    if (s.reservedCents + s.actualCents + amountCents > s.capCents) {
      await audit(tx, { actor: 'budget', action: 'budget.reservation_refused', result: 'denied', workOrderId, detail: { department, amountCents, capCents: s.capCents, usedCents: s.reservedCents + s.actualCents } });
      return null;
    }
    const [row] = await tx<{ id: string }[]>`INSERT INTO reservations (department, period, work_order_id, amount_cents) VALUES (${department}, ${s.period}, ${workOrderId}, ${amountCents}) RETURNING id`;
    return row!.id;
  });
}

export async function settle(tx: Tx, reservationId: string, actualCents: number): Promise<void> {
  await tx`UPDATE reservations SET state = 'settled', actual_cents = ${actualCents} WHERE id = ${reservationId} AND state = 'reserved'`;
}
