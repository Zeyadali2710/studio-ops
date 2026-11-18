/**
 * Needs Your Attention (Command Centre). One prioritised queue per tab on the left, the selected item's detail surface on the right.
 * Selection lives in the URL (?tab=&sel=), so refresh, back and shared links restore it. Everything is read from live tables
 * (decisions, work_orders, runs, cases, audit, policies). Mutations reuse the existing founder-only POST routes through form(), which
 * carries the CSRF field; this module adds no mutation of its own. Founder-only page (ACCESS in src/auth.ts).
 */
import type { Sql } from '../db.ts';
import type { Session } from '../auth.ts';
import type { PageOut } from '../dashboard.ts';
import { html, raw, section, badge, time, humanize, plural, icon, avatar, deptName, deptDot, roleTitle, emptyState, form, json, idChip, tabs, sydney, type Raw } from '../ui.ts';
import { ROLES, DEPARTMENTS } from '../org.ts';

type Q = Record<string, string | undefined>;
export const ATTENTION_TABS: [string, string][] = [['approvals', 'Approvals'], ['blocked-work', 'Blocked Work'], ['incidents', 'Incidents'], ['decisions', 'Decisions']];
const HOUR = 3_600_000;

/** One queue entry plus everything its detail surface needs. `score` is business impact and urgency, higher first. */
export interface Item {
  id: string; title: string; score: number; why: string; status: Raw; dept: string; role: string | null; meta: Raw;
  happened: unknown; matters: unknown; act: unknown; wait: unknown; evidence: unknown; expires: Date | null; record: string; actions: unknown; lifecycle?: Raw;
}

const deptOfRole = (role: string | null | undefined) => ROLES.find((r) => r.id === role)?.dept;
const knownDept = (d: string | null | undefined) => (DEPARTMENTS.some((x) => x.id === d) ? d! : 'executive');
const left = (d: Date | string | null) => d ? (new Date(d).getTime() - Date.now()) / HOUR : null;
const hoursText = (h: number) => h <= 0 ? 'already expired' : h < 1 ? `in ${Math.max(1, Math.round(h * 60))} min` : h < 48 ? `in ${Math.round(h)} h` : `in ${Math.round(h / 24)} days`;
const ageText = (d: Date | string) => { const h = (Date.now() - new Date(d).getTime()) / HOUR; return h < 1 ? 'under an hour' : h < 48 ? `${Math.round(h)} h` : `${Math.round(h / 24)} days`; };

/** Rank: highest score first. Exported for tests. */
export const byPriority = (a: { score: number }, b: { score: number }) => b.score - a.score;

// ---------------------------------------------------------------- loaders

const KIND_WEIGHT: Record<string, number> = { production_release: 80, refund: 70, spend: 70, legal: 70, merge: 60, policy_exception: 55, policy_activation: 45 };

/** Approval score: decision kind weight, plus time pressure from expiry, plus whether a work order is paused on it. Exported for tests. */
export const approvalScore = (kind: string, hoursLeft: number, blocksWork: boolean) => (KIND_WEIGHT[kind] ?? 40) + (hoursLeft < 6 ? 40 : hoursLeft < 24 ? 25 : hoursLeft < 72 ? 10 : 0) + (blocksWork ? 15 : 0);

