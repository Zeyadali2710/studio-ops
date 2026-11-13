/**
 * Dashboard pages (spec §14; founder requirement M4). Every page reads live
 * backend state; every KPI names its window, as-of time and source; demo
 * fixtures are labelled. Authorization happens in server.ts before a page
 * runs; restricted case data is shown only to the founder.
 */
import type { Sql } from './db.ts';
import { getSetting } from './db.ts';
import type { Session } from './auth.ts';
import { html, raw, table, kpi, section, badge, money, time, short, form, json, demo, type Raw } from './ui.ts';
import { DEPARTMENTS, SCHEDULES, SUBSCRIPTIONS, KIND_DEPARTMENT } from './org.ts';
import { budgetStatus, type BudgetStatus } from './policy.ts';
import { companySnapshot } from './departments.ts';
import { candidates } from './agents.ts';

type Q = Record<string, string | undefined>;
const asOf = () => `as of ${new Date().toLocaleTimeString('en-AU', { timeZone: 'Australia/Sydney', hour: '2-digit', minute: '2-digit' })} Sydney`;
const caseLink = (id: string, title?: string) => html`<a href="/work/${id}">${title ?? short(id)}</a>`;

// ---------------------------------------------------------------- department state (M4: explain why)

export interface DeptState { state: 'working' | 'waiting' | 'paused' | 'unavailable' | 'idle' | 'queued'; why: string }

export async function departmentStates(sql: Sql): Promise<Map<string, DeptState & { counts: Record<string, number>; budget: BudgetStatus; costMonth: number; heartbeat: Date | null }>> {
  const counts = await sql<{ department: string; queued: number; leased: number; waiting: number; blocked: number; failed: number }[]>`
    SELECT department, count(*) FILTER (WHERE status='queued' AND not_before <= now())::int queued, count(*) FILTER (WHERE status='leased')::int leased,
           count(*) FILTER (WHERE status='waiting')::int waiting, count(*) FILTER (WHERE status='blocked')::int blocked,
           count(*) FILTER (WHERE status='failed' AND finished_at > now() - interval '7 days')::int failed FROM work_orders GROUP BY department`;
  const current = await sql<{ department: string; kind: string; mission: string; case_id: string | null }[]>`SELECT DISTINCT ON (department) department, kind, mission, case_id FROM work_orders WHERE status = 'leased' ORDER BY department, updated_at DESC`;
  const waits = await sql<{ department: string; wait_reason: string }[]>`SELECT DISTINCT ON (department) department, wait_reason FROM work_orders WHERE status IN ('waiting','blocked') ORDER BY department, updated_at DESC`;
  const deferred = await sql<{ department: string; not_before: Date; last_error: string | null }[]>`SELECT DISTINCT ON (department) department, not_before, last_error FROM work_orders WHERE status = 'queued' AND not_before > now() ORDER BY department, not_before`;
  const depts = await sql<{ id: string; paused: boolean; pause_reason: string | null }[]>`SELECT id, paused, pause_reason FROM departments`;
  const hbs = await sql<{ department: string; at: Date }[]>`SELECT department, at FROM heartbeats WHERE component LIKE 'dept:%'`;
  const [{ live, last }] = await sql<{ live: number; last: Date | null }[]>`SELECT count(*) FILTER (WHERE last_heartbeat > now() - interval '2 minutes' AND status <> 'gone')::int live, max(last_heartbeat) last FROM workers WHERE kind = 'department'`;
  const globalPause = await getSetting(sql, 'pause.global', false);
  const cost = await sql<{ department: string; c: number }[]>`SELECT w.department, COALESCE(sum(r.cost_cents),0)::int c FROM runs r JOIN work_orders w ON w.id = r.work_order_id WHERE r.started_at > date_trunc('month', now()) GROUP BY 1`;
  const next = await sql<{ department: string; workflow: string; next_run_at: Date }[]>`SELECT DISTINCT ON (department) department, workflow, next_run_at FROM schedules WHERE enabled ORDER BY department, next_run_at`;
  const out = new Map();
  for (const d of DEPARTMENTS) {
    const c = counts.find((x) => x.department === d.id) ?? { queued: 0, leased: 0, waiting: 0, blocked: 0, failed: 0 };
    const p = depts.find((x) => x.id === d.id)!;
    const budget = await budgetStatus(sql, d.id);
    const n = next.find((x) => x.department === d.id);
    let s: DeptState;
    if (globalPause) s = { state: 'paused', why: 'Global pause is on: no new claims or side effects; monitoring and the emergency channel continue.' };
    else if (p.paused) s = { state: 'paused', why: `Paused by the founder${p.pause_reason ? `: ${p.pause_reason}` : ''}. Queued work is kept.` };
    else if (budget.level === 'paused') s = { state: 'paused', why: `Budget cap reached (${money(budget.reservedCents + budget.actualCents)} of ${money(budget.capCents)}): new model spending is blocked; rules-tier work continues.` };
    else if (c.leased > 0) { const w = current.find((x) => x.department === d.id)!; s = { state: 'working', why: `Working on ${w.kind}${w.mission ? `: ${w.mission.split('\n')[0]!.slice(0, 90)}` : ''}` }; }
    else if (live === 0) s = { state: 'unavailable', why: `No live worker process (last worker heartbeat ${last ? new Date(last).toISOString() : 'never'}). Queued work (${c.queued}) resumes when the service restarts.` };
    else if (c.queued > 0) s = { state: 'queued', why: `${c.queued} item(s) ready; a worker will claim them shortly.` };
    else if (c.waiting + c.blocked > 0) s = { state: 'waiting', why: `Waiting: ${waits.find((x) => x.department === d.id)?.wait_reason ?? 'dependency'}` };
    else if (deferred.find((x) => x.department === d.id)) { const f = deferred.find((x) => x.department === d.id)!; s = { state: 'waiting', why: `Retry scheduled ${new Date(f.not_before).toISOString()}${f.last_error ? ` after: ${f.last_error.slice(0, 120)}` : ''}` }; }
    else s = { state: 'idle', why: `Idle: queue empty.${n ? ` Next scheduled: ${n.workflow} at ${new Date(n.next_run_at).toLocaleString('en-AU', { timeZone: 'Australia/Sydney' })} Sydney.` : ''}` };
    out.set(d.id, { ...s, counts: c, budget, costMonth: cost.find((x) => x.department === d.id)?.c ?? 0, heartbeat: hbs.find((h) => h.department === d.id)?.at ?? null });
  }
  return out;
}

// ---------------------------------------------------------------- pages

