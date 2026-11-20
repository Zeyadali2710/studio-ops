/**
 * Headquarters: company state, the office floor plan, the directory and the
 * agent inspector. Every state shown here is derived from database records
 * (work orders, workers, heartbeats, departments, settings); nothing moves
 * unless a record says so. Workers are bound to a kind (department or coding),
 * not to a role, so an agent is "working" only while a work order with its
 * role is leased, and the desk names the worker process holding the lease.
 */
import type { Sql } from './db.ts';
import { getSetting } from './db.ts';
import type { Session } from './auth.ts';
import { canOpen } from './auth.ts';
import { DEPARTMENTS, ROLES } from './org.ts';
import { budgetStatus, type BudgetStatus } from './policy.ts';
import { launchCard, runwayCard, performanceCard, urgentCard, healthCard, roadmapPanel, deptHealthPanel, outcomesPanel, briefingPanel, spendLink, sydneyIso } from './hq.ts';
import {
  html, raw, icon, avatar, statePill, plural, badge, money, time, ago, sydney, humanize, roleTitle, deptName, section, emptyState, callout, idChip, form, inspectLink, table, stats,
  STATE_LABEL, DEPT_HUE, miniBars, type AgentState, type Raw,
} from './ui.ts';
import { recordPanes, advisorConversation, attentionCounts } from './records.ts';
import type { ReportsTo } from './centre/org-tree.ts';

// ---------------------------------------------------------------- department state

export interface DeptState { state: AgentState; why: string }
export type DeptInfo = DeptState & { counts: { queued: number; leased: number; waiting: number; blocked: number; failed: number }; budget: BudgetStatus; costMonth: number; heartbeat: Date | null };

/** `founder: false` masks text taken from work on restricted cases (missions, wait reasons, errors) for the roles that may not read it. */
export async function departmentStates(sql: Sql, founder = true): Promise<Map<string, DeptInfo>> {
  const counts = await sql<{ department: string; queued: number; leased: number; waiting: number; blocked: number; failed: number }[]>`
    SELECT department, count(*) FILTER (WHERE status='queued' AND not_before <= now())::int queued, count(*) FILTER (WHERE status='leased')::int leased,
           count(*) FILTER (WHERE status='waiting')::int waiting, count(*) FILTER (WHERE status='blocked')::int blocked,
           count(*) FILTER (WHERE status='failed' AND finished_at > now() - interval '7 days')::int failed FROM work_orders GROUP BY department`;
  const masked = (r: { restricted: boolean }) => !founder && r.restricted;
  const current = (await sql<{ department: string; kind: string; mission: string; restricted: boolean }[]>`SELECT DISTINCT ON (w.department) w.department, w.kind, w.mission, COALESCE(c.sensitivity = 'restricted', false) restricted FROM work_orders w LEFT JOIN cases c ON c.id = w.case_id WHERE w.status = 'leased' ORDER BY w.department, w.updated_at DESC`)
    .map((r) => masked(r) ? { ...r, mission: 'a restricted case' } : r);
  const waits = (await sql<{ department: string; wait_reason: string | null; restricted: boolean }[]>`SELECT DISTINCT ON (w.department) w.department, w.wait_reason, COALESCE(c.sensitivity = 'restricted', false) restricted FROM work_orders w LEFT JOIN cases c ON c.id = w.case_id WHERE w.status IN ('waiting','blocked') ORDER BY w.department, w.updated_at DESC`)
    .map((r) => masked(r) ? { ...r, wait_reason: 'work on a restricted case' } : r);
  const deferred = (await sql<{ department: string; not_before: Date; last_error: string | null; restricted: boolean }[]>`SELECT DISTINCT ON (w.department) w.department, w.not_before, w.last_error, COALESCE(c.sensitivity = 'restricted', false) restricted FROM work_orders w LEFT JOIN cases c ON c.id = w.case_id WHERE w.status = 'queued' AND w.not_before > now() ORDER BY w.department, w.not_before`)
    .map((r) => masked(r) ? { ...r, last_error: null } : r);
  const depts = await sql<{ id: string; paused: boolean; pause_reason: string | null }[]>`SELECT id, paused, pause_reason FROM departments`;
  const hbs = await sql<{ department: string; at: Date }[]>`SELECT department, at FROM heartbeats WHERE component LIKE 'dept:%'`;
  const [{ live, last }] = await sql<{ live: number; last: Date | null }[]>`SELECT count(*) FILTER (WHERE last_heartbeat > now() - interval '2 minutes' AND status <> 'gone')::int live, max(last_heartbeat) last FROM workers WHERE kind = 'department'`;
  const globalPause = await getSetting(sql, 'pause.global', false);
  const cost = await sql<{ department: string; c: number }[]>`SELECT w.department, COALESCE(sum(r.cost_cents),0)::int c FROM runs r JOIN work_orders w ON w.id = r.work_order_id WHERE r.started_at > date_trunc('month', now()) GROUP BY 1`;
  // A schedule that has never been planned has no next_run_at; it must not render as 1970.
  const next = await sql<{ department: string; workflow: string; next_run_at: Date }[]>`SELECT DISTINCT ON (department) department, workflow, next_run_at FROM schedules WHERE enabled AND next_run_at IS NOT NULL ORDER BY department, next_run_at`;
  const out = new Map<string, DeptInfo>();
  for (const d of DEPARTMENTS) {
    const c = counts.find((x) => x.department === d.id) ?? { queued: 0, leased: 0, waiting: 0, blocked: 0, failed: 0 };
    const p = depts.find((x) => x.id === d.id) ?? { paused: false, pause_reason: null };
    const budget = await budgetStatus(sql, d.id);
    const n = next.find((x) => x.department === d.id);
    let s: DeptState;
    if (globalPause) s = { state: 'paused', why: 'Global pause is on: no new claims or side effects; monitoring and the emergency channel continue.' };
    else if (p.paused) s = { state: 'paused', why: `Paused by the founder${p.pause_reason ? `: ${p.pause_reason.replace(/^by founder:?\s*/, '')}` : ''}. Queued work is kept.` };
    else if (budget.level === 'paused') s = { state: 'paused', why: `Budget cap reached (${money(budget.reservedCents + budget.actualCents)} of ${money(budget.capCents)}): new model spending is blocked; rules-tier work continues.` };
    else if (c.leased > 0) { const w = current.find((x) => x.department === d.id)!; s = { state: 'working', why: `Working on ${humanize(w.kind)}${w.mission ? `: ${w.mission.split('\n')[0]!.slice(0, 90)}` : ''}` }; }
    else if (live === 0) s = { state: 'unavailable', why: `No live worker process (last worker heartbeat ${last ? `${ago(last)}, ${sydney(last)}` : 'never'}). Queued work (${c.queued}) resumes when the service restarts.` };
    else if (c.queued > 0) s = { state: 'queued', why: `${plural(c.queued, 'item')} ready; a worker will claim them shortly.` };
    else if (c.waiting + c.blocked > 0) s = { state: c.blocked ? 'blocked' : 'waiting', why: `${c.blocked ? 'Blocked' : 'Waiting'}: ${waits.find((x) => x.department === d.id)?.wait_reason ?? 'dependency'}` };
    else if (deferred.find((x) => x.department === d.id)) { const f = deferred.find((x) => x.department === d.id)!; s = { state: 'waiting', why: `Retry scheduled ${sydney(f.not_before)}${f.last_error ? ` after: ${f.last_error.slice(0, 120)}` : ''}` }; }
    else s = { state: 'idle', why: `Idle: queue empty.${n ? ` Next scheduled: ${humanize(n.workflow.split('.').pop())} ${ago(n.next_run_at)} (${sydney(n.next_run_at)}).` : ''}` };
    out.set(d.id, { ...s, counts: c, budget, costMonth: cost.find((x) => x.department === d.id)?.c ?? 0, heartbeat: hbs.find((h) => h.department === d.id)?.at ?? null });
  }
  return out;
}