export async function approvalItems(sql: Sql, s: Session): Promise<Item[]> {
  const rows = await sql<{ id: string; kind: string; title: string; proposed_action: any; impact: string; evidence: any; expires_at: Date; created_at: Date; requested_by: string; case_id: string | null; work_order_id: string | null; case_dept: string | null; wo_status: string | null; wo_kind: string | null; wo_dept: string | null }[]>`
    SELECT d.id, d.kind, d.title, d.proposed_action, d.impact, d.evidence, d.expires_at, d.created_at, d.requested_by, d.case_id, d.work_order_id,
           c.department case_dept, w.status wo_status, w.kind wo_kind, w.department wo_dept
      FROM decisions d LEFT JOIN cases c ON c.id = d.case_id LEFT JOIN work_orders w ON w.id = d.work_order_id
     WHERE d.status = 'pending' ORDER BY d.created_at LIMIT 100`;
  const out: Item[] = rows.map((d) => {
    const h = left(d.expires_at)!;
    const dept = knownDept(d.wo_dept ?? d.case_dept ?? deptOfRole(d.requested_by));
    const waiting = d.wo_status === 'waiting';
    const heavy = (KIND_WEIGHT[d.kind] ?? 0) >= 70;
    const why = [h < 24 ? `expires ${hoursText(h)}` : null, waiting ? `work order ${humanize(d.wo_kind)} is paused on it` : null, heavy ? `${humanize(d.kind).toLowerCase()} decisions carry money, legal or production risk` : null].filter(Boolean).join('; ') || 'routine request, no deadline pressure yet';
    return {
      id: d.id, title: d.title, score: approvalScore(d.kind, h, waiting), why: why.charAt(0).toUpperCase() + why.slice(1) + '.', status: badge('pending'), dept, role: d.requested_by,
      meta: html`${humanize(d.kind)} · asked ${time(d.created_at)} · expires ${time(d.expires_at)}`,
      happened: html`<p>${roleTitle(d.requested_by)} proposes: <strong>${d.title}</strong>.</p><p class="dim">Proposed ${time(d.created_at)}. Nothing has been authorised or executed yet.</p>`,
      matters: d.impact,
      act: d.work_order_id ? html`Approving authorises this exact action for 24 hours and requeues the paused work order (${humanize(d.wo_kind)}). Execution then runs on a worker; the result appears under Decisions.` : d.kind === 'policy_activation' ? 'Approving activates the standing policy at once, so matching routine work stops asking.' : 'Approving records your authorisation for this exact action; any follow-up work is queued from it.',
      wait: html`It expires ${hoursText(h)}. After that it must be re-requested against current state${waiting ? ', and the work order stays waiting' : ''}. Rejecting cancels the waiting work.`,
      evidence: html`<details class="source"><summary>${icon('chevronRight')}Exact action and evidence</summary><p>${idChip(d.id)}</p>${json({ action: d.proposed_action, evidence: d.evidence })}</details>`,
      expires: d.expires_at, record: d.case_id ? `/work/${d.case_id}` : `/decisions#${d.id}`,
      actions: html`<div class="ctr-actions">${form(s, `/decisions/${d.id}/approve`, html`<label class="field grow"><span>Note (optional)</span><input name="note" placeholder="Recorded with your approval"></label>`, 'Approve', 'primary', { icon: 'check', confirm: `Approve “${d.title}”? ${d.impact}` })}
        ${form(s, `/decisions/${d.id}/reject`, html`<label class="field grow"><span>Reason</span><input name="note" placeholder="Required to reject" required></label>`, 'Reject', '', { danger: true, confirm: `Reject “${d.title}”? Waiting work is cancelled.` })}</div>`,
    };
  });
  const pol = await sql<{ id: string; name: string; version: number; rationale: string; tools: string[]; departments: string[]; autonomy: string; created_at: Date }[]>`SELECT id, name, version, rationale, tools, departments, autonomy, created_at FROM policies WHERE status = 'proposed' ORDER BY created_at`;
  for (const p of pol) out.push({
    id: `policy-${p.id}`, title: `Standing policy: ${humanize(p.name.replace(/-/g, ' '))} v${p.version}`, score: 30, why: 'Standing policies change what runs without asking, but nothing is blocked while this waits.', status: badge('proposed'), dept: 'executive', role: null,
    meta: html`Policy · proposed ${time(p.created_at)}`,
    happened: html`<p>${p.rationale || 'No rationale recorded.'}</p><p class="dim">Autonomy: ${humanize(p.autonomy)} · applies to ${p.departments.map((d) => d === '*' ? 'every department' : deptName(d)).join(', ')} · ${plural(p.tools.length, 'tool')}.</p>`,
    matters: 'Approving lets matching routine work run without a decision each time.', act: 'The policy becomes active immediately and is audited. You can retire it later in Settings.', wait: 'Matching work keeps asking for individual approvals, which may repeat.',
    evidence: html`<p class="tags">${p.tools.map((t) => html`<code class="tag">${t}</code>`)}</p>`, expires: null, record: `/policies/${p.id}/simulate`,
    actions: html`<div class="ctr-actions"><a class="btn btn-ghost" href="/policies/${p.id}/simulate">Simulate against recent calls</a>${form(s, `/policies/${p.id}/activate`, '', 'Approve policy', 'primary', { confirm: `Approve the standing policy ${p.name}? Matching routine work then runs without asking again.` })}</div>`,
  });
  return out.sort(byPriority);
}

