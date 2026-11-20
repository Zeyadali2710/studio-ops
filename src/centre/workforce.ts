/**
 * AI Workforce (Command Centre): Organisation, Employees, Live Activity, Capacity, Models & Permissions.
 * Reads live state (roles, work_orders, runs, workers, provider_health, budgets, policies, settings) through floor() in office.ts.
 * Founder-only page (ACCESS in src/auth.ts). Writes go through form() to founder routes: POST /roles/:id/pause|resume (server.ts) and
 * POST /workforce/routing|tools|reassign|revert (workforce-routes.ts: preview, confirm, audit, idempotency key, revert).
 */
import { randomUUID } from 'node:crypto';
import type { Sql } from '../db.ts';
import type { Session } from '../auth.ts';
import type { PageOut } from '../dashboard.ts';
import { getSetting } from '../db.ts';
import { html, raw, section, kpi, stats, badge, time, humanize, plural, icon, avatar, statePill, deptName, deptDot, roleTitle, emptyState, callout, form, meter, money, tabs, idChip, table, STATE_LABEL, DEPT_HUE, type Raw, type AgentState } from '../ui.ts';
import { ROLES, DEPARTMENTS, KNOWN_TOOLS, isReadOnlyTool } from '../org.ts';
import { reportingTree } from './org-tree.ts';
import { floor, type Floor, type Agent } from '../office.ts';
import { DEFAULT_ROUTING, TIER_ESTIMATE_CENTS, type Candidate } from '../agents.ts';
import { CODING_KINDS } from '../queue.ts';
import { budgetStatus } from '../policy.ts';
import { roleControls, toolCoverage, additions, parseAdditions, additionsDigest, type RoleControl, type Coverage } from './workforce-controls.ts';
import { KNOWN_PROVIDERS, EDITABLE_TIERS, parseRouting, parseTools, routingDigest, toolsDigest, currentRouting, restrictions, routingImpact, toolsImpact, recentChanges, reassignTargets, type ChangeRow } from './workforce-routes.ts';

type Q = Record<string, string | undefined>;

export const WORKFORCE_TABS: [string, string][] = [['organisation', 'Organisation'], ['employees', 'Employees'], ['live-activity', 'Live Activity'], ['capacity', 'Capacity'], ['models-and-permissions', 'Models & Permissions']];
export const STATES: AgentState[] = ['working', 'queued', 'waiting', 'blocked', 'paused', 'unavailable', 'idle'];
const link = (id: string) => `/agents/${id}`;

/** "5m 12s" style elapsed time. Exported for tests. */
export function elapsed(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
}
const ticking = (since: Date | string) => html`<span class="ctr-elapsed" data-since="${new Date(since).toISOString()}">${elapsed(Date.now() - new Date(since).getTime())}</span>`;

/**
 * Spare capacity is workers that can start something now, not idle agents. Exported for tests.
 * `idleWorkers` can only start work that is eligible and ready, so spare = min(idle workers, eligible ready work).
 */
export function spare(idleWorkers: number, eligibleReady: number): { startNow: number; idleNoWork: number; workWaiting: number } {
  const startNow = Math.min(idleWorkers, eligibleReady);
  return { startNow, idleNoWork: idleWorkers - startNow, workWaiting: eligibleReady - startNow };
}

async function routingOf(sql: Sql) { return getSetting<Record<string, Candidate[]>>(sql, 'routing', DEFAULT_ROUTING); }

const OUTCOME: Record<string, [string, 'good' | 'info' | 'warn' | 'bad']> = {
  done: ['Change applied and recorded in the audit log. It can be reverted under Recent changes.', 'good'],
  unchanged: ['Nothing changed: this request was already applied.', 'info'],
  stale: ['Not applied: the value changed after you opened the preview, so it would have overwritten newer work. Review it again.', 'warn'],
  invalid: ['Not applied: the request was not valid for this role, tier or item.', 'bad'],
  notfound: ['Not applied: that role, case or work order no longer exists.', 'bad'],
};
export const outcome = (q: Q) => OUTCOME[q.wf ?? ''] ? callout(OUTCOME[q.wf!]![0], OUTCOME[q.wf!]![1], OUTCOME[q.wf!]![1] === 'good' ? 'check' : 'info') : '';
const esc = (v: unknown) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const hidden = (o: Record<string, string>) => raw(Object.entries(o).map(([k, v]) => `<input type="hidden" name="${esc(k)}" value="${esc(v)}">`).join(''));
const cands = (c: { provider: string; model: string }[]) => c.length ? c.map((x) => `${x.provider}/${x.model}`).join(', then ') : 'no model';
const removedText = (r: string[]) => r.length ? `without ${r.join(', ')}` : 'every tool the role is given';

function fmtChange(c: ChangeRow, v: any): string {
  const kind = c.kind === 'revert' ? c.target.split(':')[0] : c.kind;
  if (kind === 'schedule') return `${v.paused ? 'paused' : 'running'}, ${v.enabled ? 'enabled' : 'disabled'}, ${v.cadence}`;
  if (kind === 'restricted') return v.restricted ? 'restricted (read-only)' : 'normal tools';
  if (kind === 'cap') return v.cap == null ? 'no daily cap' : `daily cap ${money(v.cap)}`;
  if (kind === 'tools_add') return v.length ? `added: ${v.join(', ')}` : 'no added tools';
  if (kind === 'stop') return v.stopped ? `stopped ${plural(v.stopped.length, 'work order')}` : `${plural(v.open.length, 'work order')} open`;
  return kind === 'routing' ? cands(v) : kind === 'tools' ? removedText(v) : kind === 'reassign_case' ? `owner ${roleTitle(v.owner)}` : `role ${roleTitle(v.role)}`;
}
/** Recent changes with a revert form on the ones still revertible. */
export function changesTable(s: Session, rows: ChangeRow[], tab: string): Raw {
  return table(rows, [
    ['When', (c) => time(c.at)], ['Change', (c) => html`${humanize(c.kind)} <code>${c.target.length > 24 ? c.target.slice(0, 8) : c.target}</code>`],
    ['Before', (c) => fmtChange(c, c.before)], ['After', (c) => fmtChange(c, c.after)], ['By', (c) => c.actor],
    ['Revert', (c) => c.kind === 'revert' ? html`<span class="dim">Revert</span>` : c.kind === 'stop' ? html`<span class="dim">Not revertible</span>` : c.reverted_by ? html`<span class="dim">Reverted</span>` : form(s, '/workforce/revert', hidden({ id: c.id, tab }), 'Revert', 'btn-sm', { confirm: `Revert this ${humanize(c.kind)} change on ${c.target.length > 24 ? 'one item' : c.target}? It goes back to: ${fmtChange(c, c.before)}. This is refused if the value has changed again since.` })],
  ], 'No workforce change has been made yet.');
}

/** Over-cap and restricted-mode pills (word and icon, never colour alone). */
const controlPills = (c: RoleControl | undefined): Raw | '' => !c || (!c.over && !c.restricted) ? '' : html`<span class="ctr-card-flags">${c.over ? html`<span class="pill t-bad">${icon('alert')}Over daily cap: ${money(c.spentCents)} of ${money(c.capCents ?? 0)}, new work is parked</span>` : ''}${c.restricted ? html`<span class="pill t-warn">${icon('ban')}Restricted: read-only</span>` : ''}</span>`;

// ---------------------------------------------------------------- Organisation