// ---------------------------------------------------------------- agent state

export interface Agent {
  id: string; title: string; dept: string; tier: string; state: AgentState; reason: string; workerKind: 'coding' | 'department';
  task: { id: string; kind: string; mission: string; caseId: string | null; caseTitle: string | null; worker: string | null; since: Date } | null;
  counts: { queued: number; waiting: number; blocked: number; failed: number };
  lastActive: Date | null; lastRun: { provider: string | null; model: string | null; outcome: string | null; at: Date } | null;
  blockedOrder: { id: string; caseId: string | null } | null;
}
export interface Floor { reportsTo: ReportsTo; agents: Agent[]; depts: Map<string, DeptInfo>; stale: boolean; supervisorAt: Date | null; workersLive: Record<string, { live: number; last: Date | null }> }

const isCodingRole = (tools: string[]) => tools.includes('repo.write.owned') || tools.includes('review.write');

export async function floor(sql: Sql, s?: Session): Promise<Floor> {
  const roles = await sql<{ id: string; department_id: string; title: string; tier: string; tools: string[]; paused: boolean; last_heartbeat: Date | null; reports_to: string | null }[]>`SELECT id, department_id, title, tier, tools, paused, last_heartbeat, reports_to FROM roles ORDER BY department_id, id`;
  const wos = await sql<{ id: string; role: string; status: string; kind: string; mission: string; wait_reason: string | null; last_error: string | null; case_id: string | null; lease_owner: string | null; updated_at: Date; not_before: Date; title: string | null; sensitivity: string | null }[]>`
    SELECT w.id, w.role, w.status, w.kind, w.mission, w.wait_reason, w.last_error, w.case_id, w.lease_owner, w.updated_at, w.not_before, c.title, c.sensitivity
      FROM work_orders w LEFT JOIN cases c ON c.id = w.case_id
     WHERE w.status IN ('leased','queued','waiting','blocked') OR (w.status = 'failed' AND w.finished_at > now() - interval '24 hours'
       AND NOT EXISTS (SELECT 1 FROM work_orders x WHERE x.role = w.role AND x.kind = w.kind AND x.status = 'succeeded' AND x.finished_at > w.finished_at))
     ORDER BY w.updated_at DESC`;
  const workers = await sql<{ kind: string; live: number; last: Date | null }[]>`SELECT kind, count(*) FILTER (WHERE last_heartbeat > now() - interval '2 minutes' AND status <> 'gone')::int live, max(last_heartbeat) last FROM workers GROUP BY kind`;
  const runs = await sql<{ role: string; provider: string | null; model: string | null; outcome: string | null; started_at: Date }[]>`
    SELECT DISTINCT ON (w.role) w.role, r.provider, r.model, r.outcome, r.started_at FROM runs r JOIN work_orders w ON w.id = r.work_order_id ORDER BY w.role, r.started_at DESC`;
  const [sup] = await sql<{ at: Date }[]>`SELECT at FROM heartbeats WHERE component = 'supervisor'`;
  const founder = s?.role === 'founder';
  const depts = await departmentStates(sql, founder);
  const globalPause = await getSetting(sql, 'pause.global', false);
  const live = Object.fromEntries(workers.map((w) => [w.kind, { live: w.live, last: w.last }]));
  const agents: Agent[] = roles.map((r) => {
    const mine = wos.filter((w) => w.role === r.id);
    const kind: 'coding' | 'department' = isCodingRole(r.tools) ? 'coding' : 'department';
    const lw = live[kind] ?? { live: 0, last: null };
    const d = depts.get(r.department_id);
    const lease = mine.find((w) => w.status === 'leased');
    const blocked = mine.find((w) => w.status === 'blocked' || w.status === 'failed');
    const waiting = mine.find((w) => w.status === 'waiting');
    const ready = mine.filter((w) => w.status === 'queued' && new Date(w.not_before) <= new Date());
    const deferred = mine.find((w) => w.status === 'queued' && new Date(w.not_before) > new Date());
    const deptPaused = globalPause || (d?.state === 'paused');
    const run = runs.find((x) => x.role === r.id);
    const lastActive = [r.last_heartbeat, run?.started_at, lease?.updated_at].filter(Boolean).sort((a, b) => +new Date(b!) - +new Date(a!))[0] ?? null;
    const title = (w: typeof mine[number]) => w.title && (founder || w.sensitivity !== 'restricted') ? w.title : null;
    const hide = (w: typeof mine[number] | undefined) => !!w && !founder && w.sensitivity === 'restricted';
    const RESTRICTED = 'Work on a restricted case (details are founder-only).';
    let state: AgentState; let reason: string;
    if (r.paused) { state = 'paused'; reason = 'This role is paused by the founder. Its queued work is kept.'; }
    else if (deptPaused) { state = 'paused'; reason = d!.why; }
    else if (lease) { state = 'working'; reason = hide(lease) ? `${humanize(lease.kind)}: a restricted case` : `${humanize(lease.kind)}${lease.mission ? `: ${lease.mission.split('\n')[0]!.slice(0, 110)}` : ''}`; }
    else if (blocked) { state = 'blocked'; reason = hide(blocked) ? RESTRICTED : (blocked.status === 'failed' ? `Failed after retries: ${blocked.last_error ?? 'no error recorded'}` : blocked.wait_reason ?? blocked.last_error ?? 'Blocked').slice(0, 220); }
    else if (waiting) { state = 'waiting'; reason = hide(waiting) ? RESTRICTED : (waiting.wait_reason ?? 'Waiting on a dependency').slice(0, 220); }
    else if (ready.length && lw.live === 0) { state = 'unavailable'; reason = `${plural(ready.length, 'task')} ready but no ${kind} worker is running (last heartbeat ${lw.last ? ago(lw.last) : 'never'}).`; }
    else if (ready.length) { state = 'queued'; reason = `${plural(ready.length, 'task')} ready; a ${kind} worker will claim them shortly.`; }
    else if (deferred) { state = 'waiting'; reason = `Retry scheduled ${sydney(deferred.not_before)}${deferred.last_error ? ` after: ${deferred.last_error.slice(0, 120)}` : ''}`; }
    else if (lw.live === 0) { state = 'unavailable'; reason = `No ${kind} worker process is running (last heartbeat ${lw.last ? `${ago(lw.last)}, ${sydney(lw.last)}` : 'never'}). Configured, but nobody can pick up work.`; }
    else { state = 'idle'; reason = `Nothing assigned.${lastActive ? ` Last active ${ago(lastActive)}.` : ''}`; }
    return {
      id: r.id, title: r.title, dept: r.department_id, tier: r.tier, state, reason, workerKind: kind,
      task: lease ? { id: lease.id, kind: lease.kind, mission: hide(lease) ? '' : lease.mission, caseId: lease.case_id, caseTitle: title(lease), worker: lease.lease_owner, since: lease.updated_at } : null,
      counts: { queued: ready.length, waiting: mine.filter((w) => w.status === 'waiting').length, blocked: mine.filter((w) => w.status === 'blocked').length, failed: mine.filter((w) => w.status === 'failed').length },
      lastActive, lastRun: run ? { provider: run.provider, model: run.model, outcome: run.outcome, at: run.started_at } : null,
      blockedOrder: blocked ? { id: blocked.id, caseId: blocked.case_id } : null,
    };
  });
  const reportsTo: ReportsTo = Object.fromEntries(roles.filter((r) => r.reports_to).map((r) => [r.id, r.reports_to!]));
  return { reportsTo, agents, depts, stale: !sup || Date.now() - new Date(sup.at).getTime() > 120_000, supervisorAt: sup?.at ?? null, workersLive: live };
}