const RISK_WEIGHT: Record<string, number> = { critical: 80, high: 60, medium: 40, low: 20 };
const SEV_WEIGHT: Record<string, number> = { P0: 40, P1: 25, P2: 10, P3: 0 };

export async function blockedItems(sql: Sql, s: Session): Promise<Item[]> {
  const rows = await sql<{ id: string; kind: string; role: string; department: string; status: string; risk: string; mission: string; wait_reason: string | null; last_error: string | null; attempts: number; max_attempts: number; updated_at: Date; case_id: string | null; case_title: string | null; severity: string | null; err: string | null }[]>`
    SELECT w.id, w.kind, w.role, w.department, w.status, w.risk, w.mission, w.wait_reason, w.last_error, w.attempts, w.max_attempts, w.updated_at, w.case_id, c.title case_title, c.severity,
           (SELECT r.error FROM runs r WHERE r.work_order_id = w.id AND r.error IS NOT NULL ORDER BY r.started_at DESC LIMIT 1) err
      FROM work_orders w LEFT JOIN cases c ON c.id = w.case_id
     WHERE w.status = 'blocked' OR (w.status = 'failed' AND w.finished_at > now() - interval '7 days'
       AND NOT EXISTS (SELECT 1 FROM work_orders x WHERE x.role = w.role AND x.kind = w.kind AND x.status = 'succeeded' AND x.finished_at > w.finished_at))
     ORDER BY w.updated_at LIMIT 100`;
  return rows.map((w) => {
    const days = (Date.now() - new Date(w.updated_at).getTime()) / (24 * HOUR);
    const score = (RISK_WEIGHT[w.risk] ?? 20) + (SEV_WEIGHT[w.severity ?? 'P3'] ?? 0) + (days > 1 ? 10 : 0) + (w.status === 'failed' ? 5 : 0);
    const reason = (w.status === 'failed' ? `Failed after ${w.attempts} of ${w.max_attempts} attempts: ${w.err ?? w.last_error ?? 'no error recorded'}` : w.wait_reason ?? w.last_error ?? 'Blocked, no reason recorded').slice(0, 400);
    const errText = (w.err ?? w.last_error)?.slice(0, 1200);
    return {
      id: w.id, title: `${humanize(w.kind)}${w.case_title ? `: ${w.case_title}` : ''}`, score, why: `${humanize(w.risk)} risk${w.severity ? `, linked case is ${w.severity}` : ''}; stuck for ${ageText(w.updated_at)}.`, status: badge(w.status), dept: knownDept(w.department), role: w.role,
      meta: html`${roleTitle(w.role)} · stuck ${time(w.updated_at)}`,
      happened: html`<p>${reason}</p>${w.mission ? html`<p class="dim">Mission: ${w.mission.split('\n')[0]!.slice(0, 300)}</p>` : ''}`,
      matters: w.case_title ? `The case “${w.case_title}” cannot progress until this work order moves.` : 'The work order is not linked to a case, so only this task is held up.',
      act: 'Retry resets the attempt count and requeues it for the next eligible worker. Cancel closes it for good and records the cancellation.',
      wait: 'It stays blocked. Nothing retries it automatically once attempts are used up.',
      evidence: html`<p>${idChip(w.id)} <span class="dim">attempts ${w.attempts}/${w.max_attempts}</span></p>${errText ? html`<pre class="code">${errText}</pre>` : html`<p class="dim">No error text recorded.</p>`}`,
      expires: null, record: w.case_id ? `/work/${w.case_id}` : `/agents/${w.role}`,
      actions: html`<div class="ctr-actions">${form(s, `/work-orders/${w.id}/retry`, '', 'Retry', 'primary', { icon: 'retry', confirm: 'Retry this work order? It is requeued with attempts reset.' })}${form(s, `/work-orders/${w.id}/cancel`, '', 'Cancel work order', '', { danger: true, confirm: 'Cancel this work order? This cannot be undone.' })}</div>`,
    };
  }).sort(byPriority);
}