function node(a: Agent | undefined, id: string, stale: boolean): Raw {
  const st: AgentState = a?.state ?? 'idle';
  const name = `${roleTitle(id)}: ${STATE_LABEL[st]}${stale ? ' (last known)' : ''}${a ? `. ${a.reason}` : ''}`;
  return html`<a href="${link(id)}" data-inspect class="ctr-node s-${st}" data-agent="${id}" aria-label="${name}" title="${name}">${avatar(id, 30)}<span class="ctr-node-text"><span class="ctr-node-name">${roleTitle(id)}</span>${statePill(st, stale, true)}</span></a>`;
}

export function organisation(f: Floor, s: Session): Raw {
  const by = new Map(f.agents.map((a) => [a.id, a]));
  const counts = Object.fromEntries(STATES.map((k) => [k, f.agents.filter((a) => a.state === k).length])) as Record<AgentState, number>;
  const team = (dept: string) => ROLES.filter((r) => r.dept === dept && r.id !== DEPARTMENTS.find((d) => d.id === dept)!.lead);
  const deptBlock = (d: typeof DEPARTMENTS[number]) => html`<li class="ctr-org-dept" role="treeitem" aria-expanded="true" data-dept="${d.id}" style="--hue:${DEPT_HUE[d.id] ?? '#667085'}">
    <div class="ctr-org-dept-head">${deptDot(d.id)}<h3><a href="/departments/${d.id}">${deptName(d.id)}</a></h3><button type="button" class="icon-btn" data-ctr-toggle aria-expanded="true" aria-label="Collapse ${deptName(d.id)} team">${icon('chevronDown')}</button></div>
    ${node(by.get(d.lead), d.lead, f.stale)}
    <ul class="ctr-org-team" role="group" aria-label="${deptName(d.id)} team">${team(d.id).map((r) => html`<li role="treeitem">${node(by.get(r.id), r.id, f.stale)}</li>`)}</ul></li>`;
  const exec = DEPARTMENTS.find((d) => d.id === 'executive')!;
  // Plain list of the same people: the accessible alternative to pan and zoom (toggled by centre.js; hidden until then).
  const listRow = (id: string) => { const a = by.get(id); const st: AgentState = a?.state ?? 'idle'; return html`<li><a href="${link(id)}" data-inspect>${roleTitle(id)}</a> <span class="dim">${STATE_LABEL[st]}${f.stale ? ' (last known)' : ''}${a ? `. ${a.reason}` : ''}</span></li>`; };
  const list = html`<div class="ctr-orglist" data-ctr-list hidden><h3>Founder</h3><p class="dim">Decides and approves.</p>${DEPARTMENTS.map((d) => html`<h3>${deptName(d.id)}</h3><ul>${[d.lead, ...team(d.id).map((r) => r.id)].map(listRow)}</ul>`)}</div>`;
  return html`<div class="ctr-orgwrap">
    <p class="dim ctr-caption">Lines here show department membership; recorded reporting lines are listed under Reporting lines below. Select a person to open their record.${f.stale ? ' State is last known: the supervisor has not reported in the last 2 minutes.' : ''}</p>
    <p class="ctr-legend" aria-label="Agents by state">${STATES.filter((k) => counts[k]).map((k) => html`${statePill(k, f.stale, true)} <span class="n">${counts[k]}</span> `)}</p>
    <div class="ctr-orgtools" data-ctr-tools role="toolbar" aria-label="Chart view" hidden>
      <button type="button" class="btn btn-sm" data-ctr-act="out" aria-label="Zoom out">Zoom out</button><button type="button" class="btn btn-sm" data-ctr-act="in" aria-label="Zoom in">Zoom in</button><button type="button" class="btn btn-sm" data-ctr-act="reset">Reset view</button><button type="button" class="btn btn-sm" data-ctr-act="list" aria-pressed="false">List view</button>
      <span class="dim" data-ctr-zoomlabel role="status" aria-live="polite">Zoom 100%</span></div>
    <p class="dim ctr-caption" id="ctr-orghint" data-ctr-hint hidden>Zoom with the buttons, plus and minus keys, Ctrl and scroll, or a pinch. Drag the background to pan, or hold Shift and use the arrow keys. Press 0 to reset. List view shows the same people as text.</p>
    <div class="ctr-viewport" data-ctr-viewport><div class="ctr-stage" data-ctr-stage>
    <div class="ctr-org" data-ctr-org role="tree" aria-label="Organisation: founder, executive advisor, department leads and workers">
      <p class="ctr-org-top"><span class="ctr-node ctr-founder" tabindex="0" role="treeitem">${avatar('founder:' + s.userId, 30)}<span class="ctr-node-text"><span class="ctr-node-name">Founder</span><span class="dim">Decides and approves</span></span></span></p>
      <div class="ctr-org-exec" role="group">${deptBlock(exec)}</div>
      <ul class="ctr-org-depts" role="group">${DEPARTMENTS.filter((d) => d.id !== 'executive').map(deptBlock)}</ul></div></div></div>${list}</div>`;
}

// ---------------------------------------------------------------- Employees

/** Reassign queued work and open cases within a department. One item per form; before and after are in the confirmation text. */
export async function reassignSection(sql: Sql, s: Session): Promise<Raw> {
  const wos = await sql<{ id: string; role: string; kind: string; status: string; mission: string }[]>`SELECT w.id, w.role, w.kind, w.status, w.mission FROM work_orders w WHERE w.status IN ('queued','waiting') ORDER BY w.priority, w.created_at LIMIT 20`;
  const cases = await sql<{ id: string; owner: string; title: string; severity: string; sensitivity: string }[]>`SELECT id, owner, title, severity, sensitivity FROM cases WHERE status NOT IN ('closed','resolved','done','rejected') AND NOT demo ORDER BY updated_at DESC LIMIT 20`;
  const paused = new Map((await sql<{ id: string; paused: boolean }[]>`SELECT id, paused FROM roles`).map((r) => [r.id, r.paused]));
  const changes = await recentChanges(sql, ['reassign_case', 'reassign_wo']);
  const row = (kind: 'case' | 'work_order', id: string, from: string, what: string) => {
    const t = reassignTargets(from);
    if (s.role !== 'founder') return html`<span class="dim">Founder only</span>`;
    if (!t.length) return html`<span class="dim">No other role in this department can take it</span>`;
    const sid = `to-${id}`;
    return form(s, '/workforce/reassign', html`${hidden({ kind, id, base: from, idem: randomUUID(), tab: 'employees' })}<label class="sr-only" for="${sid}">New owner for ${what}</label><select id="${sid}" name="to">${t.map((x) => html`<option value="${x.id}">${x.title}${paused.get(x.id) ? ' (paused)' : ''}</option>`)}</select>`, 'Reassign', 'btn-sm',
      { confirm: `Reassign "${what}" from ${roleTitle(from)} to the role you selected? Scope: this one ${kind === 'case' ? 'case' : 'queued work order'}, same department only. Effect: ${kind === 'case' ? 'the new owner is accountable and the audit log records it' : 'the new role claims it next, on its own model tier; running work is not touched'}. You can revert it under Recent changes.` });
  };
  return html`${section('Reassign work', html`<p class="dim ctr-caption">Move one item to another role in the same department. Queued and waiting work only: work already running finishes with its current owner. Each change is audited and can be reverted below.</p>
    ${table(wos, [['Queued work', (w) => html`${humanize(w.kind)}<div class="dim">${w.mission.split(String.fromCharCode(10))[0]!.slice(0, 80)}</div>`], ['State', (w) => badge(w.status)], ['Owner', (w) => roleTitle(w.role)], ['Move to', (w) => row('work_order', w.id, w.role, humanize(w.kind))]], 'No queued or waiting work to move.')}
    ${table(cases, [['Open case', (c) => html`<a href="/work/${c.id}" data-inspect>${c.sensitivity === 'restricted' ? 'Restricted case' : c.title.slice(0, 80)}</a>`], ['Severity', (c) => c.severity], ['Owner', (c) => roleTitle(c.owner)], ['Move to', (c) => row('case', c.id, c.owner, c.sensitivity === 'restricted' ? 'restricted case' : c.title.slice(0, 60))]], 'No open case.')}`, 'Same department only', { id: 'reassign' })}
    ${section('Recent changes', changesTable(s, changes, 'employees'), 'Newest first', { id: 'reassign-changes' })}`;
}

