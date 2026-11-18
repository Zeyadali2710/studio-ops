/**
 * AI Workforce (Command Centre): Organisation, Employees, Live Activity, Capacity, Models & Permissions.
 * Reads live state (roles, work_orders, runs, workers, provider_health, budgets, policies, settings) through floor() in office.ts.
 * Founder-only page (ACCESS in src/auth.ts). The only writes reachable from here are existing founder routes through form():
 * POST /roles/:id/pause|resume. Model routing and role tools have no write route today; that is shown as a labelled gap.
 */
import type { Sql } from '../db.ts';
import type { Session } from '../auth.ts';
import type { PageOut } from '../dashboard.ts';
import { getSetting } from '../db.ts';
import { html, raw, section, kpi, stats, badge, time, humanize, plural, icon, avatar, statePill, deptName, deptDot, roleTitle, emptyState, callout, form, meter, money, tabs, idChip, table, STATE_LABEL, DEPT_HUE, type Raw, type AgentState } from '../ui.ts';
import { ROLES, DEPARTMENTS } from '../org.ts';
import { floor, type Floor, type Agent } from '../office.ts';
import { DEFAULT_ROUTING, TIER_ESTIMATE_CENTS, type Candidate } from '../agents.ts';
import { CODING_KINDS } from '../queue.ts';
import { budgetStatus } from '../policy.ts';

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
  return html`<div class="ctr-orgwrap">
    <p class="dim ctr-caption">Lines show department membership. Studio Ops records no finer reporting tree, so none is drawn. Select a person to open their record.${f.stale ? ' State is last known: the supervisor has not reported in the last 2 minutes.' : ''}</p>
    <p class="ctr-legend" aria-label="Agents by state">${STATES.filter((k) => counts[k]).map((k) => html`${statePill(k, f.stale, true)} <span class="n">${counts[k]}</span> `)}</p>
    <div class="ctr-org" data-ctr-org role="tree" aria-label="Organisation: founder, executive advisor, department leads and workers">
      <p class="ctr-org-top"><span class="ctr-node ctr-founder" tabindex="0" role="treeitem">${avatar('founder:' + s.userId, 30)}<span class="ctr-node-text"><span class="ctr-node-name">Founder</span><span class="dim">Decides and approves</span></span></span></p>
      <div class="ctr-org-exec" role="group">${deptBlock(exec)}</div>
      <ul class="ctr-org-depts" role="group">${DEPARTMENTS.filter((d) => d.id !== 'executive').map(deptBlock)}</ul></div></div>`;
}

// ---------------------------------------------------------------- Employees

