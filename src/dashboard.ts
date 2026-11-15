/**
 * Dashboard pages (spec §14; founder requirement M4). Every page reads live
 * backend state; every figure names its window, as-of time and source in plain
 * words; demo fixtures are labelled. Authorization happens in server.ts before
 * a page runs; restricted case data is shown only to the founder. Pages return
 * their body plus optional header parts (subtitle, actions, breadcrumbs).
 */
import type { Sql } from './db.ts';
import { getSetting } from './db.ts';
import type { Session } from './auth.ts';
import {
  html, raw, table, kpi, stats, plural, section, badge, money, time, short, form, json, sourceRecord, demo, icon, avatar, statePill, humanize, roleTitle, deptName, emptyState, callout,
  idChip, inspectLink, sydney, ago, DEPT_HUE, STATE_LABEL, type Raw, type LayoutOpts,
} from './ui.ts';
import { DEPARTMENTS, SCHEDULES, SUBSCRIPTIONS, KIND_DEPARTMENT } from './org.ts';
import { budgetStatus } from './policy.ts';
import { candidates } from './agents.ts';
import { floor, departmentStates } from './office.ts';

export { departmentStates } from './office.ts';
export type PageOut = Raw | (LayoutOpts & { body: Raw });
type Q = Record<string, string | undefined>;
const asOf = () => `as of ${new Date().toLocaleTimeString('en-AU', { timeZone: 'Australia/Sydney', hour: '2-digit', minute: '2-digit' })} Sydney`;
const caseLink = (id: string, title?: string) => inspectLink(`/work/${id}`, title ?? short(id));
const date = (d: Date | string | null | undefined) => d ? new Date(d).toISOString().slice(0, 10) : '—';
const tabs = (base: string, current: string, items: [string, string, number?][]) => html`<nav class="tabs" aria-label="Sections">${items.map(([id, label, n]) => html`<a href="${base}?tab=${id}" class="tab tab-${id}" ${current === id ? raw('aria-current="page"') : ''}>${label}${n ? html`<span class="n">${n}</span>` : ''}</a>`)}</nav>`;
const meter = (ratio: number, label: string) => html`<span class="meter ${ratio >= 1 ? 't-bad' : ratio >= 0.85 ? 't-warn' : ''}" role="meter" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(ratio * 100)}" aria-label="${label}"><span style="width:${Math.min(100, Math.round(ratio * 100))}%"></span></span>`;

// ---------------------------------------------------------------- departments

export async function departments(sql: Sql): Promise<PageOut> {
  const states = await departmentStates(sql);
  const f = await floor(sql);
  return { subtitle: `${DEPARTMENTS.length} departments · ${asOf()}`, body: html`<div class="dept-grid" data-region="depts">${DEPARTMENTS.map((d) => {
    const st = states.get(d.id)!; const team = f.agents.filter((a) => a.dept === d.id); const b = st.budget;
    return html`<article class="dept-card" style="--hue:${DEPT_HUE[d.id]}">
      <header><span class="room-swatch" aria-hidden="true"></span><h2><a href="/departments/${d.id}">${d.name}</a></h2>${statePill(st.state)}</header>
      <p class="dept-why">${st.why}</p>
      <div class="avatars" aria-label="${team.length} agents">${team.slice(0, 8).map((a) => avatar(a.id, 26))}${team.length > 8 ? html`<span class="more-n">+${team.length - 8}</span>` : ''}</div>
      <dl class="mini">
        <div><dt>Lead</dt><dd>${roleTitle(d.lead)}</dd></div><div><dt>Owner</dt><dd>${humanize(d.owner)}</dd></div>
        <div><dt>Queue</dt><dd>${st.counts.queued} ready · ${st.counts.waiting + st.counts.blocked} waiting · ${st.counts.failed} failed (7 d)</dd></div>
        <div><dt>Heartbeat</dt><dd>${time(st.heartbeat)}</dd></div>
        <div class="span"><dt>Budget</dt><dd>${meter(b.capCents ? (b.actualCents + b.reservedCents) / b.capCents : 0, `${d.name} budget used`)} ${money(b.actualCents)} spent · ${money(b.reservedCents)} reserved of ${money(b.capCents)} ${b.level !== 'ok' ? badge(b.level) : ''}</dd></div>
      </dl>
      <footer><a class="btn btn-sm" href="/departments/${d.id}">Open workspace</a><a class="btn btn-sm btn-ghost" href="/departments/${d.id}?tab=chat#composer">${icon('chat')}Talk to advisor</a></footer>
    </article>`;
  })}</div>` };
}

/** Chat refs like [case:1a2b3c4d] become links once resolved against real records. */
async function chatThread(sql: Sql, s: Session, id: string): Promise<Raw> {
  const chat = (await sql<{ id: string; author: string; body: string; at: Date; command: any }[]>`SELECT id, author, body, at, command FROM chat_messages WHERE department = ${id} ORDER BY id DESC LIMIT 40`).reverse();
  const pending = await sql<{ id: string; status: string; last_error: string | null; idem_key: string; updated_at: Date }[]>`SELECT id, status, last_error, idem_key, updated_at FROM work_orders WHERE department = ${id} AND kind = 'advisor.answer' AND (status IN ('queued','leased','waiting','blocked') OR (status = 'failed' AND finished_at > now() - interval '1 day')) ORDER BY created_at DESC LIMIT 5`;
  const prefixes = [...new Set(chat.flatMap((m) => [...m.body.matchAll(/\[(case|decision):([0-9a-f]{6,36})\]/g)].map((x) => `${x[1]}:${x[2]}`)))];
  const resolved = new Map<string, string>();
  for (const p of prefixes) {
    const [k, v] = p.split(':') as [string, string];
    const [row] = k === 'case' ? await sql<{ id: string }[]>`SELECT id FROM cases WHERE id::text LIKE ${v + '%'} LIMIT 1` : await sql<{ id: string }[]>`SELECT id FROM decisions WHERE id::text LIKE ${v + '%'} LIMIT 1`;
    if (row) resolved.set(p, k === 'case' ? `/work/${row.id}` : `/decisions#${row.id}`);
  }
  const founder = s.role === 'founder';
  const fmt = (body: string) => {
    const [main, sig] = body.split(/\n\n— /);
    const parts = main!.split(/(\[(?:case|decision|obligation|integration):[\w-]+\])/g).map((part) => {
      const m = part.match(/^\[(case|decision|obligation|integration):([\w-]+)\]$/);
      if (!m) return html`${part}`;
      const href = resolved.get(`${m[1]}:${m[2]}`) ?? (m[1] === 'integration' ? '/settings#integrations' : m[1] === 'obligation' ? '/compliance' : null);
      return href ? html`<a class="ref" href="${href}" ${m[1] === 'case' ? raw('data-inspect') : ''}>${humanize(m[1])} ${m[2]!.slice(0, 8)}</a>` : html`<span class="ref">${humanize(m[1])} ${m[2]!.slice(0, 8)}</span>`;
    });
    return html`<div class="msg-body">${parts}</div>${sig ? html`<p class="msg-sig">${sig}</p>` : ''}`;
  };
  const isAdvisor = (a: string) => a.includes('.');
  const last = chat.at(-1);
  const waitingFor = last && !isAdvisor(last.author) && last.author !== 'system' ? pending.find((w) => w.idem_key === `advisor:${last.id}`) : undefined;
  return html`<ol class="thread" aria-label="Conversation">${chat.length ? '' : html`<li class="thread-empty">${emptyState('No messages yet.', html`Try “What is blocking launch?”, “What changed in spend?” or a command like “pause growth”. Commands become previews you confirm.`)}</li>`}
    ${chat.map((m) => {
      const who = isAdvisor(m.author) ? 'advisor' : m.author === 'system' ? 'system' : 'me';
      return html`<li class="msg msg-${who}" data-msg="${m.id}">
        ${who === 'advisor' ? avatar(m.author, 28) : ''}
        <div class="bubble-wrap"><p class="msg-meta"><strong>${who === 'advisor' ? roleTitle(m.author) : who === 'system' ? 'Studio Ops' : m.author === s.userId ? 'You' : m.author}</strong> ${time(m.at)}</p>
        <div class="msg-bubble">${fmt(m.body)}
          ${m.command ? html`<div class="cmd ${m.command.state}"><p class="cmd-effect">${icon(m.command.op === 'pause' ? 'pause' : m.command.op === 'resume' ? 'play' : m.command.op === 'retry' ? 'retry' : 'engineering')}<span><strong>${humanize(m.command.op)} ${m.command.target}</strong> · ${m.command.effect}</span></p>
            ${m.command.state === 'proposed' && founder ? form(s, `/chat/${m.id}/confirm`, '', 'Confirm and run', 'primary', { icon: 'check' }) : badge(m.command.state)}</div>` : ''}
        </div></div></li>`;
    })}
    ${waitingFor ? html`<li class="msg msg-advisor msg-pending" aria-live="polite"><div class="bubble-wrap"><div class="msg-bubble">${waitingFor.status === 'failed'
      ? html`<p class="msg-error">${icon('alert')}The advisor could not answer: ${waitingFor.last_error ?? 'unknown error'}.</p>${founder ? form(s, `/work-orders/${waitingFor.id}/retry`, '', 'Try again', '', { icon: 'retry' }) : ''}`
      : html`<p class="typing"><span class="dots" aria-hidden="true"><i></i><i></i><i></i></span>${waitingFor.status === 'leased' ? 'Answering from current records…' : waitingFor.status === 'queued' ? 'Queued: waiting for a worker to pick up your question.' : `Waiting: ${humanize(waitingFor.status)}`}</p>`}</div></div></li>` : ''}
  </ol>`;
}

