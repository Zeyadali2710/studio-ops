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
import { companySnapshot } from './departments.ts';
import {
  html, raw, icon, avatar, statePill, plural, badge, money, time, ago, sydney, humanize, roleTitle, deptName, section, emptyState, callout, idChip, form, inspectLink, table, kpi, stats,
  STATE_LABEL, DEPT_HUE, type AgentState, type Raw,
} from './ui.ts';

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
export interface Floor { agents: Agent[]; depts: Map<string, DeptInfo>; stale: boolean; supervisorAt: Date | null; workersLive: Record<string, { live: number; last: Date | null }> }

const isCodingRole = (tools: string[]) => tools.includes('repo.write.owned') || tools.includes('review.write');

export async function floor(sql: Sql, s?: Session): Promise<Floor> {
  const roles = await sql<{ id: string; department_id: string; title: string; tier: string; tools: string[]; paused: boolean; last_heartbeat: Date | null }[]>`SELECT id, department_id, title, tier, tools, paused, last_heartbeat FROM roles ORDER BY department_id, id`;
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
  return { agents, depts, stale: !sup || Date.now() - new Date(sup.at).getTime() > 120_000, supervisorAt: sup?.at ?? null, workersLive: live };
}

// ---------------------------------------------------------------- rendering

const NEEDS = new Set<AgentState>(['blocked', 'waiting', 'unavailable']);
const deskLine = (a: Agent) => a.state === 'working' && a.task ? (a.task.caseTitle ?? a.task.mission.split('\n')[0] ?? humanize(a.task.kind)) : a.state === 'idle' ? (a.lastActive ? `active ${ago(a.lastActive)}` : a.tier === 'rules' ? 'automated' : 'no runs yet') : a.reason;
const ST_ICON: Record<AgentState, string> = { working: 'activity', queued: 'list', waiting: 'hourglass', blocked: 'alert', paused: 'pause', unavailable: 'ban', idle: '' };
/** The state word leads the desk's second line, with a glyph, so state never depends on colour. */
const stateLine = (a: Agent, stale: boolean) => html`<span class="st">${ST_ICON[a.state] ? icon(ST_ICON[a.state]) : ''}${STATE_LABEL[a.state]}${stale ? ' (last known)' : ''}</span> · ${deskLine(a)}`;

function desk(a: Agent, s: Session, stale: boolean): Raw {
  const inner = html`${avatar(a.id, 32)}<span class="desk-text"><span class="desk-name">${a.title}</span><span class="desk-line">${stateLine(a, stale)}</span></span>${a.state === 'working' ? raw('<span class="monitor" aria-hidden="true"></span>') : ''}${NEEDS.has(a.state) ? raw(`<span class="bubble b-${a.state}" aria-hidden="true"></span>`) : ''}`;
  const attrs = raw(`class="desk s-${a.state}" data-agent="${a.id}" data-state="${a.state}" title="${escAttr(`${a.title}: ${STATE_LABEL[a.state]}. ${a.reason}`)}"`);
  return canOpen(s.role, '/agents/x')
    ? html`<li class="${a.state === 'idle' ? 'seat-li' : ''}"><a href="/agents/${a.id}" data-inspect ${attrs}>${inner}</a></li>`
    : html`<li class="${a.state === 'idle' ? 'seat-li' : ''}"><div tabindex="0" ${attrs}>${inner}</div></li>`;
}
const escAttr = (v: string) => v.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