export async function overview(sql: Sql, s: Session): Promise<Raw> {
  const snap = await companySnapshot(sql);
  const states = await departmentStates(sql);
  const incidents = await sql<{ id: string; title: string; severity: string; updated_at: Date }[]>`SELECT id, title, severity, updated_at FROM cases WHERE kind = 'incident' AND closed_at IS NULL ORDER BY severity`;
  const decisions = await sql<{ id: string; title: string; kind: string; expires_at: Date }[]>`SELECT id, title, kind, expires_at FROM decisions WHERE status = 'pending' ORDER BY created_at`;
  const overdue = await sql<{ id: string; title: string; department: string; deadline: Date }[]>`SELECT id, title, department, deadline FROM cases WHERE closed_at IS NULL AND deadline < now() ORDER BY deadline LIMIT 10`;
  const recent = await sql<{ at: Date; actor: string; action: string; result: string; case_id: string | null }[]>`SELECT at, actor, action, result, case_id FROM audit WHERE action NOT LIKE 'work_order.enqueued' ORDER BY id DESC LIMIT 15`;
  const health = await sql<{ id: string; status: string; last_success_at: Date | null; last_error: string | null }[]>`SELECT id, status, last_success_at, last_error FROM integrations WHERE id IN ('studio-readiness','claude-cli','studio-support-source','resend')`;
  const [cash] = await sql<{ body: any; as_of: Date; demo: boolean }[]>`SELECT body, as_of, demo FROM financial_snapshots WHERE kind = 'forecast13w' ORDER BY as_of DESC LIMIT 1`;
  const [sup] = await sql<{ at: Date }[]>`SELECT at FROM heartbeats WHERE component = 'supervisor'`;
  const fresh = sup && Date.now() - new Date(sup.at).getTime() < 120_000;
  const workingDepts = [...states.values()].filter((x) => x.state === 'working').length;
  const showFin = s.role === 'founder' || s.role === 'accountant';
  return html`
  <p class="explain">${fresh ? html`Supervisor heartbeat ${time(sup!.at)}: information is fresh.` : html`<strong>Supervisor heartbeat ${sup ? time(sup.at) : 'never recorded'}: figures may be stale.</strong> Workers resume from the database when the service restarts.`}</p>
  <div class="grid">
    ${kpi('Open incidents', snap.incidents, `cases.kind=incident · ${asOf()}`)}
    ${kpi('Decisions waiting', snap.decisions, 'decisions.status=pending')}
    ${kpi('Overdue cases', snap.overdue, 'deadline passed, open')}
    ${kpi('Active work', `${snap.running} running · ${snap.queued} queued`, `${workingDepts} department(s) working · work_orders`)}
    ${kpi('Waiting / blocked', snap.waiting, 'decision, budget or dependency')}
    ${kpi('Failed (24h)', snap.failed, 'work orders out of retries')}
    ${kpi('AI spend today', money(snap.spendTodayCents), 'runs.cost_cents, last 24h')}
    ${kpi('AI spend this month', money(snap.spendMonthCents), 'runs.cost_cents, calendar month')}
    ${showFin ? kpi('Cash (13-week start)', cash ? money(cash.body.periods[0].openingCents) : '—', cash ? `forecast13w ${cash.demo ? 'demo ' : ''}snapshot ${new Date(cash.as_of).toISOString().slice(0, 10)}; placeholder inputs` : 'no forecast yet') : ''}
  </div>
  <div class="cols">
    ${section('Needs your attention', table(decisions, [['Decision', (d) => html`<a href="/decisions#${d.id}">${d.title}</a>`], ['Kind', (d) => d.kind], ['Expires', (d) => time(d.expires_at)]], 'No decisions waiting.'), html`<a href="/decisions">all decisions</a>`)}
    ${section('Open incidents', table(incidents, [['Incident', (i) => caseLink(i.id, i.title)], ['Severity', (i) => badge(i.severity)], ['Updated', (i) => time(i.updated_at)]], 'No open incidents.'))}
  </div>
  ${section('Departments', table([...states].map(([id, v]) => ({ id, ...v })), [
    ['Department', (d) => html`<a href="/departments/${d.id}">${DEPARTMENTS.find((x) => x.id === d.id)!.name}</a>`], ['State', (d) => badge(d.state)], ['Why', (d) => d.why],
    ['Backlog', (d) => d.counts.queued + d.counts.waiting + d.counts.blocked], ['Spend (month)', (d) => money(d.costMonth)]]), asOf())}
  <div class="cols">
    ${section('Service health', table(health, [['Integration', (h) => h.id], ['Status', (h) => badge(h.status)], ['Last success', (h) => time(h.last_success_at)], ['Last error', (h) => h.last_error ?? '']]), 'integrations register')}
    ${section('Overdue', table(overdue, [['Case', (c) => caseLink(c.id, c.title)], ['Dept', (c) => c.department], ['Due', (c) => time(c.deadline)]], 'Nothing overdue.'))}
  </div>
  ${section('Latest changes', table(recent, [['When', (r) => time(r.at)], ['Actor', (r) => r.actor], ['Action', (r) => r.action], ['Result', (r) => badge(r.result)], ['Case', (r) => r.case_id ? caseLink(r.case_id) : '']]), 'audit log')}`;
}

export async function departments(sql: Sql): Promise<Raw> {
  const states = await departmentStates(sql);
  return section('All departments', table(DEPARTMENTS, [
    ['Department', (d) => html`<a href="/departments/${d.id}">${d.name}</a>`], ['Lead', (d) => d.lead], ['Owner', (d) => d.owner],
    ['State', (d) => badge(states.get(d.id)!.state)], ['Explanation', (d) => states.get(d.id)!.why], ['Heartbeat', (d) => time(states.get(d.id)!.heartbeat)],
    ['Backlog', (d) => { const c = states.get(d.id)!.counts; return `${c.queued} queued · ${c.waiting + c.blocked} waiting · ${c.failed} failed (7d)`; }],
    ['Budget', (d) => { const b = states.get(d.id)!.budget; return html`${money(b.actualCents)} spent · ${money(b.reservedCents)} reserved of ${money(b.capCents)} ${badge(b.level)}`; }],
  ]), asOf());
}

export async function department(sql: Sql, s: Session, id: string): Promise<Raw | null> {
  const d = DEPARTMENTS.find((x) => x.id === id);
  if (!d) return null;
  const st = (await departmentStates(sql)).get(id)!;
  const roles = await sql<{ id: string; title: string; tier: string; tools: string[]; paused: boolean; last_heartbeat: Date | null }[]>`SELECT id, title, tier, tools, paused, last_heartbeat FROM roles WHERE department_id = ${id} ORDER BY id`;
  const policies = await sql<{ id: string; name: string; version: number; status: string; autonomy: string; tools: string[]; limits: any }[]>`SELECT id, name, version, status, autonomy, tools, limits FROM policies WHERE (${id} = ANY(departments) OR '*' = ANY(departments)) AND status IN ('active','proposed') ORDER BY status, name`;
  const queue = await sql<{ id: string; kind: string; status: string; wait_reason: string | null; last_error: string | null; created_at: Date; case_id: string | null; attempts: number }[]>`
    SELECT id, kind, status, wait_reason, last_error, created_at, case_id, attempts FROM work_orders WHERE department = ${id} AND status IN ('queued','leased','waiting','blocked','failed') ORDER BY status, priority, created_at LIMIT 40`;
  const scheds = await sql<{ id: string; workflow: string; cadence: string; next_run_at: Date | null; last_run_at: Date | null; last_result: string | null }[]>`SELECT id, workflow, cadence, next_run_at, last_run_at, last_result FROM schedules WHERE department = ${id}`;
  const blockers = await sql<{ id: string; title: string; next_action: string | null }[]>`SELECT id, title, next_action FROM cases WHERE department = ${id} AND status IN ('blocked','escalated','needs_scope') AND closed_at IS NULL`;
  const objectives = await sql<{ id: string; title: string; status: string }[]>`SELECT id, title, status FROM objectives WHERE owner_dept = ${id}`;
  const chat = await sql<{ id: string; author: string; body: string; at: Date; command: any }[]>`SELECT id, author, body, at, command FROM chat_messages WHERE department = ${id} ORDER BY id DESC LIMIT 20`;
  const subs = Object.entries(SUBSCRIPTIONS).filter(([, kinds]) => kinds.some((k) => KIND_DEPARTMENT[k] === id || k.startsWith('handoff.'))).map(([e, k]) => `${e} → ${k.join(', ')}`);
  const founder = s.role === 'founder';
  return html`
  <p class="explain">${badge(st.state)} ${st.why}</p>
  <div class="grid">
    ${kpi('Queued', st.counts.queued, 'ready now')}${kpi('Waiting / blocked', st.counts.waiting + st.counts.blocked, 'decision, budget or dependency')}${kpi('Failed (7 days)', st.counts.failed, 'out of retries')}
    ${kpi('Spend this month', money(st.costMonth), `cap ${money(st.budget.capCents)} · ${Math.round(st.budget.ratio * 100)}% incl. reservations`)}${kpi('Heartbeat', st.heartbeat ? time(st.heartbeat) : '—', 'supervisor writes every 30s')}
  </div>
  <p>${d.charter} Owner: ${d.owner}. Lead: ${d.lead}.</p>
  ${founder ? form(s, `/departments/${id}/${st.state === 'paused' ? 'resume' : 'pause'}`, '', st.state === 'paused' ? 'Resume department' : 'Pause department') : ''}
  <div class="cols">
    ${section('Advisor chat', html`<div class="chat">${[...chat].reverse().map((m) => html`<div class="msg ${m.author.includes('.') ? '' : 'me'}"><span class="meta">${m.author} · ${time(m.at)}</span>\n${m.body}${m.command?.state === 'proposed' && founder ? html`\n${form(s, `/chat/${m.id}/confirm`, '', 'Confirm and run', 'primary')}` : m.command ? html` ${badge(m.command.state)}` : ''}</div>`)}</div>
      ${founder ? html`<form method="post" action="/departments/${id}/chat"><input type="hidden" name="csrf" value="${s.csrf}"><label for="q" class="hint">Ask the ${d.name} advisor. Answers cite records; actions become previews you confirm.</label><textarea id="q" name="body" required placeholder="What is blocking launch?"></textarea><button class="primary">Send</button></form>` : ''}`, 'answers come from current records')}
    ${section('Queue', table(queue, [['Work', (w) => html`${w.kind}${w.case_id ? html` · ${caseLink(w.case_id)}` : ''}`], ['Status', (w) => badge(w.status)], ['Detail', (w) => w.wait_reason ?? w.last_error?.slice(0, 160) ?? `attempt ${w.attempts}`], ['Age', (w) => time(w.created_at)],
      ['', (w) => founder ? html`${['failed', 'blocked'].includes(w.status) ? form(s, `/work-orders/${w.id}/retry`, '', 'Retry') : ''}${w.status !== 'failed' ? form(s, `/work-orders/${w.id}/cancel`, '', 'Cancel') : ''}` : '']], 'Queue empty.'))}
  </div>
  <div class="cols">
    ${section('Schedules', table(scheds, [['Workflow', (x) => x.workflow], ['Cadence', (x) => x.cadence], ['Next run', (x) => time(x.next_run_at)], ['Last', (x) => html`${time(x.last_run_at)} ${x.last_result ?? ''}`]], 'No schedules.'), 'Australia/Sydney')}
    ${section('Blockers', table(blockers, [['Case', (c) => caseLink(c.id, c.title)], ['Next action', (c) => c.next_action]], 'No blockers.'))}
  </div>
  ${section('Permissions', table(policies, [['Policy', (p) => `${p.name}@${p.version}`], ['Status', (p) => badge(p.status)], ['Autonomy', (p) => p.autonomy], ['Tools', (p) => p.tools.join(', ')], ['Limits', (p) => Object.keys(p.limits ?? {}).length ? JSON.stringify(p.limits) : '']]), 'policies table; enforced in application code')}
  <div class="cols">
    ${section('Employees', table(roles, [['Role', (r) => html`<a href="/agents#${r.id}">${r.title}</a>`], ['Tier', (r) => r.tier], ['Tools', (r) => r.tools.join(', ')], ['Last active', (r) => time(r.last_heartbeat)], ['State', (r) => badge(r.paused ? 'paused' : 'active')]]))}
    ${section('Event subscriptions', subs.length ? html`<ul>${subs.map((x) => html`<li><code>${x}</code></li>`)}</ul>` : html`<p class="empty">Schedules only.</p>`, html`Objectives: ${objectives.length ? objectives.map((o) => `${o.title} (${o.status})`).join('; ') : 'none'}`)}
  </div>`;
}