export async function employees(sql: Sql, f: Floor, q: Q): Promise<Raw> {
  const routing = await routingOf(sql);
  const state = STATES.includes(q.state as AgentState) ? q.state as AgentState : '';
  const counts = Object.fromEntries(STATES.map((k) => [k, f.agents.filter((a) => a.state === k).length])) as Record<AgentState, number>;
  const shown = f.agents.filter((a) => (!state || a.state === state) && (!q.department || a.dept === q.department));
  const order = ['blocked', 'unavailable', 'waiting', 'working', 'queued', 'paused', 'idle'];
  shown.sort((a, b) => order.indexOf(a.state) - order.indexOf(b.state));
  const href = (st: string) => `/workforce?tab=employees${st ? `&state=${st}` : ''}${q.department ? `&department=${encodeURIComponent(q.department)}` : ''}`;
  const route = (tier: string) => tier === 'rules' ? 'No model: rules only' : (routing[tier] ?? [])[0] ? `${routing[tier]![0]!.provider}/${routing[tier]![0]!.model} first` : 'No route configured';
  const card = (a: Agent) => {
    const r = ROLES.find((x) => x.id === a.id);
    const w = f.workersLive[a.workerKind]?.live ?? 0;
    return html`<li><a href="${link(a.id)}" data-inspect class="ctr-card s-${a.state}" data-state="${a.state}">
      <span class="ctr-card-head">${avatar(a.id, 40)}<span class="ctr-card-title"><strong>${a.title}</strong><span class="dim">${deptDot(a.dept)}${deptName(a.dept)}</span></span>${statePill(a.state, f.stale)}</span>
      <dl class="ctr-card-facts"><div><dt>Configured role</dt><dd>${humanize(a.tier)} tier · ${route(a.tier)} · ${plural(r?.tools.length ?? 0, 'tool')}</dd></div>
        <div><dt>Active process</dt><dd>${a.task ? html`Running on ${a.task.worker ?? 'a worker'} for ${ticking(a.task.since)}` : w ? html`${plural(w, `${a.workerKind} worker`)} running; nothing leased to this role` : html`<span class="ctr-none">No ${a.workerKind} worker process is running</span>`}</dd></div></dl>
      <span class="ctr-card-reason">${a.reason}</span></a></li>`;
  };
  return html`<div class="toolbar"><div class="seg" role="group" aria-label="Filter by state"><a class="seg-btn" href="${href('')}" ${state === '' ? raw('aria-current="true"') : ''}>All <span class="n">${f.agents.length}</span></a>${STATES.map((k) => html`<a class="seg-btn" href="${href(k)}" ${state === k ? raw('aria-current="true"') : ''}>${STATE_LABEL[k]} <span class="n">${counts[k]}</span></a>`)}</div>
    <form method="get" data-autosubmit class="toolbar-form"><input type="hidden" name="tab" value="employees">${state ? html`<input type="hidden" name="state" value="${state}">` : ''}<label class="field field-inline"><span>Department</span><select name="department"><option value="">All</option>${DEPARTMENTS.map((d) => html`<option value="${d.id}" ${q.department === d.id ? raw('selected') : ''}>${d.name}</option>`)}</select></label><button class="btn btn-sm" data-autosubmit-hide>Apply</button></form></div>
    <p class="dim ctr-caption">A configured role is a job description (tier, model route, tools). It does not mean anything is running: the active process line shows whether a worker is actually serving it.</p>
    ${shown.length ? html`<ul class="ctr-cards" role="list" data-region="employees">${shown.map(card)}</ul>` : emptyState('No employee matches this filter.', 'Clear the state or department filter to see everyone.')}`;
}

// ---------------------------------------------------------------- Live Activity