export async function employees(sql: Sql, f: Floor, q: Q, s: Session): Promise<Raw> {
  const routing = await routingOf(sql);
  const state = STATES.includes(q.state as AgentState) ? q.state as AgentState : '';
  const counts = Object.fromEntries(STATES.map((k) => [k, f.agents.filter((a) => a.state === k).length])) as Record<AgentState, number>;
  const shown = f.agents.filter((a) => (!state || a.state === state) && (!q.department || a.dept === q.department));
  const order = ['blocked', 'unavailable', 'waiting', 'working', 'queued', 'paused', 'idle'];
  shown.sort((a, b) => order.indexOf(a.state) - order.indexOf(b.state));
  const href = (st: string) => `/workforce?tab=employees${st ? `&state=${st}` : ''}${q.department ? `&department=${encodeURIComponent(q.department)}` : ''}`;
  const route = (tier: string) => tier === 'rules' ? 'No model: rules only' : (routing[tier] ?? [])[0] ? `${routing[tier]![0]!.provider}/${routing[tier]![0]!.model} first` : 'No route configured';
  const reassign = await reassignSection(sql, s);
  const rc = await roleControls(sql);
  const card = (a: Agent) => {
    const r = ROLES.find((x) => x.id === a.id);
    const w = f.workersLive[a.workerKind]?.live ?? 0;
    return html`<li><a href="${link(a.id)}" data-inspect class="ctr-card s-${a.state}" data-state="${a.state}">
      <span class="ctr-card-head">${avatar(a.id, 40)}<span class="ctr-card-title"><strong>${a.title}</strong><span class="dim">${deptDot(a.dept)}${deptName(a.dept)}</span></span>${statePill(a.state, f.stale)}</span>
      ${controlPills(rc.get(a.id))}
      <dl class="ctr-card-facts"><div><dt>Configured role</dt><dd>${humanize(a.tier)} tier · ${route(a.tier)} · ${plural(r?.tools.length ?? 0, 'tool')}</dd></div>
        <div><dt>Active process</dt><dd>${a.task ? html`Running on ${a.task.worker ?? 'a worker'} for ${ticking(a.task.since)}` : w ? html`${plural(w, `${a.workerKind} worker`)} running; nothing leased to this role` : html`<span class="ctr-none">No ${a.workerKind} worker process is running</span>`}</dd></div></dl>
      <span class="ctr-card-reason">${a.reason}</span></a></li>`;
  };
  return html`<div class="toolbar"><div class="seg" role="group" aria-label="Filter by state"><a class="seg-btn" href="${href('')}" ${state === '' ? raw('aria-current="true"') : ''}>All <span class="n">${f.agents.length}</span></a>${STATES.map((k) => html`<a class="seg-btn" href="${href(k)}" ${state === k ? raw('aria-current="true"') : ''}>${STATE_LABEL[k]} <span class="n">${counts[k]}</span></a>`)}</div>
    <form method="get" data-autosubmit class="toolbar-form"><input type="hidden" name="tab" value="employees">${state ? html`<input type="hidden" name="state" value="${state}">` : ''}<label class="field field-inline"><span>Department</span><select name="department"><option value="">All</option>${DEPARTMENTS.map((d) => html`<option value="${d.id}" ${q.department === d.id ? raw('selected') : ''}>${d.name}</option>`)}</select></label><button class="btn btn-sm" data-autosubmit-hide>Apply</button></form></div>
    ${outcome(q)}
    <p class="dim ctr-caption">A configured role is a job description (tier, model route, tools). It does not mean anything is running: the active process line shows whether a worker is actually serving it. Model routing and tools are edited in <a href="/workforce?tab=models-and-permissions">Models &amp; Permissions</a>.</p>
    ${shown.length ? html`<ul class="ctr-cards" role="list" data-region="employees">${shown.map(card)}</ul>` : emptyState('No employee matches this filter.', 'Clear the state or department filter to see everyone.')}
    ${reassign}`;
}

// ---------------------------------------------------------------- Live Activity

export async function liveActivity(sql: Sql, f: Floor, s: Session): Promise<Raw> {
  const leased = await sql<{ id: string; kind: string; role: string; department: string; lease_owner: string | null; lease_expires_at: Date | null; updated_at: Date; cancel_requested: boolean; case_id: string | null; mission: string; provider: string | null; model: string | null; run_started: Date | null; attempt: number | null; hb: Date | null }[]>`
    SELECT w.id, w.kind, w.role, w.department, w.lease_owner, w.lease_expires_at, w.updated_at, w.cancel_requested, w.case_id, w.mission, r.provider, r.model, r.started_at run_started, r.attempt, k.last_heartbeat hb
      FROM work_orders w LEFT JOIN LATERAL (SELECT provider, model, started_at, attempt FROM runs WHERE work_order_id = w.id AND ended_at IS NULL ORDER BY started_at DESC LIMIT 1) r ON true
      LEFT JOIN workers k ON k.id = w.lease_owner WHERE w.status = 'leased' ORDER BY w.updated_at`;
  const recent = await sql<{ id: string; work_order_id: string; role: string; kind: string; outcome: string | null; started_at: Date; ended_at: Date | null; provider: string | null; model: string | null; cost_cents: number }[]>`
    SELECT r.id, r.work_order_id, w.role, w.kind, r.outcome, r.started_at, r.ended_at, r.provider, r.model, r.cost_cents FROM runs r JOIN work_orders w ON w.id = r.work_order_id WHERE r.ended_at IS NOT NULL ORDER BY r.ended_at DESC LIMIT 10`;
  const live = Object.values(f.workersLive).reduce((n, w) => n + w.live, 0);
  const now = Date.now();
  const head = leased.length ? html`<p class="ctr-summary"><strong>${plural(leased.length, 'work order')}</strong> leased to workers right now. Elapsed time counts from the run start.</p>`
    : html`${callout(live ? html`<p>Nothing is leased. ${plural(live, 'worker')} ${live === 1 ? 'is' : 'are'} running and waiting for eligible work.</p>` : html`<p>Nothing is running and no worker process has reported in the last 2 minutes${f.supervisorAt ? '' : ' (the supervisor has never reported)'}. Queued work will wait until a worker starts.</p>`, live ? 'info' : 'warn', live ? 'info' : 'alert')}`;
  const rows = leased.length ? table(leased, [
    ['Employee', (w) => html`<a href="${link(w.role)}" data-inspect>${avatar(w.role, 22)} ${roleTitle(w.role)}</a><div class="dim">${deptName(w.department)}</div>`],
    ['Work', (w) => html`${w.case_id ? html`<a href="/work/${w.case_id}" data-inspect>${humanize(w.kind)}</a>` : humanize(w.kind)}<div class="dim">${w.mission.split('\n')[0]!.slice(0, 90)}</div>`],
    ['Elapsed', (w) => ticking(w.run_started ?? w.updated_at)],
    ['Model', (w) => w.provider ? `${w.provider}/${w.model ?? '?'}${w.attempt && w.attempt > 1 ? ` · attempt ${w.attempt}` : ''}` : html`<span class="dim">No active run recorded</span>`],
    ['Worker', (w) => html`<code>${w.lease_owner ?? '—'}</code><div class="dim">${w.hb ? (now - new Date(w.hb).getTime() > 120_000 ? html`<span class="pill t-warn">Silent</span> ` : '') : ''}heartbeat ${time(w.hb)}</div>`],
    ['Stop', (w) => w.cancel_requested ? html`<span class="dim">Stopping</span>` : form(s, '/workforce/stop', hidden({ id: w.id, idem: randomUUID(), tab: 'live-activity' }), 'Stop', 'btn-sm', { danger: true, confirm: `Stop this ${humanize(w.kind)} task for ${roleTitle(w.role)}? The worker cancels it at its next check, releases the lease and marks it cancelled. The role is not paused and its other queued work is kept.` })],
    ['Lease', (w) => w.cancel_requested ? badge('cancelled') : w.lease_expires_at && new Date(w.lease_expires_at).getTime() < now ? html`<span class="pill t-bad">Expired</span> <span class="dim">awaiting recovery</span>` : html`Until ${time(w.lease_expires_at)}`],
  ]) : '';
  return html`${section('Leased work', html`${head}${rows}`, 'Working only while a work order is leased', { id: 'leased' })}
    ${section('Recently finished runs', table(recent, [['Employee', (r) => html`<a href="${link(r.role)}" data-inspect>${roleTitle(r.role)}</a>`], ['Work', (r) => humanize(r.kind)], ['Outcome', (r) => badge(r.outcome === 'succeeded' ? 'succeeded' : r.outcome === 'cancelled' ? 'cancelled' : 'failed')], ['Took', (r) => elapsed(new Date(r.ended_at!).getTime() - new Date(r.started_at).getTime())], ['Model', (r) => r.provider ? `${r.provider}/${r.model ?? '?'}` : '—'], ['Cost', (r) => money(r.cost_cents)], ['Ended', (r) => time(r.ended_at)]], 'No run has finished yet.'), 'Last 10', { id: 'recent-runs' })}`;
}