export async function work(sql: Sql, q: Q, s: Session): Promise<Raw> {
  const rows = await sql<{ id: string; title: string; kind: string; department: string; owner: string; status: string; severity: string; source: string; created_at: Date; next_action: string | null; demo: boolean; sensitivity: string }[]>`
    SELECT id, title, kind, department, owner, status, severity, source, created_at, next_action, demo, sensitivity FROM cases
     WHERE (${q.department ?? null}::text IS NULL OR department = ${q.department ?? null}) AND (${q.status ?? null}::text IS NULL OR status = ${q.status ?? null})
       AND (${q.severity ?? null}::text IS NULL OR severity = ${q.severity ?? null}) AND (${q.source ?? null}::text IS NULL OR source LIKE ${(q.source ?? '') + '%'})
       AND (${q.owner ?? null}::text IS NULL OR owner = ${q.owner ?? null}) AND (${q.open ?? '1'} = '0' OR closed_at IS NULL)
     ORDER BY severity, created_at DESC LIMIT 200`;
  const sel = (name: string, opts: string[]) => html`<label>${name} <select name="${name}"><option value="">any</option>${opts.map((o) => html`<option ${q[name] === o ? raw('selected') : ''}>${o}</option>`)}</select></label>`;
  return html`<form class="filters" method="get">${sel('department', DEPARTMENTS.map((d) => d.id))}${sel('severity', ['P0', 'P1', 'P2', 'P3'])}${sel('status', ['open', 'triaged', 'scheduled', 'in_review', 'waiting_files', 'escalated', 'blocked', 'done', 'rejected'])}
    <label>Owner <input name="owner" value="${q.owner ?? ''}" size="14"></label><label>Source <input name="source" value="${q.source ?? ''}" size="14"></label>${sel('open', ['1', '0'])}<button>Filter</button></form>
  ${section(`Cases (${rows.length})`, table(rows, [['Case', (c) => html`${caseLink(c.id, s.role !== 'founder' && c.sensitivity === 'restricted' ? `[restricted] ${c.kind}` : c.title)} ${demo(c.demo)}`], ['Dept', (c) => c.department], ['Owner', (c) => c.owner], ['Status', (c) => badge(c.status)], ['Risk', (c) => badge(c.severity)],
    ['Source', (c) => c.source], ['Age', (c) => time(c.created_at)], ['Next action', (c) => c.next_action ?? '']], 'No cases match.'), asOf())}`;
}

export async function caseDetail(sql: Sql, s: Session, id: string): Promise<Raw | null> {
  const [c] = await sql<any[]>`SELECT * FROM cases WHERE id = ${id}`;
  if (!c) return null;
  const restricted = c.sensitivity === 'restricted' && s.role !== 'founder';
  const events = await sql<{ at: Date; actor: string; kind: string; body: any }[]>`SELECT at, actor, kind, body FROM case_events WHERE case_id = ${id} ORDER BY at`;
  const wos = await sql<{ id: string; kind: string; status: string; role: string; attempts: number; last_error: string | null; wait_reason: string | null; result: any }[]>`SELECT id, kind, status, role, attempts, last_error, wait_reason, result FROM work_orders WHERE case_id = ${id} ORDER BY created_at`;
  const runs = await sql<{ worker_id: string; provider: string | null; model: string | null; outcome: string | null; cost_cents: number; started_at: Date; kind: string }[]>`SELECT r.worker_id, r.provider, r.model, r.outcome, r.cost_cents, r.started_at, w.kind FROM runs r JOIN work_orders w ON w.id = r.work_order_id WHERE w.case_id = ${id} ORDER BY r.started_at`;
  const decisions = await sql<{ id: string; title: string; status: string; impact: string }[]>`SELECT id, title, status, impact FROM decisions WHERE case_id = ${id}`;
  const policyAudit = await sql<{ at: Date; action: string; result: string; policy: string | null; detail: any }[]>`SELECT at, action, result, policy, detail FROM audit WHERE case_id = ${id} AND action LIKE 'tool.%' ORDER BY at`;
  const artifacts = await sql<{ id: string; kind: string; sha256: string; bytes: number; created_at: Date }[]>`SELECT id, kind, sha256, bytes, created_at FROM artifacts WHERE case_id = ${id} ORDER BY created_at`;
  const handoffs = await sql<{ id: string; from_dept: string; to_dept: string; status: string; reason: string | null; child_case: string | null; parent_case: string }[]>`SELECT id, from_dept, to_dept, status, reason, child_case, parent_case FROM handoffs WHERE parent_case = ${id} OR child_case = ${id}`;
  const releases = await sql<{ id: string; commit_sha: string; status: string; environment: string; target: string }[]>`SELECT id, commit_sha, status, environment, target FROM releases WHERE case_id = ${id}`;
  const messages = await sql<{ idempotency_key: string; state: string; provider_ref: string | null; payload: any }[]>`SELECT idempotency_key, state, provider_ref, payload FROM actions WHERE case_id = ${id} ORDER BY created_at`;
  const cost = runs.reduce((a, r) => a + r.cost_cents, 0);
  const founder = s.role === 'founder';
  return html`
  <p>${badge(c.status)} ${badge(c.severity)} ${c.kind} · ${c.department} · owner <strong>${c.owner}</strong> ${demo(c.demo)} ${c.sensitivity === 'restricted' ? badge('restricted') : ''}</p>
  <p class="explain"><strong>Next action:</strong> ${c.next_action ?? 'none'}${c.deadline ? html` · due ${time(c.deadline)}` : ''}</p>
  ${founder ? html`<p>${form(s, `/cases/${id}/assign`, html`<input name="owner" placeholder="role id" size="18" required>`, 'Assign')}
     ${c.kind === 'eng_proposal' && !c.closed_at ? form(s, `/cases/${id}/reject`, html`<input name="reason" placeholder="reason" required>`, 'Reject proposal') : ''}
     ${form(s, `/cases/${id}/link`, html`<input name="other" placeholder="case id" size="10" required>`, 'Link case')}</p>` : ''}
  <div class="grid">${kpi('Cost', money(cost), `${runs.length} run(s)`)}${kpi('Work orders', wos.length, 'durable steps')}${kpi('Parent', c.parent_id ? caseLink(c.parent_id) : '—', `hop ${c.hop_count}`)}${kpi('Opened', time(c.created_at), c.source)}</div>
  <div class="cols">
    ${section('Chronology', html`<ul class="timeline">${events.map((e) => html`<li><span class="meta">${time(e.at)} · ${e.actor}</span> <strong>${e.kind}</strong>${Object.keys(e.body ?? {}).length && !restricted ? html`<details><summary class="meta">details</summary>${json(e.body)}</details>` : ''}</li>`)}</ul>`)}
    ${section('Evidence', html`${restricted ? html`<p class="empty">Restricted evidence: founder only.</p>` : json({ summary: c.summary, ...c.data })}
      ${table(artifacts, [['Artifact', (a) => html`<a href="/artifacts/${a.id}">${a.kind}</a>`], ['sha256', (a) => a.sha256.slice(0, 12)], ['Size', (a) => `${a.bytes} B`], ['When', (a) => time(a.created_at)]], 'No artifacts.')}`)}
  </div>
  <div class="cols">
    ${section('Work orders and runs', html`${table(wos, [['Kind', (w) => w.kind], ['Role', (w) => w.role], ['Status', (w) => badge(w.status)], ['Detail', (w) => w.wait_reason ?? w.last_error?.slice(0, 200) ?? w.result?.summary ?? '']])}
      ${table(runs, [['Step', (r) => r.kind], ['Worker', (r) => r.worker_id], ['Model', (r) => r.provider ? `${r.provider}/${r.model}` : 'rules'], ['Outcome', (r) => badge(r.outcome)], ['Cost', (r) => money(r.cost_cents)], ['When', (r) => time(r.started_at)]], 'No runs.')}`)}
    ${section('Policy decisions', html`${table(policyAudit, [['When', (p) => time(p.at)], ['Tool', (p) => p.action.slice(5)], ['Result', (p) => badge(p.result)], ['Policy', (p) => p.policy ?? p.detail?.reason ?? '']], 'No tool calls.')}
      ${table(decisions, [['Founder decision', (d) => html`<a href="/decisions#${d.id}">${d.title}</a>`], ['Status', (d) => badge(d.status)], ['Impact', (d) => d.impact]], '')}`)}
  </div>
  <div class="cols">
    ${section('Handoffs and links', table(handoffs, [['From → to', (h) => `${h.from_dept} → ${h.to_dept}`], ['Status', (h) => badge(h.status)], ['Linked', (h) => h.child_case && h.child_case !== id ? caseLink(h.child_case) : caseLink(h.parent_case)], ['Reason', (h) => h.reason ?? '']], 'No handoffs.'))}
    ${section('Releases and messages', html`${table(releases, [['Release', (r) => html`<a href="/releases#${r.id}">${short(r.id)}</a>`], ['Commit', (r) => r.commit_sha.slice(0, 8)], ['Env', (r) => r.environment], ['Target', (r) => r.target], ['Status', (r) => badge(r.status)]], 'No releases.')}
      ${table(messages, [['Message', (m) => m.idempotency_key], ['State', (m) => badge(m.state)], ['Delivery', (m) => m.provider_ref?.startsWith('journal:') ? 'recorded, not delivered (provider not configured)' : m.provider_ref ?? '']], '')}`)}
  </div>`;
}