export async function liveActivity(sql: Sql, f: Floor): Promise<Raw> {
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

export async function modelsAndPermissions(sql: Sql, s: Session, f: Floor): Promise<Raw> {
  const routing = await routingOf(sql);
  const health = new Map((await sql<{ provider: string; status: string }[]>`SELECT provider, status FROM provider_health`).map((h) => [h.provider, h.status]));
  const policies = await sql<{ name: string; version: number; autonomy: string; departments: string[]; tools: string[]; environments: string[] }[]>`SELECT name, version, autonomy, departments, tools, environments FROM policies WHERE status = 'active' ORDER BY name`;
  const paused = new Map((await sql<{ id: string; paused: boolean }[]>`SELECT id, paused FROM roles`).map((r) => [r.id, r.paused]));
  const tiers = ['rules', 'local', 'fast', 'strong', 'critical'];
  const cover = (dept: string, tool: string) => policies.find((p) => (p.departments.includes('*') || p.departments.includes(dept)) && p.tools.some((x) => matches(x, tool)));
  const tierRows = html`<div class="tablewrap"><table><thead><tr><th scope="col">Tier</th><th scope="col">Models, tried in order</th><th scope="col">Roles</th><th scope="col">Reserved per call</th></tr></thead><tbody>${tiers.map((t) => html`<tr><td data-label="Tier"><span class="strong">${humanize(t)}</span></td>
    <td data-label="Models">${t === 'rules' ? html`<span class="dim">No model: deterministic rules only</span>` : (routing[t] ?? []).length ? html`<ol class="ctr-route">${routing[t]!.map((c) => html`<li><code class="tag">${c.provider}/${c.model}</code> ${health.has(c.provider) ? badge(health.get(c.provider)!) : html`<span class="pill t-muted">Health unknown</span>`}</li>`)}</ol>` : html`<span class="pill t-warn">No route configured</span>`}</td>
    <td data-label="Roles">${ROLES.filter((r) => r.tier === t).length}</td><td data-label="Reserved per call">${money(TIER_ESTIMATE_CENTS[t] ?? 0)}</td></tr>`)}</tbody></table></div>`;
  const perm = DEPARTMENTS.map((d) => html`<details class="ctr-perm" ${d.id === 'executive' ? raw('open') : ''}><summary>${icon('chevronRight')}${deptDot(d.id)}${deptName(d.id)} <span class="dim">${plural(ROLES.filter((r) => r.dept === d.id).length, 'role')}</span></summary>
    <div class="tablewrap"><table><thead><tr><th scope="col">Role</th><th scope="col">Tier</th><th scope="col">Tools: scope and effect</th><th scope="col">Role control</th></tr></thead><tbody>${ROLES.filter((r) => r.dept === d.id).map((r) => html`<tr><td data-label="Role"><a href="${link(r.id)}" data-inspect>${r.title}</a>${f.agents.find((a) => a.id === r.id) ? html` ${statePill(f.agents.find((a) => a.id === r.id)!.state, f.stale, true)}` : ''}</td><td data-label="Tier">${humanize(r.tier)}</td>
      <td data-label="Tools"><ul class="ctr-tools">${r.tools.map((t) => { const i = toolInfo(t); const p = cover(r.dept, t); return html`<li><code class="tag">${t}</code> <span>${i.scope}: ${i.effect}.</span> ${t.startsWith('read.') ? html`<span class="pill t-muted">Read only</span>` : p ? html`<span class="pill t-good" title="Active policy ${p.name} v${p.version}, ${p.autonomy}">Policy: ${humanize(p.name.replace(/-/g, ' '))}</span>` : html`<span class="pill t-warn">Needs your decision each time</span>`}${i.external ? html` <span class="pill t-bad">External effect</span>` : ''}</li>`; })}</ul></td>
      <td data-label="Role control">${paused.get(r.id) ? form(s, `/roles/${r.id}/resume`, '', 'Resume', 'btn-sm', { confirm: `Resume ${r.title}?` }) : form(s, `/roles/${r.id}/pause`, '', 'Pause', 'btn-sm', { danger: true, confirm: `Pause ${r.title}? Its queued work is kept but nothing new starts.` })}</td></tr>`)}</tbody></table></div></details>`);
  return html`${callout(html`<p><strong>Read-only for routing and tools.</strong> Gap: no founder route changes tier routing or a role's tools, so edits cannot be made here yet. Pause and resume per role use the existing audited route; budgets and concurrency are edited in <a href="/settings?tab=controls">Settings: Controls and budgets</a>, and standing policies in <a href="/attention?tab=approvals">Approvals</a>.</p>`, 'info', 'info')}
    ${section('Model tier routing', tierRows, html`Order is risk first, then availability, then cost`, { id: 'routing' })}
    ${section('Active standing policies', policies.length ? table(policies, [['Policy', (p) => html`<span class="strong">${humanize(p.name.replace(/-/g, ' '))}</span> <span class="dim">v${p.version}</span>`], ['Autonomy', (p) => humanize(p.autonomy)], ['Applies to', (p) => p.departments.map((d) => d === '*' ? 'every department' : deptName(d)).join(', ')], ['Environments', (p) => p.environments.join(', ')], ['Tools', (p) => plural(p.tools.length, 'tool')]]) : emptyState('No standing policy is active.', 'Without one, every non-read tool needs your decision each time.'), '', { id: 'policies' })}
    ${section('Tool permissions by role', html`<p class="dim ctr-caption">Each tool is checked on every call. A tool without a covering active policy raises a decision for you instead of running.</p>${perm}`, 'Scope and effect per tool', { id: 'permissions' })}`;
}

// ---------------------------------------------------------------- page

export async function workforcePage(sql: Sql, s: Session, q: Q = {}): Promise<PageOut> {
  const tab = WORKFORCE_TABS.some(([id]) => id === q.tab) ? q.tab! : 'organisation';
  const f = await floor(sql, s);
  const c = (k: AgentState) => f.agents.filter((a) => a.state === k).length;
  const subtitle = `${c('working')} working · ${c('blocked')} blocked · ${c('waiting')} waiting · ${c('unavailable')} unavailable of ${f.agents.length} employees.`;
  const head = tabs('/workforce', tab, WORKFORCE_TABS.map(([id, l]) => [id, l] as [string, string]), 'AI workforce views');
  const content = tab === 'employees' ? await employees(sql, f, q) : tab === 'live-activity' ? await liveActivity(sql, f) : tab === 'capacity' ? await capacity(sql, f)
    : tab === 'models-and-permissions' ? await modelsAndPermissions(sql, s, f) : section('Organisation', organisation(f, s), 'Roles are configured; state comes from work orders and workers', { id: 'org' });
  return { subtitle, body: html`<link rel="stylesheet" href="/assets/centre.css"><script src="/assets/centre.js" defer></script>${head}${content}` };
}