export async function department(sql: Sql, s: Session, id: string, q: Q = {}): Promise<PageOut | null> {
  const d = DEPARTMENTS.find((x) => x.id === id);
  if (!d) return null;
  const tab = ['overview', 'chat', 'queue', 'team', 'setup'].includes(q.tab ?? '') ? q.tab! : 'overview';
  const st = (await departmentStates(sql)).get(id)!;
  const founder = s.role === 'founder';
  const queue = await sql<{ id: string; kind: string; status: string; wait_reason: string | null; last_error: string | null; created_at: Date; case_id: string | null; attempts: number; role: string }[]>`
    SELECT id, kind, status, wait_reason, last_error, created_at, case_id, attempts, role FROM work_orders WHERE department = ${id} AND status IN ('queued','leased','waiting','blocked','failed') ORDER BY status, priority, created_at LIMIT 40`;
  const blockers = await sql<{ id: string; title: string; next_action: string | null }[]>`SELECT id, title, next_action FROM cases WHERE department = ${id} AND status IN ('blocked','escalated','needs_scope') AND closed_at IS NULL`;
  const objectives = await sql<{ id: string; title: string; status: string }[]>`SELECT id, title, status FROM objectives WHERE owner_dept = ${id}`;
  const scheds = await sql<{ id: string; workflow: string; cadence: string; next_run_at: Date | null; last_run_at: Date | null; last_result: string | null }[]>`SELECT id, workflow, cadence, next_run_at, last_run_at, last_result FROM schedules WHERE department = ${id}`;
  let content: Raw;
  if (tab === 'queue') {
    content = section('Queue', table(queue, [['Work', (w) => html`<span class="strong">${humanize(w.kind)}</span>${w.case_id ? html` · ${caseLink(w.case_id)}` : ''}<div class="dim">${roleTitle(w.role)}</div>`], ['Status', (w) => badge(w.status)], ['Detail', (w) => w.wait_reason ?? w.last_error?.slice(0, 160) ?? `attempt ${w.attempts}`], ['Age', (w) => time(w.created_at)],
      ['', (w) => founder ? html`<div class="row-actions">${['failed', 'blocked'].includes(w.status) ? form(s, `/work-orders/${w.id}/retry`, '', 'Retry', '', { icon: 'retry' }) : ''}${w.status !== 'failed' ? form(s, `/work-orders/${w.id}/cancel`, '', 'Cancel', 'btn-ghost', { confirm: `Cancel this ${humanize(w.kind)} task in ${d.name}? Running work receives cancellation.` }) : ''}</div>` : '']], 'Queue empty. New work arrives from schedules, events and handoffs.'), asOf(), { region: 'queue' });
  } else if (tab === 'team') {
    const f = await floor(sql, s);
    const team = f.agents.filter((a) => a.dept === id);
    content = section('Team', html`<ul class="desks desks-wide" role="list">${team.map((a) => html`<li><a href="/agents/${a.id}" data-inspect class="desk s-${a.state}">${avatar(a.id, 36)}<span class="desk-text"><span class="desk-name">${a.title}</span><span class="desk-line">${a.state === 'idle' ? `Idle · ${a.tier === 'rules' ? 'automated' : `${humanize(a.tier)} tier`}` : a.reason}</span></span><span class="desk-state">${statePill(a.state, f.stale)}</span></a></li>`)}</ul>`, `${team.length} agents`, { region: 'team' });
  } else if (tab === 'setup') {
    const policies = await sql<{ id: string; name: string; version: number; status: string; autonomy: string; tools: string[]; limits: any }[]>`SELECT id, name, version, status, autonomy, tools, limits FROM policies WHERE (${id} = ANY(departments) OR '*' = ANY(departments)) AND status IN ('active','proposed') ORDER BY status, name`;
    const subs = Object.entries(SUBSCRIPTIONS).filter(([, kinds]) => kinds.some((k) => KIND_DEPARTMENT[k] === id || k.startsWith('handoff.'))).map(([e, k]) => [e, k.join(', ')] as const);
    content = html`${section('Schedules', table(scheds, [['Workflow', (x) => humanize(x.workflow.split('.').slice(1).join(' ') || x.workflow)], ['Cadence', (x) => cadence(x.cadence)], ['Next run', (x) => x.next_run_at ? time(x.next_run_at) : html`<span class="dim">not planned yet</span>`], ['Last run', (x) => html`${time(x.last_run_at)} ${x.last_result ? badge(x.last_result) : ''}`]], 'No schedules.'), 'Australia/Sydney')}
      ${section('Permissions', table(policies, [['Policy', (p) => html`<span class="strong">${p.name}</span> <span class="dim">v${p.version}</span>`], ['Status', (p) => badge(p.status)], ['Autonomy', (p) => humanize(p.autonomy)], ['Tools', (p) => html`<span class="tags">${p.tools.map((t) => html`<code class="tag">${t}</code>`)}</span>`], ['Limits', (p) => Object.keys(p.limits ?? {}).length ? html`<span class="tags">${Object.entries(p.limits).map(([k, v]) => html`<code class="tag">${k}: ${String(v)}</code>`)}</span>` : '']]), 'enforced in application code')}
      ${section('Event subscriptions', subs.length ? html`<ul class="plain">${subs.map(([e, k]) => html`<li><code>${e}</code> ${icon('chevronRight')} <code>${k}</code></li>`)}</ul>` : emptyState('Schedules only.'))}`;
  } else {
    content = html`<div data-region="dept-overview">${stats(
      kpi('Ready', st.counts.queued, 'queued now'), kpi('Waiting or blocked', st.counts.waiting + st.counts.blocked, 'decision, budget or dependency', st.counts.blocked ? 'bad' : st.counts.waiting ? 'warn' : ''),
      kpi('Failed', st.counts.failed, 'last 7 days, out of retries', st.counts.failed ? 'bad' : ''),
      kpi('Spend', money(st.costMonth), html`this month · cap ${money(st.budget.capCents)} (${Math.round(st.budget.ratio * 100)}% incl. reservations)`))}
      ${section('Blockers', table(blockers, [['Case', (c) => caseLink(c.id, c.title)], ['Next action', (c) => c.next_action ?? '—']], 'No blockers.'))}
      ${section('Objectives', objectives.length ? html`<ul class="plain">${objectives.map((o) => html`<li>${o.title} ${badge(o.status)}</li>`)}</ul>` : emptyState('No objectives for this department.', 'The executive advisor proposes objectives; you approve them.'))}
      ${section('Next scheduled', table(scheds.filter((x) => x.next_run_at).sort((a, b) => +a.next_run_at! - +b.next_run_at!).slice(0, 4), [['Workflow', (x) => humanize(x.workflow.split('.').slice(1).join(' ') || x.workflow)], ['When', (x) => html`${time(x.next_run_at)} <span class="dim">${sydney(x.next_run_at!)}</span>`]], 'Nothing planned yet.'), html`<a href="?tab=setup">All schedules</a>`)}</div>`;
  }
  const chatPanel = html`<section class="panel chat-panel" id="chat" aria-labelledby="h-chat">
    <header class="panel-head"><h2 id="h-chat">${avatar(d.lead, 22)} ${d.name} advisor</h2><span class="meta">answers cite current records</span></header>
    <div class="thread-scroll" data-region="chat" data-thread>${await chatThread(sql, s, id)}</div>
    <button type="button" class="new-msgs" data-new-msgs hidden>${icon('arrowDown')}New messages</button>
    ${founder ? html`<form method="post" action="/departments/${id}/chat" class="composer" id="composer" data-chat="${id}"><input type="hidden" name="csrf" value="${s.csrf}">
      <label for="q" class="sr-only">Message the ${d.name} advisor</label>
      <textarea id="q" name="body" required maxlength="4000" rows="2" placeholder="Ask about ${d.name.toLowerCase()}, or type a command like “pause ${id}”"></textarea>
      <div class="composer-bar"><span class="hint" data-chat-status>Enter to send · Shift+Enter for a new line</span><button class="btn btn-primary" type="submit">${icon('send')}Send</button></div></form>`
      : html`<p class="hint composer-off">Only the founder can message advisors.</p>`}
  </section>`;
  return {
    subtitle: html`${statePill(st.state)} <span>${st.why}</span> <span class="dim">· heartbeat ${time(st.heartbeat)}</span>`,
    actions: founder ? form(s, `/departments/${id}/${st.state === 'paused' ? 'resume' : 'pause'}`, '', st.state === 'paused' ? 'Resume department' : 'Pause department', st.state === 'paused' ? 'primary' : '',
      { icon: st.state === 'paused' ? 'play' : 'pause', confirm: st.state === 'paused' ? `Resume ${d.name}? It can claim work again.` : `Pause ${d.name}? It stops claiming new work and running work receives cancellation. Queued work is kept.` }) : undefined,
    crumbs: [['Departments', '/departments'], [d.name]],
    body: html`<p class="charter">${d.charter} <span class="dim">Lead: ${roleTitle(d.lead)} · owner: ${humanize(d.owner)}</span></p>
    <div class="workspace" data-tab="${tab}">
      <div class="ws-main">${tabs(`/departments/${id}`, tab, [['overview', 'Overview'], ['chat', 'Chat'], ['queue', 'Queue', queue.length], ['team', 'Team'], ['setup', 'Setup']])}${tab === 'chat' ? '' : content}</div>
      <div class="ws-chat">${chatPanel}</div>
    </div>` };
}
const cadence = (c: string) => {
  let m = c.match(/^daily:(\d\d:\d\d)$/); if (m) return `Daily at ${m[1]}`;
  m = c.match(/^weekly:(\d):(\d\d:\d\d)$/); if (m) return `Weekly, ${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][Number(m[1]) % 7]} ${m[2]}`;
  m = c.match(/^every:(\d+)$/); if (m) { const n = Number(m[1]); return n % 3600 === 0 ? `Every ${n / 3600} h` : `Every ${Math.round(n / 60)} min`; }
  m = c.match(/^monthly:(\d+):(\d\d:\d\d)$/); if (m) return `Monthly, day ${m[1]} at ${m[2]}`;
  return c;
};

// ---------------------------------------------------------------- work