export async function agents(sql: Sql, s: Session): Promise<Raw> {
  const roles = await sql<{ id: string; department_id: string; title: string; tier: string; seniority: string; specialty: string; tools: string[]; paused: boolean; last_heartbeat: Date | null }[]>`SELECT * FROM roles ORDER BY department_id, id`;
  const routing = await getSetting<Record<string, { provider: string; model: string }[]>>(sql, 'routing', (await import('./agents.ts')).DEFAULT_ROUTING);
  const score = new Map((await getSetting<{ role: string; runs: number; ok: number; cost: number; invalid: number }[]>(sql, 'scorecards', [])).map((x) => [x.role, x]));
  const live = await sql<{ role: string; runs: number; ok: number; cost: number }[]>`SELECT w.role, count(*)::int runs, count(*) FILTER (WHERE r.outcome='succeeded')::int ok, COALESCE(sum(r.cost_cents),0)::int cost FROM runs r JOIN work_orders w ON w.id = r.work_order_id WHERE r.started_at > now() - interval '30 days' GROUP BY w.role`;
  const workers = await sql<{ id: string; kind: string; host: string; status: string; current_work_order: string | null; last_heartbeat: Date }[]>`SELECT id, kind, host, status, current_work_order, last_heartbeat FROM workers WHERE last_heartbeat > now() - interval '1 hour' ORDER BY last_heartbeat DESC LIMIT 20`;
  const health = await sql<{ provider: string; status: string; until: Date | null; last_error: string | null }[]>`SELECT provider, status, until, last_error FROM provider_health`;
  return html`
  ${section('Worker processes', table(workers, [['Worker', (w) => w.id], ['Kind', (w) => w.kind], ['State', (w) => badge(Date.now() - new Date(w.last_heartbeat).getTime() > 120_000 && w.status !== 'gone' ? 'unavailable' : w.status)], ['Current', (w) => w.current_work_order ? short(w.current_work_order) : '—'], ['Heartbeat', (w) => time(w.last_heartbeat)]], 'No worker has started yet.'), asOf())}
  ${section('Provider health', table(health, [['Provider', (h) => h.provider], ['Status', (h) => badge(h.status)], ['Until', (h) => time(h.until)], ['Last error', (h) => h.last_error?.slice(0, 120) ?? '']], 'No provider has been called yet.'))}
  ${section('Role registry', table(roles, [
    ['Role', (r) => html`<span id="${r.id}">${r.title}</span><div class="meta">${r.id}</div>`], ['Dept', (r) => r.department_id], ['Tier → model', (r) => r.tier === 'rules' ? 'application code' : (routing[r.tier] ?? []).map((c) => `${c.provider}/${c.model}`).join(' → ')],
    ['Tools', (r) => r.tools.join(', ')], ['30-day performance', (r) => { const x = live.find((l) => l.role === r.id) ?? score.get(r.id); return x ? `${x.ok}/${x.runs} ok · ${money(x.cost)}` : '—'; }],
    ['Last active', (r) => time(r.last_heartbeat)], ['', (r) => s.role === 'founder' ? form(s, `/roles/${r.id}/${r.paused ? 'resume' : 'pause'}`, '', r.paused ? 'Resume' : 'Pause') : badge(r.paused ? 'paused' : 'active')]]))}`;
}