// ---------------------------------------------------------------- rendering

const deskLine = (a: Agent) => a.state === 'working' && a.task ? (a.task.caseTitle ?? a.task.mission.split('\n')[0] ?? humanize(a.task.kind)) : a.state === 'idle' ? (a.lastActive ? `active ${ago(a.lastActive)}` : a.tier === 'rules' ? 'automated' : 'no runs yet') : a.reason;
const ST_ICON: Record<AgentState, string> = { working: 'activity', queued: 'list', waiting: 'hourglass', blocked: 'alert', paused: 'pause', unavailable: 'ban', idle: '' };
const escAttr = (v: string) => v.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
/** Rooms list the agents that explain the room's state first: blocked, then waiting, working, queued. */
const RANK: Record<AgentState, number> = { blocked: 0, unavailable: 1, waiting: 2, working: 3, queued: 4, paused: 5, idle: 6 };

/** One agent at their seat: the portrait plus a state mark (shape and colour). The accessible name carries the title, state and reason. */
function seat(a: Agent, s: Session, stale: boolean): Raw {
  const name = `${a.title}: ${STATE_LABEL[a.state]}${stale ? ' (last known)' : ''}. ${a.reason}`;
  const inner = html`${avatar(a.id, 36)}${a.state === 'idle' ? '' : raw(`<span class="seat-mark" aria-hidden="true"></span>`)}`;
  const attrs = raw(`class="seat s-${a.state}" data-agent="${a.id}" data-state="${a.state}" title="${escAttr(name)}" aria-label="${escAttr(name)}"`);
  return canOpen(s.role, '/agents/x') ? html`<li><a href="/agents/${a.id}" data-inspect ${attrs}>${inner}</a></li>` : html`<li><span tabindex="0" role="img" ${attrs}>${inner}</span></li>`;
}

export function officeView(f: Floor, s: Session): Raw {
  const order = [...DEPARTMENTS].sort((a, b) => f.agents.filter((x) => x.dept === b.id).length - f.agents.filter((x) => x.dept === a.id).length);
  const founder = canOpen(s.role, '/departments/x');
  const open = canOpen(s.role, '/agents/x');
  return html`<div class="office" data-filter="all" role="region" aria-label="Office, by department">
    ${order.map((d) => {
      const team = f.agents.filter((a) => a.dept === d.id).sort((a, b) => RANK[a.state] - RANK[b.state]);
      // Lines are for agents with something specific to say. Paused and unavailable agents share the room's own reason, said once.
      const busy = team.filter((a) => ['blocked', 'waiting', 'working', 'queued'].includes(a.state));
      const st = f.depts.get(d.id)!;
      const queued = st.counts.queued + st.counts.waiting + st.counts.blocked;
      return html`<section class="room s-${st.state}" data-room="${d.id}" style="--hue:${DEPT_HUE[d.id] ?? '#667085'}" aria-label="${d.name}: ${STATE_LABEL[st.state]}">
        <header class="room-head"><span class="dept-dot" aria-hidden="true"></span><h3>${founder ? html`<a href="/departments/${d.id}">${d.name}</a>` : d.name}</h3>${statePill(st.state, f.stale, true)}</header>
        <ul class="seats" role="list">${team.map((a) => seat(a, s, f.stale))}</ul>
        ${busy.length ? html`<ul class="room-lines" role="list">${busy.slice(0, 3).map((a) => { const line = html`<span class="st">${ST_ICON[a.state] ? icon(ST_ICON[a.state]) : ''}${STATE_LABEL[a.state]}</span><span class="room-who">${avatar(a.id, 18)}${a.title}</span><span class="room-what">${deskLine(a)}</span>`;
            return html`<li>${open ? html`<a href="/agents/${a.id}" data-inspect class="room-line s-${a.state}">${line}</a>` : html`<span class="room-line s-${a.state}">${line}</span>`}</li>`; })}
          ${busy.length > 3 ? html`<li class="room-more">${busy.length - 3} more active</li>` : ''}</ul>`
          : html`<p class="room-why">${st.state === 'idle' ? st.why.replace(/^Idle: queue empty\.\s*/, '') || 'Queue empty.' : st.why}</p>`}
        ${founder ? html`<footer class="room-foot"><a href="/departments/${d.id}?tab=chat#composer" class="room-talk">${icon('chat')}Ask the advisor</a><span class="meta">${[queued ? `${queued} in queue` : '', st.costMonth ? `${money(st.costMonth)} this month` : ''].filter(Boolean).join(' · ')}</span></footer>` : ''}
      </section>`;
    })}
  </div>`;
}