export async function work(sql: Sql, q: Q, s: Session): Promise<PageOut> {
  const rows = await sql<{ id: string; title: string; kind: string; department: string; owner: string; status: string; severity: string; source: string; created_at: Date; next_action: string | null; demo: boolean; sensitivity: string }[]>`
    SELECT id, title, kind, department, owner, status, severity, source, created_at, next_action, demo, sensitivity FROM cases
     WHERE (${q.department ?? null}::text IS NULL OR department = ${q.department ?? null}) AND (${q.status ?? null}::text IS NULL OR status = ${q.status ?? null})
       AND (${q.severity ?? null}::text IS NULL OR severity = ${q.severity ?? null}) AND (${q.source ?? null}::text IS NULL OR source LIKE ${(q.source ?? '') + '%'})
       AND (${q.owner ?? null}::text IS NULL OR owner = ${q.owner ?? null}) AND (${q.open ?? '1'} = '0' OR closed_at IS NULL)
     ORDER BY severity, created_at DESC LIMIT 200`;
  const sel = (name: string, label: string, opts: [string, string][]) => html`<label class="field"><span>${label}</span><select name="${name}"><option value="">Any</option>${opts.map(([v, l]) => html`<option value="${v}" ${q[name] === v ? raw('selected') : ''}>${l}</option>`)}</select></label>`;
  const active = ['department', 'severity', 'status', 'owner', 'source'].filter((k) => q[k]).length + (q.open === '0' ? 1 : 0);
  return { subtitle: `${plural(rows.length, 'case')} · ${asOf()}`, body: html`<form class="filters" method="get" role="search" aria-label="Filter cases">
    ${sel('department', 'Department', DEPARTMENTS.map((d) => [d.id, d.name]))}${sel('severity', 'Priority', ['P0', 'P1', 'P2', 'P3'].map((p) => [p, humanize(p)]))}
    ${sel('status', 'Status', ['open', 'triaged', 'scheduled', 'in_review', 'pr_open', 'waiting_files', 'escalated', 'blocked', 'done', 'rejected'].map((x) => [x, humanize(x)]))}
    <label class="field"><span>Owner</span><input name="owner" value="${q.owner ?? ''}" placeholder="role id" size="14"></label><label class="field"><span>Source</span><input name="source" value="${q.source ?? ''}" placeholder="e.g. email" size="12"></label>
    ${sel('open', 'Show', [['1', 'Open only'], ['0', 'Open and closed']])}
    <div class="filter-actions"><button class="btn btn-primary">${icon('filter')}Apply</button>${active ? html`<a class="btn btn-ghost" href="/work">Clear ${active}</a>` : ''}</div></form>
  ${section('Cases', rows.length ? html`<ul class="caselist" role="list" data-region="cases">${rows.map((c) => html`<li class="case-row">
      <span class="case-pri">${badge(c.severity)}</span>
      <div class="case-main"><a href="/work/${c.id}" data-inspect class="case-title">${s.role !== 'founder' && c.sensitivity === 'restricted' ? `Restricted ${humanize(c.kind).toLowerCase()}` : c.title}</a> ${demo(c.demo)}
        <p class="case-meta">${deptName(c.department)} · ${roleTitle(c.owner)} · ${humanize(c.kind)} · from ${c.source} · ${time(c.created_at)}</p>
        ${c.next_action ? html`<p class="case-next">${icon('chevronRight')}${c.next_action}</p>` : ''}</div>
      <span class="case-status">${badge(c.status)}</span></li>`)}</ul>` : emptyState('No cases match these filters.', active ? html`<a href="/work">Clear filters</a>` : 'Cases arrive from support, monitoring, schedules and handoffs.'), `${rows.length} shown, highest priority first`)}` };
}

export async function caseDetail(sql: Sql, s: Session, id: string): Promise<PageOut | null> {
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
  const pending = decisions.filter((d) => d.status === 'pending');
  const prUrl = typeof c.data?.pr === 'string' && /^https:\/\/github\.com\//.test(c.data.pr) ? c.data.pr : null;
  return {
    subtitle: html`${badge(c.status)} ${badge(c.severity)} ${humanize(c.kind)} · ${deptName(c.department)} · owner <strong>${roleTitle(c.owner)}</strong> ${demo(c.demo)} ${c.sensitivity === 'restricted' ? badge('restricted') : ''} ${idChip(c.id)}`,
    title: restricted ? `Restricted ${humanize(c.kind).toLowerCase()} case` : c.title,
    crumbs: [['Work', '/work'], [restricted ? 'Restricted case' : c.title]],
    actions: prUrl ? html`<a class="btn" href="${prUrl}" rel="noreferrer" target="_blank">${icon('gitPr')}Pull request</a>` : undefined,
    body: html`
  ${callout(html`<strong>Next:</strong> ${c.next_action ?? 'No next action recorded.'}${c.deadline ? html` · due ${time(c.deadline)}` : ''}`, c.status === 'blocked' ? 'bad' : 'info', c.status === 'blocked' ? 'alert' : 'chevronRight')}
  ${pending.length ? callout(html`${plural(pending.length, 'decision')} wait for you: ${pending.map((d) => html`<a href="/decisions#${d.id}">${d.title}</a>`)}`, 'warn', 'decisions') : ''}
  ${stats(kpi('Cost', money(cost), `${plural(runs.length, 'model run')}`), kpi('Steps', wos.length, 'durable work orders'), kpi('Parent', c.parent_id ? caseLink(c.parent_id) : '—', `hop ${c.hop_count}`), kpi('Opened', time(c.created_at), `from ${c.source}`))}
  <div class="cols">
    ${section('Timeline', events.length ? html`<ol class="timeline">${events.map((e) => html`<li><span class="tl-dot" aria-hidden="true"></span><div><p><strong>${humanize(e.kind)}</strong> <span class="dim">by ${roleTitle(e.actor)} · ${time(e.at)}</span></p>
        ${e.kind === 'customer.message' || e.kind === 'customer.reply' ? (restricted ? html`<p class="dim">Customer text is restricted.</p>` : html`<blockquote class="quote">${e.body?.text ?? ''}</blockquote>`) : ''}
        ${Object.keys(e.body ?? {}).length && !restricted ? sourceRecord(e.body, 'Details') : ''}</div></li>`)}</ol>` : emptyState('No events yet.'), '', { region: 'timeline' })}
    ${section('Evidence', html`${restricted ? emptyState('Restricted evidence: founder only.') : html`${c.summary ? html`<p class="summary">${c.summary}</p>` : ''}${sourceRecord({ summary: c.summary, ...c.data }, 'Case record')}`}
      ${table(artifacts, [['Artifact', (a) => html`<a href="/artifacts/${a.id}">${humanize(a.kind)}</a>`], ['sha256', (a) => html`<code>${a.sha256.slice(0, 12)}</code>`], ['Size', (a) => `${a.bytes} B`], ['When', (a) => time(a.created_at)]], 'No artifacts.')}`)}
  </div>
  ${founder ? section('Actions', html`<div class="action-row">${form(s, `/cases/${id}/assign`, html`<label class="field"><span>Assign to</span><input name="owner" placeholder="role id, e.g. cx.lead" size="18" required></label>`, 'Assign')}
     ${c.kind === 'eng_proposal' && !c.closed_at ? form(s, `/cases/${id}/reject`, html`<label class="field"><span>Reason</span><input name="reason" placeholder="why not" required></label>`, 'Reject proposal', '', { danger: true, confirm: 'Reject this proposal? Its scheduled work is cancelled.' }) : ''}
     ${form(s, `/cases/${id}/link`, html`<label class="field"><span>Link to case</span><input name="other" placeholder="case id prefix" size="12" required></label>`, 'Link')}</div>`) : ''}
  ${section('Work and runs', html`${table(wos, [['Step', (w) => humanize(w.kind)], ['Agent', (w) => html`<span class="who-inline">${avatar(w.role, 20)}${roleTitle(w.role)}</span>`], ['Status', (w) => badge(w.status)], ['Detail', (w) => w.wait_reason ?? w.last_error?.slice(0, 200) ?? w.result?.summary ?? '']], 'No steps yet.')}
      ${table(runs, [['Run', (r) => humanize(r.kind)], ['Worker', (r) => html`<code>${r.worker_id}</code>`], ['Model', (r) => r.provider ? `${r.provider}/${r.model}` : 'rules'], ['Outcome', (r) => badge(r.outcome)], ['Cost', (r) => money(r.cost_cents)], ['When', (r) => time(r.started_at)]], 'No runs.')}`)}
  <div class="cols">
    ${section('Permission checks', html`${table(policyAudit, [['When', (p) => time(p.at)], ['Tool', (p) => html`<code>${p.action.slice(5)}</code>`], ['Result', (p) => badge(p.result)], ['Policy', (p) => p.policy ?? p.detail?.reason ?? '']], 'No tool calls.')}
      ${table(decisions, [['Founder decision', (d) => html`<a href="/decisions#${d.id}">${d.title}</a>`], ['Status', (d) => badge(d.status)], ['Impact', (d) => d.impact]], '')}`)}
    ${section('Handoffs, releases and messages', html`${table(handoffs, [['From → to', (h) => `${deptName(h.from_dept)} → ${deptName(h.to_dept)}`], ['Status', (h) => badge(h.status)], ['Linked', (h) => h.child_case && h.child_case !== id ? caseLink(h.child_case) : caseLink(h.parent_case)], ['Reason', (h) => h.reason ?? '']], 'No handoffs.')}
      ${table(releases, [['Release', (r) => html`<a href="/releases#${r.id}">${short(r.id)}</a>`], ['Commit', (r) => html`<code>${r.commit_sha.slice(0, 8)}</code>`], ['Env', (r) => humanize(r.environment)], ['Target', (r) => r.target], ['Status', (r) => badge(r.status)]], '')}
      ${table(messages, [['Message', (m) => html`<code>${m.idempotency_key}</code>`], ['State', (m) => badge(m.state)], ['Delivery', (m) => m.provider_ref?.startsWith('journal:') ? 'recorded, not delivered (provider not configured)' : m.provider_ref ?? '']], '')}`)}
  </div>` };
}

// ---------------------------------------------------------------- team