const INC_WEIGHT: Record<string, number> = { P0: 100, P1: 80, P2: 50, P3: 25 };
export async function incidentItems(sql: Sql): Promise<Item[]> {
  const rows = await sql<{ id: string; title: string; severity: string; status: string; department: string; owner: string; next_action: string | null; data: any; created_at: Date }[]>`
    SELECT id, title, severity, status, department, owner, next_action, data, created_at FROM cases WHERE kind = 'incident' AND closed_at IS NULL ORDER BY created_at LIMIT 100`;
  const acts = rows.length ? await sql<{ case_id: string; at: Date; action: string; result: string }[]>`SELECT case_id, at, action, result FROM audit WHERE case_id = ANY(${rows.map((r) => r.id)}) ORDER BY at DESC LIMIT 200` : [];
  return rows.map((i) => {
    const mine = acts.filter((a) => a.case_id === i.id).slice(0, 5);
    const tl: unknown[] = Array.isArray(i.data?.timeline) ? i.data.timeline : [];
    return {
      id: i.id, title: i.title, score: (INC_WEIGHT[i.severity] ?? 25) + Math.min(20, Math.round((Date.now() - new Date(i.created_at).getTime()) / HOUR)), why: `${humanize(i.severity)}, open ${ageText(i.created_at)}${i.next_action ? '; a next step is waiting' : '; no next step recorded'}.`,
      status: badge(i.severity), dept: knownDept(i.department), role: i.owner, meta: html`${humanize(i.status)} · detected ${time(i.created_at)}`,
      happened: html`<p>${i.title}</p><p class="dim">${plural(tl.length, 'timeline entry', 'timeline entries')} recorded.</p>`,
      matters: i.severity === 'P0' || i.severity === 'P1' ? 'A service-affecting incident: customers or revenue may be hit while it stays open.' : 'Lower-severity incident; it still needs an owner decision to close or escalate.',
      act: i.next_action ?? 'Open the record to review the timeline and decide the next step.',
      wait: 'It stays open and keeps ageing. Reliability checks continue every 5 minutes and may add timeline entries.',
      evidence: mine.length ? html`<ul class="plain">${mine.map((a) => html`<li>${time(a.at)} · ${humanize(a.action.replace(/\./g, ' '))} · ${badge(a.result)}</li>`)}</ul>${i.data?.recovery ? html`<details class="source"><summary>${icon('chevronRight')}Recovery evidence</summary>${json(i.data.recovery)}</details>` : ''}` : html`<p class="dim">No response actions are audited against this incident yet.</p>`,
      expires: null, record: `/work/${i.id}`, actions: html`<div class="ctr-actions"><a class="btn btn-primary" href="/work/${i.id}" data-inspect>Open incident record</a></div>`,
    };
  }).sort(byPriority);
}