export function departmentsView(f: Floor, s: Session): Raw {
  const founder = canOpen(s.role, '/departments/x');
  const rows = [...DEPARTMENTS].map((d) => ({ d, st: f.depts.get(d.id)!, team: f.agents.filter((a) => a.dept === d.id).sort((a, b) => RANK[a.state] - RANK[b.state]) }))
    .sort((a, b) => RANK[a.st.state] - RANK[b.st.state]);
  return html`<div class="tablewrap"><table class="dept-table"><thead><tr><th scope="col">Department</th><th scope="col">Status</th><th scope="col">Team</th><th scope="col" class="num">Active</th><th scope="col" class="num">Queue</th><th scope="col" class="num">Spend (month)</th></tr></thead><tbody>
    ${rows.map(({ d, st, team }) => { const active = team.filter((a) => ['working', 'waiting', 'blocked', 'queued'].includes(a.state)).length; const q = st.counts.queued + st.counts.waiting + st.counts.blocked;
      return html`<tr data-room="${d.id}"><td><span class="dept-name"><span class="dept-dot" style="--hue:${DEPT_HUE[d.id] ?? '#667085'}" aria-hidden="true"></span>${founder ? html`<a href="/departments/${d.id}">${d.name}</a>` : d.name}</span></td>
      <td>${statePill(st.state, f.stale, true)}<span class="dept-why">${st.state === 'idle' ? '' : st.why}</span></td>
      <td><span class="avstack">${team.slice(0, 5).map((a) => avatar(a.id, 26))}${team.length > 5 ? html`<span class="more">+${team.length - 5}</span>` : ''}</span></td>
      <td class="num">${active || '—'}</td><td class="num">${q || '—'}</td><td class="num">${st.costMonth ? money(st.costMonth) : '—'}</td></tr>`; })}
  </tbody></table></div>`;
}

export function directoryView(f: Floor, s: Session): Raw {
  const open = canOpen(s.role, '/agents/x');
  return html`<div class="directory">${DEPARTMENTS.map((d) => {
    const team = f.agents.filter((a) => a.dept === d.id);
    return html`<div class="dir-group" data-room="${d.id}"><h3 class="dir-head"><span class="dept-dot" style="--hue:${DEPT_HUE[d.id]}" aria-hidden="true"></span>${d.name} ${statePill(f.depts.get(d.id)!.state, f.stale)}</h3>
      <ul class="dir-list" role="list">${team.map((a) => html`<li class="dir-row" data-state="${a.state}">
        ${avatar(a.id, 28)}<span class="dir-name">${open ? html`<a href="/agents/${a.id}" data-inspect>${a.title}</a>` : a.title}</span>
        <span class="dir-state">${statePill(a.state, f.stale)}</span><span class="dir-why">${deskLine(a)}</span><span class="dir-when">${time(a.lastActive)}</span></li>`)}</ul></div>`;
  })}</div>`;
}

/** Organisation: founder, executive advisor, each department lead and their team. A line is a recorded `reports_to` where the founder set one, else department membership; a recorded line to another department is named on the person. */
export function organisationView(f: Floor, s: Session): Raw {
  const open = canOpen(s.role, '/agents/x');
  const rt = f.reportsTo ?? {};
  const node = (id: string) => { const a = f.agents.find((x) => x.id === id); const title = roleTitle(id);
    const inner = html`${avatar(id, 30)}<span class="org-text"><span class="org-name">${title}</span><span class="org-state">${a ? STATE_LABEL[a.state] : ''}</span></span>`;
    return open ? html`<a href="/agents/${id}" data-inspect class="org-node s-${a?.state ?? 'idle'}" data-agent="${id}">${inner}</a>` : html`<span class="org-node s-${a?.state ?? 'idle'}" tabindex="0">${inner}</span>`; };
  const depts = DEPARTMENTS.filter((d) => d.id !== 'executive');
  return html`<div class="org" role="tree" aria-label="Organisation, by department">
    <p class="org-top"><span class="org-node org-founder">${avatar('founder:' + s.userId, 30)}<span class="org-text"><span class="org-name">Founder</span><span class="org-state">Decides and approves</span></span></span></p>
    <p class="org-top">${node('exec.ceo_advisor')}</p>
    <ul class="org-depts" role="group">${depts.map((d) => { const st = f.depts.get(d.id)!; const team = ROLES.filter((r) => r.dept === d.id && r.id !== d.lead);
      // In-department parent: the recorded manager if they sit in this department, else the lead. A recorded manager elsewhere is noted, not drawn across departments.
      const here = new Set(ROLES.filter((r) => r.dept === d.id).map((r) => r.id));
      const inParent = (id: string) => rt[id] && here.has(rt[id]!) && rt[id] !== id ? rt[id]! : d.lead;
      const seen = new Set<string>();
      const sub = (id: string): Raw => { if (seen.has(id)) return html``; seen.add(id); const kin = team.filter((r) => inParent(r.id) === id && r.id !== id);
        const away = rt[id] && !here.has(rt[id]!) ? html`<span class="org-state">Reports to ${roleTitle(rt[id]!)}</span>` : '';
        return html`<li role="treeitem" aria-expanded="true">${node(id)}${away}${kin.length ? html`<ul class="org-team" role="group">${kin.map((k) => sub(k.id))}</ul>` : ''}</li>`; };
      const lead = rt[d.lead] ? html`<span class="org-state">Reports to ${roleTitle(rt[d.lead]!)}</span>` : '';
      return html`<li role="treeitem" aria-expanded="true" data-room="${d.id}" style="--hue:${DEPT_HUE[d.id] ?? '#667085'}"><div class="org-dept"><span class="dept-dot" aria-hidden="true"></span><h3>${canOpen(s.role, '/departments/x') ? html`<a href="/departments/${d.id}">${d.name}</a>` : d.name}</h3>${statePill(st.state, f.stale, true)}</div>
        ${node(d.lead)}${lead}<ul class="org-team" role="group">${team.filter((r) => inParent(r.id) === d.lead).map((r) => sub(r.id))}</ul></li>`; })}</ul></div>`;
}