export async function agents(sql: Sql, s: Session): Promise<PageOut> {
  const f = await floor(sql, s);
  const routing = await getSetting<Record<string, { provider: string; model: string }[]>>(sql, 'routing', (await import('./agents.ts')).DEFAULT_ROUTING);
  const score = new Map((await getSetting<{ role: string; runs: number; ok: number; cost: number; invalid: number }[]>(sql, 'scorecards', [])).map((x) => [x.role, x]));
  const live = await sql<{ role: string; runs: number; ok: number; cost: number }[]>`SELECT w.role, count(*)::int runs, count(*) FILTER (WHERE r.outcome='succeeded')::int ok, COALESCE(sum(r.cost_cents),0)::int cost FROM runs r JOIN work_orders w ON w.id = r.work_order_id WHERE r.started_at > now() - interval '30 days' GROUP BY w.role`;
  const workers = await sql<{ id: string; kind: string; host: string; status: string; current_work_order: string | null; last_heartbeat: Date }[]>`SELECT id, kind, host, status, current_work_order, last_heartbeat FROM workers WHERE last_heartbeat > now() - interval '1 hour' ORDER BY last_heartbeat DESC LIMIT 20`;
  const health = await sql<{ provider: string; status: string; until: Date | null; last_error: string | null }[]>`SELECT provider, status, until, last_error FROM provider_health`;
  const roles = await sql<{ id: string; paused: boolean }[]>`SELECT id, paused FROM roles`;
  const counts = Object.fromEntries((['working', 'queued', 'waiting', 'blocked', 'paused', 'unavailable', 'idle'] as const).map((k) => [k, f.agents.filter((a) => a.state === k).length]));
  return { subtitle: `${f.agents.length} agents in ${DEPARTMENTS.length} departments · ${asOf()}`, body: html`
  ${stats(...(['working', 'queued', 'waiting', 'blocked', 'paused', 'unavailable', 'idle'] as const).map((k) => kpi(STATE_LABEL[k], counts[k], '', ['blocked'].includes(k) && counts[k] ? 'bad' : '')))}
  ${section('Team', html`<div class="team-table" data-region="team">${table(f.agents, [
    ['Agent', (a) => html`<span class="who-inline">${avatar(a.id, 28)}<span><a href="/agents/${a.id}" data-inspect class="strong">${a.title}</a><span class="dim block">${deptName(a.dept)}</span></span></span>`],
    ['State', (a) => statePill(a.state, f.stale)], ['Doing or why', (a) => html`<span class="clamp">${a.state === 'working' && a.task ? a.task.caseTitle ?? a.reason : a.reason}</span>`],
    ['Model', (a) => a.tier === 'rules' ? html`<span class="dim">Automated</span>` : html`<span title="${(routing[a.tier] ?? []).map((c) => `${c.provider}/${c.model}`).join(' → ')}">${humanize(a.tier)}</span>`],
    ['30 days', (a) => { const x = live.find((l) => l.role === a.id) ?? score.get(a.id); return x ? `${x.ok}/${x.runs} ok · ${money(x.cost)}` : html`<span class="dim">—</span>`; }],
    ['Last active', (a) => time(a.lastActive)],
    ['', (a) => s.role === 'founder' ? (() => { const p = roles.find((r) => r.id === a.id)?.paused; return form(s, `/roles/${a.id}/${p ? 'resume' : 'pause'}`, '', p ? 'Resume' : 'Pause', 'btn-sm btn-ghost', { confirm: p ? `Resume ${a.title}?` : `Pause ${a.title}? It stops claiming new work; queued work is kept.` }); })() : '']], 'No roles.', 'dense team')}</div>`)}
  <div class="cols">
    ${section('Worker processes', table(workers, [['Worker', (w) => html`<code>${w.id}</code>`], ['Kind', (w) => humanize(w.kind)], ['State', (w) => badge(Date.now() - new Date(w.last_heartbeat).getTime() > 120_000 && w.status !== 'gone' ? 'unavailable' : w.status)], ['Current', (w) => w.current_work_order ? html`<code>${short(w.current_work_order)}</code>` : '—'], ['Heartbeat', (w) => time(w.last_heartbeat)]], 'No worker has started yet. Agents stay unavailable until one does.'), 'one process serves many agents', { region: 'workers' })}
    ${section('Model providers', table(health, [['Provider', (h) => h.provider], ['Status', (h) => badge(h.status)], ['Until', (h) => time(h.until)], ['Last error', (h) => h.last_error?.slice(0, 120) ?? '']], 'No provider has been called yet.'))}
  </div>` };
}

// ---------------------------------------------------------------- engineering

export async function engineering(sql: Sql, s: Session): Promise<PageOut> {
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
  const open = incoming.filter((c) => !['done', 'rejected', 'closed'].includes(c.status));
  const asks = open.filter(needsYou);
  // Twelve near-identical waiting rows read as one group: "N requests wait on the same files".
  const groups = new Map<string, typeof open>();
  for (const c of open.filter((x) => !needsYou(x))) { const k = `${c.status}|${c.next_action ?? ''}`; groups.set(k, [...(groups.get(k) ?? []), c]); }
  const reqRow = (c: typeof incoming[number]) => html`<li class="case-row"><div class="case-main"><a href="/work/${c.id}" data-inspect class="case-title">${c.title}</a> ${demo(c.demo)}<p class="case-meta">${c.parent_id ? html`from ${caseLink(c.parent_id, 'case')} · ` : ''}${time(c.created_at)}</p></div><span class="case-status">${needsYou(c) ? badge('needs your approval') : badge(c.status)}</span>
    ${founder && needsYou(c) ? html`<div class="row-actions">${form(s, `/cases/${c.id}/approve`, '', 'Approve', 'primary', { icon: 'check' })}${form(s, `/cases/${c.id}/reject`, html`<input name="reason" placeholder="Reason" aria-label="Reason for rejecting" size="10" required>`, 'Reject', '', { danger: true })}</div>` : ''}</li>`;
  return {
    subtitle: hb ? html`${badge(hb.status)} Planner ran ${time(hb.at)} (${hb.detail.trigger}): ${hb.detail.reason}` : 'The planner has not run yet. It runs when work arrives, when a coding worker frees up, and every 30 minutes.',
    actions: founder ? html`<span id="planner">${form(s, '/engineering/plan', '', 'Run planner now', 'primary', { icon: 'zap' })}</span>` : undefined,
    body: html`
  <div data-region="eng-stats">${stats(kpi('Running', active.length, `of ${plural(concurrency, 'coding slot')} on the 16 GB host`), kpi('Needs you', asks.length, 'package-manager changes wait for your yes', asks.length ? 'warn' : ''),
    kpi('Requests open', open.length, 'from other departments'), kpi('Proposals open', proposals.filter((p) => ['open', 'waiting_files'].includes(p.status)).length, 'evidence-backed, deduplicated'),
    kpi('Model providers', providers.eligible.map((p) => p.provider).join(', ') || 'none eligible', providers.skipped.join('; ') || 'strong tier'))}</div>
  <div class="cols">
    ${section('Now', html`${active.length ? html`<ul class="plain now">${active.map((a) => html`<li class="now-item">${avatar(a.role, 32)}<div><p><strong>${roleTitle(a.role)}</strong> · ${humanize(a.kind)} · ${caseLink(a.case_id, 'case')}</p><p class="dim">${a.mission.split('\n')[0]!.slice(0, 140)}</p><p class="dim">on <code>${a.lease_owner}</code> · updated ${time(a.updated_at)}</p></div></li>`)}</ul>` : emptyState('No task running.', 'The planner schedules the next eligible request when a coding slot is free.')}
      ${table(coders, [['Coding worker', (w) => html`<code>${w.id}</code>`], ['State', (w) => badge(Date.now() - new Date(w.last_heartbeat).getTime() > 120_000 ? 'unavailable' : w.status)], ['Heartbeat', (w) => time(w.last_heartbeat)]], 'No coding worker process running.')}`, '', { region: 'eng-now' })}
    ${section('Next eligible', table(next.slice(0, 5), [['Candidate', (c) => caseLink(c.id, c.title)], ['Type', (c) => c.kind === 'engineering' ? 'Department request' : 'Proactive'], ['Status', (c) => badge(c.status)]], 'Nothing eligible right now.'), next.length > 5 ? `top 5 of ${next.length}` : 'in planner order')}
  </div>
  ${section('Requests from departments', html`${asks.length ? html`<p class="hint">Requests marked <strong>needs your approval</strong> run package-manager commands (pnpm update/install), so each waits for your yes.</p><ul class="caselist" role="list">${asks.map(reqRow)}</ul>` : ''}
    ${[...groups.values()].map((g) => g.length > 2 ? html`<details class="group"><summary>${icon('chevronRight')}<span class="strong">${g.length} requests</span> ${badge(g[0]!.status)} <span class="dim">${g[0]!.next_action ?? ''}</span></summary><ul class="caselist" role="list">${g.map(reqRow)}</ul></details>` : html`<ul class="caselist" role="list">${g.map(reqRow)}</ul>`)}
    ${open.length ? '' : emptyState('No open requests.')}`, founder && asks.length > 1 ? form(s, '/engineering/approve-all-dependency', '', `Approve all ${asks.length}`, '', { confirm: `Approve all ${asks.length} dependency requests? Each runs package-manager commands in the sandbox and still goes through review.` }) : '', { region: 'eng-requests', id: 'requests' })}
  ${section('Proactive proposals', table(proposals, [['Proposal', (p) => html`${caseLink(p.id, p.title)} ${demo(p.demo)}<div class="dim">${p.data.source ?? ''}</div>`], ['Benefit', (p) => p.data.benefit], ['Risk', (p) => humanize(p.data.risk)], ['Priority', (p) => p.data.priority], ['Status', (p) => badge(p.status)],
    ['', (p) => founder && !['done', 'rejected'].includes(p.status) ? html`<div class="row-actions">${p.status === 'open' && !p.data.approvedBy ? form(s, `/cases/${p.id}/approve`, '', 'Approve', 'primary') : ''}${form(s, `/cases/${p.id}/reject`, html`<input name="reason" placeholder="Reason" aria-label="Reason for rejecting" size="10" required>`, 'Reject', '', { danger: true })}</div>` : '']], 'No proposals yet.'))}
  <div class="cols">
    ${section('Reviews', table(reviews, [['Case', (r) => caseLink(r.case_id)], ['Verdict', (r) => badge(r.body.verdict)], ['Reviewer', (r) => html`${r.body.reviewer}<div class="dim">${r.body.independence ?? ''}</div>`], ['QA', (r) => badge(r.body.qa)], ['Findings', (r) => (r.body.findings ?? []).length]], 'No reviews yet.'))}
    ${section('Measured outcomes', table(outcomes, [['Task', (o) => caseLink(o.id, o.title)], ['Outcome', (o) => o.data.outcome], ['Closed', (o) => time(o.closed_at)]], 'No completed tasks yet.'))}
  </div>
  ${section('Deployments', releaseTable(releases), html`<a href="/releases">All releases</a>`)}` };
}

function releaseTable(rows: { id: string; repo: string; commit_sha: string; environment: string; target: string; status: string; created_at: Date; compat: any }[]) {
  return table(rows, [['Release', (r) => html`<span id="${r.id}"><code>${short(r.id)}</code></span>`], ['Repo', (r) => r.repo], ['Commit', (r) => html`<code>${r.commit_sha.slice(0, 10)}</code>`], ['Env', (r) => humanize(r.environment)], ['Target', (r) => r.target], ['Status', (r) => badge(r.status)],
    ['Compatibility', (r) => r.compat?.reason ?? ''], ['Rollback', (r) => rows.some((x) => x.repo === r.repo && x.target === r.target && x.status === 'smoke_passed' && x.created_at < r.created_at) ? 'Eligible (earlier passing release)' : html`<span class="dim">No earlier passing release</span>`], ['When', (r) => time(r.created_at)]], 'No releases yet. Releases appear when an approved change deploys.');
}

export async function releases(sql: Sql): Promise<PageOut> {
  const rows = await sql<any[]>`SELECT * FROM releases ORDER BY created_at DESC LIMIT 100`;
  return { subtitle: 'Build numbers, runtime versions and commits as each release records them', body: section('Release records', releaseTable(rows), `${rows.length} shown`) };
}