export async function engineering(sql: Sql, s: Session): Promise<Raw> {
  const [hb] = await sql<{ status: string; at: Date; detail: any }[]>`SELECT status, at, detail FROM heartbeats WHERE component = 'eng.planner'`;
  const incoming = await sql<{ id: string; title: string; status: string; created_at: Date; parent_id: string | null; next_action: string | null; demo: boolean; data: any }[]>`SELECT id, title, status, created_at, parent_id, next_action, demo, data FROM cases WHERE kind = 'engineering' AND status <> 'superseded'
    ORDER BY (status = 'open' AND jsonb_array_length(COALESCE(data->'tools','[]')) > 0 AND NOT data ? 'approvedBy') DESC, closed_at NULLS FIRST, created_at DESC LIMIT 50`;
  const needsYou = (c: { status: string; data: any }) => ['open', 'waiting_files'].includes(c.status) && (c.data.tools ?? []).length > 0 && !c.data.approvedBy;
  const proposals = await sql<{ id: string; title: string; status: string; data: any; created_at: Date; demo: boolean }[]>`SELECT id, title, status, data, created_at, demo FROM cases WHERE kind = 'eng_proposal' ORDER BY closed_at NULLS FIRST, created_at DESC LIMIT 40`;
  const active = await sql<{ id: string; kind: string; role: string; case_id: string; lease_owner: string; mission: string; updated_at: Date }[]>`SELECT id, kind, role, case_id, lease_owner, mission, updated_at FROM work_orders WHERE department = 'engineering' AND status = 'leased'`;
  const coders = await sql<{ id: string; status: string; current_work_order: string | null; last_heartbeat: Date }[]>`SELECT id, status, current_work_order, last_heartbeat FROM workers WHERE kind = 'coding' AND last_heartbeat > now() - interval '15 minutes' ORDER BY last_heartbeat DESC LIMIT 5`;
  const reviews = await sql<{ case_id: string; at: Date; body: any }[]>`SELECT case_id, at, body FROM case_events WHERE kind = 'review' ORDER BY at DESC LIMIT 15`;
  const next = await sql<{ id: string; title: string; kind: string; status: string }[]>`SELECT id, title, kind, status FROM cases WHERE department = 'engineering' AND kind IN ('engineering','eng_proposal') AND status IN ('open','waiting_files') ORDER BY (kind = 'engineering') DESC, severity, created_at LIMIT 10`;
  const releases = await sql<{ id: string; repo: string; commit_sha: string; environment: string; target: string; status: string; created_at: Date; compat: any }[]>`SELECT id, repo, commit_sha, environment, target, status, created_at, compat FROM releases ORDER BY created_at DESC LIMIT 15`;
  const outcomes = await sql<{ id: string; title: string; data: any; closed_at: Date }[]>`SELECT id, title, data, closed_at FROM cases WHERE department = 'engineering' AND data ? 'outcome' ORDER BY closed_at DESC LIMIT 15`;
  const concurrency = await getSetting(sql, 'coding_concurrency', 1);
  const providers = await candidates(sql, 'strong');
  const founder = s.role === 'founder';
  return html`
  <p class="explain">${hb ? html`${badge(hb.status)} <strong>Planner (${time(hb.at)}, trigger: ${hb.detail.trigger}):</strong> ${hb.detail.reason}` : 'The planner has not run yet. It runs when work arrives, when a coding worker frees up, and every 30 minutes.'}</p>
  <div class="grid">
    ${kpi('Coding concurrency', concurrency, 'settings.coding_concurrency (16 GB host)')}${kpi('Active tasks', active.length, 'leased engineering work orders')}
    ${kpi('Open proposals', proposals.filter((p) => ['open', 'waiting_files'].includes(p.status)).length, 'evidence-backed, deduplicated')}
    ${kpi('Model providers', providers.eligible.map((p) => p.provider).join(', ') || 'none eligible', providers.skipped.join('; ') || 'strong tier')}
    ${founder ? html`<div class="kpi">${form(s, '/engineering/plan', '', 'Run planner now', 'primary')}<div class="kpi-meta">also scans for proactive work</div></div>` : ''}
  </div>
  <div class="cols">
    ${section('Active workers and current task', html`${table(coders, [['Coding worker', (w) => w.id], ['State', (w) => badge(Date.now() - new Date(w.last_heartbeat).getTime() > 120_000 ? 'unavailable' : w.status)], ['Heartbeat', (w) => time(w.last_heartbeat)]], 'No coding worker process running.')}
      ${table(active, [['Task', (a) => html`${a.kind} · ${caseLink(a.case_id)}`], ['Role', (a) => a.role], ['Worker', (a) => a.lease_owner], ['Mission', (a) => a.mission.split('\n')[0]!.slice(0, 100)], ['Updated', (a) => time(a.updated_at)]], 'No task running.')}`)}
    ${section('Next eligible work', table(next, [['Candidate', (c) => caseLink(c.id, c.title)], ['Type', (c) => c.kind === 'engineering' ? 'department request' : 'proactive'], ['Status', (c) => badge(c.status)]], 'Nothing eligible right now.'))}
  </div>
  ${section('Incoming requests from departments', html`${incoming.some(needsYou) ? html`<p class="hint">Requests marked <strong>needs your approval</strong> run package-manager commands (pnpm update/install), so each waits for your yes.</p>` : ''}${table(incoming, [['Request', (c) => html`${caseLink(c.id, c.title)} ${demo(c.demo)}`], ['From case', (c) => c.parent_id ? caseLink(c.parent_id) : '—'],
    ['Status', (c) => needsYou(c) ? badge('needs your approval') : badge(c.status)], ['Next', (c) => needsYou(c) ? 'Approve to schedule' : c.next_action ?? ''], ['Age', (c) => time(c.created_at)],
    ['', (c) => founder && needsYou(c) ? html`${form(s, `/cases/${c.id}/approve`, '', 'Approve', 'primary')}${form(s, `/cases/${c.id}/reject`, html`<input name="reason" placeholder="reason" size="10" required>`, 'Reject')}` : '']], 'No requests yet.')}`, founder && incoming.filter(needsYou).length > 1 ? form(s, '/engineering/approve-all-dependency', '', `Approve all ${incoming.filter(needsYou).length}`) : '')}
  ${section('Proactive proposals', table(proposals, [['Proposal', (p) => html`${caseLink(p.id, p.title)} ${demo(p.demo)}`], ['Source', (p) => p.data.source], ['Benefit', (p) => p.data.benefit], ['Risk', (p) => p.data.risk], ['Priority', (p) => p.data.priority], ['Status', (p) => badge(p.status)],
    ['', (p) => founder && !['done', 'rejected'].includes(p.status) ? html`${p.status === 'open' && !p.data.approvedBy ? form(s, `/cases/${p.id}/approve`, '', 'Approve', 'primary') : ''}${form(s, `/cases/${p.id}/reject`, html`<input name="reason" placeholder="reason" size="10" required>`, 'Reject')}` : '']], 'No proposals yet.'))}
  <div class="cols">
    ${section('Review results', table(reviews, [['Case', (r) => caseLink(r.case_id)], ['Verdict', (r) => badge(r.body.verdict)], ['Reviewer', (r) => html`${r.body.reviewer}<div class="meta">${r.body.independence}</div>`], ['QA', (r) => badge(r.body.qa)], ['Findings', (r) => (r.body.findings ?? []).length]], 'No reviews yet.'))}
    ${section('Measured outcomes', table(outcomes, [['Task', (o) => caseLink(o.id, o.title)], ['Outcome', (o) => o.data.outcome], ['Closed', (o) => time(o.closed_at)]], 'No completed tasks yet.'))}
  </div>
  ${section('Deployments', releaseTable(releases))}`;
}

function releaseTable(rows: { id: string; repo: string; commit_sha: string; environment: string; target: string; status: string; created_at: Date; compat: any }[]) {
  return table(rows, [['Release', (r) => html`<span id="${r.id}">${short(r.id)}</span>`], ['Repo', (r) => r.repo], ['Commit', (r) => r.commit_sha.slice(0, 10)], ['Env', (r) => r.environment], ['Target', (r) => r.target], ['Status', (r) => badge(r.status)],
    ['Compatibility', (r) => r.compat?.reason ?? ''], ['Rollback', (r) => rows.some((x) => x.repo === r.repo && x.target === r.target && x.status === 'smoke_passed' && x.created_at < r.created_at) ? 'eligible (earlier passing release)' : 'no earlier passing release'], ['When', (r) => time(r.created_at)]], 'No releases yet.');
}

export async function releases(sql: Sql): Promise<Raw> {
  const rows = await sql<any[]>`SELECT * FROM releases ORDER BY created_at DESC LIMIT 100`;
  return section('Release records', releaseTable(rows), 'build numbers, runtime versions and commits appear as releases record them');
}

export async function incidents(sql: Sql): Promise<Raw> {
  const rows = await sql<{ id: string; title: string; severity: string; status: string; data: any; created_at: Date; closed_at: Date | null }[]>`SELECT id, title, severity, status, data, created_at, closed_at FROM cases WHERE kind = 'incident' ORDER BY closed_at NULLS FIRST, severity, created_at DESC LIMIT 50`;
  const actions = await sql<{ at: Date; action: string; result: string; case_id: string }[]>`SELECT at, action, result, case_id FROM audit WHERE case_id = ANY(${rows.map((r) => r.id)}) AND action IN ('emergency.notify','handoff.escalated','tool.campaign.pause','tool.integration.pause') ORDER BY at DESC LIMIT 30`;
  return html`${section('Incidents', table(rows, [['Incident', (i) => caseLink(i.id, i.title)], ['Severity', (i) => badge(i.severity)], ['Status', (i) => badge(i.status)], ['Detected', (i) => time(i.created_at)], ['Timeline', (i) => `${(i.data.timeline ?? []).length} entries`],
    ['Recovery evidence', (i) => i.data.recovery ? JSON.stringify(i.data.recovery).slice(0, 120) : i.closed_at ? 'closed' : 'open']], 'No incidents recorded.'), 'reliability checks every 5 minutes')}
  ${section('Response actions', table(actions, [['When', (a) => time(a.at)], ['Action', (a) => a.action], ['Result', (a) => badge(a.result)], ['Incident', (a) => caseLink(a.case_id)]], 'No response actions.'))}`;
}