// ---------------------------------------------------------------- Capacity

export async function capacity(sql: Sql, f: Floor): Promise<Raw> {
  const workers = await sql<{ id: string; kind: string; status: string; current_work_order: string | null; last_heartbeat: Date }[]>`SELECT id, kind, status, current_work_order, last_heartbeat FROM workers WHERE last_heartbeat > now() - interval '1 hour' ORDER BY kind, id`;
  const health = await sql<{ provider: string; status: string; until: Date | null; last_error: string | null; last_ok_at: Date | null }[]>`SELECT provider, status, until, last_error, last_ok_at FROM provider_health ORDER BY provider`;
  const ready = await sql<{ coding: number; dept: number; later: number; held: number }[]>`
    SELECT count(*) FILTER (WHERE w.status = 'queued' AND w.not_before <= now() AND NOT d.paused AND NOT r.paused AND w.kind = ANY(${CODING_KINDS}))::int coding,
           count(*) FILTER (WHERE w.status = 'queued' AND w.not_before <= now() AND NOT d.paused AND NOT r.paused AND NOT (w.kind = ANY(${CODING_KINDS})))::int dept,
           count(*) FILTER (WHERE w.status = 'queued' AND w.not_before > now())::int later,
           count(*) FILTER (WHERE w.status = 'queued' AND w.not_before <= now() AND (d.paused OR r.paused))::int held
      FROM work_orders w JOIN departments d ON d.id = w.department JOIN roles r ON r.id = w.role`;
  const limit = await getSetting<number>(sql, 'coding_concurrency', 1);
  const total = await getSetting<number>(sql, 'budget.monthly_total_cents', 30000);
  const budgets = await Promise.all(DEPARTMENTS.map((d) => budgetStatus(sql, d.id)));
  const leasedCoding = await sql<{ n: number }[]>`SELECT count(*)::int n FROM work_orders WHERE status = 'leased' AND kind = ANY(${CODING_KINDS})`;
  const isLive = (w: typeof workers[number]) => Date.now() - new Date(w.last_heartbeat).getTime() <= 120_000 && w.status !== 'gone';
  const kinds: ('coding' | 'department')[] = ['coding', 'department'];
  const r = ready[0]!;
  const eligible = { coding: r.coding, department: r.dept };
  const rows = kinds.map((k) => {
    const mine = workers.filter((w) => w.kind === k && isLive(w));
    const busy = mine.filter((w) => w.current_work_order).length;
    const idle = mine.length - busy;
    // A coding worker can only start work while the concurrency limit has room.
    const room = k === 'coding' ? Math.max(0, limit - leasedCoding[0]!.n) : idle;
    const sp = spare(Math.min(idle, room), eligible[k]);
    const idleAgents = f.agents.filter((a) => a.workerKind === k && a.state === 'idle').length;
    return { k, live: mine.length, busy, idle, sp, idleAgents, slots: k === 'coding' ? `${limit} at once (setting)` : `${mine.length} (one work order per worker)` };
  });
  const startable = rows.reduce((n, x) => n + x.sp.startNow, 0);
  const anyLive = rows.some((x) => x.live > 0);
  return html`${stats(
    kpi('Worker processes', rows.reduce((n, x) => n + x.live, 0), anyLive ? 'Heartbeat in the last 2 minutes' : 'None running: nothing can be picked up', anyLive ? '' : 'bad'),
    kpi('Eligible work, ready now', eligible.coding + eligible.department, `${r.later} deferred · ${r.held} held by a paused department or role`),
    kpi('Can start right now', startable, 'Idle workers matched to eligible work'),
    kpi('Monthly AI budget', money(total), 'Set in Settings: Controls and budgets'))}
    ${section('Workers and execution slots', html`<div class="tablewrap"><table><thead><tr><th scope="col">Pool</th><th scope="col">Live workers</th><th scope="col">Execution slots</th><th scope="col">Busy</th><th scope="col">Eligible ready work</th><th scope="col">Spare capacity</th></tr></thead><tbody>${rows.map((x) => html`<tr><td data-label="Pool">${humanize(x.k)}</td><td data-label="Live workers">${x.live}</td><td data-label="Execution slots">${x.slots}</td><td data-label="Busy">${x.busy}</td><td data-label="Eligible ready work">${eligible[x.k]}</td>
      <td data-label="Spare capacity">${x.sp.startNow ? html`<strong>${plural(x.sp.startNow, 'worker')}</strong> can start now` : x.live === 0 ? html`<span class="dim">No worker running</span>` : x.sp.idleNoWork ? html`<span class="dim">None. ${plural(x.idle, 'idle worker')} and no eligible work, so idle is not spare capacity.</span>` : html`<span class="dim">None. All slots are busy.</span>`}${x.sp.workWaiting ? html` <span class="pill t-warn">${plural(x.sp.workWaiting, 'task')} waiting for a slot</span>` : ''}</td></tr>`)}</tbody></table></div>
      <p class="dim ctr-caption">${rows.map((x) => `${plural(x.idleAgents, `idle ${x.k} agent`)}`).join(' · ')}. An idle agent is a configured role without a task. It adds capacity only when a worker is running and eligible work exists.</p>`, 'Idle workers only count when eligible work exists', { id: 'slots' })}
    ${section('Worker processes', table(workers, [['Worker', (w) => html`<code>${w.id}</code>`], ['Pool', (w) => humanize(w.kind)], ['State', (w) => badge(isLive(w) ? w.status : 'unavailable')], ['Task', (w) => w.current_work_order ? idChip(w.current_work_order) : '—'], ['Heartbeat', (w) => time(w.last_heartbeat)]], 'No worker has started yet. Agents stay unavailable until one does.'), 'Seen in the last hour', { id: 'workers' })}
    <div class="cols">${section('Model provider health', table(health, [['Provider', (h) => h.provider], ['Status', (h) => badge(h.status)], ['Until', (h) => time(h.until)], ['Last ok', (h) => time(h.last_ok_at)], ['Last error', (h) => h.last_error?.slice(0, 120) ?? '']], 'No provider has been called yet, so health is unknown.'), '', { id: 'providers' })}
      ${section('Department budgets', table(budgets, [['Department', (b) => html`${deptDot(b.department)}${deptName(b.department)}`], ['Used', (b) => html`${meter(b.capCents ? (b.actualCents + b.reservedCents) / b.capCents : 0, `${deptName(b.department)} budget used`)} ${b.capCents ? `${Math.round((b.actualCents + b.reservedCents) / b.capCents * 100)}%` : '—'}`], ['Spent', (b) => money(b.actualCents)], ['Reserved', (b) => money(b.reservedCents)], ['Cap', (b) => b.capCents ? money(b.capCents) : html`<span class="dim">Reserve pool</span>`], ['Level', (b) => b.level === 'ok' ? badge('ok') : badge(b.level)]]), 'Month to date', { id: 'budgets' })}</div>`;
}