export async function incidents(sql: Sql): Promise<PageOut> {
  const rows = await sql<{ id: string; title: string; severity: string; status: string; data: any; created_at: Date; closed_at: Date | null }[]>`SELECT id, title, severity, status, data, created_at, closed_at FROM cases WHERE kind = 'incident' ORDER BY closed_at NULLS FIRST, severity, created_at DESC LIMIT 50`;
  const actions = await sql<{ at: Date; action: string; result: string; case_id: string }[]>`SELECT at, action, result, case_id FROM audit WHERE case_id = ANY(${rows.map((r) => r.id)}) AND action IN ('emergency.notify','handoff.escalated','tool.campaign.pause','tool.integration.pause') ORDER BY at DESC LIMIT 30`;
  return { subtitle: 'Reliability checks run every 5 minutes', body: html`${section('Incidents', table(rows, [['Incident', (i) => caseLink(i.id, i.title)], ['Priority', (i) => badge(i.severity)], ['Status', (i) => badge(i.status)], ['Detected', (i) => time(i.created_at)], ['Timeline', (i) => `${(i.data.timeline ?? []).length} entries`],
    ['Recovery evidence', (i) => i.data.recovery ? html`<span class="clamp">${JSON.stringify(i.data.recovery).slice(0, 120)}</span>` : i.closed_at ? 'Closed' : html`<span class="dim">Open</span>`]], 'No incidents recorded.'), '', { region: 'incidents' })}
  ${section('Response actions', table(actions, [['When', (a) => time(a.at)], ['Action', (a) => humanize(a.action)], ['Result', (a) => badge(a.result)], ['Incident', (a) => caseLink(a.case_id)]], 'No response actions.'))}` };
}

// ---------------------------------------------------------------- support

export async function support(sql: Sql, s: Session): Promise<PageOut> {
  const founder = s.role === 'founder';
  const threads = await sql<{ id: string; title: string; status: string; severity: string; deadline: Date | null; data: any; created_at: Date; demo: boolean; summary: string; closed_at: Date | null }[]>`SELECT id, title, status, severity, deadline, data, created_at, demo, summary, closed_at FROM cases WHERE kind = 'support' ORDER BY closed_at NULLS FIRST, deadline NULLS LAST LIMIT 50`;
  const complaints = await sql<{ id: string; title: string; status: string; next_action: string | null; created_at: Date }[]>`SELECT id, title, status, next_action, created_at FROM cases WHERE kind = 'complaint' ORDER BY closed_at NULLS FIRST, created_at DESC LIMIT 30`;
  const pending = await sql<{ id: string; case_id: string; input: any; wait_reason: string | null; status: string }[]>`SELECT id, case_id, input, wait_reason, status FROM work_orders WHERE kind = 'support.reply' AND status IN ('queued','waiting','leased') ORDER BY created_at`;
  const templates = new Map((await sql<{ slug: string; body: string }[]>`SELECT DISTINCT ON (slug) slug, body FROM knowledge WHERE kind = 'template' ORDER BY slug, version DESC`).map((t) => [t.slug, t.body]));
  const overdue = (t: { deadline: Date | null; status: string }) => t.deadline && new Date(t.deadline) < new Date() && !['done', 'closed'].includes(t.status);
  return {
    subtitle: html`Acknowledge within 5 minutes; substantive reply within one business day (Mon–Fri 09:00–17:00 Sydney). Customer text is restricted evidence${founder ? '' : ' (hidden for your role)'}.`,
    body: html`
  ${section('Inbox', threads.length ? html`<ul class="caselist inbox" role="list" data-region="inbox">${threads.map((t) => html`<li class="case-row ${t.closed_at ? 'is-closed' : ''}">
      <span class="case-pri">${badge(t.severity)}</span>
      <div class="case-main"><a href="/work/${t.id}" data-inspect class="case-title">${founder ? t.title : `Restricted ${t.data.topic ?? 'message'}`}</a> ${demo(t.demo)}
        <p class="case-meta">${humanize(t.data.triage?.category ?? t.data.topic ?? 'uncategorised')} · opened ${time(t.created_at)}</p>
        ${founder && t.summary ? html`<p class="case-next">${t.summary}</p>` : ''}</div>
      <span class="case-status">${badge(t.status)}<span class="sla ${overdue(t) ? 't-bad' : ''}">${t.deadline ? html`${icon('clock')}${overdue(t) ? 'Overdue' : 'Due'} ${time(t.deadline)}` : ''}</span></span></li>`)}</ul>`
    : emptyState('No support messages yet.', 'Studio’s support requests connect via STUDIO_SUPPORT_DATABASE_URL; manual intake is below.'), `${threads.filter((t) => !t.closed_at).length} open`)}
  <div class="cols">
    ${section('Replies waiting to send', table(pending, [['Case', (p) => caseLink(p.case_id)], ['Template', (p) => html`<code>${p.input.template}</code>`], ['Preview', (p) => html`<span class="clamp">${(templates.get(p.input.template) ?? '').replace(/\{\{(\w+)\}\}/g, (_: string, k: string) => String(p.input.vars?.[k] ?? `{${k}}`))}</span>`], ['State', (p) => html`${badge(p.status)} <span class="dim">${p.wait_reason ?? ''}</span>`]], 'No replies pending.'), 'approved templates only')}
    ${section('Complaints', table(complaints, [['Complaint', (c) => caseLink(c.id, founder ? c.title : 'Complaint')], ['Status', (c) => badge(c.status)], ['Next', (c) => c.next_action ?? ''], ['Opened', (c) => time(c.created_at)]], 'No complaints.'))}
  </div>
  ${founder ? section('Manual intake', html`<form method="post" action="/support/intake" class="stack"><input type="hidden" name="csrf" value="${s.csrf}">
    <div class="action-row"><label class="field"><span>Topic</span><select name="topic"><option>booking</option><option>payment</option><option>account</option><option>business</option><option>other</option></select></label>
    <label class="field"><span>App</span><select name="app"><option>customer</option><option>business</option></select></label></div>
    <label class="field"><span>Customer message</span><textarea name="message" required rows="3" placeholder="Paste the customer's message"></textarea></label><div><button class="btn btn-primary">Open case</button></div></form>`, 'opens a support case and triages it') : ''}` };
}

// ---------------------------------------------------------------- finance

/** Founder and accountant set the reconciliation materiality threshold (dollars in, cents stored). */
const materialityForm = (s: Session, cents: number | null) => s.role === 'founder' || s.role === 'accountant'
  ? form(s, '/finance/materiality', html`<label class="field"><span>Materiality (AUD; blank = escalate every difference)</span><input id="materiality" name="dollars" type="number" min="0" step="0.01" value="${cents == null ? '' : (cents / 100).toFixed(2)}"></label>`, 'Set materiality')
  : '';

/** Single-series bar chart of closing cash per week, with the reserve as a labelled line. Bars carry native tooltips; the table below is the accessible view. */
function cashChart(periods: { label: string; closingCents: number }[], reserveCents: number | null): Raw {
  const W = 1000, H = 230, padL = 64, padR = 112, padB = 26, padT = 14;
  const max = Math.max(...periods.map((p) => p.closingCents), reserveCents ?? 0) * 1.1 || 1;
  const min = Math.min(0, ...periods.map((p) => p.closingCents));
  const y = (v: number) => padT + (H - padT - padB) * (1 - (v - min) / (max - min));
  const bw = (W - padL - padR) / periods.length;
  const ticks = [0, 0.5, 1].map((t) => min + (max - min) * t);
  const k = (c: number) => `A$${Math.round(c / 100).toLocaleString('en-AU')}`;
  return html`<figure class="chart"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Closing cash by week, ${k(periods[0]!.closingCents)} in week 1 to ${k(periods.at(-1)!.closingCents)} in week ${periods.length}${reserveCents != null ? `; reserve ${k(reserveCents)}` : ''}. Table follows.">
    ${ticks.map((t) => raw(`<line class="grid" x1="${padL}" x2="${W - padR}" y1="${y(t)}" y2="${y(t)}"/><text class="axis" x="${padL - 8}" y="${y(t) + 4}" text-anchor="end">${k(t)}</text>`))}
    ${periods.map((p, i) => { const top = y(Math.max(0, p.closingCents)); const base = y(0); return raw(`<g class="bar${reserveCents != null && p.closingCents < reserveCents ? ' below' : ''}"><title>Week of ${p.label}: ${k(p.closingCents)}</title><rect x="${padL + i * bw + bw * 0.18}" y="${top}" width="${bw * 0.64}" height="${Math.max(1, base - top)}" rx="4"/><text class="axis" x="${padL + i * bw + bw / 2}" y="${H - 6}" text-anchor="middle">${i + 1}</text></g>`); })}
    ${reserveCents != null ? raw(`<line class="reserve" x1="${padL}" x2="${W - padR + 8}" y1="${y(reserveCents)}" y2="${y(reserveCents)}"/><text class="reserve-label" x="${W - padR + 14}" y="${y(reserveCents) + 4}">Reserve ${k(reserveCents)}</text>`) : ''}
  </svg><figcaption class="dim">Closing cash per week (AUD). Week numbers on the axis; hover a bar for its value.</figcaption></figure>`;
}