export interface HandoffRow { id: string; from_dept: string; to_dept: string; status: string; kind: string; reason: string | null; deadline: Date; created_at: Date; parent_case: string; title: string; sensitivity: string }
/** Live handoffs: the recorded requests between departments, newest first. A row is a handoff record; nothing here is inferred. */
export function handoffsView(rows: HandoffRow[], s: Session): Raw {
  if (!rows.length) return emptyState('No handoffs between departments yet.', 'When one department asks another for work, the request appears here with its status.');
  const founder = s.role === 'founder';
  return html`<ul class="handoffs" role="list" aria-label="Handoffs between departments">${rows.map((h) => html`<li class="handoff s-${h.status}" data-depts="${h.from_dept} ${h.to_dept}"><span class="ho-route"><span class="ho-from">${deptName(h.from_dept)}</span>${icon('arrowRight')}<span class="ho-to">${deptName(h.to_dept)}</span></span>
    <span class="ho-what">${founder || h.sensitivity !== 'restricted' ? html`<a href="/work/${h.parent_case}" data-inspect>${h.title}</a>` : 'Restricted case'}<span class="dim"> · ${humanize(h.kind)}${h.reason ? ` · ${h.reason}` : ''}</span></span>
    <span class="ho-state">${badge(h.status)}</span><span class="ho-when dim">${time(h.created_at)}${h.status === 'proposed' || h.status === 'accepted' ? html` · due ${time(h.deadline)}` : ''}</span></li>`)}</ul>`;
}

export const floorToolbar = (f: Floor, handoffs = false) => {
  const n = (st: AgentState[]) => f.agents.filter((a) => st.includes(a.state)).length;
  return html`<div class="floor-bar">
  <div class="seg" role="group" aria-label="Show">
    <button type="button" class="seg-btn" data-filter-set="all" aria-pressed="true">Everyone <span class="n">${f.agents.length}</span></button>
    <button type="button" class="seg-btn" data-filter-set="attention" aria-pressed="false">Needs attention <span class="n">${n(['blocked', 'waiting', 'unavailable'])}</span></button>
    <button type="button" class="seg-btn" data-filter-set="working" aria-pressed="false">Working <span class="n">${n(['working'])}</span></button>
  </div>
  <div class="seg" role="group" aria-label="View"><button type="button" class="seg-btn" data-view-set="office" aria-pressed="true">${icon('grid')}Office</button><button type="button" class="seg-btn" data-view-set="organisation" aria-pressed="false">${icon('team')}Organisation</button>${handoffs ? html`<button type="button" class="seg-btn" data-view-set="handoffs" aria-pressed="false">${icon('arrowRight')}Live handoffs</button>` : ''}<button type="button" class="seg-btn" data-view-set="departments" aria-pressed="false">${icon('list')}Departments</button><button type="button" class="seg-btn" data-view-set="directory" aria-pressed="false">${icon('list')}Agents</button></div>
</div>`;
};

// ---------------------------------------------------------------- activity (human labels)

const ACTION: [RegExp, (m: RegExpMatchArray, r: { result: string }) => string][] = [
  [/^auth\.login$/, (_m, r) => r.result === 'ok' ? 'signed in' : r.result === 'rate_limited' ? 'sign-in rate limited' : 'failed sign-in'],
  [/^decision\.requested$/, () => 'asked for your decision'],
  [/^decision\.decided$/, (_m, r) => `${r.result} a decision`],
  [/^tool\.(.+)$/, (m, r) => `${r.result === 'ok' || r.result === 'allowed' ? 'used' : `was ${r.result} for`} ${m[1]!.replace(/[._]/g, ' ')}`],
  [/^work_order\.(\w+)$/, (m) => `${m[1]!.replace(/_/g, ' ')} a task`],
  [/^department\.(pause|resume)$/, (m) => `${m[1]}d a department`],
  [/^(pause|resume)\.global$/, (m) => m[1] === 'pause' ? 'paused everything' : 'resumed everything'],
  [/^role\.(pause|resume)$/, (m) => `${m[1]}d a role`],
  [/^chat\.command\.(\w+)$/, (m) => `ran a chat command (${m[1]})`],
  [/^policy\.activated$/, () => 'approved a standing policy'],
  [/^handoff\.(\w+)$/, (m) => `handoff ${m[1]}`],
];
export function describe(action: string, result: string, resource?: string | null): string {
  const name = resource && /^(department|role|integration)\./.test(action) ? (action.startsWith('department.') ? deptName(resource) : action.startsWith('role.') ? roleTitle(resource) : resource) : null;
  const put = (t: string) => name ? (/a (department|role)$/.test(t) ? t.replace(/a (department|role)$/, name) : `${t} ${name}`) : t;
  for (const [re, f] of ACTION) { const m = action.match(re); if (m) return put(f(m, { result })); }
  return put(action.replace(/[._]/g, ' '));
}
export const actorLabel = (actor: string) => ROLES.some((r) => r.id === actor) ? roleTitle(actor) : actor === 'cli' ? 'Command line' : actor === 'auth' ? 'Sign-in' : actor;

export function activityFeed(rows: { id?: string; at: Date; actor: string; action: string; result: string; case_id: string | null; resource?: string | null }[], s: Session): Raw {
  if (!rows.length) return emptyState('No activity recorded yet.');
  const caseOk = canOpen(s.role, '/work/x');
  return html`<ol class="feed">${rows.map((r) => html`<li class="feed-item" data-id="${r.id ?? ''}">
    ${ROLES.some((x) => x.id === r.actor) ? avatar(r.actor, 24) : raw(`<span class="feed-glyph">${icon(r.actor === 'founder' || r.actor === s.userId ? 'check' : r.actor === 'auth' ? 'logout' : 'activity').s}</span>`)}
    <p><strong>${actorLabel(r.actor)}</strong> ${describe(r.action, r.result, r.resource)}${['denied', 'failed', 'rejected', 'rate_limited'].includes(r.result) ? html` ${badge(r.result)}` : ''}${r.case_id && caseOk ? html` · ${inspectLink(`/work/${r.case_id}`, 'open case')}` : ''}</p>
    ${time(r.at)}</li>`)}</ol>`;
}

// ---------------------------------------------------------------- headquarters

interface Attention { tone: 'bad' | 'warn' | 'info'; icon: string; title: unknown; text: string; why: unknown; rec: unknown; conseq: unknown; href?: string; action?: string; inspect?: boolean }

