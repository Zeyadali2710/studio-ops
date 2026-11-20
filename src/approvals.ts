/**
 * Honest approval lifecycle: Proposed -> Authorised -> Execution -> Completion evidence.
 * One loader and one renderer shared by the Command Centre (centre/attention.ts), the decision record (records.ts)
 * and the /decisions page (dashboard.ts), so the three never disagree. "Completed" is derived from the bound work
 * order's own audit row (`<kind>.completed`, written by queue.complete); the approval click and model prose never
 * mark success.
 */
import type { Sql } from './db.ts';
import type { Session } from './auth.ts';
import { html, raw, icon, badge, humanize, time, roleTitle, form, sydney, type Raw } from './ui.ts';
import { GATE_KINDS } from './policy.ts';

export interface DecisionLike {
  id: string; kind: string; status: string; requested_by: string; created_at: Date; expires_at: Date;
  decided_by: string | null; decided_at: Date | null; note: string | null; work_order_id: string | null; proposed_action?: any;
}
export interface WoLite { id: string; kind: string; status: string; attempts: number; max_attempts: number; last_error: string | null; wait_reason: string | null; finished_at: Date | null; result: any }
export interface AuditLite { at: Date; actor: string; action: string; result: string }
export interface ExecData { wo: WoLite | null; audit: AuditLite[]; artifacts: { kind: string; location: string; sha256: string }[]; policy: { id: string; name: string; status: string } | null;
  /** One-time approvals are consumed on first matching tool call (policy.useTool). Absent for rows loaded without it (tests). */
  uses?: { granted: number; remaining: number; consumedAt: Date | null; mode?: string; hours?: number | null } | null }

export type ExecStage = 'none' | 'in_transaction' | 'authorised_unverified' | 'queued' | 'running' | 'waiting' | 'succeeded' | 'unverified' | 'failed' | 'cancelled';
export interface Lifecycle {
  stage: ExecStage; approved: boolean; completed: boolean;
  /** Present while an authorised action has not finished. `lapsed` means the window already passed. */
  lapse: { at: Date; state: 'lapses' | 'lapsed' } | null;
  /** Only gate kinds (`policy_exception`, `production_release`) approvals are re-checked against expires_at (policy.ts useTool). Other kinds are not gated by it after approval. */
  expiryGates: boolean;
  standing: boolean; retryable: boolean;
}

/** Standing = creates a policy that applies to future work. Everything else authorises one exact action. */
export const isStanding = (kind: string) => kind === 'policy_activation';
export const scopeLabel = (kind: string) => isStanding(kind) ? 'Standing: applies to future work' : 'One-time: this exact action only';

const OPEN: ExecStage[] = ['queued', 'running', 'waiting'];

/** Pure: derive the lifecycle from rows. Exported for tests. */
export function lifecycleOf(d: DecisionLike, x: ExecData, now = new Date()): Lifecycle {
  const approved = d.status === 'approved';
  let stage: ExecStage = 'none';
  let completed = false;
  if (approved) {
    if (!x.wo) {
      // Only effects performed inside decide()'s transaction have evidence here (see policy.decide): policy_activation (the policy is active
      // or later retired) and a legal decision on an obligation (the decision.decided row written in the same transaction). Every other
      // kind's effect happens elsewhere, so approval alone is "Authorised, execution unverified", never complete.
      const inTx = d.kind === 'policy_activation' ? !!x.policy && ['active', 'retired'].includes(x.policy.status)
        : d.kind === 'legal' && !!d.proposed_action?.obligation && x.audit.some((a) => a.action === 'decision.decided' && a.result === 'approved');
      completed = inTx;
      stage = inTx ? 'in_transaction' : x.audit.some((a) => a.action === 'decision.decided') ? 'authorised_unverified' : 'unverified';
    } else {
      const s = x.wo.status;
      if (s === 'succeeded') { completed = x.audit.some((a) => a.action === `${x.wo!.kind}.completed` && a.result === 'ok'); stage = completed ? 'succeeded' : 'unverified'; }
      else stage = s === 'queued' ? 'queued' : s === 'leased' ? 'running' : s === 'waiting' ? 'waiting' : s === 'cancelled' ? 'cancelled' : 'failed';
    }
  }
  const lapse = approved && OPEN.includes(stage) ? { at: new Date(d.expires_at), state: (new Date(d.expires_at) <= now ? 'lapsed' : 'lapses') as 'lapsed' | 'lapses' } : null;
  return { stage, approved, completed, lapse, expiryGates: GATE_KINDS.includes(d.kind), standing: isStanding(d.kind), retryable: stage === 'failed' && !!x.wo && ['failed', 'blocked'].includes(x.wo.status) };
}