export async function finance(sql: Sql, s: Session, q: Q = {}): Promise<PageOut> {
  const [recon] = await sql<{ body: any; as_of: Date; source_period: string; recon_status: string; demo: boolean }[]>`SELECT body, as_of, source_period, recon_status, demo FROM financial_snapshots WHERE kind = 'reconciliation' ORDER BY as_of DESC LIMIT 1`;
  const exceptions = await sql<{ id: string; title: string; status: string; data: any; demo: boolean }[]>`SELECT id, title, status, data, demo FROM cases WHERE kind = 'finance_exception' ORDER BY closed_at NULLS FIRST, created_at DESC LIMIT 30`;
  const [f13] = await sql<{ body: any; as_of: Date; assumption_version: number; source_period: string; demo: boolean }[]>`SELECT body, as_of, assumption_version, source_period, demo FROM financial_snapshots WHERE kind = 'forecast13w' ORDER BY as_of DESC LIMIT 1`;
  const [f12] = await sql<{ body: any; assumption_version: number; source_period: string }[]>`SELECT body, assumption_version, source_period FROM financial_snapshots WHERE kind = 'forecast12m' ORDER BY as_of DESC LIMIT 1`;
  const [val] = await sql<{ body: any; as_of: Date }[]>`SELECT body, as_of FROM financial_snapshots WHERE kind = 'valuation' ORDER BY as_of DESC LIMIT 1`;
  const assumptions = await sql<{ version: number; note: string; created_by: string; created_at: Date; body: any }[]>`SELECT version, note, created_by, created_at, body FROM forecast_assumptions ORDER BY version DESC`;
  const expenses = await sql<{ vendor: string; category: string; amount_cents: number; incurred_on: Date; demo: boolean }[]>`SELECT vendor, category, amount_cents, incurred_on, demo FROM expenses ORDER BY incurred_on DESC LIMIT 20`;
  const imports = await sql<{ source: string; period: string; rows: number; imported_at: Date; demo: boolean }[]>`SELECT source, period, rows, imported_at, demo FROM fin_imports ORDER BY imported_at DESC LIMIT 10`;
  const close = await sql<{ source_period: string; body: any }[]>`SELECT source_period, body FROM financial_snapshots WHERE kind = 'close' ORDER BY source_period DESC LIMIT 3`;
  const materiality = await getSetting<number | null>(sql, 'finance.materiality_cents', null);
  const used = f13 ? assumptions.find((a) => a.version === f13.assumption_version) : undefined;
  const periodCols = (unit: string): [string, (p: any) => unknown][] => [[unit, (p) => p.label], ['Salons', (p) => p.salons], ['Bookings', (p) => p.bookings], ['GMV (not revenue)', (p) => money(p.gmvCents)], ['Revenue', (p) => money(p.revenueCents)], ['Receipts', (p) => money(p.receiptsCents)], ['Payments', (p) => money(p.paymentsCents)], ['Contribution', (p) => money(p.contributionCents)], ['Closing cash', (p) => money(p.closingCents)]];
  return {
    subtitle: html`Read-only: Finance never changes Studio's ledger. Forecast inputs are placeholders until the pilot produces actuals.`,
    body: html`
  ${q.materiality === 'rejected' ? callout('That materiality value was not saved: enter a dollar amount of zero or more, or leave it blank.', 'bad', 'alert') : ''}
  ${q.import === 'rejected' ? callout('The bank file was rejected: it did not match date,description,amount,reference. Nothing was imported; the reasons are in the audit log.', 'bad', 'alert') : ''}
  ${callout(html`Materiality threshold: ${materiality == null ? html`<strong>not approved by the accountant</strong>, so every reconciliation difference escalates.` : html`<strong>${money(materiality)}</strong>.`} ${materialityForm(s, materiality)}`, materiality == null ? 'warn' : 'info', 'finance')}
  <div class="cols">
    ${section('13-week cash', f13 ? html`<p class="lede">${f13.body.runwayWeek ? html`${icon('alert')} <strong>Cash falls below the reserve in week ${f13.body.runwayWeek}.</strong>` : html`Cash stays above the reserve for all 13 weeks.`} <span class="dim">Assumptions v${f13.assumption_version}${f13.demo ? ' (demo)' : ''} · from ${f13.source_period} · computed ${time(f13.as_of)}</span></p>
      ${cashChart(f13.body.periods, used?.body.reserveCents ?? null)}
      ${used ? html`<details class="source"><summary>${icon('chevronRight')}Assumptions used (v${used.version})</summary><p class="dim">${used.note}</p><dl class="mini cols-3">${Object.entries(used.body).filter(([k]) => k !== 'note').map(([k, v]) => html`<div><dt>${humanize(k.replace(/([A-Z])/g, ' $1').toLowerCase())}</dt><dd>${/Cents$/.test(k) ? money(Number(v)) : /Bp$/.test(k) ? `${Number(v) / 100}%` : String(v)}</dd></div>`)}</dl></details>` : ''}`
      : emptyState('No forecast yet.', 'It runs Mondays 08:00 Sydney.'), 'AUD · weekly', { cls: 'span-2' })}
  </div>
  <div class="cols">
    ${section('Daily reconciliation', recon ? html`<p>${badge(recon.recon_status)} ${demo(recon.demo)} <strong>${recon.body.matched}</strong> matched, <strong>${recon.body.exceptions.length}</strong> exceptions. Period ${recon.source_period}, computed ${time(recon.as_of)}.</p>${sourceRecord(recon.body.totals, 'Totals')}` : emptyState('No reconciliation yet.', 'Import Stripe and bank data.'), 'ledger ↔ Stripe ↔ bank, matched by provider id')}
    ${section('Exceptions', table(exceptions, [['Exception', (e) => html`${caseLink(e.id, e.title)} ${demo(e.demo)}`], ['Amount', (e) => money(e.data.differenceCents)], ['Age', (e) => `${e.data.ageDays} d`], ['Status', (e) => badge(e.status)]], 'No exceptions.'))}
  </div>
  ${section(`13-week table`, f13 ? table(f13.body.periods, periodCols('Week of'), '', 'num') : emptyState('No forecast yet.'), f13 ? `assumptions v${f13.assumption_version} · AUD` : '')}
  ${section(`12-month forecast`, f12 ? table(f12.body.periods, periodCols('Month'), '', 'num') : emptyState('No forecast yet.'), f12 ? `assumptions v${f12.assumption_version} · AUD` : '')}
  <div class="cols">
    ${section('Assumption versions', table(assumptions, [['Version', (a) => `v${a.version}`], ['Note', (a) => a.note], ['By', (a) => a.created_by], ['When', (a) => time(a.created_at)], ['Commission', (a) => `${a.body.effectiveCommissionBp / 100}%`], ['Salons +/wk', (a) => a.body.salonsOnboardedPerWeek]]))}
    ${section('Valuation scenario', val ? html`<p>As of ${val.body.asOf}. Data quality: ${badge(val.body.dataQuality)}</p><p>Revenue multiple range: <strong>${money(val.body.revenueMultiple.lowCents)} – ${money(val.body.revenueMultiple.highCents)}</strong></p>${table(val.body.dcf, [['Discount rate', (d: any) => `${d.rate * 100}%`], ['Value', (d: any) => money(d.valueCents)]])}<h3>Missing evidence</h3><ul class="plain">${val.body.missingEvidence.map((m: string) => html`<li>${m}</li>`)}</ul>` : emptyState('Quarterly; none yet.'))}
  </div>
  <div class="cols">
    ${section('Expenses', table(expenses, [['Vendor', (e) => html`${e.vendor} ${demo(e.demo)}`], ['Category', (e) => humanize(e.category)], ['Amount', (e) => money(e.amount_cents)], ['Date', (e) => date(e.incurred_on)]], 'No expenses recorded.'))}
    ${section('Imports and close', html`${table(imports, [['Source', (i) => html`${i.source} ${demo(i.demo)}`], ['Period', (i) => i.period], ['Rows', (i) => i.rows], ['When', (i) => time(i.imported_at)]], 'No imports.')}${table(close, [['Close', (c) => c.source_period], ['Open exceptions', (c) => c.body.openExceptions], ['Charges', (c) => money(c.body.charges)]], '')}
      ${s.role === 'founder' || s.role === 'accountant' ? html`<form method="post" action="/finance/import" class="stack"><input type="hidden" name="csrf" value="${s.csrf}"><label class="field" for="csv"><span>Bank CSV (date,description,amount,reference; validated, checksummed, never edits the ledger)</span><textarea id="csv" name="csv" required rows="3"></textarea></label><div class="action-row"><label class="field"><span>Period</span><input name="period" placeholder="YYYY-MM" required size="8" pattern="\\d{4}-\\d{2}"></label><button class="btn">Import</button></div></form>` : ''}`)}
  </div>` };
}

// ---------------------------------------------------------------- compliance, growth, knowledge

export async function compliance(sql: Sql): Promise<PageOut> {
  const obligations = await sql<{ id: string; title: string; responsible: string; applicability: string; deadline: Date | null; next_review: Date | null; status: string; studio_ref: string | null; source_url: string | null }[]>`SELECT * FROM obligations ORDER BY next_review NULLS LAST`;
  const changes = await sql<{ source_url: string; fetched_at: Date; changed: boolean; sha256: string }[]>`SELECT source_url, fetched_at, changed, sha256 FROM source_snapshots ORDER BY fetched_at DESC LIMIT 20`;
  const policies = await sql<{ slug: string; version: number; title: string; effective_from: Date; approved_by: string | null }[]>`SELECT slug, version, title, effective_from, approved_by FROM knowledge WHERE kind = 'policy' ORDER BY slug, version DESC`;
  const decisions = await sql<{ id: string; title: string; status: string }[]>`SELECT id, title, status FROM decisions WHERE kind IN ('legal','refund','finance_exception') ORDER BY created_at DESC LIMIT 20`;
  return { subtitle: 'Legal and accounting determinations stay with the named professional or the founder. Studio Ops prepares, reminds, collects evidence and implements recorded decisions.', body: html`
  ${section('Obligations', table(obligations, [['Obligation', (o) => html`<span class="strong">${o.title}</span><div class="dim">${o.id}${o.studio_ref ? ` · Studio ${o.studio_ref}` : ''}</div>`], ['Owner', (o) => humanize(o.responsible)], ['Applies', (o) => badge(o.applicability)], ['Status', (o) => badge(o.status)],
    ['Next review', (o) => o.next_review ? html`${date(o.next_review)} <span class="dim">${ago(o.next_review)}</span>` : '—'], ['Source', (o) => o.source_url ? html`<a href="${o.source_url}" rel="noreferrer" target="_blank">Official source ${icon('external')}</a>` : html`<span class="dim">None recorded</span>`]]), 'seeded from Studio ai/BLOCKERS.md at 6f973ee')}
  <div class="cols">
    ${section('Source changes', table(changes, [['Source', (c) => c.source_url.replace(/^https:\/\//, '')], ['Fetched', (c) => time(c.fetched_at)], ['Changed', (c) => badge(c.changed ? 'changed' : 'unchanged')], ['sha256', (c) => html`<code>${c.sha256.slice(0, 12)}</code>`]], 'No snapshots yet; weekly on Tuesdays 09:00 Sydney.'))}
    ${section('Policy versions', table(policies, [['Policy', (p) => html`${p.title} <span class="dim">${p.slug} v${p.version}</span>`], ['Effective', (p) => date(p.effective_from)], ['Approved by', (p) => p.approved_by ?? '—']], 'No approved policy documents.'))}
  </div>
  ${section('Professional decisions', table(decisions, [['Decision', (d) => html`<a href="/decisions#${d.id}">${d.title}</a>`], ['Status', (d) => badge(d.status)]], 'None.'))}` };
}