// ---------------------------------------------------------------- Models & Permissions

/** scope and effect per tool; `external` marks tools that act outside Studio Ops or change production. */
const TOOLS: Record<string, { scope: string; effect: string; external?: boolean }> = {
  'case.create': { scope: 'Studio Ops cases', effect: 'Opens a case record' }, 'case.update': { scope: 'Studio Ops cases', effect: 'Edits a case it owns' },
  'handoff.create': { scope: 'Other departments', effect: 'Hands a case to another department' }, 'report.write': { scope: 'Studio Ops reports', effect: 'Writes a report artifact' },
  'draft.write': { scope: 'Drafts', effect: 'Writes a draft; nothing is sent' }, 'reply.draft': { scope: 'Customer replies', effect: 'Drafts a reply; nothing is sent' },
  'reply.send': { scope: 'Customers', effect: 'Sends a reply to a customer', external: true }, 'outreach.send': { scope: 'Prospects', effect: 'Sends outreach to a salon', external: true },
  'post.publish': { scope: 'Public channels', effect: 'Publishes content', external: true }, 'refund.apply': { scope: 'Customer payments', effect: 'Refunds money', external: true },
  'repo.write.owned': { scope: 'Owned files on ops/ branches', effect: 'Changes code in an isolated workspace' }, 'pr.open': { scope: 'GitHub', effect: 'Opens a pull request', external: true },
  'merge.request': { scope: 'GitHub', effect: 'Asks for a merge; a human or policy decides' }, 'merge.execute': { scope: 'GitHub', effect: 'Merges a pull request', external: true },
  'review.write': { scope: 'Pull requests', effect: 'Writes review findings' }, 'checks.run': { scope: 'Isolated workspace', effect: 'Runs tests and checks' },
  'deploy.staging': { scope: 'Staging', effect: 'Deploys to staging', external: true }, 'deploy.production': { scope: 'Production', effect: 'Deploys to production', external: true },
  'decision.request': { scope: 'You', effect: 'Asks for your approval' }, 'incident.create': { scope: 'Incidents', effect: 'Opens an incident' }, 'emergency.notify': { scope: 'Founder emergency channel', effect: 'Sends an urgent alert', external: true },
  'crm.update': { scope: 'Salon CRM', effect: 'Edits CRM records' }, 'obligation.update': { scope: 'Obligations register', effect: 'Updates an obligation' }, 'objective.propose': { scope: 'Objectives', effect: 'Proposes an objective' },
  'knowledge.draft': { scope: 'Knowledge', effect: 'Drafts an entry' }, 'knowledge.review': { scope: 'Knowledge', effect: 'Reviews an entry' }, 'work.dispatch': { scope: 'Work queue', effect: 'Queues work orders' },
  'fetch.allowlisted': { scope: 'Allowlisted web sources', effect: 'Reads public pages' }, 'backup.verify': { scope: 'Backups', effect: 'Checks a restore' }, 'campaign.schedule': { scope: 'Campaigns', effect: 'Schedules an approved campaign' },
};
const toolInfo = (t: string) => TOOLS[t] ?? (t.startsWith('read.') ? { scope: `${humanize(t.slice(5).replace(/_/g, ' '))} data`, effect: 'Read only' } : { scope: 'Not described', effect: 'No description recorded' });
const matches = (pattern: string, tool: string) => pattern === tool || (pattern.endsWith('.*') && tool.startsWith(pattern.slice(0, -1)));

const HEALTH_OK = new Set(['ok', 'healthy', 'up']);

/** Routing editor and, once submitted (preview=1), the before -> after preview with provider health, reach, and the confirm form. */
async function routingEditor(sql: Sql, s: Session, q: Q, tier: string, health: Map<string, string>): Promise<Raw> {
  const cur = await currentRouting(sql, tier);
  const base = routingDigest(cur);
  const val = (k: string, fallback: string) => q.preview === '1' ? (q[k] ?? '') : fallback;
  const healthLine = html`<p class="dim ctr-caption">Provider health first: ${KNOWN_PROVIDERS.map((p) => html`<code class="tag">${p}</code> ${health.has(p) ? badge(health.get(p)!) : html`<span class="pill t-muted">Health unknown</span>`} `)}</p>`;
  const rows = [1, 2, 3, 4].map((i) => html`<div class="toolbar-form"><label class="field field-inline"><span>Choice ${i}</span><select name="p${i}"><option value="">${i === 1 ? 'Choose a provider' : 'None'}</option>${KNOWN_PROVIDERS.map((p) => html`<option value="${p}" ${val(`p${i}`, cur[i - 1]?.provider ?? '') === p ? raw('selected') : ''}>${p}</option>`)}</select></label>
    <label class="field field-inline"><span>Model</span><input name="m${i}" value="${val(`m${i}`, cur[i - 1]?.model ?? '')}" maxlength="64" autocomplete="off"></label></div>`);
  const editor = html`<form method="get" action="/workforce">${hidden({ tab: 'models-and-permissions', edit: `tier:${tier}`, preview: '1' })}${rows}<p><button class="btn btn-primary">Preview change</button> <a class="btn" href="/workforce?tab=models-and-permissions#routing">Cancel</a></p></form>`;
  let preview: Raw | string = '';
  if (q.preview === '1') {
    const p = parseRouting(tier, q);
    if (!p.ok) preview = callout(p.error, 'bad', 'info');
    else if (routingDigest(p.value) === base) preview = callout('This is the current routing. Nothing would change.', 'info');
    else {
      const imp = await routingImpact(sql, tier);
      const first = p.value[0]!; const st = health.get(first.provider);
      const warn = st && !HEALTH_OK.has(st) ? callout(html`<p>The first choice, ${first.provider}, is reporting <strong>${humanize(st)}</strong>. Calls would skip to the next choice until it recovers.</p>`, 'warn', 'info') : !st ? callout(html`<p>${first.provider} has no recorded calls yet, so its health is unknown.</p>`, 'warn', 'info') : '';
      preview = html`<div class="callout t-info"><div><p><strong>Preview</strong>: ${humanize(tier)} tier routing.</p>
        <p>Before: ${cands(cur)}.</p><p>After: ${cands(p.value)}.</p>
        <p>Reaches ${plural(imp.roles, 'role')} on this tier and ${plural(imp.open, 'unfinished work order')}. Calls already running finish on the old order; every new call follows the new one.</p></div></div>${warn}
        ${form(s, '/workforce/routing', hidden({ tier, base, idem: randomUUID(), ...Object.fromEntries(p.value.flatMap((c, n) => [[`p${n + 1}`, c.provider], [`m${n + 1}`, c.model]])) }), 'Apply routing change', 'primary', { confirm: `Change ${humanize(tier)} tier routing from ${cands(cur)} to ${cands(p.value)}? Scope: ${plural(imp.roles, 'role')} and ${plural(imp.open, 'unfinished work order')}. New model calls follow the new order straight away. Audited; revert is under Recent changes.` })}`;
    }
  }
  return section(`Change ${humanize(tier)} routing`, html`${healthLine}${preview}${editor}`, 'Models are tried in order, first choice first', { id: 'editor' });
}