/** Decisions already made, each with proposal, authorisation, execution and completion kept as separate states. */
export async function decisionItems(sql: Sql): Promise<Item[]> {
  const rows = await sql<{ id: string; kind: string; title: string; impact: string; status: string; requested_by: string; created_at: Date; decided_by: string | null; decided_at: Date | null; note: string | null; case_id: string | null; work_order_id: string | null; proposed_action: any; evidence: any; case_dept: string | null; wo_status: string | null; wo_kind: string | null; wo_dept: string | null; wo_error: string | null; wo_finished: Date | null }[]>`
    SELECT d.id, d.kind, d.title, d.impact, d.status, d.requested_by, d.created_at, d.decided_by, d.decided_at, d.note, d.case_id, d.work_order_id, d.proposed_action, d.evidence,
           c.department case_dept, w.status wo_status, w.kind wo_kind, w.department wo_dept, w.last_error wo_error, w.finished_at wo_finished
      FROM decisions d LEFT JOIN cases c ON c.id = d.case_id LEFT JOIN work_orders w ON w.id = d.work_order_id
     WHERE d.status <> 'pending' ORDER BY d.decided_at DESC NULLS LAST, d.created_at DESC LIMIT 60`;
  return rows.map((d) => {
    const approved = d.status === 'approved';
    // Execution state comes from the bound work order. Without one, the effect ran inside the approving transaction (decide() in policy.ts).
    const exec = !approved ? null : !d.work_order_id ? 'in_transaction' : d.wo_status === 'succeeded' ? 'done' : ['failed', 'blocked', 'cancelled'].includes(d.wo_status ?? '') ? 'failed' : d.wo_status === 'leased' ? 'running' : 'pending';
    const score = exec === 'failed' ? 90 : exec === 'running' ? 60 : exec === 'pending' ? 50 : d.status === 'expired' ? 30 : 10;
    const why = exec === 'failed' ? 'You approved it but the work did not finish; it needs a follow-up.' : exec === 'running' ? 'Approved and executing now.' : exec === 'pending' ? 'Approved, waiting for a worker to execute it.' : d.status === 'expired' ? 'Expired unanswered; the work may still be waiting.' : 'Closed; kept for the record.';
    const step = (state: 'done' | 'now' | 'fail' | 'todo' | 'na', label: string, body: unknown) => html`<li class="ctr-step is-${state}"><span class="ctr-step-mark" aria-hidden="true">${state === 'done' ? icon('check') : state === 'fail' ? icon('alert') : state === 'now' ? icon('activity') : ''}</span><div><strong>${label}</strong><p class="dim">${body}</p></div></li>`;
    const lifecycle = html`<ol class="ctr-steps" aria-label="Decision lifecycle">
      ${step('done', 'Proposed', html`${roleTitle(d.requested_by)} ${time(d.created_at)}`)}
      ${step(d.status === 'rejected' || d.status === 'expired' ? 'fail' : 'done', approved ? 'Authorised' : d.status === 'rejected' ? 'Rejected' : 'Expired', d.status === 'expired' ? 'No answer before the deadline' : html`${d.decided_by ?? 'unknown'} ${time(d.decided_at)}${d.note ? html` · “${d.note}”` : ''}`)}
      ${approved ? step(exec === 'failed' ? 'fail' : exec === 'done' || exec === 'in_transaction' ? 'done' : 'now', 'Execution', exec === 'in_transaction' ? 'Applied when you approved (no separate work order)' : html`${humanize(d.wo_kind)} is ${d.wo_status}${d.wo_error ? html`: ${d.wo_error.slice(0, 200)}` : ''}`) : step('na', 'Execution', 'Not run, because it was not authorised')}
      ${approved ? step(exec === 'done' || exec === 'in_transaction' ? 'done' : exec === 'failed' ? 'fail' : 'todo', 'Completion', exec === 'done' ? html`Finished ${time(d.wo_finished)}` : exec === 'failed' ? 'Did not complete' : exec === 'in_transaction' ? 'Recorded in the audit trail' : 'Not complete yet') : ''}</ol>`;
    return {
      id: d.id, title: d.title, score, why, status: badge(exec === 'failed' ? 'failed' : d.status), dept: knownDept(d.wo_dept ?? d.case_dept ?? deptOfRole(d.requested_by)), role: d.requested_by,
      meta: html`${humanize(d.kind)} · ${d.status} ${time(d.decided_at ?? d.created_at)}`, lifecycle,
      happened: html`<p>${d.title}</p>`, matters: d.impact,
      act: exec === 'failed' ? 'Retry the work order from Blocked Work, or ask the department advisor what to change.' : 'Nothing further to do.',
      wait: exec === 'failed' ? 'The approved action stays undone.' : 'No consequence; this decision is closed.',
      evidence: html`<details class="source"><summary>${icon('chevronRight')}Exact action and evidence</summary><p>${idChip(d.id)}</p>${json({ action: d.proposed_action, evidence: d.evidence })}</details>`,
      expires: null, record: d.case_id ? `/work/${d.case_id}` : `/decisions#${d.id}`,
      actions: exec === 'failed' ? html`<div class="ctr-actions"><a class="btn btn-primary" href="/attention?tab=blocked-work${d.work_order_id ? `&sel=${d.work_order_id}` : ''}">Go to Blocked Work</a></div>` : '',
    };
  }).sort(byPriority);
}

// ---------------------------------------------------------------- rendering

const advisor = (dept: string) => `/departments/${dept}?tab=advisor`;