export async function support(sql: Sql, s: Session): Promise<Raw> {
  const founder = s.role === 'founder';
  const threads = await sql<{ id: string; title: string; status: string; severity: string; deadline: Date | null; data: any; created_at: Date; demo: boolean; summary: string }[]>`SELECT id, title, status, severity, deadline, data, created_at, demo, summary FROM cases WHERE kind = 'support' ORDER BY closed_at NULLS FIRST, deadline NULLS LAST LIMIT 50`;
  const complaints = await sql<{ id: string; title: string; status: string; next_action: string | null; created_at: Date }[]>`SELECT id, title, status, next_action, created_at FROM cases WHERE kind = 'complaint' ORDER BY closed_at NULLS FIRST, created_at DESC LIMIT 30`;
  const pending = await sql<{ id: string; case_id: string; input: any; wait_reason: string | null; status: string }[]>`SELECT id, case_id, input, wait_reason, status FROM work_orders WHERE kind = 'support.reply' AND status IN ('queued','waiting','leased') ORDER BY created_at`;
  const templates = new Map((await sql<{ slug: string; body: string }[]>`SELECT DISTINCT ON (slug) slug, body FROM knowledge WHERE kind = 'template' ORDER BY slug, version DESC`).map((t) => [t.slug, t.body]));
  return html`
  <p class="hint">Targets: acknowledgement within 5 minutes, routine substantive reply within one business day (Mon–Fri 09:00–17:00 Sydney). Raw customer text is restricted evidence${founder ? '' : ' (hidden for your role)'}.</p>
  ${section('Inbox', table(threads, [['Thread', (t) => html`${caseLink(t.id, founder ? t.title : `[restricted] ${t.data.topic ?? 'message'}`)} ${demo(t.demo)}`], ['Status', (t) => badge(t.status)], ['Urgency', (t) => badge(t.severity)], ['Category', (t) => t.data.triage?.category ?? '—'],
    ['Deadline', (t) => t.deadline ? html`${time(t.deadline)}${new Date(t.deadline) < new Date() && !['done', 'closed'].includes(t.status) ? html` ${badge('overdue')}` : ''}` : '—'], ['Opened', (t) => time(t.created_at)]], 'No support messages yet. Studio\'s support_requests source connects via STUDIO_SUPPORT_DATABASE_URL; manual intake is below.'))}
  ${section('Approved reply previews', table(pending, [['Case', (p) => caseLink(p.case_id)], ['Template', (p) => p.input.template], ['Preview', (p) => (templates.get(p.input.template) ?? '').replace(/\{\{(\w+)\}\}/g, (_: string, k: string) => String(p.input.vars?.[k] ?? `{${k}}`))], ['State', (p) => html`${badge(p.status)} ${p.wait_reason ?? ''}`]], 'No replies pending.'))}
  ${section('Complaints', table(complaints, [['Complaint', (c) => caseLink(c.id, founder ? c.title : 'complaint')], ['Status', (c) => badge(c.status)], ['Next', (c) => c.next_action ?? ''], ['Opened', (c) => time(c.created_at)]], 'No complaints.'))}
  ${founder ? section('Manual intake', html`<form method="post" action="/support/intake"><input type="hidden" name="csrf" value="${s.csrf}"><label>Topic <select name="topic"><option>booking</option><option>payment</option><option>account</option><option>business</option><option>other</option></select></label> <label>App <select name="app"><option>customer</option><option>business</option></select></label><textarea name="message" required placeholder="Customer message"></textarea><button class="primary">Open case</button></form>`) : ''}`;
}

/** Founder and accountant set the reconciliation materiality threshold (dollars in, cents stored). */
const materialityForm = (s: Session, cents: number | null) => s.role === 'founder' || s.role === 'accountant'
  ? form(s, '/finance/materiality', html`<label class="hint" for="materiality">Materiality (AUD; blank = escalate every difference)</label> <input id="materiality" name="dollars" type="number" min="0" step="0.01" value="${cents == null ? '' : (cents / 100).toFixed(2)}">`, 'Set materiality')
  : '';

export async function finance(sql: Sql, s: Session): Promise<Raw> {
  const [recon] = await sql<{ body: any; as_of: Date; source_period: string; recon_status: string; demo: boolean }[]>`SELECT body, as_of, source_period, recon_status, demo FROM financial_snapshots WHERE kind = 'reconciliation' ORDER BY as_of DESC LIMIT 1`;
  const exceptions = await sql<{ id: string; title: string; status: string; data: any; demo: boolean }[]>`SELECT id, title, status, data, demo FROM cases WHERE kind = 'finance_exception' ORDER BY closed_at NULLS FIRST, created_at DESC LIMIT 30`;
  const [f13] = await sql<{ body: any; as_of: Date; assumption_version: number; source_period: string }[]>`SELECT body, as_of, assumption_version, source_period FROM financial_snapshots WHERE kind = 'forecast13w' ORDER BY as_of DESC LIMIT 1`;
  const [f12] = await sql<{ body: any; assumption_version: number; source_period: string }[]>`SELECT body, assumption_version, source_period FROM financial_snapshots WHERE kind = 'forecast12m' ORDER BY as_of DESC LIMIT 1`;
  const [val] = await sql<{ body: any; as_of: Date }[]>`SELECT body, as_of FROM financial_snapshots WHERE kind = 'valuation' ORDER BY as_of DESC LIMIT 1`;
  const assumptions = await sql<{ version: number; note: string; created_by: string; created_at: Date; body: any }[]>`SELECT version, note, created_by, created_at, body FROM forecast_assumptions ORDER BY version DESC`;
  const expenses = await sql<{ vendor: string; category: string; amount_cents: number; incurred_on: Date; demo: boolean }[]>`SELECT vendor, category, amount_cents, incurred_on, demo FROM expenses ORDER BY incurred_on DESC LIMIT 20`;
  const imports = await sql<{ source: string; period: string; rows: number; imported_at: Date; demo: boolean }[]>`SELECT source, period, rows, imported_at, demo FROM fin_imports ORDER BY imported_at DESC LIMIT 10`;
  const close = await sql<{ source_period: string; body: any }[]>`SELECT source_period, body FROM financial_snapshots WHERE kind = 'close' ORDER BY source_period DESC LIMIT 3`;
  const materiality = await getSetting<number | null>(sql, 'finance.materiality_cents', null);
  const periodCols = (unit: string): [string, (p: any) => unknown][] => [[unit, (p) => p.label], ['Salons', (p) => p.salons], ['Bookings', (p) => p.bookings], ['GMV (not revenue)', (p) => money(p.gmvCents)], ['Revenue', (p) => money(p.revenueCents)], ['Receipts', (p) => money(p.receiptsCents)], ['Payments', (p) => money(p.paymentsCents)], ['Contribution', (p) => money(p.contributionCents)], ['Closing cash', (p) => money(p.closingCents)]];
  return html`
  <p class="explain">Read-only. Finance never changes Studio's ledger. Materiality threshold: ${materiality == null ? html`<strong>not approved by the accountant</strong>, so every difference escalates` : money(materiality)}. Forecast inputs are placeholders until the pilot produces actuals.</p>
  ${materialityForm(s, materiality)}
  <div class="cols">
    ${section('Daily reconciliation', recon ? html`<p>${badge(recon.recon_status)} ${demo(recon.demo)} ${recon.body.matched} matched, ${recon.body.exceptions.length} exception(s). Period ${recon.source_period}, computed ${time(recon.as_of)}.</p>${json(recon.body.totals)}` : html`<p class="empty">No reconciliation yet: import Stripe and bank data.</p>`, 'ledger ↔ Stripe ↔ bank, matched by provider id')}
    ${section('Exceptions', table(exceptions, [['Exception', (e) => html`${caseLink(e.id, e.title)} ${demo(e.demo)}`], ['Amount', (e) => money(e.data.differenceCents)], ['Age', (e) => `${e.data.ageDays}d`], ['Status', (e) => badge(e.status)]], 'No exceptions.'))}
  </div>
  ${section(`13-week cash flow${f13 ? ` (assumptions v${f13.assumption_version}, from ${f13.source_period})` : ''}`, f13 ? html`<p>Runway: ${f13.body.runwayWeek ? html`<strong>cash falls below the reserve in week ${f13.body.runwayWeek}</strong>` : 'above the reserve for all 13 weeks'}. Computed ${time(f13.as_of)}.</p>${table(f13.body.periods, periodCols('Week of'))}` : html`<p class="empty">No forecast yet; it runs Mondays 08:00 Sydney.</p>`)}
  ${section(`12-month forecast${f12 ? ` (assumptions v${f12.assumption_version})` : ''}`, f12 ? table(f12.body.periods, periodCols('Month')) : html`<p class="empty">No forecast yet.</p>`)}
  <div class="cols">
    ${section('Assumption versions', table(assumptions, [['Version', (a) => `v${a.version}`], ['Note', (a) => a.note], ['By', (a) => a.created_by], ['When', (a) => time(a.created_at)], ['Commission', (a) => `${a.body.effectiveCommissionBp / 100}%`], ['Salons +/wk', (a) => a.body.salonsOnboardedPerWeek]]))}
    ${section('Valuation scenario', val ? html`<p>As of ${val.body.asOf}. Data quality: ${badge(val.body.dataQuality)}</p><p>Revenue multiple range: ${money(val.body.revenueMultiple.lowCents)} – ${money(val.body.revenueMultiple.highCents)}</p>${table(val.body.dcf, [['Discount rate', (d: any) => `${d.rate * 100}%`], ['Value', (d: any) => money(d.valueCents)]])}<h3>Missing evidence</h3><ul>${val.body.missingEvidence.map((m: string) => html`<li>${m}</li>`)}</ul>` : html`<p class="empty">Quarterly; none yet.</p>`)}
  </div>
  <div class="cols">
    ${section('Expenses', table(expenses, [['Vendor', (e) => html`${e.vendor} ${demo(e.demo)}`], ['Category', (e) => e.category], ['Amount', (e) => money(e.amount_cents)], ['Date', (e) => new Date(e.incurred_on).toISOString().slice(0, 10)]], 'No expenses recorded.'))}
    ${section('Imports and close', html`${table(imports, [['Source', (i) => html`${i.source} ${demo(i.demo)}`], ['Period', (i) => i.period], ['Rows', (i) => i.rows], ['When', (i) => time(i.imported_at)]], 'No imports.')}${table(close, [['Close', (c) => c.source_period], ['Open exceptions', (c) => c.body.openExceptions], ['Charges', (c) => money(c.body.charges)]], '')}
      ${s.role === 'founder' || s.role === 'accountant' ? html`<form method="post" action="/finance/import"><input type="hidden" name="csrf" value="${s.csrf}"><label class="hint" for="csv">Bank CSV (date,description,amount,reference; validated, checksummed, never edits the ledger)</label><textarea id="csv" name="csv" required></textarea><input name="period" placeholder="YYYY-MM" required size="8"> <button>Import</button></form>` : ''}`)}
  </div>`;
}