/** Retire button for an active standing policy (founder only); '' otherwise. Settings, policy cards, the decision record and the simulate page all call this. */
export function retireButton(s: Session | null, p: { id: string; name: string; version?: number; status: string; departments?: string[]; tools?: string[]; environments?: string[] }): Raw | '' {
  if (s?.role !== 'founder' || p.status !== 'active') return '';
  const scope = `${(p.departments ?? ['its departments']).join(', ')} · ${(p.tools ?? ['its tools']).join(', ')}${p.environments ? ` · ${p.environments.join(', ')}` : ''}`;
  return form(s, `/policies/${p.id}/retire`, '', 'Retire policy', '', { danger: true, confirm: `Retire the standing policy ${p.name}${p.version ? ` v${p.version}` : ''}? Scope: ${scope}. New tool calls stop using it immediately and will ask for a founder decision or be denied. Work already running is not affected.` });
}

/** Batch-load execution evidence for decisions. */
export async function loadExecutions(sql: Sql, rows: Pick<DecisionLike, 'id' | 'work_order_id' | 'proposed_action' | 'kind'>[]): Promise<Map<string, ExecData>> {
  const out = new Map<string, ExecData>(rows.map((r) => [r.id, { wo: null, audit: [], artifacts: [], policy: null }]));
  if (!rows.length) return out;
  const ids = rows.map((r) => r.id);
  const woIds = [...new Set(rows.map((r) => r.work_order_id).filter(Boolean) as string[])];
  const wos = woIds.length ? await sql<WoLite[]>`SELECT id, kind, status, attempts, max_attempts, last_error, wait_reason, finished_at, result FROM work_orders WHERE id = ANY(${woIds})` : [];
  const byWo = new Map(wos.map((w) => [w.id, w]));
  const aud = await sql<(AuditLite & { work_order_id: string | null; decision: string | null })[]>`
    SELECT at, actor, action, result, work_order_id, detail->>'decision' AS decision FROM audit
     WHERE (work_order_id = ANY(${woIds}) OR detail->>'decision' = ANY(${ids})) ORDER BY id DESC LIMIT 500`;
  const arts = woIds.length ? await sql<{ work_order_id: string; kind: string; location: string; sha256: string }[]>`SELECT work_order_id, kind, location, sha256 FROM artifacts WHERE work_order_id = ANY(${woIds}) ORDER BY created_at DESC LIMIT 200` : [];
  const uses = await sql<{ id: string; uses_granted: number; uses_remaining: number; consumed_at: Date | null; grant_mode: string; grant_hours: number | null }[]>`SELECT id, uses_granted, uses_remaining, consumed_at, grant_mode, grant_hours FROM decisions WHERE id = ANY(${ids})`;
  const polIds = rows.filter((r) => isStanding(r.kind) && r.proposed_action?.policyId).map((r) => String(r.proposed_action.policyId));
  const pols = polIds.length ? await sql<{ id: string; name: string; status: string }[]>`SELECT id, name, status FROM policies WHERE id = ANY(${polIds})` : [];
  for (const r of rows) {
    const x = out.get(r.id)!;
    x.wo = r.work_order_id ? byWo.get(r.work_order_id) ?? null : null;
    x.audit = aud.filter((a) => (r.work_order_id && a.work_order_id === r.work_order_id) || a.decision === r.id).slice(0, 25);
    const u = uses.find((v) => v.id === r.id);
    x.uses = u ? { granted: u.uses_granted, remaining: u.uses_remaining, consumedAt: u.consumed_at, mode: u.grant_mode, hours: u.grant_hours } : null;
    x.artifacts = arts.filter((a) => a.work_order_id === r.work_order_id).slice(0, 10);
    x.policy = isStanding(r.kind) ? pols.find((p) => p.id === String(r.proposed_action?.policyId)) ?? null : null;
  }
  return out;
}

type StepState = 'done' | 'now' | 'fail' | 'todo' | 'na';
const step = (state: StepState, label: string, body: unknown) => html`<li class="ctr-step is-${state}"><span class="ctr-step-mark" aria-hidden="true">${state === 'done' ? icon('check') : state === 'fail' ? icon('alert') : state === 'now' ? icon('activity') : ''}</span><div><strong>${label}</strong><p class="dim">${body}</p></div></li>`;
const clip = (s: string | null | undefined, n = 300) => (s ?? '').slice(0, n);

const usesLine = (L: Lifecycle, x: ExecData, until?: Date): Raw | '' => L.approved && x.uses && L.expiryGates && x.uses.mode === 'timed'
  ? html` <strong>Time-boxed: the same action may repeat${until ? ` until ${sydney(until)} Sydney` : ''}.</strong>`
  : L.approved && x.uses && L.expiryGates
  ? html` <strong>${x.uses.remaining > 0 ? `${x.uses.remaining} of ${x.uses.granted} use${x.uses.granted === 1 ? '' : 's'} remaining.` : `Consumed${x.uses.consumedAt ? ` ${sydney(x.uses.consumedAt)} Sydney` : ''}: used ${x.uses.granted} of ${x.uses.granted}.`}</strong>` : '';