export async function growth(sql: Sql): Promise<PageOut> {
  const campaigns = await sql<{ id: string; name: string; channel: string; status: string; weekly_post_cap: number; spend_cents: number; weekly_spend_cap_cents: number; demo: boolean }[]>`SELECT * FROM campaigns ORDER BY created_at DESC`;
  const items = await sql<{ scheduled_for: Date; content: string; state: string; reject_reason: string | null; name: string }[]>`SELECT i.scheduled_for, i.content, i.state, i.reject_reason, c.name FROM campaign_items i JOIN campaigns c ON c.id = i.campaign_id ORDER BY i.scheduled_for DESC LIMIT 30`;
  const funnel = await sql<{ stage: string; n: number }[]>`SELECT stage, count(*)::int n FROM contacts WHERE kind = 'salon' GROUP BY stage ORDER BY n DESC`;
  const leads = await sql<{ name: string; stage: string; consent_basis: string | null; owner: string; next_action: string | null; last_touch_at: Date | null; demo: boolean; suppressed: boolean }[]>`SELECT name, stage, consent_basis, owner, next_action, last_touch_at, demo, suppressed FROM contacts ORDER BY created_at DESC LIMIT 30`;
  const [{ suppressed }] = await sql<{ suppressed: number }[]>`SELECT count(*)::int suppressed FROM contacts WHERE suppressed`;
  const top = Math.max(1, ...funnel.map((f) => f.n));
  return { subtitle: 'Posting needs an approved campaign and the social-posting policy; suppression applies across every campaign.', body: html`
  ${stats(kpi('Campaign spend', money(campaigns.reduce((a, c) => a + c.spend_cents, 0)), 'all campaigns, to date'), kpi('Campaigns live', campaigns.filter((c) => c.status === 'active').length, `${campaigns.length} total`), kpi('Suppressed contacts', suppressed, 'never contacted again'))}
  ${section('Campaigns', table(campaigns, [['Campaign', (c) => html`<span class="strong">${c.name}</span> ${demo(c.demo)}`], ['Channel', (c) => humanize(c.channel)], ['Status', (c) => badge(c.status)], ['Caps', (c) => `${c.weekly_post_cap} posts/wk · ${money(c.weekly_spend_cap_cents)}/wk`], ['Spend', (c) => html`${money(c.spend_cents)} ${meter(c.weekly_spend_cap_cents ? c.spend_cents / c.weekly_spend_cap_cents : 0, 'Spend against weekly cap')}`]], 'No campaigns yet.'))}
  ${section('Content calendar', items.length ? html`<ol class="calendar">${items.map((i) => html`<li><time datetime="${new Date(i.scheduled_for).toISOString()}" class="cal-date"><span>${new Date(i.scheduled_for).toLocaleDateString('en-AU', { timeZone: 'Australia/Sydney', day: 'numeric' })}</span>${new Date(i.scheduled_for).toLocaleDateString('en-AU', { timeZone: 'Australia/Sydney', month: 'short' })}</time>
      <div><p class="dim">${i.name} · ${sydney(i.scheduled_for)}</p><p>${i.content.slice(0, 200)}</p></div><span>${badge(i.state)}${i.reject_reason ? html`<span class="dim block">${i.reject_reason}</span>` : ''}</span></li>`)}</ol>` : emptyState('Nothing scheduled.'))}
  <div class="cols">
    ${section('Salon funnel', funnel.length ? html`<ul class="funnel">${funnel.map((f) => html`<li><span>${humanize(f.stage)}</span><span class="funnel-bar"><span style="width:${Math.round(f.n / top * 100)}%"></span></span><strong>${f.n}</strong></li>`)}</ul>` : emptyState('No leads yet.'), 'salons by CRM stage')}
    ${section('Leads', table(leads, [['Lead', (l) => html`${l.name} ${demo(l.demo)}`], ['Stage', (l) => humanize(l.stage)], ['Consent', (l) => l.suppressed ? badge('suppressed') : l.consent_basis ? humanize(l.consent_basis) : html`<span class="dim">None</span>`], ['Owner', (l) => l.owner], ['Next', (l) => l.next_action ?? ''], ['Last touch', (l) => time(l.last_touch_at)]], 'No leads.'))}
  </div>` };
}

export async function knowledge(sql: Sql): Promise<PageOut> {
  const rows = await sql<{ slug: string; version: number; title: string; kind: string; source: string; status: string; checked_at: Date; review_days: number; approved_by: string | null }[]>`SELECT * FROM knowledge ORDER BY slug, version DESC`;
  const stale = rows.filter((k) => new Date(new Date(k.checked_at).getTime() + k.review_days * 86_400_000) < new Date()).length;
  return { subtitle: 'Versions are immutable; a change is a new version.', body: html`${stale ? callout(html`${plural(stale, 'article')} past the review date.`, 'warn', 'clock') : ''}
    ${section('Approved knowledge', table(rows, [['Article', (k) => html`<span class="strong">${k.title}</span><div class="dim">${k.slug} v${k.version}</div>`], ['Kind', (k) => humanize(k.kind)], ['Source', (k) => k.source], ['Status', (k) => badge(k.status)],
    ['Freshness', (k) => { const due = new Date(new Date(k.checked_at).getTime() + k.review_days * 86_400_000); return html`checked ${time(k.checked_at)}; ${due < new Date() ? badge('stale') : html`review ${time(due)}`}`; }], ['Approved by', (k) => k.approved_by ?? '—']]), `${rows.length} versions`)}` };
}

// ---------------------------------------------------------------- decisions

export async function decisionsPage(sql: Sql, s: Session): Promise<PageOut> {
  const rows = await sql<{ id: string; kind: string; title: string; proposed_action: any; impact: string; evidence: any; status: string; expires_at: Date; created_at: Date; requested_by: string; case_id: string | null; decided_by: string | null; decided_at: Date | null; note: string | null }[]>`
    SELECT * FROM decisions ORDER BY (status = 'pending') DESC, created_at DESC LIMIT 100`;
  const proposed = await sql<{ id: string; name: string; version: number; rationale: string; tools: string[]; departments: string[]; limits: any }[]>`SELECT id, name, version, rationale, tools, departments, limits FROM policies WHERE status = 'proposed' ORDER BY name`;
  const caseTitles = new Map((await sql<{ id: string; title: string; status: string }[]>`SELECT id, title, status FROM cases WHERE id = ANY(${rows.map((r) => r.case_id).filter(Boolean) as string[]})`).map((c) => [c.id, c]));
  const founder = s.role === 'founder';
  const pending = rows.filter((d) => d.status === 'pending');
  return {
    subtitle: pending.length ? `${pending.length} waiting for you · approving resumes the waiting work` : 'Nothing waiting for you',
    body: html`
  <div data-region="decisions">${pending.length ? html`<ul class="decisions" role="list">${pending.map((d) => { const c = d.case_id ? caseTitles.get(d.case_id) : undefined; const hrs = (new Date(d.expires_at).getTime() - Date.now()) / 3_600_000; return html`<li><article id="${d.id}" class="decision" aria-labelledby="d-${d.id}">
    <header class="decision-head">${avatar(d.requested_by, 32)}<div><h2 id="d-${d.id}">${d.title}</h2><p class="dim">${humanize(d.kind)} · requested by ${roleTitle(d.requested_by)} ${time(d.created_at)} · ${idChip(d.id)}</p></div>
      <span class="pill ${hrs < 24 ? 't-warn' : 't-muted'}">${icon('clock')}Expires ${time(d.expires_at)}</span></header>
    <p class="impact"><strong>Impact.</strong> ${d.impact}</p>
    ${c ? html`<p class="decision-case">${icon('work')}Related case: ${caseLink(d.case_id!, c.title)} ${badge(c.status)}</p>` : ''}
    <details class="source"><summary>${icon('chevronRight')}Exact proposed action and evidence</summary>${json({ action: d.proposed_action, evidence: d.evidence })}</details>
    ${founder ? html`<div class="decision-actions">${form(s, `/decisions/${d.id}/approve`, html`<label class="field grow"><span>Note (optional)</span><input name="note" placeholder="Recorded with your approval"></label>`, 'Approve', 'primary', { icon: 'check', confirm: `Approve “${d.title}”? ${d.impact}` })}
      ${form(s, `/decisions/${d.id}/reject`, html`<label class="field grow"><span>Reason</span><input name="note" placeholder="Required to reject" required></label>`, 'Reject', '', { danger: true, confirm: `Reject “${d.title}”? Waiting work is cancelled.` })}</div>` : html`<p class="hint">Only the founder decides.</p>`}
  </article></li>`; })}</ul>` : emptyState('Nothing needs your decision.', 'When an agent needs a yes (a merge, a spend change, a legal confirmation), it appears here with the exact action and evidence.')}</div>
  ${section('Proposed standing policies', proposed.length ? html`<ul class="plain policies">${proposed.map((p) => html`<li class="policy"><div><p><span class="strong">${p.name}</span> <span class="dim">v${p.version}</span></p><p>${p.rationale}</p>
      <p class="dim">Lets ${p.departments.map((d) => d === '*' ? 'every department' : deptName(d)).join(', ')} use <span class="tags">${p.tools.map((t) => html`<code class="tag">${t}</code>`)}</span>${Object.keys(p.limits ?? {}).length ? html` within <span class="tags">${Object.entries(p.limits).map(([k, v]) => html`<code class="tag">${k}: ${String(v)}</code>`)}</span>` : ''}</p></div>
      <div class="row-actions"><a class="btn btn-ghost" href="/policies/${p.id}/simulate">Simulate</a>${founder ? form(s, `/policies/${p.id}/activate`, '', 'Approve policy', 'primary', { confirm: `Approve the standing policy ${p.name}? Matching routine work then runs without asking again.` }) : ''}</div></li>`)}</ul>` : emptyState('No proposed policies.'), 'approving a policy lets that routine work run without asking again')}
  ${section('History', table(rows.filter((d) => d.status !== 'pending'), [['Decision', (d) => html`<span id="${d.id}">${d.title}</span>`], ['Status', (d) => badge(d.status)], ['By', (d) => d.decided_by ?? '—'], ['When', (d) => time(d.decided_at)], ['Note', (d) => d.note ?? '']], 'No history.'))}` };
}

// ---------------------------------------------------------------- audit, settings