function surface(it: Item): Raw {
  const roleLink = it.role && ROLES.some((r) => r.id === it.role) ? html`<a href="/agents/${it.role}" data-inspect class="ctr-agent">${avatar(it.role, 22)}${roleTitle(it.role)}</a>` : html`<span class="dim">${it.role ?? 'No agent assigned'}</span>`;
  const sec = (h: string, b: unknown) => html`<section class="ctr-sec"><h3>${h}</h3>${b}</section>`;
  return html`<article class="ctr-surface" aria-labelledby="ctr-title"><header class="ctr-surface-head"><h2 id="ctr-title">${it.title}</h2>${it.status}</header>
    <p class="ctr-owner">${deptDot(it.dept)}<a href="/departments/${it.dept}">${deptName(it.dept)}</a> · ${roleLink}</p>
    ${it.lifecycle ?? ''}
    ${sec('What happened or is proposed', it.happened)}${sec('Why it matters', html`<p>${it.matters}</p>`)}
    <div class="ctr-consequences"><section class="ctr-sec"><h3>If you act</h3><p>${it.act}</p></section><section class="ctr-sec"><h3>If you wait</h3><p>${it.wait}</p></section></div>
    ${sec('Evidence and expiry', html`${it.expires ? html`<p class="ctr-expiry">${icon('clock')}Expires ${time(it.expires)} <span class="dim">(${sydney(it.expires)} Sydney)</span></p>` : ''}${it.evidence}`)}
    ${it.actions ? sec('Actions', it.actions) : ''}
    <footer class="ctr-links"><a href="${it.record}" data-inspect>${icon('work')}Open the record</a><a href="${advisor(it.dept)}">${icon('chat')}Ask the ${deptName(it.dept)} advisor</a></footer></article>`;
}

const EMPTY: Record<string, [string, string]> = {
  approvals: ['Nothing is waiting for your approval.', 'When an agent needs a yes (a merge, a spend change, a legal confirmation), it appears here with the exact action and evidence.'],
  'blocked-work': ['No work is blocked or failed.', 'Blocked work orders and tasks that failed after retries in the last 7 days appear here.'],
  incidents: ['No open incidents.', 'Reliability checks run every 5 minutes. Closed incidents stay in Incident history.'],
  decisions: ['No decision has been made yet.', 'Approved, rejected and expired decisions appear here with their execution outcome.'],
};

export async function attentionPage(sql: Sql, s: Session, q: Q = {}): Promise<PageOut> {
  const tab = ATTENTION_TABS.some(([id]) => id === q.tab) ? q.tab! : 'approvals';
  // Tab badges come from the same loaders as the queues, so a badge never disagrees with its queue.
  const [ap, bl, inc, de] = await Promise.all([approvalItems(sql, s), blockedItems(sql, s), incidentItems(sql), decisionItems(sql)]);
  const all: Record<string, Item[]> = { approvals: ap, 'blocked-work': bl, incidents: inc, decisions: de };
  const items = all[tab]!;
  const sel = items.find((i) => i.id === q.sel) ?? items[0];
  const head = tabs('/attention', tab, ATTENTION_TABS.map(([id, l]) => [id, l, id === 'decisions' ? undefined : all[id]!.length] as [string, string, number?]), 'Needs your attention views');
  const needing = ap.length + bl.length + inc.length;
  const subtitle = needing ? `${plural(needing, 'item')} ${needing === 1 ? 'needs' : 'need'} you: ${ap.length} to approve, ${bl.length} blocked, ${plural(inc.length, 'incident')}.` : 'Nothing needs you right now.';
  const queue = items.length ? html`<ol class="ctr-queue" aria-label="${ATTENTION_TABS.find(([id]) => id === tab)![1]} queue, highest priority first" data-ctr-queue>${items.map((it, n) => html`<li><a class="ctr-q-item${it.id === sel?.id ? ' is-selected' : ''}" href="/attention?tab=${tab}&amp;sel=${encodeURIComponent(it.id)}" ${it.id === sel?.id ? raw('aria-current="true"') : ''}>
      <span class="ctr-rank" aria-hidden="true">${n + 1}</span><span class="ctr-q-main"><span class="ctr-q-title">${it.title}</span><span class="ctr-q-meta">${deptDot(it.dept)}${deptName(it.dept)} · ${it.meta}</span><span class="ctr-q-why">${n === 0 ? html`<strong>First because:</strong> ` : ''}${it.why}</span></span>${it.status}</a></li>`)}</ol>` : emptyState(...EMPTY[tab]!);
  const body = html`<link rel="stylesheet" href="/assets/centre.css"><script src="/assets/centre.js" defer></script>${head}
    <div class="ctr-split" data-region="attention"><div class="ctr-left">${section(tab === 'decisions' ? 'Recent decisions' : 'Queue', queue, tab === 'decisions' ? 'Failed execution first' : 'Business impact and urgency', { id: 'ctr-queue' })}</div>
    <div class="ctr-right">${sel ? surface(sel) : html`<section class="panel">${emptyState('Nothing selected.', 'Pick an item from the queue to see what happened, why it matters and what each choice leads to.')}</section>`}</div></div>`;
  return { subtitle, body };
}