export async function compliance(sql: Sql): Promise<Raw> {
  const obligations = await sql<{ id: string; title: string; responsible: string; applicability: string; deadline: Date | null; next_review: Date | null; status: string; studio_ref: string | null; source_url: string | null }[]>`SELECT * FROM obligations ORDER BY next_review NULLS LAST`;
  const changes = await sql<{ source_url: string; fetched_at: Date; changed: boolean; sha256: string }[]>`SELECT source_url, fetched_at, changed, sha256 FROM source_snapshots ORDER BY fetched_at DESC LIMIT 20`;
  const policies = await sql<{ slug: string; version: number; title: string; effective_from: Date; approved_by: string | null }[]>`SELECT slug, version, title, effective_from, approved_by FROM knowledge WHERE kind = 'policy' ORDER BY slug, version DESC`;
  const decisions = await sql<{ id: string; title: string; status: string }[]>`SELECT id, title, status FROM decisions WHERE kind IN ('legal','refund','finance_exception') ORDER BY created_at DESC LIMIT 20`;
  return html`<p class="explain">Legal and accounting determinations stay with the named professional or the founder. Studio Ops prepares, reminds, collects evidence and implements recorded decisions.</p>
  ${section('Obligations register', table(obligations, [['Obligation', (o) => html`${o.title}<div class="meta">${o.id}${o.studio_ref ? ` · Studio ${o.studio_ref}` : ''}</div>`], ['Responsible', (o) => o.responsible], ['Applicability', (o) => badge(o.applicability)], ['Status', (o) => badge(o.status)], ['Next review', (o) => o.next_review ? new Date(o.next_review).toISOString().slice(0, 10) : '—'], ['Source', (o) => o.source_url ? html`<a href="${o.source_url}" rel="noreferrer">official source</a>` : 'none recorded']]), 'seeded from Studio ai/BLOCKERS.md at 6f973ee')}
  <div class="cols">
    ${section('Source changes', table(changes, [['Source', (c) => c.source_url.replace(/^https:\/\//, '')], ['Fetched', (c) => time(c.fetched_at)], ['Changed', (c) => badge(c.changed ? 'changed' : 'unchanged')], ['sha256', (c) => c.sha256.slice(0, 12)]], 'No snapshots yet; weekly on Tuesdays 09:00 Sydney.'))}
    ${section('Policy versions', table(policies, [['Policy', (p) => `${p.title} (${p.slug}@${p.version})`], ['Effective', (p) => new Date(p.effective_from).toISOString().slice(0, 10)], ['Approved by', (p) => p.approved_by ?? '—']], 'No approved policy documents.'))}
  </div>
  ${section('Professional decisions', table(decisions, [['Decision', (d) => html`<a href="/decisions#${d.id}">${d.title}</a>`], ['Status', (d) => badge(d.status)]], 'None.'))}`;
}

export async function growth(sql: Sql): Promise<Raw> {
  const campaigns = await sql<{ id: string; name: string; channel: string; status: string; weekly_post_cap: number; spend_cents: number; weekly_spend_cap_cents: number; demo: boolean }[]>`SELECT * FROM campaigns ORDER BY created_at DESC`;
  const items = await sql<{ scheduled_for: Date; content: string; state: string; reject_reason: string | null; name: string }[]>`SELECT i.scheduled_for, i.content, i.state, i.reject_reason, c.name FROM campaign_items i JOIN campaigns c ON c.id = i.campaign_id ORDER BY i.scheduled_for DESC LIMIT 30`;
  const funnel = await sql<{ stage: string; n: number }[]>`SELECT stage, count(*)::int n FROM contacts WHERE kind = 'salon' GROUP BY stage ORDER BY n DESC`;
  const leads = await sql<{ name: string; stage: string; consent_basis: string | null; owner: string; next_action: string | null; last_touch_at: Date | null; demo: boolean; suppressed: boolean }[]>`SELECT name, stage, consent_basis, owner, next_action, last_touch_at, demo, suppressed FROM contacts ORDER BY created_at DESC LIMIT 30`;
  const [{ suppressed }] = await sql<{ suppressed: number }[]>`SELECT count(*)::int suppressed FROM contacts WHERE suppressed`;
  return html`<div class="grid">${kpi('Suppressed contacts', suppressed, 'applies across every campaign')}${kpi('Campaign spend', money(campaigns.reduce((a, c) => a + c.spend_cents, 0)), 'campaigns.spend_cents')}</div>
  ${section('Campaigns', table(campaigns, [['Campaign', (c) => html`${c.name} ${demo(c.demo)}`], ['Channel', (c) => c.channel], ['Status', (c) => badge(c.status)], ['Caps', (c) => `${c.weekly_post_cap} posts/wk · ${money(c.weekly_spend_cap_cents)}/wk`], ['Spend', (c) => money(c.spend_cents)]], 'No campaigns. Posting needs an approved campaign and the social-posting policy.'))}
  ${section('Content calendar', table(items, [['When', (i) => time(i.scheduled_for)], ['Campaign', (i) => i.name], ['Content', (i) => i.content.slice(0, 120)], ['State', (i) => html`${badge(i.state)} ${i.reject_reason ?? ''}`]], 'Nothing scheduled.'))}
  <div class="cols">
    ${section('Salon funnel (CRM)', table(funnel, [['Stage', (f) => f.stage], ['Salons', (f) => f.n]], 'No leads yet.'))}
    ${section('Leads', table(leads, [['Lead', (l) => html`${l.name} ${demo(l.demo)}`], ['Stage', (l) => l.stage], ['Consent', (l) => l.suppressed ? badge('suppressed') : l.consent_basis ?? 'none'], ['Owner', (l) => l.owner], ['Next', (l) => l.next_action ?? ''], ['Last touch', (l) => time(l.last_touch_at)]], 'No leads.'))}
  </div>`;
}

export async function knowledge(sql: Sql): Promise<Raw> {
  const rows = await sql<{ slug: string; version: number; title: string; kind: string; source: string; status: string; checked_at: Date; review_days: number; approved_by: string | null }[]>`SELECT * FROM knowledge ORDER BY slug, version DESC`;
  return section('Approved knowledge', table(rows, [['Article', (k) => html`${k.title}<div class="meta">${k.slug}@${k.version}</div>`], ['Kind', (k) => k.kind], ['Source', (k) => k.source], ['Status', (k) => badge(k.status)],
    ['Freshness', (k) => { const due = new Date(new Date(k.checked_at).getTime() + k.review_days * 86_400_000); return html`checked ${time(k.checked_at)}; ${due < new Date() ? badge('stale') : html`review ${time(due)}`}`; }], ['Approved by', (k) => k.approved_by ?? '—']]), 'versions are immutable; a change is a new version');
}