export function officeView(f: Floor, s: Session): Raw {
  const order = [...DEPARTMENTS].sort((a, b) => f.agents.filter((x) => x.dept === b.id).length - f.agents.filter((x) => x.dept === a.id).length);
  const founder = canOpen(s.role, '/departments/x');
  return html`<div class="office" data-filter="all" role="region" aria-label="Office floor plan">
    ${order.map((d) => {
      // Busy agents get a full desk; idle ones sit as compact seats (still links with full accessible names) so the room reads at a glance.
      const team = f.agents.filter((a) => a.dept === d.id).sort((a, b) => Number(a.state === 'idle') - Number(b.state === 'idle'));
      const idle = team.filter((a) => a.state === 'idle').length;
      const st = f.depts.get(d.id)!;
      return html`<section class="room ${team.length > 6 ? 'room-lg' : ''} s-${st.state}" data-room="${d.id}" style="--hue:${DEPT_HUE[d.id] ?? '#56605a'}" aria-label="${d.name}: ${STATE_LABEL[st.state]}">
        <header class="room-head">
          <span class="room-swatch" aria-hidden="true"></span>
          <h3>${founder ? html`<a href="/departments/${d.id}">${d.name}</a>` : d.name}</h3>
          <button type="button" class="icon-btn room-focus" data-focus-room="${d.id}" aria-pressed="false" aria-label="Focus ${d.name}" title="Focus this room">${icon('grid')}</button>
        </header>
        ${st.state === 'idle' ? html`<span class="sr-only">Idle.</span>` : html`<p class="room-why">${statePill(st.state, f.stale)} ${st.why}</p>`}
        <ul class="desks" role="list">${team.filter((a) => a.state !== 'idle').map((a) => desk(a, s, f.stale))}${idle ? html`<li class="seat-label" aria-hidden="true">${idle === team.length ? 'Everyone idle' : `${idle} idle`}</li>` : ''}${team.filter((a) => a.state === 'idle').map((a) => desk(a, s, f.stale))}</ul>
        ${founder ? html`<footer class="room-foot"><a href="/departments/${d.id}?tab=chat#composer" class="room-talk">${icon('chat')}Talk to the advisor</a><span class="meta">${[st.counts.queued + st.counts.waiting + st.counts.blocked ? `${st.counts.queued + st.counts.waiting + st.counts.blocked} in queue` : '', st.costMonth ? `${money(st.costMonth)} this month` : ''].filter(Boolean).join(' · ')}</span></footer>` : ''}
      </section>`;
    })}
  </div>`;
}

export function directoryView(f: Floor, s: Session): Raw {
  const open = canOpen(s.role, '/agents/x');
  return html`<div class="directory">${DEPARTMENTS.map((d) => {
    const team = f.agents.filter((a) => a.dept === d.id);
    return html`<div class="dir-group" data-room="${d.id}"><h3 class="dir-head"><span class="room-swatch" style="--hue:${DEPT_HUE[d.id]}" aria-hidden="true"></span>${d.name} ${statePill(f.depts.get(d.id)!.state, f.stale)}</h3>
      <ul class="dir-list" role="list">${team.map((a) => html`<li class="dir-row" data-state="${a.state}">
        ${avatar(a.id, 28)}<span class="dir-name">${open ? html`<a href="/agents/${a.id}" data-inspect>${a.title}</a>` : a.title}<span class="dim">${a.tier === 'rules' ? 'Automated (application code)' : `${humanize(a.tier)} model tier`}</span></span>
        <span class="dir-state">${statePill(a.state, f.stale)}</span><span class="dir-why">${deskLine(a)}</span><span class="dir-when">${time(a.lastActive)}</span></li>`)}</ul></div>`;
  })}</div>`;
}