async function toolsEditor(sql: Sql, s: Session, q: Q, roleId: string): Promise<Raw> {
  const role = ROLES.find((r) => r.id === roleId)!;
  const removedNow = [...((await restrictions(sql))[roleId] ?? [])].sort();
  const allowed = (t: string) => q.preview === '1' ? q[`tool:${t}`] === '1' : !removedNow.includes(t);
  const boxes = html`<ul class="ctr-tools">${role.tools.map((t) => { const i = toolInfo(t); return html`<li><label><input type="checkbox" name="tool:${t}" value="1" ${allowed(t) ? raw('checked') : ''}> <code class="tag">${t}</code> ${i.scope}: ${i.effect}.${i.external ? html` <span class="pill t-bad">External effect</span>` : ''}</label></li>`; })}</ul>`;
  const editor = html`<form method="get" action="/workforce">${hidden({ tab: 'models-and-permissions', edit: `role:${roleId}`, preview: '1' })}<fieldset><legend>Tools ${role.title} may use</legend>${boxes}</fieldset><p><button class="btn btn-primary">Preview change</button> <a class="btn" href="/workforce?tab=models-and-permissions#permissions">Cancel</a></p></form>`;
  let preview: Raw | string = '';
  if (q.preview === '1') {
    const p = parseTools(roleId, q);
    if (!p.ok) preview = callout(p.error, 'bad', 'info');
    else if (toolsDigest(p.value) === toolsDigest(removedNow)) preview = callout('This matches the current permissions. Nothing would change.', 'info');
    else {
      const taken = p.value.filter((t) => !removedNow.includes(t)); const given = removedNow.filter((t) => !p.value.includes(t));
      const imp = await toolsImpact(sql, roleId, taken);
      const usedText = Object.entries(imp.used).map(([t, n]) => `${t} ${n} times`).join(', ');
      preview = html`<div class="callout t-info"><div><p><strong>Preview</strong>: ${role.title}.</p>
        <p>Before: ${removedText(removedNow)}.</p><p>After: ${removedText(p.value)}.</p>
        ${taken.length ? html`<p>Removed now: ${taken.join(', ')}.${usedText ? ` Used in the last 30 days: ${usedText}.` : ' Not used in the last 30 days.'}</p>` : ''}${given.length ? html`<p>Restored: ${given.join(', ')} (only tools Studio Ops already gives this role).</p>` : ''}
        <p>Reaches ${plural(imp.open, 'unfinished work order')} for this role. A removed tool is refused at the tool gateway on the next call, so work that needs it will fail or wait for you. This can only remove tools; it never adds any.</p></div></div>
        ${form(s, '/workforce/tools', hidden({ role: roleId, base: toolsDigest(removedNow), idem: randomUUID(), ...Object.fromEntries(role.tools.filter((t) => !p.value.includes(t)).map((t) => [`tool:${t}`, '1'])) }), 'Apply tool change', 'primary', { confirm: `Change ${role.title} tools from ${removedText(removedNow)} to ${removedText(p.value)}? Scope: this role only, ${plural(imp.open, 'unfinished work order')} may be affected. Takes effect on the next tool call. Audited; revert is under Recent changes.` })}`;
    }
  }
  return section(`Change tools: ${role.title}`, html`${preview}${editor}`, 'Only removes tools; never adds', { id: 'editor' });
}

const COVER_TEXT: Record<Coverage, [string, string]> = { covered: ['t-good', 'Covered by an active policy'], decision: ['t-warn', 'Policy needs your decision each time'], none: ['t-bad', 'No active policy covers this'] };
/** Add tools to a role: only tools org.ts defines; each shows whether a standing policy would let it run, and a preview warns when none does. */
async function addToolsEditor(sql: Sql, s: Session, q: Q, roleId: string): Promise<Raw> {
  const role = ROLES.find((r) => r.id === roleId)!;
  const now = [...((await additions(sql))[roleId] ?? [])].sort();
  const candidates = KNOWN_TOOLS.filter((t) => !role.tools.includes(t));
  const cov = await toolCoverage(sql, role.dept, candidates);
  const on = (t: string) => q.preview === '1' ? q[`add:${t}`] === '1' : now.includes(t);
  const boxes = html`<ul class="ctr-tools">${candidates.map((t) => { const i = toolInfo(t); return html`<li><label><input type="checkbox" name="add:${t}" value="1" ${on(t) ? raw('checked') : ''}> <code class="tag">${t}</code> ${i.scope}: ${i.effect}.${i.external ? html` <span class="pill t-bad">External effect</span>` : ''}</label> <span class="pill ${COVER_TEXT[cov[t]!]![0]}">${COVER_TEXT[cov[t]!]![1]}</span></li>`; })}</ul>`;
  const editor = html`<form method="get" action="/workforce">${hidden({ tab: 'models-and-permissions', edit: `add:${roleId}`, preview: '1' })}<fieldset><legend>Tools to add to ${role.title}</legend>${boxes}</fieldset><p><button class="btn btn-primary">Preview change</button> <a class="btn" href="/workforce?tab=models-and-permissions#permissions">Cancel</a></p></form>`;
  let preview: Raw | string = '';
  if (q.preview === '1') {
    const p = parseAdditions(roleId, q);
    if (!p.ok) preview = callout(p.error, 'bad', 'info');
    else if (additionsDigest(p.value) === additionsDigest(now)) preview = callout('This matches the current additions. Nothing would change.', 'info');
    else {
      const gained = p.value.filter((t) => !now.includes(t)); const lost = now.filter((t) => !p.value.includes(t));
      const open = (await sql<{ n: number }[]>`SELECT count(*)::int n FROM work_orders WHERE role = ${roleId} AND status IN ('queued','waiting','leased')`)[0]!.n;
      const uncovered = gained.filter((t) => cov[t] !== 'covered');
      preview = html`<div class="callout t-info"><div><p><strong>Preview</strong>: ${role.title}.</p><p>Before: ${now.length ? `added ${now.join(', ')}` : 'no added tools'}.</p><p>After: ${p.value.length ? `added ${p.value.join(', ')}` : 'no added tools'}.</p>
        <p>Reaches ${plural(open, 'unfinished work order')} for this role. An added tool still goes through the tool gateway on every call: a covering standing policy, or a decision from you, is still required.</p>${lost.length ? html`<p>Taken back: ${lost.join(', ')}.</p>` : ''}</div></div>
        ${uncovered.length ? callout(html`<p><strong>Policy coverage warning.</strong> ${uncovered.map((t) => `${t} (${COVER_TEXT[cov[t]!]![1].toLowerCase()})`).join(', ')}. Until a standing policy covers it, every use raises a decision for you or is denied.</p>`, 'warn', 'alert') : ''}
        ${form(s, '/workforce/tools/add', hidden({ role: roleId, base: additionsDigest(now), idem: randomUUID(), ...Object.fromEntries(p.value.map((t) => [`add:${t}`, '1'])) }), 'Apply tool change', 'primary', { confirm: `Change the tools added to ${role.title} from ${now.join(', ') || 'none'} to ${p.value.join(', ') || 'none'}? ${uncovered.length ? `No standing policy fully covers ${uncovered.join(', ')}, so each use will ask for your decision. ` : ''}Scope: this role only. Takes effect on the next tool call. Audited; revert is under Recent changes.` })}`;
    }
  }
  return section(`Add tools: ${role.title}`, html`${preview}${editor}`, 'Only tools defined in org.ts; a policy must still cover them', { id: 'editor' });
}