export async function decisionsPage(sql: Sql, s: Session): Promise<Raw> {
  const rows = await sql<{ id: string; kind: string; title: string; proposed_action: any; impact: string; evidence: any; status: string; expires_at: Date; created_at: Date; requested_by: string; case_id: string | null; decided_by: string | null; note: string | null }[]>`
    SELECT * FROM decisions ORDER BY (status = 'pending') DESC, created_at DESC LIMIT 100`;
  const proposed = await sql<{ id: string; name: string; version: number; rationale: string; tools: string[]; departments: string[]; limits: any }[]>`SELECT id, name, version, rationale, tools, departments, limits FROM policies WHERE status = 'proposed' ORDER BY name`;
  const founder = s.role === 'founder';
  return html`
  ${section('Waiting for you', html`${rows.filter((d) => d.status === 'pending').map((d) => html`<article id="${d.id}" style="border-top:1px solid var(--line);padding:10px 0">
    <h3>${d.title} ${badge(d.kind)}</h3><p><strong>Impact:</strong> ${d.impact}</p><p class="meta"><code>${d.id.slice(0, 8)}</code> · Requested by ${d.requested_by} ${time(d.created_at)} · expires ${time(d.expires_at)}${d.case_id ? html` · ${caseLink(d.case_id, 'case')}` : ''}</p>
    <details><summary>Exact proposed action and evidence</summary>${json({ action: d.proposed_action, evidence: d.evidence })}</details>
    ${founder ? html`${form(s, `/decisions/${d.id}/approve`, html`<input name="note" placeholder="note (optional)">`, 'Approve', 'primary')}${form(s, `/decisions/${d.id}/reject`, html`<input name="note" placeholder="reason" required>`, 'Reject')}` : ''}</article>`)}
    ${rows.some((d) => d.status === 'pending') ? '' : html`<p class="empty">Nothing needs your decision.</p>`}`)}
  ${section('Proposed standing policies', table(proposed, [['Policy', (p) => `${p.name}@${p.version}`], ['Grants', (p) => `${p.tools.join(', ')} to ${p.departments.join(', ')}`], ['Limits', (p) => JSON.stringify(p.limits)], ['Why', (p) => p.rationale],
    ['', (p) => founder ? html`${form(s, `/policies/${p.id}/activate`, '', 'Approve policy', 'primary')}<a href="/policies/${p.id}/simulate">simulate</a>` : '']], 'No proposed policies.'), 'approving a policy lets that routine work run without asking again')}
  ${section('History', table(rows.filter((d) => d.status !== 'pending'), [['Decision', (d) => d.title], ['Status', (d) => badge(d.status)], ['By', (d) => d.decided_by ?? '—'], ['Note', (d) => d.note ?? '']], 'No history.'))}`;
}

export async function audit(sql: Sql, q: Q): Promise<Raw> {
  const rows = await sql<{ id: string; at: Date; actor: string; action: string; result: string; policy: string | null; resource: string | null; case_id: string | null; evidence_digest: string | null }[]>`
    SELECT id, at, actor, action, result, policy, resource, case_id, evidence_digest FROM audit
     WHERE (${q.actor ?? null}::text IS NULL OR actor ILIKE ${'%' + (q.actor ?? '') + '%'}) AND (${q.action ?? null}::text IS NULL OR action ILIKE ${'%' + (q.action ?? '') + '%'})
       AND (${q.result ?? null}::text IS NULL OR result = ${q.result ?? null}) ORDER BY id DESC LIMIT 300`;
  const qs = new URLSearchParams(Object.entries(q).filter(([, v]) => v) as [string, string][]).toString();
  return html`<form class="filters" method="get"><label>Actor <input name="actor" value="${q.actor ?? ''}"></label><label>Action <input name="action" value="${q.action ?? ''}"></label><label>Result <input name="result" value="${q.result ?? ''}" size="10"></label><button>Search</button> <a href="/audit.csv?${qs}">Export CSV</a></form>
  ${section(`Audit (${rows.length} shown, newest first)`, table(rows, [['#', (r) => r.id], ['When', (r) => time(r.at)], ['Actor', (r) => r.actor], ['Action', (r) => r.action], ['Result', (r) => badge(r.result)], ['Policy', (r) => r.policy ?? ''], ['Case', (r) => r.case_id ? caseLink(r.case_id) : ''], ['Digest', (r) => r.evidence_digest?.slice(0, 10) ?? '']]), 'append-only; enforced by a database trigger')}`;
}

export async function settings(sql: Sql, s: Session): Promise<Raw> {
  const integrations = await sql<{ id: string; provider: string; account_owner: string; environment: string; scopes: string[]; secret_ref: string | null; webhook_url: string | null; status: string; paused: boolean; last_success_at: Date | null; renewal_date: Date | null; failure_owner: string; next_action: string | null }[]>`SELECT * FROM integrations ORDER BY status, id`;
  const scheds = await sql<{ id: string; department: string; cadence: string; timezone: string; enabled: boolean; next_run_at: Date | null; overlap: string }[]>`SELECT id, department, cadence, timezone, enabled, next_run_at, overlap FROM schedules ORDER BY department`;
  const routing = await getSetting(sql, 'routing', (await import('./agents.ts')).DEFAULT_ROUTING);
  const users = await sql<{ id: string; role: string; created_at: Date }[]>`SELECT id, role, created_at FROM users`;
  const policies = await sql<{ id: string; name: string; version: number; status: string; autonomy: string; approved_by: string | null; effective_from: Date | null }[]>`SELECT id, name, version, status, autonomy, approved_by, effective_from FROM policies ORDER BY status, name`;
  const total = await getSetting(sql, 'budget.monthly_total_cents', 30000);
  const concurrency = await getSetting(sql, 'coding_concurrency', 1);
  const paused = await getSetting(sql, 'pause.global', false);
  const materiality = await getSetting<number | null>(sql, 'finance.materiality_cents', null);
  const budgets = await Promise.all(DEPARTMENTS.map((d) => budgetStatus(sql, d.id)));
  const founder = s.role === 'founder';
  return html`
  ${section('Emergency controls', html`<p>${badge(paused ? 'paused' : 'active')} Global pause stops new claims and blocks side effects; running work receives cancellation. Monitoring and the emergency channel stay on.</p>${founder ? form(s, paused ? '/pause/global/off' : '/pause/global/on', '', paused ? 'Resume everything' : 'Pause everything', paused ? 'primary' : '') : ''}`)}
  ${section('Budgets', html`<p>Monthly AI budget ${money(total)} (provisional, spec §15). Warn 70%, defer non-urgent scheduled work 85%, stop new spending 100%. 10% reserve funds reliability, security and knowledge.</p>
    ${founder ? html`${form(s, '/settings/budget', html`<input name="cents" type="number" min="0" value="${total}" aria-label="Monthly budget in cents">`, 'Set monthly cents')} ${form(s, '/settings/concurrency', html`<input name="n" type="number" min="1" max="4" value="${concurrency}" aria-label="Coding concurrency">`, 'Set coding concurrency')}` : ''}
    ${founder ? html`<p>Finance materiality: ${materiality == null ? 'not set (every reconciliation difference escalates)' : money(materiality)}.</p>${materialityForm(s, materiality)}` : ''}
    ${table(budgets, [['Department', (b) => b.department], ['Cap', (b) => money(b.capCents)], ['Reserved', (b) => money(b.reservedCents)], ['Actual', (b) => money(b.actualCents)], ['Level', (b) => badge(b.level)]])}`, budgets[0]?.period)}
  ${section('Integrations register', table(integrations, [['Integration', (i) => html`${i.id}<div class="meta">${i.provider}</div>`], ['Env', (i) => i.environment], ['Scopes', (i) => i.scopes.join(', ')], ['Secret ref (name only)', (i) => i.secret_ref ?? '—'], ['Status', (i) => badge(i.paused ? 'paused' : i.status)], ['Last success', (i) => time(i.last_success_at)], ['Failure owner', (i) => i.failure_owner], ['Next action', (i) => i.next_action ?? ''],
    ['', (i) => founder ? form(s, `/integrations/${i.id}/${i.paused ? 'resume' : 'pause'}`, '', i.paused ? 'Resume' : 'Pause') : '']]), 'tokens and keys never appear here')}
  ${section('Provider routing', json(routing), 'tier → ordered candidates; risk first, then availability, then cost')}
  ${section('Policies', table(policies, [['Policy', (p) => html`<a href="/policies/${p.id}/simulate">${p.name}@${p.version}</a>`], ['Status', (p) => badge(p.status)], ['Autonomy', (p) => p.autonomy], ['Approved by', (p) => p.approved_by ?? '—'], ['Effective', (p) => time(p.effective_from)]]))}
  <div class="cols">
    ${section('Schedules', table(scheds, [['Schedule', (x) => x.id], ['Cadence', (x) => x.cadence], ['Zone', (x) => x.timezone], ['Overlap', (x) => x.overlap], ['Next', (x) => time(x.next_run_at)]]), `${SCHEDULES.length} schedules`)}
    ${section('Identities', table(users, [['User', (u) => u.id], ['Role', (u) => u.role], ['Since', (u) => time(u.created_at)]]), 'add with: pnpm ops user:add <id> <role>')}
  </div>`;
}