export async function audit(sql: Sql, q: Q): Promise<PageOut> {
  const rows = await sql<{ id: string; at: Date; actor: string; action: string; result: string; policy: string | null; resource: string | null; case_id: string | null; evidence_digest: string | null }[]>`
    SELECT id, at, actor, action, result, policy, resource, case_id, evidence_digest FROM audit
     WHERE (${q.actor ?? null}::text IS NULL OR actor ILIKE ${'%' + (q.actor ?? '') + '%'}) AND (${q.action ?? null}::text IS NULL OR action ILIKE ${'%' + (q.action ?? '') + '%'})
       AND (${q.result || null}::text IS NULL OR result = ${q.result || null}) ORDER BY id DESC LIMIT 300`;
  const qs = new URLSearchParams(Object.entries(q).filter(([k, v]) => v && ['actor', 'action', 'result'].includes(k)) as [string, string][]).toString();
  return { subtitle: 'Append-only; enforced by a database trigger.', actions: html`<a class="btn" href="/audit.csv?${qs}" download>${icon('arrowDown')}Export CSV</a>`, body: html`<form class="filters" method="get" role="search" aria-label="Search the audit log">
    <label class="field"><span>Actor</span><input name="actor" value="${q.actor ?? ''}" placeholder="e.g. founder"></label><label class="field"><span>Action</span><input name="action" value="${q.action ?? ''}" placeholder="e.g. decision"></label>
    <label class="field"><span>Result</span><input name="result" value="${q.result ?? ''}" placeholder="ok, denied…" size="10"></label><div class="filter-actions"><button class="btn btn-primary">${icon('search')}Search</button>${qs ? html`<a class="btn btn-ghost" href="/audit">Clear</a>` : ''}</div></form>
  ${section('Entries', table(rows, [['#', (r) => html`<code>${r.id}</code>`], ['When', (r) => time(r.at)], ['Actor', (r) => html`<span title="${r.actor}">${roleTitle(r.actor)}</span>`], ['Action', (r) => html`<code>${r.action}</code>`], ['Result', (r) => badge(r.result)], ['Policy', (r) => r.policy ?? ''], ['Case', (r) => r.case_id ? caseLink(r.case_id) : ''], ['Digest', (r) => r.evidence_digest ? html`<code>${r.evidence_digest.slice(0, 10)}</code>` : '']], 'No entries match.', 'dense'), `${rows.length} shown, newest first`)}` };
}

export async function settings(sql: Sql, s: Session): Promise<PageOut> {
  const integrations = await sql<{ id: string; provider: string; account_owner: string; environment: string; scopes: string[]; secret_ref: string | null; webhook_url: string | null; status: string; paused: boolean; last_success_at: Date | null; last_error: string | null; renewal_date: Date | null; failure_owner: string; next_action: string | null }[]>`SELECT * FROM integrations ORDER BY status, id`;
  const scheds = await sql<{ id: string; department: string; cadence: string; timezone: string; enabled: boolean; next_run_at: Date | null; overlap: string }[]>`SELECT id, department, cadence, timezone, enabled, next_run_at, overlap FROM schedules ORDER BY department`;
  const routing = await getSetting<Record<string, { provider: string; model: string }[]>>(sql, 'routing', (await import('./agents.ts')).DEFAULT_ROUTING);
  const users = await sql<{ id: string; role: string; created_at: Date }[]>`SELECT id, role, created_at FROM users`;
  const policies = await sql<{ id: string; name: string; version: number; status: string; autonomy: string; approved_by: string | null; effective_from: Date | null }[]>`SELECT id, name, version, status, autonomy, approved_by, effective_from FROM policies ORDER BY status, name`;
  const total = await getSetting(sql, 'budget.monthly_total_cents', 30000);
  const concurrency = await getSetting(sql, 'coding_concurrency', 1);
  const paused = await getSetting(sql, 'pause.global', false);
  const materiality = await getSetting<number | null>(sql, 'finance.materiality_cents', null);
  const budgets = await Promise.all(DEPARTMENTS.map((d) => budgetStatus(sql, d.id)));
  const founder = s.role === 'founder';
  const toc = [['emergency', 'Emergency'], ['budgets', 'Budgets'], ['integrations', 'Integrations'], ['routing', 'Model routing'], ['policies', 'Policies'], ['schedules', 'Schedules'], ['people', 'People']];
  return { subtitle: 'Company-wide controls. Every change is audited.', body: html`<div class="settings">
  <nav class="toc" aria-label="Settings sections"><ul>${toc.map(([id, l]) => html`<li><a href="#${id}">${l}</a></li>`)}</ul></nav>
  <div class="settings-body">
  ${section('Emergency', html`<div class="emergency ${paused ? 'is-paused' : ''}"><p>${statePill(paused ? 'paused' : 'working')} ${paused ? 'Everything is paused.' : 'The company is running.'} Global pause stops new claims and blocks side effects; running work receives cancellation. Monitoring and the emergency channel stay on.</p>
    ${founder ? form(s, paused ? '/pause/global/off' : '/pause/global/on', '', paused ? 'Resume everything' : 'Pause everything', paused ? 'primary' : '', { danger: !paused, icon: paused ? 'play' : 'pause', confirm: paused ? 'Resume every department? Workers start claiming work again.' : 'Pause the whole company? No new work is claimed, side effects are blocked and running work receives cancellation. Monitoring stays on.' }) : ''}</div>`, '', { id: 'emergency' })}
  ${section('Budgets', html`<p>Monthly AI budget <strong>${money(total)}</strong> (provisional, spec §15). Warn at 70%, defer non-urgent scheduled work at 85%, stop new spending at 100%. A 10% reserve funds reliability, security and knowledge.</p>
    ${founder ? html`<div class="action-row">${form(s, '/settings/budget', html`<label class="field"><span>Monthly budget (cents)</span><input name="cents" type="number" min="0" value="${total}"></label>`, 'Set budget', '', { confirm: 'Change the monthly AI budget? Department caps scale with it.' })} ${form(s, '/settings/concurrency', html`<label class="field"><span>Coding concurrency (1–4)</span><input name="n" type="number" min="1" max="4" value="${concurrency}"></label>`, 'Set concurrency')}</div>` : ''}
    ${founder ? html`<p>Finance materiality: ${materiality == null ? 'not set (every reconciliation difference escalates)' : money(materiality)}.</p>${materialityForm(s, materiality)}` : ''}
    ${table(budgets, [['Department', (b) => deptName(b.department)], ['Used', (b) => meter(b.capCents ? (b.actualCents + b.reservedCents) / b.capCents : 0, `${deptName(b.department)} budget used`)], ['Cap', (b) => money(b.capCents)], ['Reserved', (b) => money(b.reservedCents)], ['Actual', (b) => money(b.actualCents)], ['Level', (b) => badge(b.level)]], '', 'num budgets')}`, budgets[0]?.period, { id: 'budgets' })}
  ${section('Integrations', html`<ul class="plain integrations">${integrations.map((i) => html`<li class="integration t-${i.paused ? 'paused' : i.status}">
      <div class="int-main"><p><span class="strong">${i.id}</span> <span class="dim">${i.provider} · ${i.environment}</span> ${badge(i.paused ? 'paused' : i.status)}</p>
        ${i.status === 'failing' && i.last_error ? html`<p class="int-error">${icon('alert')}${i.last_error}</p>` : ''}
        ${i.next_action ? html`<p class="int-next">${icon('chevronRight')}<strong>Next:</strong> ${i.next_action}</p>` : ''}
        <p class="dim">Last success ${time(i.last_success_at)} · failure owner ${humanize(i.failure_owner)} · secret ${i.secret_ref ? html`<code>${i.secret_ref}</code> (name only)` : 'none'}${i.scopes.length ? html` · scopes ${i.scopes.join(', ')}` : ''}</p></div>
      ${founder ? form(s, `/integrations/${i.id}/${i.paused ? 'resume' : 'pause'}`, '', i.paused ? 'Resume' : 'Pause', 'btn-sm', { confirm: i.paused ? `Resume ${i.id}?` : `Pause ${i.id}? Ops stops calling it until resumed.` }) : ''}</li>`)}</ul>`, 'tokens and keys never appear here', { id: 'integrations' })}
  ${section('Model routing', html`<dl class="mini">${Object.entries(routing).map(([tier, c]) => html`<div><dt>${humanize(tier)}</dt><dd>${c.map((x, i) => html`${i ? ' → ' : ''}<code>${x.provider}/${x.model}</code>`)}</dd></div>`)}</dl>`, 'tier → ordered candidates; risk first, then availability, then cost', { id: 'routing' })}
  ${section('Policies', table(policies, [['Policy', (p) => html`<a href="/policies/${p.id}/simulate">${p.name}</a> <span class="dim">v${p.version}</span>`], ['Status', (p) => badge(p.status)], ['Autonomy', (p) => humanize(p.autonomy)], ['Approved by', (p) => p.approved_by ?? '—'], ['Effective', (p) => time(p.effective_from)]]), '', { id: 'policies' })}
  ${section('Schedules', table(scheds, [['Schedule', (x) => html`${humanize(x.id.split('.').slice(1).join(' ') || x.id)}<div class="dim">${deptName(x.department)}</div>`], ['Cadence', (x) => cadence(x.cadence)], ['Zone', (x) => x.timezone], ['Overlap', (x) => humanize(x.overlap)], ['Next', (x) => x.next_run_at ? time(x.next_run_at) : html`<span class="dim">not planned yet</span>`]]), `${SCHEDULES.length} schedules`, { id: 'schedules' })}
  ${section('People', table(users, [['User', (u) => u.id], ['Role', (u) => humanize(u.role)], ['Since', (u) => time(u.created_at)]]), html`add with <code>node src/main.ts user:add &lt;id&gt; &lt;role&gt;</code>`, { id: 'people' })}
  </div></div>` };
}

// ---------------------------------------------------------------- search (command menu)

/** Case and decision search for the command menu. Only roles that can open /work reach this (server.ts). */
export async function search(sql: Sql, q: string): Promise<{ label: string; href: string; group: string; hint?: string }[]> {
  const term = q.trim().slice(0, 80);
  const decisions = await sql<{ id: string; title: string }[]>`SELECT id, title FROM decisions WHERE status = 'pending' AND (${term} = '' OR title ILIKE ${'%' + term + '%'}) ORDER BY created_at DESC LIMIT 5`;
  const cases = term.length < 2 ? [] : await sql<{ id: string; title: string; status: string; department: string }[]>`SELECT id, title, status, department FROM cases WHERE title ILIKE ${'%' + term + '%'} OR id::text LIKE ${term.toLowerCase() + '%'} ORDER BY closed_at NULLS FIRST, created_at DESC LIMIT 8`;
  return [...decisions.map((d) => ({ label: d.title, href: `/decisions#${d.id}`, group: 'Decisions waiting' })), ...cases.map((c) => ({ label: c.title, href: `/work/${c.id}`, group: 'Cases', hint: `${deptName(c.department)} · ${humanize(c.status)}` }))];
}