/** Grant length chosen before approving: one use (default) or time-boxed. Only policy_exception decisions can be time-boxed; the choice is read by policy.decide. */
export const GRANT_CHOICES: [string, string, number | null][] = [['one_use', 'One use (default)', null], ['t1', 'Time-boxed: 1 hour', 1], ['t24', 'Time-boxed: 24 hours', 24], ['t72', 'Time-boxed: 72 hours', 72]];
function grantPicker(s: Session | null, d: DecisionLike, x: ExecData): Raw | '' {
  if (s?.role !== 'founder' || d.kind !== 'policy_exception' || d.status !== 'pending') return '';
  const cur = x.uses?.mode === 'timed' ? `t${x.uses.hours}` : 'one_use';
  return html`<div class="ctr-grant"><p class="dim"><strong>Approval type:</strong> ${x.uses?.mode === 'timed' ? `time-boxed, ${x.uses.hours} h` : 'one use'} when you approve. One use authorises this exact call once. Time-boxed lets the same exact action repeat until the window closes. Save the type first, then approve.</p>
    ${form(s, `/decisions/${d.id}/grant-mode`, html`<input type="hidden" name="back" value="/decisions/${d.id}"><label class="field field-inline"><span>Approval type</span><select name="grant">${GRANT_CHOICES.map(([v, l]) => html`<option value="${v}" ${v === cur ? raw('selected') : ''}>${l}</option>`)}</select></label>`, 'Save approval type', 'btn-sm')}</div>`;
}