/** Per-role controls: today's spend against the daily cap, restricted mode, stop work. */
function controlsTable(s: Session, rc: Map<string, RoleControl>, f: Floor): Raw {
  const T = 'models-and-permissions';
  const row = (r: (typeof ROLES)[number]) => {
    const c = rc.get(r.id) ?? { restricted: false, capCents: null, spentCents: 0, over: false, leased: 0 };
    const state = f.agents.find((a) => a.id === r.id)?.state;
    return html`<tr><td data-label="Role"><a href="${link(r.id)}" data-inspect>${r.title}</a>${state ? html` ${statePill(state, f.stale, true)}` : ''}</td>
      <td data-label="Spent today">${money(c.spentCents)}${c.capCents != null ? html` of ${money(c.capCents)}` : html` <span class="dim">no cap</span>`} ${c.over ? html`<span class="pill t-bad">${icon('alert')}Over cap</span>` : ''}</td>
      <td data-label="Daily cap">${form(s, '/workforce/cap', html`${hidden({ role: r.id, base: String(c.capCents ?? 'none'), idem: randomUUID(), tab: T })}<label class="field field-inline"><input name="dollars" aria-label="Daily cost cap in dollars for ${r.title}" inputmode="decimal" size="6" maxlength="7" placeholder="No cap" value="${c.capCents != null ? (c.capCents / 100).toFixed(2) : ''}"></label>`, 'Set cap', 'btn-sm', { confirm: `Set the daily cost cap for ${r.title}? Once today's spend (Sydney day) reaches the cap, new work for this role is refused and parked as blocked until you retry it. Blank removes the cap. Audited and revertible.` })}</td>
      <td data-label="Restricted mode">${c.restricted ? html`<span class="pill t-warn">${icon('ban')}Restricted: read-only</span> ` : ''}${form(s, '/workforce/restricted', hidden({ role: r.id, restricted: c.restricted ? '0' : '1', base: String(c.restricted), idem: randomUUID(), tab: T }), c.restricted ? 'Turn off' : 'Turn on', 'btn-sm', { confirm: c.restricted ? `Turn restricted mode off for ${r.title}? It gets its normal tools back on the next call.` : `Turn restricted mode on for ${r.title}? From the next tool call it keeps read tools only; every write, send or deploy tool is refused, whatever the policy says. Running work that needs one will fail. Audited and revertible.` })}</td>
      <td data-label="Stop work">${c.leased ? form(s, '/workforce/stop', hidden({ role: r.id, idem: randomUUID(), tab: T }), `Stop work (${c.leased})`, 'btn-sm', { danger: true, confirm: `Stop ${r.title}'s running work? ${plural(c.leased, 'leased work order')} get cancellation: the worker releases the lease and marks each cancelled. The role is not paused and queued work is kept. This cannot be reverted; requeue the work if needed.` }) : html`<span class="dim">Nothing running</span>`}</td></tr>`;
  };
  return html`<p class="dim ctr-caption">The cap counts model cost recorded today plus unsettled reservations. Over-cap work is refused where it reserves budget and parked as blocked (Needs Your Attention, Blocked Work). Restricted mode keeps read tools only and cannot be overridden by a policy or approval. Stopping cancels in-flight work without pausing the role.</p>
    ${DEPARTMENTS.map((d) => html`<details class="ctr-perm" ${ROLES.some((r) => r.dept === d.id && (rc.get(r.id)?.over || rc.get(r.id)?.restricted || rc.get(r.id)?.capCents != null)) ? raw('open') : ''}><summary>${icon('chevronRight')}${deptDot(d.id)}${deptName(d.id)}</summary>
      <div class="tablewrap"><table><thead><tr><th scope="col">Role</th><th scope="col">Spent today</th><th scope="col">Daily cap</th><th scope="col">Restricted mode</th><th scope="col">Stop work</th></tr></thead><tbody>${ROLES.filter((r) => r.dept === d.id).map(row)}</tbody></table></div></details>`)}`;
}

export async function modelsAndPermissions(sql: Sql, s: Session, f: Floor, q: Q = {}): Promise<Raw> {
  const routing = await routingOf(sql);
  const health = new Map((await sql<{ provider: string; status: string }[]>`SELECT provider, status FROM provider_health`).map((h) => [h.provider, h.status]));
  const policies = await sql<{ name: string; version: number; autonomy: string; departments: string[]; tools: string[]; environments: string[] }[]>`SELECT name, version, autonomy, departments, tools, environments FROM policies WHERE status = 'active' ORDER BY name`;
  const paused = new Map((await sql<{ id: string; paused: boolean }[]>`SELECT id, paused FROM roles`).map((r) => [r.id, r.paused]));
  const restricted = await restrictions(sql);
  const changes = await recentChanges(sql, ['routing', 'tools', 'tools_add', 'restricted', 'cap', 'stop']);
  const rc = await roleControls(sql);
  const addedMap = await additions(sql);
  const founder = s.role === 'founder';
  const tiers = ['rules', 'local', 'fast', 'strong', 'critical'];
  const cover = (dept: string, tool: string) => policies.find((p) => (p.departments.includes('*') || p.departments.includes(dept)) && p.tools.some((x) => matches(x, tool)));
  const editTier = q.edit?.startsWith('tier:') && EDITABLE_TIERS.includes(q.edit.slice(5)) ? q.edit.slice(5) : '';
  const editRole = q.edit?.startsWith('role:') && ROLES.some((r) => r.id === q.edit!.slice(5)) ? q.edit.slice(5) : '';
  const editAdd = q.edit?.startsWith('add:') && ROLES.some((r) => r.id === q.edit!.slice(4)) ? q.edit.slice(4) : '';
  const editor = !founder ? '' : editAdd ? await addToolsEditor(sql, s, q, editAdd) : editTier ? await routingEditor(sql, s, q, editTier, health) : editRole ? await toolsEditor(sql, s, q, editRole) : '';
  const tierRows = html`<div class="tablewrap"><table><thead><tr><th scope="col">Tier</th><th scope="col">Models, tried in order</th><th scope="col">Roles</th><th scope="col">Reserved per call</th><th scope="col">Change</th></tr></thead><tbody>${tiers.map((t) => html`<tr><td data-label="Tier"><span class="strong">${humanize(t)}</span></td>
    <td data-label="Models">${t === 'rules' ? html`<span class="dim">No model: deterministic rules only</span>` : (routing[t] ?? []).length ? html`<ol class="ctr-route">${routing[t]!.map((c) => html`<li><code class="tag">${c.provider}/${c.model}</code> ${health.has(c.provider) ? badge(health.get(c.provider)!) : html`<span class="pill t-muted">Health unknown</span>`}</li>`)}</ol>` : html`<span class="pill t-warn">No route configured</span>`}</td>
    <td data-label="Roles">${ROLES.filter((r) => r.tier === t).length}</td><td data-label="Reserved per call">${money(TIER_ESTIMATE_CENTS[t] ?? 0)}</td>
    <td data-label="Change">${!EDITABLE_TIERS.includes(t) ? html`<span class="dim">Fixed</span>` : founder ? html`<a class="btn btn-sm" href="/workforce?tab=models-and-permissions&amp;edit=tier:${t}#editor">Change routing</a>` : html`<span class="dim">Founder only</span>`}</td></tr>`)}</tbody></table></div>`;
  const perm = DEPARTMENTS.map((d) => html`<details class="ctr-perm" ${d.id === 'executive' || ROLES.some((r) => r.dept === d.id && (r.id === editRole || restricted[r.id]?.length)) ? raw('open') : ''}><summary>${icon('chevronRight')}${deptDot(d.id)}${deptName(d.id)} <span class="dim">${plural(ROLES.filter((r) => r.dept === d.id).length, 'role')}</span></summary>
    <div class="tablewrap"><table><thead><tr><th scope="col">Role</th><th scope="col">Tier</th><th scope="col">Tools: scope and effect</th><th scope="col">Role control</th></tr></thead><tbody>${ROLES.filter((r) => r.dept === d.id).map((r) => html`<tr><td data-label="Role"><a href="${link(r.id)}" data-inspect>${r.title}</a>${f.agents.find((a) => a.id === r.id) ? html` ${statePill(f.agents.find((a) => a.id === r.id)!.state, f.stale, true)}` : ''}</td><td data-label="Tier">${humanize(r.tier)}</td>
      <td data-label="Tools"><ul class="ctr-tools">${[...r.tools, ...(addedMap[r.id] ?? [])].map((t) => { const i = toolInfo(t); const p = cover(r.dept, t); const gate = rc.get(r.id)?.restricted && !isReadOnlyTool(t); const off = restricted[r.id]?.includes(t) || gate; const extra = (addedMap[r.id] ?? []).includes(t); return html`<li class="${off ? 'ctr-tool-off' : ''}"><code class="tag">${t}</code> <span>${i.scope}: ${i.effect}.</span> ${extra ? html`<span class="pill t-info">Added by founder</span> ` : ''}${gate ? html`<span class="pill t-warn">Blocked: restricted mode</span>` : off ? html`<span class="pill t-bad">Removed by founder</span>` : t.startsWith('read.') ? html`<span class="pill t-muted">Read only</span>` : p ? html`<span class="pill t-good" title="Active policy ${p.name} v${p.version}, ${p.autonomy}">Policy: ${humanize(p.name.replace(/-/g, ' '))}</span>` : html`<span class="pill t-warn">Needs your decision each time</span>`}${i.external ? html` <span class="pill t-bad">External effect</span>` : ''}</li>`; })}</ul></td>
      <td data-label="Role control">${paused.get(r.id) ? form(s, `/roles/${r.id}/resume`, '', 'Resume', 'btn-sm', { confirm: `Resume ${r.title}?` }) : form(s, `/roles/${r.id}/pause`, '', 'Pause', 'btn-sm', { danger: true, confirm: `Pause ${r.title}? Its queued work is kept but nothing new starts.` })}${founder ? html` <a class="btn btn-sm" href="/workforce?tab=models-and-permissions&amp;edit=role:${r.id}#editor">Edit tools</a> <a class="btn btn-sm" href="/workforce?tab=models-and-permissions&amp;edit=add:${r.id}#editor">Add tools</a>` : ''}</td></tr>`)}</tbody></table></div></details>`);
  const intro = founder
    ? callout(html`<p><strong>You can change model routing and remove role tools here.</strong> Each change shows before and after, who it reaches and provider health first, asks for confirmation, is audited with an idempotency key, and can be reverted. Tool edits remove tools Studio Ops gives a role, or add a tool from the set org.ts defines (a policy must still cover it). Under Role controls you can set a daily cost cap, turn on read-only restricted mode, or stop a role's running work without pausing it. Budgets and concurrency are in <a href="/settings?tab=controls">Settings: Controls and budgets</a>, and standing policies in <a href="/attention?tab=approvals">Approvals</a>.</p>`, 'info', 'info')
    : callout(html`<p><strong>Read-only.</strong> Only the founder can change routing or tools.</p>`, 'info', 'info');
  return html`${outcome(q)}${intro}${editor}
    ${section('Model tier routing', tierRows, html`Order is risk first, then availability, then cost`, { id: 'routing' })}
    ${section('Active standing policies', policies.length ? table(policies, [['Policy', (p) => html`<span class="strong">${humanize(p.name.replace(/-/g, ' '))}</span> <span class="dim">v${p.version}</span>`], ['Autonomy', (p) => humanize(p.autonomy)], ['Applies to', (p) => p.departments.map((d) => d === '*' ? 'every department' : deptName(d)).join(', ')], ['Environments', (p) => p.environments.join(', ')], ['Tools', (p) => plural(p.tools.length, 'tool')]]) : emptyState('No standing policy is active.', 'Without one, every non-read tool needs your decision each time.'), '', { id: 'policies' })}
    ${section('Tool permissions by role', html`<p class="dim ctr-caption">Each tool is checked on every call. A tool without a covering active policy raises a decision for you instead of running. A tool removed here is refused for that role regardless of policy.</p>${perm}`, 'Scope and effect per tool', { id: 'permissions' })}
    ${founder ? section('Role controls', controlsTable(s, rc, f), 'Daily cost cap, restricted mode, stop work', { id: 'controls' }) : ''}
    ${section('Recent changes', changesTable(s, changes, 'models-and-permissions'), 'Newest first', { id: 'changes' })}`;
}

// ---------------------------------------------------------------- page

export async function workforcePage(sql: Sql, s: Session, q: Q = {}): Promise<PageOut> {
  const tab = WORKFORCE_TABS.some(([id]) => id === q.tab) ? q.tab! : 'organisation';
  const f = await floor(sql, s);
  const c = (k: AgentState) => f.agents.filter((a) => a.state === k).length;
  const subtitle = `${c('working')} working · ${c('blocked')} blocked · ${c('waiting')} waiting · ${c('unavailable')} unavailable of ${f.agents.length} employees.`;
  const head = tabs('/workforce', tab, WORKFORCE_TABS.map(([id, l]) => [id, l] as [string, string]), 'AI workforce views');
  const content = tab === 'employees' ? await employees(sql, f, q, s) : tab === 'live-activity' ? await liveActivity(sql, f, s) : tab === 'capacity' ? await capacity(sql, f)
    : tab === 'models-and-permissions' ? await modelsAndPermissions(sql, s, f, q) : section('Organisation', html`${organisation(f, s)}${reportingTree(f, s, q)}`, 'Roles are configured; state comes from work orders and workers', { id: 'org' });
  return { subtitle, body: html`<link rel="stylesheet" href="/assets/centre.css"><script src="/assets/centre.js" defer></script>${head}${content}` };
}