/** Headquarters Overview (BRIEF 6.1). Panels live in hq.ts; this composes them per role and keeps the floor views (Office, Organisation, Live handoffs, Departments, Agents) as the Company floor panel. */
export async function hq(sql: Sql, s: Session): Promise<{ body: Raw; subtitle: Raw }> {
  const f = await floor(sql, s);
  const founder = s.role === 'founder';
  const fin = founder || s.role === 'accountant';
  const today = sydneyIso();
  const decisions = await sql<{ id: string; title: string; kind: string; expires_at: Date; impact: string }[]>`SELECT id, title, kind, expires_at, impact FROM decisions WHERE status = 'pending' ORDER BY expires_at`;
  const incidents = await sql<{ id: string; title: string; severity: string; next_action: string | null; sensitivity: string; kind: string }[]>`SELECT id, title, severity, next_action, sensitivity, kind FROM cases WHERE kind = 'incident' AND closed_at IS NULL ORDER BY severity`;
  const overdue = await sql<{ id: string; title: string; department: string; deadline: Date; sensitivity: string; kind: string }[]>`SELECT id, title, department, deadline, sensitivity, kind FROM cases WHERE closed_at IS NULL AND deadline < now() ORDER BY deadline LIMIT 10`;
  const integ = await sql<{ id: string; status: string; paused: boolean; last_error: string | null; next_action: string | null }[]>`SELECT id, status, paused, last_error, next_action FROM integrations ORDER BY id`;
  const recent = await sql<{ id: string; at: Date; actor: string; action: string; result: string; case_id: string | null; resource: string | null }[]>`SELECT id, at, actor, action, result, case_id, resource FROM audit WHERE action NOT IN ('work_order.enqueued') ORDER BY id DESC LIMIT 10`;
  const daily = await spendByDay(sql, 14);
  const handoffRows = founder ? await sql<HandoffRow[]>`SELECT h.id, h.from_dept, h.to_dept, h.status, h.kind, h.reason, h.deadline, h.created_at, h.parent_case, c.title, c.sensitivity FROM handoffs h JOIN cases c ON c.id = h.parent_case ORDER BY h.created_at DESC LIMIT 25` : [];
  const caseHref = (id: string) => canOpen(s.role, '/work/x') ? `/work/${id}` : undefined;
  const masked = (c: { title: string; sensitivity: string; kind: string }) => founder || c.sensitivity !== 'restricted' ? c.title : `Restricted ${humanize(c.kind).toLowerCase()} case`;

  // Ordered by what stops work soonest: unknown state, incidents, blocked agents, failing integrations, decisions, overdue cases. Each says what, why, the recommended response and what happens if nothing is done.
  const items: Attention[] = [];
  const push = (i: Omit<Attention, 'text'> & { text?: string }) => items.push({ ...i, text: i.text ?? String(i.title) });
  if (f.stale) push({ tone: 'bad', icon: 'clock', title: 'Status may be out of date', why: html`${f.supervisorAt ? html`The supervisor last reported ${time(f.supervisorAt)} (${sydney(f.supervisorAt)}).` : 'The supervisor has never reported.'} The office shows the last known state.`, rec: 'Check that the supervisor process is running.', conseq: 'The office keeps showing the last known state, so new problems may not appear.' });
  for (const i of incidents) push({ tone: ['P0', 'P1'].includes(i.severity) ? 'bad' : 'warn', icon: 'incidents', title: masked(i), why: html`${badge(i.severity)} ${founder || i.sensitivity !== 'restricted' ? i.next_action ?? '' : ''}`, rec: founder || i.sensitivity !== 'restricted' ? i.next_action || 'Open the incident and confirm who owns it.' : 'Open the incident.', conseq: 'The incident stays open, and work tied to it can stay blocked.', href: caseHref(i.id), action: 'Open incident', inspect: true });
  for (const a of f.agents.filter((x) => x.state === 'blocked')) push({ tone: 'bad', icon: 'alert', title: `${a.title} is blocked`, why: a.reason, rec: 'Read the blocker, then clear it or reassign the work.', conseq: 'Its queued work does not move.', href: canOpen(s.role, '/agents/x') ? `/agents/${a.id}` : undefined, action: 'Investigate', inspect: true });
  for (const i of integ.filter((x) => x.status === 'failing' && !x.paused)) push({ tone: 'bad', icon: 'plug', title: `${i.id} is failing`, why: i.next_action ?? i.last_error ?? '', rec: i.next_action ?? 'Check the credentials and the provider status.', conseq: 'Anything that needs this integration is recorded but not carried out.', href: canOpen(s.role, '/settings') ? '/settings?tab=integrations' : undefined, action: 'Fix' });
  for (const d of decisions) push({ tone: 'warn', icon: 'decisions', title: d.title, why: html`${humanize(d.kind)} · ${d.impact}`, rec: 'Review the evidence, then approve or reject.', conseq: html`It expires ${time(d.expires_at)}. After that the action does not run and must be requested again.`, href: canOpen(s.role, '/decisions') ? `/decisions#${d.id}` : undefined, action: 'Review' });
  for (const c of overdue) push({ tone: 'warn', icon: 'clock', title: masked(c), why: html`${deptName(c.department)} · due ${time(c.deadline)}`, rec: 'Open the case, then set a new deadline or close it.', conseq: 'It stays overdue and is counted as late in briefings.', href: caseHref(c.id), action: 'Open case', inspect: true });
  for (const [id, d] of f.depts) if (d.state === 'paused') push({ tone: 'info', icon: 'pause', title: `${deptName(id)} is paused`, why: d.why, rec: 'Resume it when you are ready.', conseq: 'Its queued work is kept, but nothing new starts.', href: canOpen(s.role, '/departments/x') ? `/departments/${id}` : undefined, action: 'Open' });
  // The rail is for what needs the founder; FYI items (paused departments) show on the department health grid instead.
  const rail = items.filter((i) => i.tone !== 'info');
  const shown = rail.slice(0, 6);
  const need = rail.length;
  const working = f.agents.filter((a) => a.state === 'working').length;
  const more = rail.length - shown.length;

  const counts = await attentionCounts(sql, s);
  const cards = founder ? await Promise.all([launchCard(sql, today), runwayCard(sql, s), performanceCard(sql, s), urgentCard(counts), healthCard(sql)])
    : fin ? await Promise.all([runwayCard(sql, s), performanceCard(sql, s)]) : [];

  const from14 = sydneyIso(new Date(Date.now() - 13 * 86_400_000));
  const spend = founder ? spendLink(daily.reduce((a, d) => a + d.value, 0), miniBars(daily, money, 'AI spend per day, last 14 days'), from14, today, money) : '';
  const floorPanel = html`<section class="panel floor" aria-labelledby="h-floor">
      <header class="panel-head"><h2 id="h-floor">Company floor</h2>${f.stale ? html`<span class="pill t-warn">${icon('clock')}${f.supervisorAt ? `Last known · ${sydney(f.supervisorAt)}` : 'No supervisor report yet'}</span>` : ''}${floorToolbar(f, founder)}</header>
      <p class="hq-filter" data-hq-filter role="status" hidden></p>
      <div data-region="floor"><div class="view view-departments">${departmentsView(f, s)}</div><div class="view view-organisation">${organisationView(f, s)}</div>${founder ? html`<div class="view view-handoffs">${handoffsView(handoffRows, s)}</div>` : ''}<div class="view view-office">${officeView(f, s)}</div><div class="view view-directory">${directoryView(f, s)}</div></div>
    </section>`;
  const needs = section('Needs you', shown.length ? html`<ul class="attention">${shown.map((i, n) => html`<li class="att t-${i.tone}">
          <span class="att-icon">${icon(i.icon)}</span><div class="att-body"><p class="att-title">${i.title}</p><p class="att-why">${i.why}</p>
          <p class="att-rec"><strong>Recommended:</strong> ${i.rec}</p><p class="att-cons"><strong>If nothing is done:</strong> ${i.conseq}</p>
          ${i.href ? html`<a class="btn btn-sm ${n === 0 ? 'btn-primary' : ''} att-act" href="${i.href}" ${i.inspect ? raw('data-inspect') : ''} aria-label="${i.action}: ${i.text}">${i.action}</a>` : ''}</div></li>`)}</ul>${more > 0 ? html`<p class="more">${more} more: ${canOpen(s.role, '/decisions') ? html`<a href="/decisions">decisions</a>, <a href="/incidents">incidents</a>, <a href="/work">all cases</a>` : 'ask the founder'}</p>` : ''}`
        : emptyState('Nothing needs you right now.', 'Decisions, incidents, blocked agents and failing integrations appear here.'), need ? `${need} open, most urgent first` : '', { region: 'attention', id: 'attention' });

  const body = html`<link rel="stylesheet" href="/assets/hq.css"><script src="/assets/hq.js" defer></script>
  <div class="hq-ov">
    ${cards.length ? html`<div data-region="status">${stats(...cards)}</div>` : ''}
    <div class="hq-main">
      <div class="hq-main-l">${founder ? await roadmapPanel(sql, s, today) : floorPanel}</div>
      <div class="hq-rail">${needs}</div>
    </div>
    ${await deptHealthPanel(sql, s, f, spend)}
    <div class="hq-row3">
      ${founder ? html`<div class="hq-col">${await outcomesPanel(sql, today)}<div data-region="activity-log"><details class="hq-rawlog"><summary>${icon('chevronRight')}Raw activity log</summary>${activityFeed(recent, s)}</details></div></div>${await briefingPanel(sql, s, today)}`
        : html`<div class="hq-col hq-wide">${section('Recent activity', activityFeed(recent, s), canOpen(s.role, '/audit') ? html`<a href="/audit">Audit log</a>` : '', { region: 'activity', id: 'activity' })}</div>`}
    </div>
    ${founder ? floorPanel : ''}
  </div>`;
  const first = rail[0];
  return { body, subtitle: html`${f.stale ? html`<strong>Status unknown:</strong> the supervisor is silent, so this is the last known state.` : first ? html`${plural(need, 'item')} ${need === 1 ? 'needs' : 'need'} you. Start with “${first.text}”.` : html`Nothing needs you. ${working ? `${plural(working, 'agent')} ${working === 1 ? 'is' : 'are'} working.` : 'No agent is working right now.'}`}` };
}