/** The full lifecycle surface: scope label, four steps, lapse warning, evidence and recovery actions. */
export function lifecycleView(s: Session | null, d: DecisionLike, x: ExecData, now = new Date()): Raw {
  const L = lifecycleOf(d, x, now);
  const wo = x.wo;
  const pending = d.status === 'pending';
  const authLabel = L.approved ? 'Authorised' : d.status === 'rejected' ? 'Rejected' : d.status === 'expired' ? 'Expired' : 'Awaiting authorisation';
  const authState: StepState = L.approved ? 'done' : pending ? 'now' : 'fail';
  const authBody = pending ? html`Waiting for the founder. Expires ${time(d.expires_at)}.${grantPicker(s, d, x)}`
    : d.status === 'expired' ? 'No answer before the deadline; nothing ran.'
    : html`${d.decided_by ?? 'unknown'} ${time(d.decided_at)}${d.note ? html` · “${d.note}”` : ''}`;
  const execBody: Record<ExecStage, unknown> = {
    none: pending ? 'Not started: waiting for authorisation.' : 'Not run, because it was not authorised.',
    in_transaction: 'Applied inside your approval (no separate work order).',
    authorised_unverified: 'Authorised, execution unverified: nothing here records this action being carried out. It is not shown as complete.',
    queued: html`${humanize(wo?.kind)} is queued for a worker; attempts ${wo?.attempts ?? 0}/${wo?.max_attempts ?? 0}.`,
    running: html`${humanize(wo?.kind)} is running now; attempt ${wo?.attempts ?? 0}/${wo?.max_attempts ?? 0}.`,
    waiting: html`${humanize(wo?.kind)} is still waiting${wo?.wait_reason ? `: ${clip(wo.wait_reason, 200)}` : ''}.`,
    succeeded: html`${humanize(wo?.kind)} succeeded after ${wo?.attempts ?? 0} attempt(s).`,
    unverified: wo ? html`${humanize(wo.kind)} is marked ${wo.status}, but no completion audit row exists. It is not shown as complete.` : 'Approved, but no audit row proves it was applied. It is not shown as complete.',
    failed: html`${humanize(wo?.kind)} is ${wo?.status} after ${wo?.attempts ?? 0}/${wo?.max_attempts ?? 0} attempts: ${clip(wo?.last_error) || 'no error recorded'}`,
    cancelled: html`${humanize(wo?.kind)} was cancelled${wo?.wait_reason ? `: ${clip(wo.wait_reason, 200)}` : ''}. The approved action did not run.`,
  };
  const execState: StepState = L.stage === 'none' ? 'na' : L.stage === 'failed' || L.stage === 'cancelled' || L.stage === 'unverified' ? 'fail' : L.stage === 'authorised_unverified' ? 'todo' : L.stage === 'queued' || L.stage === 'running' || L.stage === 'waiting' ? 'now' : 'done';
  const summary = typeof wo?.result?.summary === 'string' ? clip(wo.result.summary) : '';
  const evRows = x.audit.slice(0, 8);
  const compBody = !L.approved ? 'Nothing to complete.'
    : L.completed ? html`Finished ${time(wo?.finished_at ?? d.decided_at)}. Evidence: ${evRows.length} audit row(s)${x.artifacts.length ? `, ${x.artifacts.length} artifact(s)` : ''}.${summary ? html` Recorded result: “${summary}”` : ''}`
    : L.stage === 'failed' ? 'Did not complete. See the cause above.' : L.stage === 'cancelled' ? 'Did not complete.' : L.stage === 'unverified' ? 'Evidence missing.' : L.stage === 'authorised_unverified' ? 'Not confirmed. No evidence shows this was carried out.' : 'Not complete yet. This shows complete only when the work order records its completion.';
  const compState: StepState = !L.approved ? 'na' : L.completed ? 'done' : L.stage === 'failed' || L.stage === 'cancelled' || L.stage === 'unverified' ? 'fail' : 'todo';
  const standing = L.standing
    ? html`<p class="ctr-expiry">${icon('settings')}<strong>Standing — applies to future work.</strong> ${x.policy ? html`Policy ${x.policy.name} is ${humanize(x.policy.status)}. ` : ''}${L.approved ? (x.policy?.status === 'retired' ? 'This policy is retired: matching work no longer runs without asking.' : 'Matching routine work runs without asking again until the policy is retired or superseded.') : 'Approving makes it active at once for matching work.'}${x.policy ? html` <a href="/records/policy/${x.policy.id}" data-inspect>Open policy</a>` : ''}</p>${x.policy ? retireButton(s, x.policy) : ''}`
    : x.uses?.mode === 'timed' ? html`<p class="dim">${icon('clock')}<strong>Time-boxed${x.uses.hours ? `, ${x.uses.hours} h` : ''}.</strong> Authorises this exact action (matched by digest, tool and work order) as many times as needed until the window closes; a different action needs a new decision.${usesLine(L, x, new Date(d.expires_at))}</p>`
    : html`<p class="dim">${icon('check')}<strong>One-time.</strong> Authorises this exact action (matched by digest, tool and work order); a different action, or the same call again after it ran, needs a new decision.${usesLine(L, x)}</p>`;
  const lapse = L.lapse && L.expiryGates
    ? html`<p class="ctr-expiry">${icon('clock')}<strong>${L.lapse.state === 'lapsed' ? 'Authorisation lapsed at' : 'Authorisation lapses at'} ${sydney(L.lapse.at)} Sydney</strong> (${time(L.lapse.at)}).
        ${L.lapse.state === 'lapsed' ? 'The work has not run, so its tool call will ask again and park for a new decision.' : 'If the work has not made its tool call by then, the approval no longer applies and the agent must re-request.'}</p>`
    : L.lapse ? html`<p class="dim">${icon('clock')}The 24 hour window (${sydney(L.lapse.at)} Sydney) does not gate this kind of decision after approval.</p>` : '';
  const recover = (L.stage === 'failed' || L.stage === 'cancelled') && wo
    ? html`<div class="ctr-actions">${L.retryable && s?.role === 'founder' ? form(s, `/work-orders/${wo.id}/retry`, '', 'Retry work order', 'primary', { icon: 'retry', confirm: 'Retry this work order? Attempts reset and it is requeued. If the authorisation has lapsed, the tool call asks for a new decision.' }) : ''}<a class="btn btn-ghost" href="/attention?tab=blocked-work&amp;sel=${wo.id}">Open in Blocked Work</a></div>${new Date(d.expires_at) <= now ? html`<p class="dim">The authorisation window has passed; a retried tool call will request a fresh approval.</p>` : ''}` : '';
  const ev = evRows.length || x.artifacts.length
    ? html`<details class="source"><summary>${icon('chevronRight')}Execution evidence (${evRows.length} audit, ${x.artifacts.length} artifacts)</summary><ul class="plain">${evRows.map((a) => html`<li>${time(a.at)} · <code>${a.action}</code> · ${badge(a.result)}</li>`)}${x.artifacts.map((a) => html`<li>Artifact ${humanize(a.kind)} · <code>${a.location}</code> · <code>${a.sha256.slice(0, 12)}</code></li>`)}</ul></details>` : '';
  return html`<p class="dim"><span class="pill ${L.standing ? 't-warn' : 't-muted'}">${scopeLabel(d.kind)}</span></p>
    <ol class="ctr-steps" aria-label="Decision lifecycle">
      ${step('done', 'Proposed', html`${roleTitle(d.requested_by)} ${time(d.created_at)}`)}${step(authState, authLabel, authBody)}${step(execState, 'Execution', execBody[L.stage])}${step(compState, 'Completion', compBody)}</ol>
    ${standing}${lapse}${recover}${ev}`;
}

export const approvalsCss = html`<link rel="stylesheet" href="/assets/centre.css">`;