export const floorToolbar = (f: Floor) => {
  const n = (st: AgentState[]) => f.agents.filter((a) => st.includes(a.state)).length;
  return html`<div class="floor-bar">
  <div class="seg" role="group" aria-label="View"><button type="button" class="seg-btn" data-view-set="office" aria-pressed="true">${icon('grid')}Office</button><button type="button" class="seg-btn" data-view-set="directory" aria-pressed="false">${icon('list')}Directory</button></div>
  <div class="seg" role="group" aria-label="Show">
    <button type="button" class="seg-btn" data-filter-set="all" aria-pressed="true">Everyone <span class="n">${f.agents.length}</span></button>
    <button type="button" class="seg-btn" data-filter-set="attention" aria-pressed="false">Attention <span class="n">${n(['blocked', 'waiting', 'unavailable'])}</span></button>
    <button type="button" class="seg-btn" data-filter-set="working" aria-pressed="false">Working <span class="n">${n(['working', 'queued'])}</span></button>
  </div>
  <button type="button" class="btn btn-ghost btn-sm" data-unfocus hidden>${icon('arrowLeft')}All rooms</button>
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
    <p><strong>${actorLabel(r.actor)}</strong> ${describe(r.action, r.result, r.resource)}${['denied', 'failed', 'rejected', 'rate_limited'].includes(r.result) ? html` ${badge(r.result)}` : ''}${r.case_id && caseOk ? html` · ${inspectLink(`/work/${r.case_id}`, 'case')}` : ''}</p>
    ${time(r.at)}</li>`)}</ol>`;
}

// ---------------------------------------------------------------- headquarters

interface Attention { tone: 'bad' | 'warn' | 'info'; icon: string; title: unknown; why: unknown; href?: string; action?: string; inspect?: boolean }

export async function hq(sql: Sql, s: Session): Promise<{ body: Raw; subtitle: Raw }> {
  const f = await floor(sql, s);
  const snap = await companySnapshot(sql);
  const founder = s.role === 'founder';
  const fin = founder || s.role === 'accountant';
  const decisions = await sql<{ id: string; title: string; kind: string; expires_at: Date; impact: string }[]>`SELECT id, title, kind, expires_at, impact FROM decisions WHERE status = 'pending' ORDER BY expires_at`;
  const incidents = await sql<{ id: string; title: string; severity: string; next_action: string | null; sensitivity: string; kind: string }[]>`SELECT id, title, severity, next_action, sensitivity, kind FROM cases WHERE kind = 'incident' AND closed_at IS NULL ORDER BY severity`;
  const overdue = await sql<{ id: string; title: string; department: string; deadline: Date; sensitivity: string; kind: string }[]>`SELECT id, title, department, deadline, sensitivity, kind FROM cases WHERE closed_at IS NULL AND deadline < now() ORDER BY deadline LIMIT 10`;
  const integ = await sql<{ id: string; status: string; last_error: string | null; next_action: string | null }[]>`SELECT id, status, last_error, next_action FROM integrations WHERE status = 'failing' AND NOT paused`;
  const recent = await sql<{ id: string; at: Date; actor: string; action: string; result: string; case_id: string | null; resource: string | null }[]>`SELECT id, at, actor, action, result, case_id, resource FROM audit WHERE action NOT IN ('work_order.enqueued') ORDER BY id DESC LIMIT 14`;
  const [cash] = fin ? await sql<{ body: any; as_of: Date; demo: boolean }[]>`SELECT body, as_of, demo FROM financial_snapshots WHERE kind = 'forecast13w' ORDER BY as_of DESC LIMIT 1` : [];
  const caseHref = (id: string) => canOpen(s.role, '/work/x') ? `/work/${id}` : undefined;
  const masked = (c: { title: string; sensitivity: string; kind: string }) => founder || c.sensitivity !== 'restricted' ? c.title : `Restricted ${humanize(c.kind).toLowerCase()} case`;

  const items: Attention[] = [];
  if (f.stale) items.push({ tone: 'bad', icon: 'clock', title: 'Status may be out of date', why: html`The supervisor last reported ${f.supervisorAt ? html`${time(f.supervisorAt)} (${sydney(f.supervisorAt)})` : 'never'}. The office shows the last known state.` });
  for (const d of decisions) items.push({ tone: 'warn', icon: 'decisions', title: d.title, why: html`${humanize(d.kind)} · expires ${time(d.expires_at)}`, href: canOpen(s.role, '/decisions') ? `/decisions#${d.id}` : undefined, action: 'Review' });
  for (const i of incidents) items.push({ tone: ['P0', 'P1'].includes(i.severity) ? 'bad' : 'warn', icon: 'incidents', title: masked(i), why: html`${badge(i.severity)} ${founder || i.sensitivity !== 'restricted' ? i.next_action ?? '' : ''}`, href: caseHref(i.id), action: 'Open', inspect: true });
  for (const a of f.agents.filter((x) => x.state === 'blocked')) items.push({ tone: 'bad', icon: 'alert', title: html`${a.title} is blocked`, why: a.reason, href: canOpen(s.role, '/agents/x') ? `/agents/${a.id}` : undefined, action: 'Investigate', inspect: true });
  for (const i of integ) items.push({ tone: 'bad', icon: 'plug', title: html`${i.id} is failing`, why: i.next_action ?? i.last_error ?? '', href: canOpen(s.role, '/settings') ? '/settings#integrations' : undefined, action: 'Fix' });
  for (const c of overdue) items.push({ tone: 'warn', icon: 'clock', title: masked(c), why: html`${deptName(c.department)} · due ${time(c.deadline)}`, href: caseHref(c.id), action: 'Open', inspect: true });
  for (const [id, d] of f.depts) if (d.state === 'paused') items.push({ tone: 'info', icon: 'pause', title: html`${deptName(id)} is paused`, why: d.why, href: canOpen(s.role, '/departments/x') ? `/departments/${id}` : undefined, action: 'Open' });
  const shown = items.slice(0, 8);

  const working = f.agents.filter((a) => a.state === 'working').length;
  const need = items.filter((i) => i.tone !== 'info').length;
  const services = await sql<{ id: string; status: string; paused: boolean; last_success_at: Date | null }[]>`SELECT id, status, paused, last_success_at FROM integrations WHERE id IN ('studio-readiness','claude-cli','studio-support-source','resend') ORDER BY id`;
  const health = f.stale ? { tone: 'bad', text: 'Status unknown: supervisor silent' } : need ? { tone: items.some((i) => i.tone === 'bad') ? 'bad' : 'warn', text: `${plural(need, 'item')} need you` } : { tone: 'good', text: 'All systems normal' };

  const body = html`
  <div data-region="status">${stats(
    kpi('Company', html`<span class="health t-${health.tone}"><span class="dot" aria-hidden="true"></span>${health.text}</span>`, f.supervisorAt ? html`Supervisor ${time(f.supervisorAt)}` : 'Supervisor never reported'),
    kpi('Working now', html`${working}<span class="of"> of ${f.agents.length}</span>`, `${snap.queued} queued · ${snap.waiting} waiting · ${snap.failed} failed (24 h)`),
    kpi('Decisions', snap.decisions, snap.decisions ? 'waiting for you' : 'nothing waiting', snap.decisions ? 'warn' : ''),
    kpi('Incidents', snap.incidents, `${plural(snap.overdue, 'overdue case')}`, snap.incidents ? 'bad' : ''),
    kpi('AI spend', money(snap.spendMonthCents), html`this month · ${money(snap.spendTodayCents)} in the last 24 h`),
    fin ? kpi('Cash (week 1)', cash ? money(cash.body.periods[0].openingCents) : '—', cash ? html`forecast ${new Date(cash.as_of).toISOString().slice(0, 10)} · placeholder inputs${cash.demo ? ' · demo' : ''}` : 'no forecast yet') : '',
  )}</div>
  <div class="hq">
    <section class="panel floor" aria-labelledby="h-floor">
      <header class="panel-head"><h2 id="h-floor">Office</h2><span class="meta">${f.stale ? html`<span class="pill t-warn">${icon('clock')}Last known · ${f.supervisorAt ? sydney(f.supervisorAt) : 'never'}</span>` : `${DEPARTMENTS.length} departments · ${f.agents.length} agents`}</span></header>
      ${floorToolbar(f)}
      <div data-region="floor"><div class="view view-office">${officeView(f, s)}</div><div class="view view-directory">${directoryView(f, s)}</div></div>
    </section>
    <div class="hq-side">
      ${section('Needs your attention', shown.length ? html`<ul class="attention">${shown.map((i) => html`<li class="att t-${i.tone}">
          <span class="att-icon">${icon(i.icon)}</span><div class="att-body"><p class="att-title">${i.title}</p><p class="att-why">${i.why}</p>
          ${i.href ? html`<a class="btn btn-sm att-act" href="${i.href}" ${i.inspect ? raw('data-inspect') : ''}>${i.action}${icon('chevronRight')}</a>` : ''}</div></li>`)}</ul>${items.length > shown.length ? html`<p class="more">${items.length - shown.length} more · <a href="/work">see all work</a></p>` : ''}`
        : emptyState('Nothing needs you right now.', 'Decisions, blocked agents, failing integrations and overdue cases appear here.'), need ? `${need} need you${items.length > need ? ` · ${items.length - need} FYI` : ''}` : '', { region: 'attention', id: 'attention' })}
      ${section('Services', html`<ul class="services">${services.map((v) => html`<li>${icon('plug')}<span class="svc-name">${v.id}</span>${badge(v.paused ? 'paused' : v.status)}<span class="dim">${v.last_success_at ? html`ok ${time(v.last_success_at)}` : 'never succeeded'}</span></li>`)}</ul>`, canOpen(s.role, '/settings') ? html`<a href="/settings#integrations">Integrations</a>` : '', { region: 'services', id: 'services' })}
      ${section('Activity', activityFeed(recent, s), canOpen(s.role, '/audit') ? html`<a href="/audit">Audit log</a>` : '', { region: 'activity', id: 'activity' })}
    </div>
  </div>`;
  return { body, subtitle: html`${f.stale ? 'Last known state' : 'Live'} · as of ${sydney(new Date())} Sydney` };
}