/** Model spend per Sydney day from recorded runs, oldest first, with empty days kept so gaps stay visible. */
export async function spendByDay(sql: Sql, days: number, department?: string): Promise<{ label: string; value: number }[]> {
  const rows = await sql<{ day: string; c: number }[]>`SELECT to_char((r.started_at AT TIME ZONE 'Australia/Sydney')::date, 'YYYY-MM-DD') AS day, COALESCE(sum(r.cost_cents), 0)::int c FROM runs r JOIN work_orders w ON w.id = r.work_order_id
    WHERE r.started_at > now() - make_interval(days => ${days}) AND (${department ?? null}::text IS NULL OR w.department = ${department ?? null}) GROUP BY 1`;
  const by = new Map(rows.map((r) => [r.day, r.c]));
  const today = new Date(new Date().toLocaleString('en-US', { timeZone: 'Australia/Sydney' }));
  return Array.from({ length: days }, (_, i) => { const d = new Date(today); d.setDate(d.getDate() - (days - 1 - i)); const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    return { label: d.toLocaleDateString('en-AU', { day: 'numeric', month: 'short' }), value: by.get(key) ?? 0 }; });
}

// ---------------------------------------------------------------- agent inspector

export async function agentPage(sql: Sql, s: Session, id: string): Promise<{ body: Raw; subtitle: Raw; actions: Raw; crumbs: [string, string?][] } | null> {
  const [r] = await sql<{ id: string; department_id: string; title: string; tier: string; seniority: string; specialty: string; tools: string[]; paused: boolean; last_heartbeat: Date | null }[]>`SELECT * FROM roles WHERE id = ${id}`;
  if (!r) return null;
  const f = await floor(sql, s);
  const a = f.agents.find((x) => x.id === id)!;
  const routing = await getSetting<Record<string, { provider: string; model: string }[]>>(sql, 'routing', (await import('./agents.ts')).DEFAULT_ROUTING);
  const queue = await sql<{ id: string; kind: string; status: string; wait_reason: string | null; last_error: string | null; created_at: Date; case_id: string | null; attempts: number }[]>`
    SELECT id, kind, status, wait_reason, last_error, created_at, case_id, attempts FROM work_orders WHERE role = ${id} AND status IN ('queued','leased','waiting','blocked','failed') ORDER BY status = 'leased' DESC, created_at DESC LIMIT 20`;
  const recent = await sql<{ id: string; at: Date; actor: string; action: string; result: string; case_id: string | null; resource: string | null }[]>`SELECT id, at, actor, action, result, case_id, resource FROM audit WHERE actor = ${id} ORDER BY id DESC LIMIT 8`;
  const perf = await sql<{ runs: number; ok: number; cost: number }[]>`SELECT count(*)::int runs, count(*) FILTER (WHERE r.outcome='succeeded')::int ok, COALESCE(sum(r.cost_cents),0)::int cost FROM runs r JOIN work_orders w ON w.id = r.work_order_id WHERE w.role = ${id} AND r.started_at > now() - interval '30 days'`;
  const founder = s.role === 'founder';
  const models = r.tier === 'rules' ? 'Application code (no model)' : (routing[r.tier] ?? []).map((c) => `${c.provider}/${c.model}`).join(' → ') || 'no candidates configured';
  const dept = deptName(r.department_id);
  const caseOk = canOpen(s.role, '/work/x');
  const runs = await sql<{ id: string; started_at: Date; outcome: string | null; provider: string | null; model: string | null; cost_cents: number; case_id: string | null }[]>`SELECT r.id, r.started_at, r.outcome, r.provider, r.model, r.cost_cents, w.case_id FROM runs r JOIN work_orders w ON w.id = r.work_order_id WHERE w.role = ${id} ORDER BY r.started_at DESC LIMIT 8`;
  const summary = html`
  <div class="agent-hero">${avatar(id, 56, r.title)}<div><p class="agent-state">${statePill(a.state, f.stale)}</p><p class="agent-reason">${a.reason}</p></div></div>
  ${a.state === 'blocked' && a.blockedOrder && founder ? callout(html`<p><strong>Next step:</strong> ${a.blockedOrder.caseId ? html`open the <a href="/work/${a.blockedOrder.caseId}">related case</a> to see the evidence, then retry` : 'retry'} once the cause is fixed.</p>${form(s, `/work-orders/${a.blockedOrder.id}/retry`, '', 'Retry task', '', { icon: 'retry', confirm: `Retry this ${a.title} task with a fresh attempt budget?` })}`, 'bad', 'alert') : ''}
  ${a.task ? section('Current assignment', html`<dl class="facts"><div><dt>Task</dt><dd>${humanize(a.task.kind)}</dd></div>${a.task.caseId ? html`<div><dt>Case</dt><dd>${caseOk ? html`<a href="/work/${a.task.caseId}" data-inspect>${a.task.caseTitle ?? 'Restricted case'}</a>` : a.task.caseTitle ?? 'Restricted case'}</dd></div>` : ''}
      <div><dt>Mission</dt><dd>${a.task.mission || '—'}</dd></div><div><dt>Started</dt><dd>${time(a.task.since)}</dd></div></dl>`) : ''}
  ${section('Profile', html`<dl class="facts">
    <div><dt>Department</dt><dd>${canOpen(s.role, '/departments/x') ? html`<a href="/departments/${r.department_id}">${dept}</a>` : dept}</dd></div>
    <div><dt>Role</dt><dd>${r.title}${r.seniority !== 'n/a' ? ` · ${r.seniority}` : ''}</dd></div>
    <div><dt>Model</dt><dd>${r.tier === 'rules' ? 'Automated: runs as application code, no model' : `${humanize(r.tier)} tier`}</dd></div>
    <div><dt>Last 30 days</dt><dd>${perf[0]!.runs ? `${perf[0]!.ok} of ${perf[0]!.runs} runs succeeded · ${money(perf[0]!.cost)}` : 'No runs'}</dd></div>
    <div><dt>Last run</dt><dd>${a.lastRun ? html`${badge(a.lastRun.outcome)} ${time(a.lastRun.at)}` : 'No runs yet'}</dd></div></dl>`)}`;
  const activity = html`${section('Tasks', table(queue, [['Task', (w) => html`${humanize(w.kind)}${w.case_id && caseOk ? html` · <a href="/work/${w.case_id}" data-inspect>case</a>` : ''}`], ['Status', (w) => badge(w.status)], ['Detail', (w) => w.wait_reason ?? w.last_error?.slice(0, 160) ?? `attempt ${w.attempts}`], ['Age', (w) => time(w.created_at)],
    ['', (w) => founder ? html`<div class="row-actions">${['failed', 'blocked'].includes(w.status) ? form(s, `/work-orders/${w.id}/retry`, '', 'Retry', 'btn-sm', { icon: 'retry' }) : ''}${w.status !== 'failed' ? form(s, `/work-orders/${w.id}/cancel`, '', 'Cancel', 'btn-sm btn-ghost', { confirm: `Cancel this ${humanize(w.kind)} task? Running work receives cancellation.` }) : ''}</div>` : '']], 'No open tasks for this agent.'), queue.length ? plural(queue.length, 'open task') : '')}
  ${section('Recent activity', activityFeed(recent, s))}`;
  const evidence = section('Recent model runs', table(runs, [['Run', (x) => html`${badge(x.outcome ?? 'running')} <span class="dim">${x.provider ? `${x.provider}/${x.model}` : 'rules'}</span>`], ['Cost', (x) => money(x.cost_cents)], ['When', (x) => time(x.started_at)], ['Case', (x) => x.case_id && caseOk ? html`<a href="/work/${x.case_id}" data-inspect>${x.case_id.slice(0, 8)}</a>` : '']], 'No runs recorded for this agent.'), 'Latest 8, from recorded runs');
  const technical = section('Permissions and technical details', html`<dl class="facts">
      <div><dt>Role id</dt><dd>${idChip(r.id, r.id)}</dd></div>
      <div><dt>Model routing</dt><dd>${models}</dd></div>
      <div><dt>Last model used</dt><dd>${a.lastRun ? (a.lastRun.provider ? `${a.lastRun.provider}/${a.lastRun.model}` : 'rules') : '—'}</dd></div>
      <div><dt>Runs on</dt><dd>${a.workerKind === 'coding' ? 'Coding worker (isolated)' : 'Department worker'} · ${f.workersLive[a.workerKind]?.live ?? 0} live${a.task?.worker ? html` · now on <code>${a.task.worker}</code>` : ''}</dd></div>
      <div><dt>Last heartbeat</dt><dd>${time(r.last_heartbeat)}</dd></div>
      <div><dt>Allowed tools</dt><dd class="tags">${r.tools.length ? r.tools.map((t) => html`<code class="tag">${t}</code>`) : 'None'}</dd></div></dl>`);
  const conversation = html`${await advisorConversation(sql, s, r.department_id, `agent:${id}`, r.title)}<p class="hint">Agents do not take direct messages. The ${dept} advisor answers from current records and can redirect this work.</p>`;
  const body = recordPanes({ summary, conversation, activity, evidence, technical }, { kind: 'Agent', key: `agent:${id}`, dept: r.department_id });
  const actions = html`${canOpen(s.role, '/departments/x') ? html`<a class="btn btn-primary" href="/departments/${r.department_id}?tab=chat#composer">${icon('chat')}Ask the ${dept} advisor</a>` : ''}
    ${founder ? form(s, `/roles/${id}/${r.paused ? 'resume' : 'pause'}`, '', r.paused ? 'Resume role' : 'Pause role', '', { icon: r.paused ? 'play' : 'pause', confirm: r.paused ? `Resume ${r.title}? It can claim work again.` : `Pause ${r.title}? It stops claiming new work; its queued work is kept.` }) : ''}`;
  return { body, subtitle: html`${dept} · ${r.tier === 'rules' ? 'automated' : `${humanize(r.tier)} tier`}`, actions, crumbs: [['Team', '/departments'], ['Agents', '/agents']] };
}