// ---------------------------------------------------------------- agent inspector

export async function agentPage(sql: Sql, s: Session, id: string): Promise<{ body: Raw; subtitle: Raw; actions: Raw } | null> {
  const [r] = await sql<{ id: string; department_id: string; title: string; tier: string; seniority: string; specialty: string; tools: string[]; paused: boolean; last_heartbeat: Date | null }[]>`SELECT * FROM roles WHERE id = ${id}`;
  if (!r) return null;
  const f = await floor(sql, s);
  const a = f.agents.find((x) => x.id === id)!;
  const routing = await getSetting<Record<string, { provider: string; model: string }[]>>(sql, 'routing', (await import('./agents.ts')).DEFAULT_ROUTING);
  const queue = await sql<{ id: string; kind: string; status: string; wait_reason: string | null; last_error: string | null; created_at: Date; case_id: string | null; attempts: number }[]>`
    SELECT id, kind, status, wait_reason, last_error, created_at, case_id, attempts FROM work_orders WHERE role = ${id} AND status IN ('queued','leased','waiting','blocked','failed') ORDER BY status = 'leased' DESC, created_at DESC LIMIT 20`;
  const recent = await sql<{ id: string; at: Date; actor: string; action: string; result: string; case_id: string | null; resource: string | null }[]>`SELECT id, at, actor, action, result, case_id, resource FROM audit WHERE actor = ${id} ORDER BY id DESC LIMIT 12`;
  const perf = await sql<{ runs: number; ok: number; cost: number }[]>`SELECT count(*)::int runs, count(*) FILTER (WHERE r.outcome='succeeded')::int ok, COALESCE(sum(r.cost_cents),0)::int cost FROM runs r JOIN work_orders w ON w.id = r.work_order_id WHERE w.role = ${id} AND r.started_at > now() - interval '30 days'`;
  const founder = s.role === 'founder';
  const models = r.tier === 'rules' ? 'Application code (no model)' : (routing[r.tier] ?? []).map((c) => `${c.provider}/${c.model}`).join(' → ') || 'no candidates configured';
  const body = html`
  <div class="agent-hero">${avatar(id, 64, r.title)}<div><p class="agent-state">${statePill(a.state, f.stale)}</p><p class="agent-reason">${a.reason}</p></div></div>
  ${a.task ? section('Current assignment', html`<dl class="facts"><div><dt>Task</dt><dd>${humanize(a.task.kind)}</dd></div>${a.task.caseId ? html`<div><dt>Case</dt><dd>${canOpen(s.role, '/work/x') ? html`<a href="/work/${a.task.caseId}">${a.task.caseTitle ?? 'Restricted case'}</a>` : a.task.caseTitle ?? 'Restricted case'}</dd></div>` : ''}
      <div><dt>Mission</dt><dd>${a.task.mission || '—'}</dd></div><div><dt>Worker process</dt><dd><code>${a.task.worker ?? '—'}</code></dd></div><div><dt>Since</dt><dd>${time(a.task.since)}</dd></div></dl>`) : ''}
  ${a.state === 'blocked' && a.blockedOrder && founder ? callout(html`<p><strong>Next step:</strong> ${a.blockedOrder.caseId ? html`open the <a href="/work/${a.blockedOrder.caseId}">related case</a> to see the evidence, then retry` : 'retry'} once the cause is fixed.</p>${form(s, `/work-orders/${a.blockedOrder.id}/retry`, '', 'Retry task', '', { icon: 'retry', confirm: `Retry this ${a.title} task with a fresh attempt budget?` })}`, 'bad', 'alert') : ''}
  ${section('Profile', html`<dl class="facts">
    <div><dt>Department</dt><dd>${canOpen(s.role, '/departments/x') ? html`<a href="/departments/${r.department_id}">${deptName(r.department_id)}</a>` : deptName(r.department_id)}</dd></div>
    <div><dt>Role</dt><dd>${r.title}${r.seniority !== 'n/a' ? ` · ${r.seniority}` : ''} ${idChip(r.id, r.id)}</dd></div>
    <div><dt>Model routing</dt><dd>${humanize(r.tier)} tier: ${models}</dd></div>
    <div><dt>Last run</dt><dd>${a.lastRun ? html`${a.lastRun.provider ? `${a.lastRun.provider}/${a.lastRun.model}` : 'rules'} · ${badge(a.lastRun.outcome)} · ${time(a.lastRun.at)}` : 'No runs yet'}</dd></div>
    <div><dt>Last heartbeat</dt><dd>${time(r.last_heartbeat)}</dd></div>
    <div><dt>Runs on</dt><dd>${a.workerKind === 'coding' ? 'Coding worker (isolated)' : 'Department worker'} · ${f.workersLive[a.workerKind]?.live ?? 0} live</dd></div>
    <div><dt>30 days</dt><dd>${perf[0]!.runs ? `${perf[0]!.ok}/${perf[0]!.runs} runs succeeded · ${money(perf[0]!.cost)}` : 'No runs in 30 days'}</dd></div>
    <div><dt>Tools</dt><dd class="tags">${r.tools.map((t) => html`<code class="tag">${t}</code>`)}</dd></div></dl>`)}
  ${section('Tasks', table(queue, [['Task', (w) => html`${humanize(w.kind)}${w.case_id && canOpen(s.role, '/work/x') ? html` · <a href="/work/${w.case_id}">case</a>` : ''}`], ['Status', (w) => badge(w.status)], ['Detail', (w) => w.wait_reason ?? w.last_error?.slice(0, 160) ?? `attempt ${w.attempts}`], ['Age', (w) => time(w.created_at)],
    ['', (w) => founder ? html`<div class="row-actions">${['failed', 'blocked'].includes(w.status) ? form(s, `/work-orders/${w.id}/retry`, '', 'Retry', '', { icon: 'retry' }) : ''}${w.status !== 'failed' ? form(s, `/work-orders/${w.id}/cancel`, '', 'Cancel', 'btn-ghost', { confirm: `Cancel this ${humanize(w.kind)} task? Running work receives cancellation.` }) : ''}</div>` : '']], 'No open tasks for this agent.'))}
  ${section('Recent activity', activityFeed(recent, s))}
  ${callout(html`Agents do not take direct messages. To ask about or redirect this work, talk to the <strong>${deptName(r.department_id)}</strong> advisor, which answers from current records.`, 'info', 'chat')}`;
  const actions = html`${canOpen(s.role, '/departments/x') ? html`<a class="btn btn-primary" href="/departments/${r.department_id}?tab=chat#composer">${icon('chat')}Ask the ${deptName(r.department_id)} advisor</a>` : ''}
    ${founder ? form(s, `/roles/${id}/${r.paused ? 'resume' : 'pause'}`, '', r.paused ? 'Resume role' : 'Pause role', '', { icon: r.paused ? 'play' : 'pause', confirm: r.paused ? `Resume ${r.title}? It can claim work again.` : `Pause ${r.title}? It stops claiming new work; its queued work is kept.` }) : ''}`;
  return { body, subtitle: html`${deptName(r.department_id)} · ${r.tier === 'rules' ? 'automated' : `${humanize(r.tier)} tier`}`, actions };
}
