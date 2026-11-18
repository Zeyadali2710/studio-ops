/**
 * Dashboard pages (spec §14; founder requirement M4). Every page reads live
 * backend state and is built in three levels: one line on the current
 * situation, the work or exceptions to act on, and records on demand (tabs,
 * disclosures, the inspector). Ids, hashes and raw payloads live in the third
 * level. Demo fixtures are labelled. Authorization happens in server.ts before
 * a page runs; restricted case data is shown only to the founder.
 */
import type { Sql } from './db.ts';
import { getSetting } from './db.ts';
import type { Session, Role } from './auth.ts';
import {
  html, raw, table, kpi, stats, plural, section, badge, money, dollars, time, short, form, json, sourceRecord, demo, icon, avatar, statePill, humanize, roleTitle, deptName, deptDot, emptyState, callout,
  idChip, inspectLink, sydney, ago, tabs, meter, miniBars, toneOf, DEPT_HUE, STATE_LABEL, SETTINGS_TABS, type Raw, type LayoutOpts, type AgentState,
} from './ui.ts';
import { DEPARTMENTS, SCHEDULES, SUBSCRIPTIONS, KIND_DEPARTMENT } from './org.ts';
import { budgetStatus } from './policy.ts';
import { COMMAND_TTL_MINUTES, commandExpired } from './advisor.ts';
import { lifecycleView, loadExecutions, lifecycleOf, scopeLabel, approvalsCss } from './approvals.ts';
import { candidates } from './agents.ts';
import { floor, departmentStates, spendByDay } from './office.ts';
import { tabsOf, resolveTab } from './nav.ts';
import { ganttView } from './gantt.ts';
import { DEPT_MODULES } from './depts/index.ts';
import { demoEnabled, demoGantt, unavailableGantt } from './demo-adapter/index.ts';
import { ASSUMPTION_FIELDS } from './finance.ts';

export { departmentStates } from './office.ts';
export type PageOut = Raw | (LayoutOpts & { body: Raw });
type Q = Record<string, string | undefined>;
const caseLink = (id: string, title?: string) => inspectLink(`/work/${id}`, title ?? short(id));
const date = (d: Date | string | null | undefined) => d ? new Date(d).toISOString().slice(0, 10) : '—';
const pick = (v: string | undefined, allowed: string[]) => allowed.includes(v ?? '') ? v! : allowed[0]!;
const label = (id: string) => humanize(id.replace(/-/g, ' '));
/** Query string for a link that changes one parameter and keeps the rest of the current view. */
const withQ = (q: Q, over: Q) => { const p = new URLSearchParams(); for (const [k, v] of Object.entries({ ...q, ...over })) if (v) p.set(k, v); const s = p.toString(); return s ? `?${s}` : ''; };
/** A link-based segmented control: one parameter, a few values, current view kept. */
const seg = (base: string, q: Q, param: string, current: string, items: [string, unknown][], name: string) =>
  html`<div class="seg" role="group" aria-label="${name}">${items.map(([v, l]) => html`<a class="seg-btn" href="${base}${withQ(q, { [param]: v || undefined, inspect: undefined })}" ${current === v ? raw('aria-current="true"') : ''}>${l}</a>`)}</div>`;
/** One comparison per row: label, a bar from zero, the exact value. */
const hbars = (rows: { label: unknown; value: number; text: string; hue?: string }[], what: string) => {
  const max = Math.max(1, ...rows.map((r) => r.value));
  return html`<ul class="hbars" aria-label="${what}">${rows.map((r) => html`<li><span class="hbar-label">${r.label}</span><span class="hbar-track"><span class="hbar-fill" style="width:${(r.value / max * 100).toFixed(1)}%${r.hue ? `;--hue:${r.hue}` : ''}"></span></span><span class="hbar-value">${r.text}</span></li>`)}</ul>`;
};
const cadence = (c: string) => {
  let m = c.match(/^daily:(\d\d:\d\d)$/); if (m) return `Daily at ${m[1]}`;
  m = c.match(/^weekly:(\d):(\d\d:\d\d)$/); if (m) return `Weekly, ${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][Number(m[1]) % 7]} ${m[2]}`;
  m = c.match(/^every:(\d+)$/); if (m) { const n = Number(m[1]); return n % 3600 === 0 ? `Every ${n / 3600} h` : `Every ${Math.round(n / 60)} min`; }
  m = c.match(/^monthly:(\d+):(\d\d:\d\d)$/); if (m) return `Monthly, day ${m[1]} at ${m[2]}`;
  return c;
};
const workflowName = (w: string) => humanize(w.split('.').slice(1).join(' ') || w);

// ---------------------------------------------------------------- departments

export async function departments(sql: Sql): Promise<PageOut> {
  const states = await departmentStates(sql);
  const f = await floor(sql);
  const n = (st: AgentState[]) => [...states.values()].filter((d) => st.includes(d.state)).length;
  const stuck = n(['blocked', 'waiting', 'unavailable']);
  return { subtitle: `${n(['working'])} of ${DEPARTMENTS.length} departments are working${stuck ? `; ${stuck} ${stuck === 1 ? 'is' : 'are'} waiting or blocked` : ''}.`, body: html`<div class="dept-grid" data-region="depts">${DEPARTMENTS.map((d) => {
    const st = states.get(d.id)!; const team = f.agents.filter((a) => a.dept === d.id); const b = st.budget;
    const waiting = st.counts.waiting + st.counts.blocked;
    return html`<article class="dept-card s-${st.state}">
      <header>${deptDot(d.id)}<h2><a href="/departments/${d.id}">${d.name}</a></h2>${statePill(st.state)}</header>
      <p class="dept-why">${st.why}</p>
      <div class="avatars" aria-label="${team.length} agents">${team.slice(0, 7).map((a) => avatar(a.id, 28))}${team.length > 7 ? html`<span class="more-n">+${team.length - 7}</span>` : ''}</div>
      <dl class="dept-facts">
        <div><dt>Queue</dt><dd>${st.counts.queued} ready${waiting ? ` · ${waiting} waiting` : ''}${st.counts.failed ? ` · ${st.counts.failed} failed` : ''}</dd></div>
        <div><dt>Budget</dt><dd>${meter(b.capCents ? (b.actualCents + b.reservedCents) / b.capCents : 0, `${d.name} budget used`)} ${dollars(b.actualCents + b.reservedCents)} of ${dollars(b.capCents)} ${b.level !== 'ok' ? badge(b.level) : ''}</dd></div>
      </dl>
      <footer><a class="btn btn-sm" href="/departments/${d.id}">Open</a><a class="btn btn-sm btn-ghost" href="/departments/${d.id}?tab=chat#composer">${icon('chat')}Ask the advisor</a></footer>
    </article>`;
  })}</div>` };
}

/** Chat refs like [case:1a2b3c4d] become links once resolved against real records. */
export async function chatThread(sql: Sql, s: Session, id: string): Promise<Raw> {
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
      const href = resolved.get(`${m[1]}:${m[2]}`) ?? (m[1] === 'integration' ? '/settings?tab=integrations' : m[1] === 'obligation' ? '/compliance' : null);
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
            ${m.command.state === 'proposed' && commandExpired(m.at) ? html`${badge('expired')} <p class="dim">Proposal expired ${COMMAND_TTL_MINUTES} minutes after it was made. Ask again for a fresh one.</p>`
              : m.command.state === 'proposed' && founder ? html`${form(s, `/chat/${m.id}/confirm`, html`<input type="hidden" name="digest" value="${m.command.digest}">`, 'Confirm and run', 'primary', { icon: 'check' })}<p class="dim">Valid for ${COMMAND_TTL_MINUTES} minutes from ${time(m.at)}; checked against current state when you confirm.</p>`
              : html`${badge(m.command.state)}${m.command.state === 'running' ? html` <span class="dim">Running; not reported done until it is verified.</span>` : ''}${m.command.reason ? html` <span class="dim">${m.command.reason}</span>` : ''}${m.command.evidence ? html` <span class="dim">Evidence: ${m.command.evidence}</span>` : ''}`}</div>` : ''}
        </div></div></li>`;
    })}
    ${waitingFor ? html`<li class="msg msg-advisor msg-pending" aria-live="polite"><div class="bubble-wrap"><div class="msg-bubble">${waitingFor.status === 'failed'
      ? html`<p class="msg-error">${icon('alert')}The advisor could not answer: ${waitingFor.last_error ?? 'unknown error'}.</p>${founder ? form(s, `/work-orders/${waitingFor.id}/retry`, '', 'Try again', '', { icon: 'retry' }) : ''}`
      : html`<p class="typing"><span class="dots" aria-hidden="true"><i></i><i></i><i></i></span>${waitingFor.status === 'leased' ? 'Answering from current records…' : waitingFor.status === 'queued' ? 'Queued: waiting for a worker to pick up your question.' : `Waiting: ${humanize(waitingFor.status)}`}</p>`}</div></div></li>` : ''}
  </ol>`;
}

/** The advisor conversation for one department: thread, new-message jump and the founder-only composer. */
export async function chatPanel(sql: Sql, s: Session, d: { id: string; name: string; lead: string }, head: unknown, o: { ref?: string; prefill?: string } = {}): Promise<Raw> {
  return html`<section class="panel chat-panel" id="chat" aria-labelledby="h-chat">
    <header class="panel-head"><h2 id="h-chat">${avatar(d.lead, 24)}${d.name} advisor</h2>${head}</header>
    <div class="thread-scroll" data-region="chat" data-thread>${await chatThread(sql, s, d.id)}</div>
    <button type="button" class="new-msgs" data-new-msgs hidden>${icon('arrowDown')}New messages</button>
    ${s.role === 'founder' ? html`<form method="post" action="/departments/${d.id}/chat" class="composer" id="composer" data-chat="${d.id}"><input type="hidden" name="csrf" value="${s.csrf}">${o.ref ? html`<input type="hidden" name="ref" value="${o.ref}">` : ''}
      <label for="q" class="sr-only">Message the ${d.name} advisor</label>
      <textarea id="q" name="body" required maxlength="4000" rows="2" placeholder="Ask about ${d.name.toLowerCase()}, or type a command like “pause ${d.id}”">${o.prefill ?? ''}</textarea>
      <div class="composer-bar"><span class="hint" data-chat-status>Enter to send · Shift+Enter for a new line</span><button class="btn btn-primary" type="submit">${icon('send')}Send</button></div></form>`
      : html`<p class="hint composer-off">Only the founder can message advisors.</p>`}
  </section>`;
}

/** Where each department tab's data lives today. Tabs without a real screen say so plainly instead of showing invented figures. */
const REAL_SCREENS: Record<string, [string, string][]> = {
  'executive/decisions': [['Decisions and approvals', '/attention?tab=decisions']],
  'engineering/roadmap': [['Engineering work and pipeline', '/engineering']], 'engineering/work-board': [['Cases and work orders', '/work'], ['This department queue', '/departments/engineering?tab=queue']],
  'engineering/reviews': [['Engineering reviews and approvals', '/engineering']], 'engineering/releases': [['Releases', '/releases']], 'engineering/runs': [['This department queue', '/departments/engineering?tab=queue']],
  'reliability/services': [['Incidents and service state', '/incidents']], 'reliability/incidents': [['Incidents', '/incidents']],
  'support/inbox': [['Support inbox', '/support']], 'support/tickets': [['Support inbox', '/support']],
  'finance/cash-flow': [['Finance', '/finance']], 'finance/forecasts': [['Finance forecasts', '/finance']], 'finance/reconciliation': [['Finance reconciliation', '/finance']], 'finance/expenses': [['Finance expenses', '/finance']], 'finance/valuation': [['Finance valuation', '/finance']], 'finance/reports': [['Finance', '/finance']],
  'compliance/obligations': [['Compliance register', '/compliance']], 'compliance/policies': [['Compliance', '/compliance']], 'compliance/reviews': [['Compliance reviews', '/compliance']], 'compliance/documents': [['Compliance', '/compliance']],
  'growth/calendar': [['Growth and sales', '/growth']], 'growth/campaigns': [['Growth and sales', '/growth']], 'growth/analytics': [['Growth and sales', '/growth']],
  'sales/pipeline': [['Growth and sales', '/growth']], 'sales/leads': [['Growth and sales', '/growth']],
  'knowledge/knowledge-library': [['Knowledge', '/knowledge']], 'knowledge/documentation': [['Knowledge', '/knowledge']],
};
function workspaceAwaiting(dept: string, tab: string, name: string): Raw {
  const label = tabsOf(dept).find((t) => t.slug === tab)?.label ?? tab;
  const links = REAL_SCREENS[`${dept}/${tab}`] ?? [];
  return html`<div data-region="awaiting" data-state="awaiting_backend">${section(`${name}: ${label}`, html`<div class="empty empty-page" data-state="awaiting_backend"><p><span class="pill t-muted">Awaiting backend</span></p><p>This workspace is specified but not yet built on live data, so it shows nothing rather than invented figures.</p>${links.length ? html`<p class="hint">What exists today:</p><ul class="plain">${links.map(([l, h]) => html`<li><a href="${h}">${l}</a></li>`)}</ul>` : html`<p class="hint">Nothing in the system records this yet.</p>`}</div>`)}</div>`;
}

export async function department(sql: Sql, s: Session, id: string, q: Q = {}): Promise<PageOut | null> {
  const d = DEPARTMENTS.find((x) => x.id === id);
  if (!d) return null;
  const tab = resolveTab(id, q.tab);
  if (!tab) return null;
  const st = (await departmentStates(sql)).get(id)!;
  const founder = s.role === 'founder';
  const queue = await sql<{ id: string; kind: string; status: string; wait_reason: string | null; last_error: string | null; created_at: Date; case_id: string | null; attempts: number; role: string; title: string | null }[]>`
    SELECT w.id, w.kind, w.status, w.wait_reason, w.last_error, w.created_at, w.case_id, w.attempts, w.role, c.title FROM work_orders w LEFT JOIN cases c ON c.id = w.case_id WHERE w.department = ${id} AND w.status IN ('queued','leased','waiting','blocked','failed') ORDER BY w.status = 'leased' DESC, w.status, w.priority, w.created_at LIMIT 40`;
  const blockers = await sql<{ id: string; title: string; next_action: string | null }[]>`SELECT id, title, next_action FROM cases WHERE department = ${id} AND status IN ('blocked','escalated','needs_scope') AND closed_at IS NULL`;
  const objectives = await sql<{ id: string; title: string; status: string }[]>`SELECT id, title, status FROM objectives WHERE owner_dept = ${id}`;
  const scheds = await sql<{ id: string; workflow: string; cadence: string; next_run_at: Date | null; last_run_at: Date | null; last_result: string | null }[]>`SELECT id, workflow, cadence, next_run_at, last_run_at, last_result FROM schedules WHERE department = ${id}`;
  const queueRows = (rows: (typeof queue)[number][]) => table(rows, [['Work', (w) => html`<span class="strong">${w.case_id ? caseLink(w.case_id, w.title ?? humanize(w.kind)) : humanize(w.kind)}</span><div class="dim">${humanize(w.kind)} · ${roleTitle(w.role)}</div>`], ['Status', (w) => badge(w.status)], ['Why', (w) => html`<span class="clamp">${w.wait_reason ?? w.last_error?.slice(0, 160) ?? (w.attempts > 1 ? `Attempt ${w.attempts}` : '')}</span>`], ['Age', (w) => time(w.created_at)],
    ['', (w) => founder ? html`<div class="row-actions">${['failed', 'blocked'].includes(w.status) ? form(s, `/work-orders/${w.id}/retry`, '', 'Retry', 'btn-sm', { icon: 'retry' }) : ''}${w.status !== 'failed' ? form(s, `/work-orders/${w.id}/cancel`, '', 'Cancel', 'btn-sm btn-ghost', { confirm: `Cancel this ${humanize(w.kind)} task in ${d.name}? Running work receives cancellation.` }) : ''}</div>` : '']], 'Queue empty. New work arrives from schedules, events and handoffs.');
  let content: Raw;
  if (tab === 'queue') content = section('Work', queueRows(queue), queue.length ? `${queue.length} open, running first` : '', { region: 'queue' });
  else if (tab === 'team') {
    const f = await floor(sql, s);
    const team = f.agents.filter((a) => a.dept === id);
    content = section('Team', html`<ul class="people" role="list">${team.map((a) => html`<li><a href="/agents/${a.id}" data-inspect class="person s-${a.state}">${avatar(a.id, 36)}<span class="person-text"><span class="person-name">${a.title}</span><span class="person-line">${a.state === 'idle' ? (a.tier === 'rules' ? 'Automated' : `${humanize(a.tier)} tier`) : a.reason}</span></span>${statePill(a.state, f.stale)}</a></li>`)}</ul>`, plural(team.length, 'agent'), { region: 'team' });
  } else if (tab === 'setup') {
    const policies = await sql<{ id: string; name: string; version: number; status: string; autonomy: string; tools: string[]; limits: any }[]>`SELECT id, name, version, status, autonomy, tools, limits FROM policies WHERE (${id} = ANY(departments) OR '*' = ANY(departments)) AND status IN ('active','proposed') ORDER BY status, name`;
    const subs = Object.entries(SUBSCRIPTIONS).filter(([, kinds]) => kinds.some((k) => KIND_DEPARTMENT[k] === id || k.startsWith('handoff.'))).map(([e, k]) => [e, k.join(', ')] as const);
    content = html`${section('Schedules', table(scheds, [['Workflow', (x) => workflowName(x.workflow)], ['Runs', (x) => cadence(x.cadence)], ['Next run', (x) => x.next_run_at ? html`${time(x.next_run_at)} <span class="dim">${sydney(x.next_run_at)}</span>` : html`<span class="dim">Not planned yet</span>`], ['Last run', (x) => html`${time(x.last_run_at)} ${x.last_result ? badge(x.last_result) : ''}`]], 'No schedules.'), 'Sydney time')}
      ${section('Permissions', html`${table(policies, [['Policy', (p) => html`<a href="/policies/${p.id}/simulate" class="strong">${label(p.name)}</a> <span class="dim">v${p.version}</span>`], ['Status', (p) => badge(p.status)], ['Autonomy', (p) => humanize(p.autonomy)], ['Allows', (p) => `${plural(p.tools.length, 'tool')}${Object.keys(p.limits ?? {}).length ? `, ${plural(Object.keys(p.limits).length, 'limit')}` : ''}`]], 'No policies apply.')}
        ${policies.length ? html`<details class="source"><summary>${icon('chevronRight')}Tool names and limits</summary><dl class="facts">${policies.map((p) => html`<div><dt>${label(p.name)}</dt><dd class="tags">${p.tools.map((t) => html`<code class="tag">${t}</code>`)}${Object.entries(p.limits ?? {}).map(([k, v]) => html`<code class="tag">${k}: ${String(v)}</code>`)}</dd></div>`)}</dl></details>` : ''}`, 'Enforced in application code')}
      ${subs.length ? html`<details class="source panel-fold"><summary>${icon('chevronRight')}Event subscriptions (${subs.length})</summary><ul class="plain">${subs.map(([e, k]) => html`<li><code>${e}</code> ${icon('arrowRight')} <code>${k}</code></li>`)}</ul></details>` : ''}`;
  } else if (tab === 'advisor' || tab === 'chat') {
    content = await (await import('./depts/advisor.ts')).renderAdvisor(sql, s, id, q);
  } else if (tab !== 'overview') {
    content = (await DEPT_MODULES[id]?.tab?.(sql, s, tab, q)) ?? workspaceAwaiting(id, tab, d.name);
  } else if (tab === 'overview' && DEPT_MODULES[id]?.overview && (content = (await DEPT_MODULES[id]!.overview!(sql, s)) as Raw)) {
    // department-specific overview (src/depts)
  } else {
    const next = scheds.filter((x) => x.next_run_at).sort((a, b) => +a.next_run_at! - +b.next_run_at!)[0];
    content = html`<div data-region="dept-overview" class="stack-4">${id === 'engineering' ? ganttView(demoEnabled() ? demoGantt(s.userId) : unavailableGantt(), s.csrf) : ''}${stats(
      kpi('Ready', st.counts.queued, 'Queued now'), kpi('Waiting or blocked', st.counts.waiting + st.counts.blocked, 'On a decision, budget or dependency', st.counts.blocked ? 'bad' : st.counts.waiting ? 'warn' : ''),
      kpi('Failed', st.counts.failed, 'Out of retries, last 7 days', st.counts.failed ? 'bad' : ''),
      kpi('Spend this month', money(st.costMonth), html`${meter(st.budget.ratio, `${d.name} budget used`)} ${Math.round(st.budget.ratio * 100)}% of ${dollars(st.budget.capCents)} incl. reserved`))}
      <div class="dept-overview-grid">
        ${section('Current work', queueRows(queue.slice(0, 5)), queue.length > 5 ? html`<a href="/departments/${id}?tab=queue">All ${queue.length}</a>` : '', { cls: queue.length ? '' : 'compact-empty' })}
        <div class="stack-4">
          ${section('Next scheduled', next ? html`<p><span class="strong">${workflowName(next.workflow)}</span> runs ${time(next.next_run_at)} <span class="dim">(${sydney(next.next_run_at!)} Sydney)</span>.</p>` : emptyState('Nothing planned yet.'), html`<a href="/departments/${id}?tab=setup">All schedules</a>`, { cls: next ? '' : 'compact-empty' })}
          ${section('Objectives', objectives.length ? html`<ul class="plain">${objectives.map((o) => html`<li>${o.title} ${badge(o.status)}</li>`)}</ul>` : emptyState('No objectives.'), '', { cls: objectives.length ? '' : 'compact-empty' })}
        </div>
      </div>
      ${blockers.length ? section('Blockers', table(blockers, [['Case', (c) => caseLink(c.id, c.title)], ['Next action', (c) => c.next_action ?? '—']])) : ''}
      <p class="charter"><span class="dim">Charter:</span> ${d.charter} <span class="dim">Lead: ${roleTitle(d.lead)}.</span></p></div>`;
  }
  return {
    subtitle: html`${statePill(st.state)} <span>${st.why}</span>`,
    actions: founder ? form(s, `/departments/${id}/${st.state === 'paused' ? 'resume' : 'pause'}`, '', st.state === 'paused' ? 'Resume department' : 'Pause department', st.state === 'paused' ? 'primary' : '',
      { icon: st.state === 'paused' ? 'play' : 'pause', confirm: st.state === 'paused' ? `Resume ${d.name}? It can claim work again.` : `Pause ${d.name}? It stops claiming new work and running work receives cancellation. Queued work is kept.` }) : undefined,
    crumbs: [['Departments', '/departments'], [d.name]],
    body: html`<div class="workspace" data-tab="${tab === 'chat' ? 'advisor' : tab}">
      <div class="ws-main">${tabs(`/departments/${id}`, tab, tabsOf(id).map((t) => [t.slug, t.label] as [string, string]), `${d.name} views`)}<div class="ws-content">${content}</div></div>
      ${tab === 'advisor' || tab === 'chat' ? '' : html`<div class="ws-chat">${await chatPanel(sql, s, d, html`<a class="meta" href="/conversations?d=${id}">All conversations</a>`)}</div>`}
    </div>` };
}

// ---------------------------------------------------------------- conversations

/** Every department advisor in one inbox: threads, the selected conversation, and what that department is doing now. Founder only (see ACCESS). */
export async function conversations(sql: Sql, s: Session, q: Q = {}): Promise<PageOut> {
  const last = await sql<{ department: string; author: string; body: string; at: Date }[]>`SELECT DISTINCT ON (department) department, author, body, at FROM chat_messages ORDER BY department, id DESC`;
  const pending = await sql<{ department: string; status: string }[]>`SELECT DISTINCT ON (department) department, status FROM work_orders WHERE kind = 'advisor.answer' AND (status IN ('queued','leased','waiting','blocked') OR (status = 'failed' AND finished_at > now() - interval '1 day')) ORDER BY department, created_at DESC`;
  const states = await departmentStates(sql);
  const d = DEPARTMENTS.find((x) => x.id === q.d);
  // Threads with messages first, most recent on top; the rest keep the organisation's order.
  const order = [...DEPARTMENTS].sort((a, b) => +(last.find((m) => m.department === b.id)?.at ?? 0) - +(last.find((m) => m.department === a.id)?.at ?? 0));
  const list = html`<nav class="thread-list" aria-label="Advisor conversations"><ul role="list">${order.map((x) => {
    const m = last.find((l) => l.department === x.id); const p = pending.find((l) => l.department === x.id);
    return html`<li><a href="/conversations?d=${x.id}" class="thread-item" ${d?.id === x.id ? raw('aria-current="page"') : ''}>${avatar(x.lead, 36)}<span class="thread-text"><span class="thread-name">${x.name}${m ? time(m.at) : ''}</span>
      <span class="thread-last">${p ? (p.status === 'failed' ? html`<span class="t-bad-text">${icon('alert')}Could not answer</span>` : p.status === 'leased' ? 'Answering…' : 'Queued for an answer') : m ? `${m.author.includes('.') ? '' : 'You: '}${m.body.split('\n')[0]!.slice(0, 90)}` : 'No messages yet'}</span></span></a></li>`;
  })}</ul></nav>`;
  if (!d) return { subtitle: 'Advisors answer from current records. Commands become previews you confirm.', body: html`<div class="inbox" data-open="0">${list}<div class="inbox-empty">${emptyState('Choose a department to talk to its advisor.', 'Customer conversations are in Work, under Support.')}</div></div>` };
  const st = states.get(d.id)!;
  const work = await sql<{ id: string; kind: string; status: string; case_id: string | null; title: string | null; role: string }[]>`SELECT w.id, w.kind, w.status, w.case_id, c.title, w.role FROM work_orders w LEFT JOIN cases c ON c.id = w.case_id WHERE w.department = ${d.id} AND w.status IN ('leased','waiting','blocked','queued') AND w.kind <> 'advisor.answer' ORDER BY w.status = 'leased' DESC, w.status, w.created_at LIMIT 6`;
  return { title: 'Conversations', subtitle: 'Advisors answer from current records. Commands become previews you confirm.', body: html`<div class="inbox" data-open="1">${list}
    <div class="inbox-thread"><a class="inbox-back" href="/conversations">${icon('arrowLeft')}All conversations</a>${await chatPanel(sql, s, d, statePill(st.state))}</div>
    <aside class="inbox-context" aria-label="${d.name} now"><div data-region="talk-context" class="stack-4">
      ${section(d.name, html`<p class="dim">${st.why}</p><dl class="facts"><div><dt>Ready</dt><dd>${st.counts.queued}</dd></div><div><dt>Waiting or blocked</dt><dd>${st.counts.waiting + st.counts.blocked}</dd></div><div><dt>Spend this month</dt><dd>${money(st.costMonth)}</dd></div></dl>`, html`<a href="/departments/${d.id}">Open department</a>`, { id: 'talk-dept' })}
      ${section('Current work', work.length ? html`<ul class="plain worklist">${work.map((w) => html`<li>${badge(w.status)}<span>${w.case_id ? caseLink(w.case_id, w.title ?? humanize(w.kind)) : humanize(w.kind)}<span class="dim block">${roleTitle(w.role)}</span></span></li>`)}</ul>` : emptyState('Nothing in progress.'), '', { id: 'talk-work' })}
    </div></aside></div>` };
}

// ---------------------------------------------------------------- work

/** Board columns: every case status maps to one stage, in the order work moves. Unknown statuses land in "In progress". */
const STAGES: [string, string, string[]][] = [
  ['new', 'New', ['open', 'triaged']],
  ['planned', 'Planned', ['scheduled', 'planning']],
  ['progress', 'In progress', []],
  ['review', 'In review', ['in_review', 'pr_open', 'ready_to_merge', 'verified', 'deployed']],
  ['waiting', 'Waiting', ['waiting_files', 'blocked', 'escalated', 'awaiting_customer_confirmation', 'awaiting_founder', 'needs_scope']],
  ['done', 'Closed', ['done', 'resolved', 'closed', 'rejected', 'cancelled', 'superseded']],
];
const stageOf = (status: string) => (STAGES.find(([, , st]) => st.includes(status)) ?? STAGES[2]!)[0];

export async function work(sql: Sql, q: Q, s: Session): Promise<PageOut> {
  const [summary] = await sql<{ open: number; urgent: number; waiting: number; opened_week: number }[]>`
    SELECT count(*) FILTER (WHERE closed_at IS NULL)::int open,
      count(*) FILTER (WHERE closed_at IS NULL AND severity IN ('P0','P1'))::int urgent,
      count(*) FILTER (WHERE closed_at IS NULL AND status IN ('waiting_files','blocked','escalated','awaiting_customer_confirmation','awaiting_founder','needs_scope'))::int waiting,
      count(*) FILTER (WHERE created_at >= now() - interval '7 days')::int opened_week
    FROM cases`;
  const [previous] = await sql<{ opened: number }[]>`SELECT count(*)::int opened FROM cases WHERE created_at >= now() - interval '14 days' AND created_at < now() - interval '7 days'`;
  const rows = await sql<{ id: string; title: string; kind: string; department: string; owner: string; status: string; severity: string; source: string; created_at: Date; next_action: string | null; demo: boolean; sensitivity: string; closed_at: Date | null }[]>`
    SELECT id, title, kind, department, owner, status, severity, source, created_at, next_action, demo, sensitivity, closed_at FROM cases
     WHERE (${q.department ?? null}::text IS NULL OR department = ${q.department ?? null}) AND (${q.status ?? null}::text IS NULL OR status = ${q.status ?? null})
       AND (${q.severity ?? null}::text IS NULL OR severity = ${q.severity ?? null}) AND (${q.source ?? null}::text IS NULL OR source LIKE ${(q.source ?? '') + '%'})
       AND (${q.owner ?? null}::text IS NULL OR owner = ${q.owner ?? null}) AND (${q.open ?? '1'} = '0' OR closed_at IS NULL)
     ORDER BY severity, created_at DESC LIMIT 200`;
  const view = pick(q.view, ['list', 'board']);
  const sel = (name: string, lab: string, opts: [string, string][]) => html`<label class="field"><span>${lab}</span><select name="${name}"><option value="">Any</option>${opts.map(([v, l]) => html`<option value="${v}" ${q[name] === v ? raw('selected') : ''}>${l}</option>`)}</select></label>`;
  const active = ['department', 'severity', 'status', 'owner', 'source'].filter((k) => q[k]).length + (q.open === '0' ? 1 : 0);
  const titleOf = (c: typeof rows[number]) => s.role !== 'founder' && c.sensitivity === 'restricted' ? `Restricted ${humanize(c.kind).toLowerCase()}` : c.title;
  const urgent = summary?.urgent ?? 0;
  const waiting = summary?.waiting ?? 0;
  const opened = summary?.opened_week ?? 0;
  const openedPrior = previous?.opened ?? 0;
  const openedDelta = openedPrior ? {
    text: `${opened > openedPrior ? '↑' : opened < openedPrior ? '↓' : '→'} ${Math.abs(Math.round((opened - openedPrior) / openedPrior * 100))}%`,
    dir: (opened > openedPrior ? 'up' : opened < openedPrior ? 'down' : 'flat') as 'up' | 'down' | 'flat',
  } : undefined;
  const list = table(rows, [
    ['Priority', (c) => badge(c.severity)],
    ['Work', (c) => html`<a href="/work/${c.id}" data-inspect class="strong">${titleOf(c)}</a> ${demo(c.demo)}<span class="dim block">${deptDot(c.department)}${deptName(c.department)}</span>`],
    ['Owner', (c) => html`<span class="who-inline">${avatar(c.owner, 24)}${roleTitle(c.owner)}</span>`],
    ['Status', (c) => badge(c.status)],
    ['Age', (c) => time(c.created_at)],
  ], 'No cases match these filters.', 'work-table');
  const board = html`<div class="board" role="list" aria-label="Cases by stage">${STAGES.filter(([id]) => id !== 'done' || q.open === '0').map(([id, name]) => { const col = rows.filter((c) => stageOf(c.status) === id);
    return html`<section class="board-col" role="listitem" aria-label="${name}, ${plural(col.length, 'case')}"><header><h3>${name}</h3><span class="n">${col.length}</span></header>
      ${col.length ? html`<ul role="list">${col.map((c) => html`<li><article class="card"><p class="card-top">${badge(c.severity)}${badge(c.status)}</p><a href="/work/${c.id}" data-inspect class="card-title">${titleOf(c)}</a>
        ${c.next_action ? html`<p class="card-next">${c.next_action}</p>` : ''}<p class="card-foot">${avatar(c.owner, 20)}<span>${roleTitle(c.owner)}</span><span class="dim">${time(c.created_at)}</span></p></article></li>`)}</ul>` : html`<p class="board-empty">None</p>`}</section>`; })}</div>`;
  const filters = html`<form class="filters work-filters" method="get" role="search" aria-label="Filter cases" data-autosubmit data-persist="work">${view === 'board' ? raw('<input type="hidden" name="view" value="board">') : ''}
    ${sel('department', 'Department', DEPARTMENTS.map((d) => [d.id, d.name]))}${sel('severity', 'Priority', ['P0', 'P1', 'P2', 'P3'].map((p) => [p, humanize(p)]))}
    ${sel('status', 'Status', ['open', 'triaged', 'scheduled', 'in_review', 'pr_open', 'waiting_files', 'escalated', 'blocked', 'done', 'rejected'].map((x) => [x, humanize(x)]))}
    <label class="field"><span>Owner</span><input name="owner" value="${q.owner ?? ''}" placeholder="Role id" size="12"></label><label class="field"><span>Source</span><input name="source" value="${q.source ?? ''}" placeholder="e.g. email" size="10"></label>
    ${sel('open', 'Show', [['1', 'Open only'], ['0', 'Open and closed']])}
    <div class="filter-actions"><button class="btn" data-autosubmit-hide>${icon('filter')}Apply</button>${active ? html`<a class="btn btn-ghost" href="/work${view === 'board' ? '?view=board' : ''}" data-clear-filters="work">Clear ${active}</a>` : ''}</div></form>`;
  return { wide: view === 'board', subtitle: summary?.open ? `${summary.open} open · ${urgent} urgent · ${waiting} waiting.` : 'No open cases.',
    actions: seg('/work', q, 'view', view, [['list', html`${icon('list')}List`], ['board', html`${icon('board')}Board`]], 'View'),
    body: html`${stats(kpi('Open', summary?.open ?? 0, 'Cases not closed'), kpi('Urgent', urgent, 'Open P0 and P1 cases', urgent ? 'bad' : ''), kpi('Waiting on something', waiting, 'Dependency, input or decision', waiting ? 'warn' : ''), kpi('Opened this week', opened, 'Created in the last 7 days', '', undefined, openedDelta))}
  <div data-region="cases">${view === 'board' ? html`${filters}${rows.length ? board : html`<section class="panel">${emptyState('No cases match these filters.', active ? html`<a href="/work?view=board" data-clear-filters="work">Clear filters</a>` : 'Cases arrive from support, monitoring, schedules and handoffs.')}</section>`}` : html`<section class="panel work-list-panel"><header class="panel-head work-list-head"><h2>Cases</h2><span class="meta">${plural(rows.length, 'result')}</span>${filters}</header>${list}</section>`}</div>` };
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
  const releases = await sql<{ id: string; commit_sha: string; status: string; environment: string; target: string; created_at: Date }[]>`SELECT id, commit_sha, status, environment, target, created_at FROM releases WHERE case_id = ${id} ORDER BY created_at`;
  const messages = await sql<{ idempotency_key: string; state: string; provider_ref: string | null; payload: any }[]>`SELECT idempotency_key, state, provider_ref, payload FROM actions WHERE case_id = ${id} ORDER BY created_at`;
  // The cases this one came from and led to: how a support issue is followed into engineering and back.
  const linkedIds = [...new Set([c.parent_id, ...handoffs.flatMap((h) => [h.parent_case, h.child_case])].filter((x): x is string => !!x && x !== id))];
  const linked = [...await sql<{ id: string; title: string; status: string; department: string; kind: string; sensitivity: string; parent_id: string | null; data: any }[]>`SELECT id, title, status, department, kind, sensitivity, parent_id, data FROM cases WHERE id = ANY(${linkedIds}) OR parent_id = ${id} ORDER BY created_at`];
  const cost = runs.reduce((a, r) => a + r.cost_cents, 0);
  const founder = s.role === 'founder';
  const erased = typeof c.data?.erasedAt === 'string';
  const canErase = !erased && (c.sensitivity === 'restricted' || typeof c.data?.contact?.email === 'string');
  const pending = decisions.filter((d) => d.status === 'pending');
  const prUrl = typeof c.data?.pr === 'string' && /^https:\/\/github\.com\//.test(c.data.pr) ? c.data.pr : null;
  const fold = (title: string, n: number, body: unknown, open = false) => n ? html`<details class="fold" ${open ? raw('open') : ''}><summary>${icon('chevronRight')}<span>${title}</span><span class="n">${n}</span></summary><div class="fold-body">${body}</div></details>` : '';
  const node = (x: { id: string; title: string; status: string; department: string; kind: string; sensitivity: string; data: any }, rel: string) => html`<li class="chain-node"><p class="chain-rel">${rel} · ${deptName(x.department)}</p><p>${caseLink(x.id, founder || x.sensitivity !== 'restricted' ? x.title : `Restricted ${humanize(x.kind).toLowerCase()} case`)} ${badge(x.status)}</p>${typeof x.data?.outcome === 'string' && (founder || x.sensitivity !== 'restricted') ? html`<p class="chain-outcome">${icon('check')}${x.data.outcome}</p>` : ''}</li>`;
  const outcome = typeof c.data?.outcome === 'string' && !restricted ? c.data.outcome : null;
  const convo = events.filter((e) => e.kind === 'customer.message' || e.kind === 'customer.reply');
  const dtabs = html`<nav class="dtabs" role="tablist" aria-label="Record sections">${[['summary', 'Summary'], ['conversation', 'Conversation'], ['activity', 'Activity'], ['evidence', 'Evidence'], ['technical', 'Technical Details']].map(([k, l]) => html`<a role="tab" href="#pane-${k}" data-pane-tab="${k}">${l}</a>`)}</nav>`;
  return {
    title: erased ? 'Customer content erased' : restricted ? `Restricted ${humanize(c.kind).toLowerCase()} case` : c.title,
    subtitle: html`${badge(c.status)} ${badge(c.severity)} <span>${humanize(c.kind)} · ${deptName(c.department)} · ${roleTitle(c.owner)}</span> ${demo(c.demo)} ${c.sensitivity === 'restricted' ? badge('restricted') : ''}`,
    crumbs: [['Work', '/work'], ['Cases', '/work']],
    actions: prUrl ? html`<a class="btn" href="${prUrl}" rel="noreferrer" target="_blank">${icon('gitPr')}Pull request</a>` : undefined,
    body: html`
  ${dtabs}
  <div data-pane="summary" id="pane-summary" role="tabpanel">
  ${erased ? callout(html`<p><strong>Customer content erased (${c.data.erasedReason === 'erasure' ? 'erasure' : 'retention'}) on ${time(c.data.erasedAt)}.</strong> Operational fields and the audit trail remain.</p>`, 'info', 'compliance') : outcome ? callout(html`<p><strong>Outcome:</strong> ${outcome}</p>`, 'good', 'check') : callout(html`<p><strong>Next:</strong> ${c.next_action ?? 'No next action recorded.'}${c.deadline ? html` · due ${time(c.deadline)}` : ''}</p>`, c.status === 'blocked' ? 'bad' : 'info', c.status === 'blocked' ? 'alert' : 'arrowRight')}
  ${pending.length ? callout(html`<p>${plural(pending.length, 'decision')} ${pending.length === 1 ? 'waits' : 'wait'} for you: ${pending.map((d, i) => html`${i ? ', ' : ''}<a href="/decisions#${d.id}">${d.title}</a>`)}</p>`, 'warn', 'decisions') : ''}
  ${linked.length || releases.length ? section('Linked work', html`<ol class="chain">${linked.filter((x) => x.id === c.parent_id || handoffs.some((h) => h.parent_case === x.id)).map((x) => node(x, 'Came from'))}
      <li class="chain-node is-here"><p class="chain-rel">This case · ${deptName(c.department)}</p><p class="strong">${restricted ? 'Restricted case' : c.title}</p></li>
      ${linked.filter((x) => x.parent_id === id || handoffs.some((h) => h.child_case === x.id && h.parent_case === id)).map((x) => node(x, 'Handed to'))}
      ${releases.map((r) => html`<li class="chain-node"><p class="chain-rel">Release · ${humanize(r.environment)} ${r.target}</p><p><a href="/releases#${r.id}">${humanize(r.status)}</a> <span class="dim">${time(r.created_at)}</span></p></li>`)}</ol>`, 'How this work moved between departments') : ''}
  ${stats(kpi('Model cost', money(cost), plural(runs.length, 'run')), kpi('Steps', wos.length, wos.filter((w) => w.status === 'succeeded').length ? `${wos.filter((w) => w.status === 'succeeded').length} done` : 'None done yet'), kpi('Opened', time(c.created_at), `From ${c.source}`))}
  ${founder ? section('Actions', html`<div class="action-row">${form(s, `/cases/${id}/assign`, html`<label class="field"><span>Assign to</span><input name="owner" placeholder="Role id, e.g. cx.lead" size="18" required></label>`, 'Assign')}
     ${form(s, `/cases/${id}/link`, html`<label class="field"><span>Link to case</span><input name="other" placeholder="Case id prefix" size="12" required></label>`, 'Link')}
     ${canErase ? form(s, `/cases/${id}/erase`, html`<label class="field"><span>Erasure reason</span><input name="reason" maxlength="500" placeholder="Required reason" size="20" required></label>`, 'Erase customer content now', 'btn-sm', { danger: true, confirm: 'Permanently erase customer content from this case now? Identifiers, operational fields and audit rows will remain.' }) : ''}
     ${c.kind === 'eng_proposal' && !c.closed_at ? form(s, `/cases/${id}/reject`, html`<label class="field"><span>Reason</span><input name="reason" placeholder="Why not" required></label>`, 'Reject proposal', '', { danger: true, confirm: 'Reject this proposal? Its scheduled work is cancelled.' }) : ''}</div>`) : ''}
  </div>
  <div data-pane="conversation" id="pane-conversation" role="tabpanel">
  ${section('Conversation', restricted ? emptyState('Customer text is restricted: founder only.') : convo.length ? html`<ol class="timeline">${convo.map((e) => html`<li><span class="tl-dot" aria-hidden="true"></span><div><p><strong>${humanize(e.kind)}</strong> <span class="dim">${roleTitle(e.actor)} · ${time(e.at)}</span></p><blockquote class="quote">${e.body?.text ?? ''}</blockquote></div></li>`)}</ol>` : emptyState('No customer conversation on this case.'), html`<a href="/departments/${c.department}?tab=advisor">Ask the ${deptName(c.department)} advisor</a>`)}
    ${fold('Outbound messages', messages.length, table(messages, [['Message', (m) => html`<code>${m.idempotency_key}</code>`], ['State', (m) => badge(m.state)], ['Delivery', (m) => m.provider_ref?.startsWith('journal:') ? 'Recorded, not delivered (provider not configured)' : m.provider_ref ?? '']]))}
  </div>
  <div data-pane="activity" id="pane-activity" role="tabpanel">
  ${section('Timeline', events.length ? html`<ol class="timeline">${events.map((e) => html`<li><span class="tl-dot" aria-hidden="true"></span><div><p><strong>${humanize(e.kind)}</strong> <span class="dim">${roleTitle(e.actor)} · ${time(e.at)}</span></p>
        ${e.kind === 'customer.message' || e.kind === 'customer.reply' ? (restricted ? html`<p class="dim">Customer text is restricted.</p>` : html`<blockquote class="quote">${e.body?.text ?? ''}</blockquote>`) : ''}
        ${e.kind === 'review' && !restricted ? html`<p class="dim">${humanize(e.body?.verdict)} · QA ${humanize(e.body?.qa)} · ${plural((e.body?.findings ?? []).length, 'finding')}</p>` : ''}
        ${Object.keys(e.body ?? {}).length && !restricted ? sourceRecord(e.body, 'Details') : ''}</div></li>`)}</ol>` : emptyState('No events yet.'), '', { region: 'timeline' })}
  ${section('Steps', table(wos, [['Step', (w) => humanize(w.kind)], ['Agent', (w) => html`<span class="who-inline">${avatar(w.role, 20)}${roleTitle(w.role)}</span>`], ['Status', (w) => badge(w.status)], ['Result or reason', (w) => html`<span class="clamp">${w.wait_reason ?? w.last_error?.slice(0, 200) ?? w.result?.summary ?? ''}</span>`]], 'No steps yet.'))}
  </div>
  <div data-pane="evidence" id="pane-evidence" role="tabpanel">
  <section class="panel" aria-labelledby="h-evidence"><header class="panel-head"><h2 id="h-evidence">Evidence and records</h2><span class="meta">${idChip(c.id)}</span></header>
    ${restricted ? emptyState('Restricted evidence: founder only.') : erased ? html`<p class="summary">Customer content erased (${c.data.erasedReason === 'erasure' ? 'erasure' : 'retention'}) on ${time(c.data.erasedAt)}.</p>` : html`${c.summary ? html`<p class="summary">${c.summary}</p>` : ''}${sourceRecord({ summary: c.summary, ...c.data }, 'Case record')}`}
    ${fold('Artifacts', artifacts.length, table(artifacts, [['Artifact', (a) => html`<a href="/artifacts/${a.id}">${humanize(a.kind)}</a>`], ['Size', (a) => `${a.bytes} B`], ['When', (a) => time(a.created_at)], ['sha256', (a) => html`<code>${a.sha256.slice(0, 12)}</code>`]]))}
    ${fold('Founder decisions', decisions.length, table(decisions, [['Decision', (d) => html`<a href="/decisions#${d.id}">${d.title}</a>`], ['Status', (d) => badge(d.status)], ['Impact', (d) => d.impact]]))}
    ${fold('Handoffs', handoffs.length, table(handoffs, [['From and to', (h) => `${deptName(h.from_dept)} to ${deptName(h.to_dept)}`], ['Status', (h) => badge(h.status)], ['Linked', (h) => h.child_case && h.child_case !== id ? caseLink(h.child_case) : caseLink(h.parent_case)], ['Reason', (h) => h.reason ?? '']]))}
    ${fold('Releases', releases.length, table(releases, [['Release', (r) => html`<a href="/releases#${r.id}">${humanize(r.environment)} ${r.target}</a>`], ['Status', (r) => badge(r.status)], ['Commit', (r) => html`<code>${r.commit_sha.slice(0, 8)}</code>`]]))}
  </section>
  </div>
  <div data-pane="technical" id="pane-technical" role="tabpanel">
  ${section('Technical details', html`<p>${idChip(c.id)}</p>${restricted ? '' : html`${runs.length || policyAudit.length ? '' : emptyState('No model runs or permission checks recorded.')}`}`, 'Identifiers, model runs and permission checks')}
    ${fold('Model runs', runs.length, table(runs, [['Run', (r) => humanize(r.kind)], ['Model', (r) => r.provider ? `${r.provider}/${r.model}` : 'rules'], ['Outcome', (r) => badge(r.outcome)], ['Cost', (r) => money(r.cost_cents)], ['When', (r) => time(r.started_at)], ['Worker', (r) => html`<code>${r.worker_id}</code>`]], '', 'dense'))}
    ${fold('Permission checks', policyAudit.length, table(policyAudit, [['When', (p) => time(p.at)], ['Tool', (p) => html`<code>${p.action.slice(5)}</code>`], ['Result', (p) => badge(p.result)], ['Policy', (p) => p.policy ?? p.detail?.reason ?? '']], '', 'dense'))}
  </div>`
 };
}

// ---------------------------------------------------------------- team

export async function agents(sql: Sql, s: Session, q: Q = {}): Promise<PageOut> {
  const f = await floor(sql, s);
  const tab = pick(q.tab, ['agents', 'infra']);
  const STATES = ['working', 'queued', 'waiting', 'blocked', 'paused', 'unavailable', 'idle'] as const;
  const counts = Object.fromEntries(STATES.map((k) => [k, f.agents.filter((a) => a.state === k).length]));
  const head = tabs('/agents', tab, [['agents', 'Agents', f.agents.length], ['infra', 'Workers and models']]);
  const subtitle = `${counts.working} working · ${counts.blocked} blocked · ${counts.waiting} waiting.`;
  if (tab === 'infra') {
    const workers = await sql<{ id: string; kind: string; host: string; status: string; current_work_order: string | null; last_heartbeat: Date }[]>`SELECT id, kind, host, status, current_work_order, last_heartbeat FROM workers WHERE last_heartbeat > now() - interval '1 hour' ORDER BY last_heartbeat DESC LIMIT 20`;
    const health = await sql<{ provider: string; status: string; until: Date | null; last_error: string | null }[]>`SELECT provider, status, until, last_error FROM provider_health`;
    return { subtitle, body: html`${head}<div class="cols">
      ${section('Worker processes', table(workers, [['Worker', (w) => html`<code>${w.id}</code>`], ['Kind', (w) => humanize(w.kind)], ['State', (w) => badge(Date.now() - new Date(w.last_heartbeat).getTime() > 120_000 && w.status !== 'gone' ? 'unavailable' : w.status)], ['Task', (w) => w.current_work_order ? idChip(w.current_work_order) : '—'], ['Heartbeat', (w) => time(w.last_heartbeat)]], 'No worker has started yet. Agents stay unavailable until one does.'), 'One process serves many agents', { region: 'workers' })}
      ${section('Model providers', table(health, [['Provider', (h) => h.provider], ['Status', (h) => badge(h.status)], ['Until', (h) => time(h.until)], ['Last error', (h) => h.last_error?.slice(0, 120) ?? '']], 'No provider has been called yet.'), html`<a href="/settings?tab=routing">Model routing</a>`)}
    </div>` };
  }
  const state = STATES.includes(q.state as never) ? q.state as AgentState : '';
  const rank = ['blocked', 'unavailable', 'waiting', 'working', 'queued', 'paused', 'idle'];
  const shown = f.agents.filter((a) => (!state || a.state === state) && (!q.department || a.dept === q.department)).sort((a, b) => rank.indexOf(a.state) - rank.indexOf(b.state));
  const active = shown.filter((a) => ['working', 'waiting', 'blocked'].includes(a.state));
  const idle = shown.filter((a) => a.state === 'idle');
  const other = shown.filter((a) => !['working', 'waiting', 'blocked', 'idle'].includes(a.state));
  const agentChip = (a: typeof shown[number]) => html`<a href="/agents/${a.id}" data-inspect class="agent-chip">${avatar(a.id, 24)}<span>${a.title}</span></a>`;
  return { subtitle, body: html`${head}
  ${stats(kpi('Working', counts.working, 'Leased to current work'), kpi('Blocked', counts.blocked, 'Needs intervention', counts.blocked ? 'bad' : ''), kpi('Waiting', counts.waiting, 'On input or dependency', counts.waiting ? 'warn' : ''), kpi('Idle', counts.idle, 'Ready for eligible work'))}
  <div class="toolbar">${seg('/agents', q, 'state', state, [['', html`All <span class="n">${f.agents.length}</span>`], ...STATES.filter((k) => counts[k]).map((k) => [k, html`${STATE_LABEL[k]} <span class="n">${counts[k]}</span>`] as [string, unknown])], 'State')}
    <form method="get" data-autosubmit class="toolbar-form">${state ? html`<input type="hidden" name="state" value="${state}">` : ''}<label class="field field-inline"><span>Department</span><select name="department"><option value="">All</option>${DEPARTMENTS.map((d) => html`<option value="${d.id}" ${q.department === d.id ? raw('selected') : ''}>${d.name}</option>`)}</select></label><button class="btn btn-sm" data-autosubmit-hide>Apply</button></form></div>
  <div data-region="team" class="agent-sections">
    <section aria-labelledby="h-active-agents"><h2 id="h-active-agents" class="section-title">Active agents <span class="n">${active.length}</span></h2>${active.length ? html`<ul class="agent-grid" role="list">${active.map((a) => html`<li><a href="/agents/${a.id}" data-inspect class="agent-card s-${a.state}">${avatar(a.id, 40)}<span class="agent-card-main"><span class="agent-card-head"><span class="agent-card-name">${a.title}</span>${statePill(a.state, f.stale)}</span><span class="agent-card-dept">${deptDot(a.dept)}${deptName(a.dept)}</span></span><span class="agent-card-reason">${a.state === 'working' && a.task ? a.task.caseTitle ?? a.reason : a.reason}</span></a></li>`)}</ul>` : emptyState('No active agents match.')}</section>
    <details class="agent-fold"><summary>${icon('chevronRight')}Idle (${idle.length})</summary><div class="agent-chips">${idle.map(agentChip)}</div></details>
    ${other.length ? html`<details class="agent-fold"><summary>${icon('chevronRight')}Other states (${other.length})</summary><div class="agent-chips">${other.map(agentChip)}</div></details>` : ''}
  </div>` };
}

// ---------------------------------------------------------------- engineering

export async function engineering(sql: Sql, s: Session, q: Q = {}): Promise<PageOut> {
  const [hb] = await sql<{ status: string; at: Date; detail: any }[]>`SELECT status, at, detail FROM heartbeats WHERE component = 'eng.planner'`;
  const incoming = await sql<{ id: string; title: string; status: string; created_at: Date; closed_at: Date | null; parent_id: string | null; next_action: string | null; demo: boolean; data: any }[]>`SELECT id, title, status, created_at, closed_at, parent_id, next_action, demo, data FROM cases WHERE kind = 'engineering' AND status <> 'superseded'
    ORDER BY (status = 'open' AND jsonb_array_length(COALESCE(data->'tools','[]')) > 0 AND NOT data ? 'approvedBy') DESC, closed_at NULLS FIRST, created_at DESC LIMIT 50`;
  const needsYou = (c: { status: string; data: any }) => ['open', 'waiting_files'].includes(c.status) && (c.data.tools ?? []).length > 0 && !c.data.approvedBy;
  const proposals = await sql<{ id: string; title: string; status: string; data: any; created_at: Date; demo: boolean }[]>`SELECT id, title, status, data, created_at, demo FROM cases WHERE kind = 'eng_proposal' ORDER BY closed_at NULLS FIRST, created_at DESC LIMIT 40`;
  const active = await sql<{ id: string; kind: string; role: string; case_id: string; lease_owner: string; mission: string; updated_at: Date; title: string | null }[]>`SELECT w.id, w.kind, w.role, w.case_id, w.lease_owner, w.mission, w.updated_at, c.title FROM work_orders w LEFT JOIN cases c ON c.id = w.case_id WHERE w.department = 'engineering' AND w.status = 'leased'`;
  const concurrency = await getSetting(sql, 'coding_concurrency', 1);
  const founder = s.role === 'founder';
  const tab = pick(q.tab, ['queue', 'proposals', 'evidence']);
  const open = incoming.filter((c) => !c.closed_at && !['done', 'rejected', 'closed'].includes(c.status));
  const asks = open.filter(needsYou);
  const openProposals = proposals.filter((p) => ['open', 'waiting_files'].includes(p.status));
  const doneWeek = incoming.filter((c) => c.status === 'done' && c.closed_at && Date.now() - +new Date(c.closed_at) < 7 * 86_400_000);
  // The real stages a request moves through. A request waiting on files is parked beside the line, not ahead of it.
  const stage = (c: typeof incoming[number]) => needsYou(c) ? 'approval' : c.status === 'waiting_files' ? 'files' : ['in_review', 'verified'].includes(c.status) ? 'review' : ['pr_open', 'ready_to_merge'].includes(c.status) ? 'merge' : 'queued';
  const PIPE: [string, string, string][] = [['approval', 'Your approval', 'Package-manager changes wait for your yes'], ['queued', 'Queued', 'Open or scheduled, in planner order'], ['files', 'Waiting on files', 'Another task holds the files'], ['review', 'In review', 'Independent review and QA'], ['merge', 'Pull request', 'Open or ready to merge']];
  const inStage = (id: string) => open.filter((c) => stage(c) === id);
  const dependencySummary = (c: typeof incoming[number]) => {
    const m = c.title.match(/(\d+)\s+(?:known\s+)?(?:critical|high(?:-severity)?).*?\s(?:in|for)\s+(.+)$/i);
    return m ? `Update ${m[2]}: ${m[1]} known high-severity security ${Number(m[1]) === 1 ? 'issue' : 'issues'}` : null;
  };
  const reqRow = (c: typeof incoming[number]) => html`<li class="case-row"><div class="case-main"><a href="/work/${c.id}" data-inspect class="case-title">${c.title}</a> ${demo(c.demo)}${needsYou(c) && dependencySummary(c) ? html`<p class="case-next">${dependencySummary(c)}</p>` : ''}<p class="case-meta">${c.parent_id ? html`From ${caseLink(c.parent_id, 'another case')} · ` : ''}${time(c.created_at)}${c.next_action && !needsYou(c) ? html` · ${c.next_action}` : ''}</p>${needsYou(c) ? html`<p class="case-next">${icon('alert')}<span>Approving runs ${(c.data.tools as string[]).map((t, i) => html`${i ? ', ' : ''}<code>${t}</code>`)}${c.data.repo ? html` in ${c.data.repo}` : ''}${Array.isArray(c.data.scope) && c.data.scope.length ? html`, limited to ${c.data.scope.join(', ')}` : ''}. The change still goes through independent review.</span></p>` : ''}</div><span class="case-status">${badge(c.status)}</span>
    ${founder && needsYou(c) ? html`<div class="row-actions">${form(s, `/cases/${c.id}/approve`, '', 'Approve', 'primary btn-sm', { icon: 'check' })}${form(s, `/cases/${c.id}/reject`, html`<input name="reason" placeholder="Reason" aria-label="Reason for rejecting ${c.title}" size="14" required>`, 'Reject', 'btn-sm', { danger: true })}</div>` : founder && c.status === 'blocked' ? html`<div class="row-actions">${form(s, `/cases/${c.id}/retry`, '', 'Retry', 'primary btn-sm')}${form(s, `/cases/${c.id}/close`, html`<input name="reason" placeholder="Reason" aria-label="Reason for closing ${c.title}" size="14" required>`, 'Close', 'btn-sm', { danger: true })}</div>` : ''}</li>`;
  const running = active.length;
  const pipelineStages = [...PIPE.map(([id, name]) => ({ id, name, count: inStage(id).length, href: `/engineering#stage-${id}` })), { id: 'done', name: 'Done, last 7 days', count: doneWeek.length, href: '/engineering?tab=evidence' }];
  const pipelineTotal = pipelineStages.reduce((n, x) => n + x.count, 0);
  let pipelineOffset = 0;
  const pipelineLabel = pipelineStages.map((x) => `${x.name}: ${x.count}`).join(', ');
  const pipelineFigure = pipelineTotal ? html`<div class="pipeline-bar"><svg viewBox="0 0 ${pipelineTotal} 1" preserveAspectRatio="none" role="img" aria-label="Requests by stage. ${pipelineLabel}">${pipelineStages.map((x, i) => { const offset = pipelineOffset; pipelineOffset += x.count; return x.count ? html`<a href="${x.href}"><rect class="pipeline-segment pipeline-segment-${i + 1}" x="${offset}" y="0" width="${x.count}" height="1"><title>${x.name}: ${plural(x.count, 'request')}</title></rect></a>` : ''; })}</svg></div>
    <ul class="pipeline-legend" role="list">${pipelineStages.map((x, i) => html`<li><span class="pipeline-key pipeline-key-${i + 1}" aria-hidden="true"></span>${x.count ? html`<a href="${x.href}">${x.name}</a>` : html`<span>${x.name}</span>`}<strong>${x.count}</strong></li>`)}</ul>` : html`<p class="pipeline-empty">No requests are in the engineering pipeline.</p>`;
  const head = html`<section class="pipeline-card" aria-labelledby="h-pipeline"><h2 id="h-pipeline">Engineering pipeline</h2>${pipelineFigure}</section>
    ${tabs('/engineering', tab, [['queue', 'Queue', open.length], ['proposals', 'Proposals', openProposals.length], ['evidence', 'Reviews and outcomes']])}`;
  let content: Raw;
  if (tab === 'proposals') {
    content = section('Proactive proposals', proposals.length ? html`<ul class="caselist" role="list">${proposals.map((p) => html`<li class="case-row ${['done', 'rejected'].includes(p.status) ? 'is-closed' : ''}"><div class="case-main">${caseLink(p.id, p.title)} ${demo(p.demo)}
        <p class="case-next">${p.data.benefit ?? ''}</p><p class="case-meta">${p.data.risk ? `${humanize(p.data.risk)} risk` : ''}${p.data.priority ? ` · ${p.data.priority} priority` : ''}${p.data.source ? ` · ${p.data.source}` : ''}</p></div><span class="case-status">${badge(p.status)}</span>
        ${founder && !['done', 'rejected'].includes(p.status) ? html`<div class="row-actions">${p.status === 'open' && !p.data.approvedBy ? form(s, `/cases/${p.id}/approve`, '', 'Approve', 'primary btn-sm', { icon: 'check' }) : ''}${p.status === 'blocked' ? form(s, `/cases/${p.id}/retry`, '', 'Retry', 'primary btn-sm', { icon: 'retry' }) : ''}${form(s, `/cases/${p.id}/reject`, html`<input name="reason" placeholder="Reason" aria-label="Reason for rejecting ${p.title}" size="14" required>`, 'Reject', 'btn-sm', { danger: true })}</div>` : ''}</li>`)}</ul>` : emptyState('No proposals yet.', 'Engineering proposes improvements from evidence such as failing checks and slow queries.'), 'Evidence-backed and deduplicated');
  } else if (tab === 'evidence') {
    const reviews = await sql<{ case_id: string; at: Date; body: any; title: string | null }[]>`SELECT e.case_id, e.at, e.body, c.title FROM case_events e LEFT JOIN cases c ON c.id = e.case_id WHERE e.kind = 'review' ORDER BY e.at DESC LIMIT 15`;
    const outcomes = await sql<{ id: string; title: string; data: any; closed_at: Date }[]>`SELECT id, title, data, closed_at FROM cases WHERE department = 'engineering' AND data ? 'outcome' ORDER BY closed_at DESC LIMIT 15`;
    content = html`${section('Measured outcomes', table(outcomes, [['Task', (o) => caseLink(o.id, o.title)], ['Outcome', (o) => o.data.outcome], ['Closed', (o) => time(o.closed_at)]], 'No completed tasks yet.'), html`<a href="/releases">Releases</a>`)}
      ${section('Reviews', table(reviews, [['Case', (r) => caseLink(r.case_id, r.title ?? undefined)], ['Verdict', (r) => badge(r.body.verdict)], ['QA', (r) => badge(r.body.qa)], ['Findings', (r) => (r.body.findings ?? []).length], ['Reviewer', (r) => html`${roleTitle(r.body.reviewer)}<div class="dim">${r.body.independence ?? ''}</div>`], ['When', (r) => time(r.at)]], 'No reviews yet.'))}`;
  } else {
    const coders = await sql<{ id: string; status: string; current_work_order: string | null; last_heartbeat: Date }[]>`SELECT id, status, current_work_order, last_heartbeat FROM workers WHERE kind = 'coding' AND last_heartbeat > now() - interval '15 minutes' ORDER BY last_heartbeat DESC LIMIT 5`;
    const next = await sql<{ id: string; title: string; kind: string; status: string }[]>`SELECT id, title, kind, status FROM cases WHERE department = 'engineering' AND kind IN ('engineering','eng_proposal') AND status IN ('open','waiting_files') ORDER BY (kind = 'engineering') DESC, severity, created_at LIMIT 5`;
    const providers = await candidates(sql, 'strong');
    const liveCoders = coders.filter((w) => Date.now() - new Date(w.last_heartbeat).getTime() <= 120_000).length;
    content = html`<div class="split">
      <section class="panel" id="requests" data-region="eng-requests" aria-labelledby="h-requests"><header class="panel-head"><h2 id="h-requests">Requests</h2>${founder && asks.length > 1 ? html`<div class="panel-actions">${form(s, '/engineering/approve-all-dependency', '', `Approve all ${asks.length}`, 'btn-sm', { confirm: `Approve all ${asks.length} dependency requests? Each runs package-manager commands in the sandbox and still goes through review.` })}</div>` : ''}</header>
        ${open.length ? PIPE.map(([id, name, why]) => { const g = inStage(id); return g.length ? html`<div class="group" id="stage-${id}"><h3 class="group-head">${name} <span class="n">${g.length}</span><span class="dim">${id === 'approval' ? html`Each needs your approval: it runs package-manager commands (pnpm update or install).` : why}</span></h3><ul class="caselist" role="list">${g.map(reqRow)}</ul></div>` : ''; }) : emptyState('No open requests.', 'Requests arrive from other departments as handoffs.')}</section>
      <div class="stack-4">
        ${section('Running now', active.length ? html`<ul class="plain now">${active.map((a) => html`<li class="now-item">${avatar(a.role, 32)}<div><p><strong>${roleTitle(a.role)}</strong> <span class="dim">· ${humanize(a.kind)}</span></p><p>${caseLink(a.case_id, a.title ?? 'Open case')}</p><p class="dim">Updated ${time(a.updated_at)}</p></div></li>`)}</ul>` : emptyState('Nothing is running.', 'The planner schedules the next eligible request when a coding slot is free.'), `${running} of ${plural(concurrency, 'coding slot')} in use`, { region: 'eng-now', id: 'now' })}
        ${section('Next in planner order', next.length ? html`<ol class="ordered">${next.map((c) => html`<li>${caseLink(c.id, c.title)}<span class="dim block">${c.kind === 'engineering' ? 'Department request' : 'Proactive proposal'} · ${humanize(c.status)}</span></li>`)}</ol>` : emptyState('Nothing eligible right now.'), '', { id: 'next' })}
        ${section('Capacity', html`<dl class="facts"><div><dt>Coding workers</dt><dd>${liveCoders ? `${liveCoders} live` : html`<span class="t-bad-text">None running</span>`}</dd></div><div><dt>Coding slots</dt><dd>${concurrency} · <a href="/settings?tab=controls#budgets">Change</a></dd></div><div><dt>Models</dt><dd>${providers.eligible.map((p) => p.provider).join(', ') || html`<span class="t-bad-text">None eligible</span>`}</dd></div></dl>
          ${providers.skipped.length || coders.length ? html`<details class="source"><summary>${icon('chevronRight')}Worker and provider details</summary>${providers.skipped.length ? html`<p class="dim">Skipped: ${providers.skipped.join('; ')}</p>` : ''}${table(coders, [['Worker', (w) => html`<code>${w.id}</code>`], ['State', (w) => badge(Date.now() - new Date(w.last_heartbeat).getTime() > 120_000 ? 'unavailable' : w.status)], ['Heartbeat', (w) => time(w.last_heartbeat)]], '', 'dense')}</details>` : ''}`, '', { id: 'capacity' })}
      </div></div>`;
  }
  const lead = asks.length ? `${plural(asks.length, 'request')} ${asks.length === 1 ? 'needs' : 'need'} your approval.` : running ? `${plural(running, 'task')} running, ${open.length} open.` : open.length ? `${plural(open.length, 'request')} open, none running.` : 'No open requests.';
  return {
    subtitle: html`<span>${lead}</span> <span class="dim">${hb ? html`Planner ran ${time(hb.at)}: ${hb.detail.reason}.` : 'The planner has not run yet.'}</span>`,
    actions: founder ? html`<span id="planner">${form(s, '/engineering/plan', '', 'Run planner', asks.length ? '' : 'primary', { icon: 'zap' })}</span>` : undefined,
    body: html`<details class="source"><summary>${icon('chevronRight')}How this page works</summary><ul class="plain bullets">
      <li>A Request is one change Studio's AI engineers propose or are asked to make.</li>
      <li>Your approval means a request that runs package-manager commands, such as updating a library, needs your yes.</li>
      <li>Dependency requests fix known security problems in libraries Studio uses, with one request per library.</li>
      <li><span class="block">Queued — awaiting work.</span><span class="block">Waiting on files — paused until files are free.</span><span class="block">In review — being independently checked.</span><span class="block">Pull request — open or ready for merge review.</span><span class="block">Done — finished.</span></li>
      <li>Approve runs the request in a sandbox, and it still goes through independent review before any merge.</li>
    </ul></details><div data-region="eng-stats" class="stack-4">${head}</div>${content}` };
}

type Release = { id: string; repo: string; commit_sha: string; environment: string; target: string; status: string; created_at: Date; compat: any };
export async function releases(sql: Sql): Promise<PageOut> {
  const rows = await sql<Release[]>`SELECT * FROM releases ORDER BY created_at DESC LIMIT 100`;
  const rollback = (r: Release) => rows.some((x) => x.repo === r.repo && x.target === r.target && x.status === 'smoke_passed' && x.created_at < r.created_at);
  const failed = rows.filter((r) => /fail/.test(r.status)).length;
  // The newest release per target is what is running there now.
  const latest = [...new Map([...rows].reverse().map((r) => [`${r.repo} ${r.target} ${r.environment}`, r])).values()].reverse();
  return { subtitle: rows.length ? `${plural(rows.length, 'release')} recorded${failed ? `, ${failed} failed the smoke test` : ''}. Latest ${time(rows[0]!.created_at)}.` : 'No releases yet.', body: html`
    ${latest.length ? html`<dl class="tiles">${latest.slice(0, 4).map((r) => kpi(`${r.repo} ${r.target} · ${humanize(r.environment)}`, badge(r.status), html`${time(r.created_at)} · <code>${r.commit_sha.slice(0, 8)}</code>`))}</dl>` : ''}
    ${section('Release history', table(rows, [['Status', (r) => html`<span id="${r.id}" class="anchor">${badge(r.status)}</span>`], ['Target', (r) => html`<span class="strong">${r.repo} ${r.target}</span><div class="dim">${humanize(r.environment)}</div>`], ['Compatibility', (r) => r.compat?.reason ?? ''],
      ['Rollback', (r) => rollback(r) ? 'Earlier passing release available' : html`<span class="dim">No earlier passing release</span>`], ['When', (r) => time(r.created_at)], ['Commit', (r) => html`<code>${r.commit_sha.slice(0, 10)}</code>`], ['Record', (r) => idChip(r.id)]], 'Releases appear when an approved change deploys.'), 'Newest first')}` };
}

export async function incidents(sql: Sql): Promise<PageOut> {
  const rows = await sql<{ id: string; title: string; severity: string; status: string; data: any; next_action: string | null; created_at: Date; closed_at: Date | null }[]>`SELECT id, title, severity, status, data, next_action, created_at, closed_at FROM cases WHERE kind = 'incident' ORDER BY closed_at NULLS FIRST, severity, created_at DESC LIMIT 50`;
  const actions = await sql<{ at: Date; action: string; result: string; case_id: string }[]>`SELECT at, action, result, case_id FROM audit WHERE case_id = ANY(${rows.map((r) => r.id)}) AND action IN ('emergency.notify','handoff.escalated','tool.campaign.pause','tool.integration.pause') ORDER BY at DESC LIMIT 30`;
  const open = rows.filter((r) => !r.closed_at);
  return { subtitle: open.length ? `${plural(open.length, 'incident')} open. Reliability checks run every 5 minutes.` : 'No open incidents. Reliability checks run every 5 minutes.', body: html`
  ${section('Incidents', rows.length ? html`<ul class="caselist" role="list">${rows.map((i) => html`<li class="case-row ${i.closed_at ? 'is-closed' : ''}"><span class="case-pri">${badge(i.severity)}</span>
      <div class="case-main">${caseLink(i.id, i.title)}<p class="case-meta">Detected ${time(i.created_at)} · ${plural((i.data.timeline ?? []).length, 'timeline entry', 'timeline entries')}${i.closed_at ? html` · closed ${time(i.closed_at)}` : ''}</p>
      ${!i.closed_at && i.next_action ? html`<p class="case-next">${icon('arrowRight')}${i.next_action}</p>` : ''}${i.data.recovery ? sourceRecord(i.data.recovery, 'Recovery evidence') : ''}</div><span class="case-status">${badge(i.status)}</span></li>`)}</ul>` : emptyState('No incidents recorded.'), open.length ? `${open.length} open` : '', { region: 'incidents' })}
  ${actions.length ? section('Response actions', table(actions, [['When', (a) => time(a.at)], ['Action', (a) => humanize(a.action)], ['Result', (a) => badge(a.result)], ['Incident', (a) => caseLink(a.case_id, rows.find((r) => r.id === a.case_id)?.title)]])) : ''}` };
}

// ---------------------------------------------------------------- support

export async function support(sql: Sql, s: Session, q: Q = {}): Promise<PageOut> {
  const founder = s.role === 'founder';
  const tab = pick(q.tab, ['inbox', 'replies', 'complaints', 'intake']);
  const threads = await sql<{ id: string; title: string; status: string; severity: string; deadline: Date | null; data: any; created_at: Date; demo: boolean; summary: string; closed_at: Date | null }[]>`SELECT id, title, status, severity, deadline, data, created_at, demo, summary, closed_at FROM cases WHERE kind = 'support' ORDER BY closed_at NULLS FIRST, deadline NULLS LAST LIMIT 50`;
  const complaints = await sql<{ id: string; title: string; status: string; next_action: string | null; created_at: Date; closed_at: Date | null }[]>`SELECT id, title, status, next_action, created_at, closed_at FROM cases WHERE kind = 'complaint' ORDER BY closed_at NULLS FIRST, created_at DESC LIMIT 30`;
  const pending = await sql<{ id: string; case_id: string; input: any; wait_reason: string | null; status: string; title: string | null }[]>`SELECT w.id, w.case_id, w.input, w.wait_reason, w.status, c.title FROM work_orders w LEFT JOIN cases c ON c.id = w.case_id WHERE w.kind = 'support.reply' AND w.status IN ('queued','waiting','leased') ORDER BY w.created_at`;
  const overdue = (t: { deadline: Date | null; status: string; closed_at: Date | null }) => !!t.deadline && new Date(t.deadline) < new Date() && !t.closed_at && !['done', 'closed'].includes(t.status);
  const open = threads.filter((t) => !t.closed_at); const late = open.filter(overdue).length;
  let content: Raw;
  if (tab === 'replies') {
    const templates = new Map((await sql<{ slug: string; body: string }[]>`SELECT DISTINCT ON (slug) slug, body FROM knowledge WHERE kind = 'template' ORDER BY slug, version DESC`).map((t) => [t.slug, t.body]));
    content = section('Replies waiting to send', table(pending, [['Case', (p) => caseLink(p.case_id, founder ? p.title ?? undefined : undefined)], ['Reply preview', (p) => html`<span class="clamp">${(templates.get(p.input.template) ?? '').replace(/\{\{(\w+)\}\}/g, (_: string, k: string) => String(p.input.vars?.[k] ?? `{${k}}`)) || html`<span class="dim">Template not found</span>`}</span><div class="dim">Template: ${label(String(p.input.template ?? ''))}</div>`], ['State', (p) => html`${badge(p.status)} <span class="dim">${p.wait_reason ?? ''}</span>`]], 'No replies pending.'), 'Approved templates only');
  } else if (tab === 'complaints') {
    content = section('Complaints', complaints.length ? html`<ul class="caselist" role="list">${complaints.map((c) => html`<li class="case-row ${c.closed_at ? 'is-closed' : ''}"><div class="case-main">${caseLink(c.id, founder ? c.title : 'Restricted complaint')}<p class="case-meta">Opened ${time(c.created_at)}</p>${c.next_action ? html`<p class="case-next">${icon('arrowRight')}${c.next_action}</p>` : ''}</div><span class="case-status">${badge(c.status)}</span></li>`)}</ul>` : emptyState('No complaints.'));
  } else if (tab === 'intake' && founder) {
    content = section('Open a case by hand', html`<form method="post" action="/support/intake" class="stack form-narrow"><input type="hidden" name="csrf" value="${s.csrf}">
      <div class="action-row"><label class="field"><span>Topic</span><select name="topic"><option>booking</option><option>payment</option><option>account</option><option>business</option><option>other</option></select></label>
      <label class="field"><span>App</span><select name="app"><option>customer</option><option>business</option></select></label></div>
      <label class="field"><span>Customer message</span><textarea name="message" required rows="5" placeholder="Paste the customer's message"></textarea></label><div><button class="btn btn-primary">Open case</button></div></form>`, 'Opens a support case and triages it');
  } else {
    content = section('Inbox', threads.length ? html`<ul class="caselist inbox-list" role="list">${threads.map((t) => html`<li class="case-row ${t.closed_at ? 'is-closed' : ''}">
        <span class="case-pri">${badge(t.severity)}</span>
        <div class="case-main"><a href="/work/${t.id}" data-inspect class="case-title">${founder ? t.title : `Restricted ${t.data.topic ?? 'message'}`}</a> ${demo(t.demo)}
          ${founder && t.summary ? html`<p class="case-next">${t.summary}</p>` : ''}
          <p class="case-meta">${humanize(t.data.triage?.category ?? t.data.topic ?? 'uncategorised')} · opened ${time(t.created_at)}</p></div>
        <span class="case-status">${badge(t.status)}${t.deadline && !t.closed_at ? html`<span class="sla ${overdue(t) ? 't-bad' : ''}">${icon('clock')}${overdue(t) ? 'Overdue' : 'Due'} ${time(t.deadline)}</span>` : ''}</span></li>`)}</ul>`
      : emptyState('No support messages yet.', 'Studio’s support requests arrive through the support source integration; you can also open a case by hand.'), 'Open first, soonest deadline on top', { region: 'inbox' });
  }
  return {
    subtitle: html`<span>${open.length ? `${plural(open.length, 'conversation')} open${late ? `, ${late} overdue` : ''}.` : 'No open conversations.'}</span> <span class="dim">Acknowledge within 5 minutes; reply within one business day.${founder ? '' : ' Customer text is hidden for your role.'}</span>`,
    body: html`${tabs('/support', tab, [['inbox', 'Inbox', open.length], ['replies', 'Replies to send', pending.length], ['complaints', 'Complaints', complaints.filter((c) => !c.closed_at).length], ...(founder ? [['intake', 'New case'] as [string, string]] : [])])}${content}` };
}

// ---------------------------------------------------------------- finance

/** Founder and accountant set the reconciliation materiality threshold (dollars in, cents stored). */
const materialityForm = (s: Session, cents: number | null) => s.role === 'founder' || s.role === 'accountant'
  ? form(s, '/finance/materiality', html`<label class="field"><span>Materiality threshold, AUD (blank escalates every difference)</span><input name="dollars" type="number" min="0" step="0.01" value="${cents == null ? '' : (cents / 100).toFixed(2)}"></label>`, 'Save threshold')
  : '';

/**
 * Closing cash per week as a line over a zero baseline, with the reserve as a labelled reference line. One series, so no legend;
 * each point has a native tooltip and the Forecast tab holds the same values as a table.
 */
function cashChart(periods: { label: string; closingCents: number }[], reserveCents: number | null): Raw {
  const W = 760, H = 260, padL = 56, padR = 16, padB = 30, padT = 16;
  const k = (c: number) => `A$${Math.round(c / 100).toLocaleString('en-AU')}`;
  const hi = Math.max(...periods.map((p) => p.closingCents), reserveCents ?? 0); const lo = Math.min(0, ...periods.map((p) => p.closingCents));
  // Round the top of the scale up to a clean step so tick labels are readable figures.
  const step = [1, 2, 2.5, 5, 10].map((m) => m * 10 ** Math.floor(Math.log10(Math.max(1, hi - lo) / 4))).find((st) => (hi - lo) / st <= 4.5) ?? (hi - lo);
  const max = Math.ceil(hi / step) * step || 1; const min = Math.floor(lo / step) * step;
  const x = (i: number) => padL + (W - padL - padR) * (periods.length === 1 ? 0.5 : i / (periods.length - 1));
  const y = (v: number) => padT + (H - padT - padB) * (1 - (v - min) / (max - min));
  const ticks: number[] = []; for (let t = min; t <= max + 1; t += step) ticks.push(t);
  const line = periods.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)} ${y(p.closingCents).toFixed(1)}`).join(' ');
  const short2 = (l: string) => { const d = new Date(l); return isNaN(+d) ? l : d.toLocaleDateString('en-AU', { day: 'numeric', month: 'short', timeZone: 'UTC' }); };
  const below = reserveCents != null ? periods.findIndex((p) => p.closingCents < reserveCents) : -1;
  return html`<figure class="chart"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Forecast closing cash by week: ${k(periods[0]!.closingCents)} in the week of ${short2(periods[0]!.label)}, ${k(periods.at(-1)!.closingCents)} in the week of ${short2(periods.at(-1)!.label)}${reserveCents != null ? `; reserve ${k(reserveCents)}${below >= 0 ? `, first below reserve in week ${below + 1}` : ', never below reserve'}` : ''}.">
    ${ticks.map((t) => raw(`<line class="grid${t === 0 ? ' zero' : ''}" x1="${padL}" x2="${W - padR}" y1="${y(t).toFixed(1)}" y2="${y(t).toFixed(1)}"/><text class="axis" x="${padL - 8}" y="${(y(t) + 4).toFixed(1)}" text-anchor="end">${k(t)}</text>`))}
    <path class="area" d="${line} L${x(periods.length - 1).toFixed(1)} ${y(Math.max(0, min)).toFixed(1)} L${x(0).toFixed(1)} ${y(Math.max(0, min)).toFixed(1)} Z"/><path class="line" d="${line}"/>
    ${reserveCents != null ? raw(`<line class="reserve" x1="${padL}" x2="${W - padR}" y1="${y(reserveCents).toFixed(1)}" y2="${y(reserveCents).toFixed(1)}"/><text class="reserve-label" x="${W - padR}" y="${(y(reserveCents) - 6).toFixed(1)}" text-anchor="end">Reserve ${k(reserveCents)}</text>`) : ''}
    ${periods.map((p, i) => raw(`<g class="pt${reserveCents != null && p.closingCents < reserveCents ? ' below' : ''}"><circle cx="${x(i).toFixed(1)}" cy="${y(p.closingCents).toFixed(1)}" r="3.5"/><rect class="hit" x="${(x(i) - (W - padL - padR) / periods.length / 2).toFixed(1)}" y="${padT}" width="${((W - padL - padR) / periods.length).toFixed(1)}" height="${H - padT - padB}"><title>Week of ${short2(p.label)}: ${k(p.closingCents)}</title></rect>${i % 2 === 0 ? `<text class="axis" x="${x(i).toFixed(1)}" y="${H - 8}" text-anchor="middle">${short2(p.label)}</text>` : ''}</g>`))}
  </svg></figure>`;
}

export async function finance(sql: Sql, s: Session, q: Q = {}): Promise<PageOut> {
  const tab = pick(q.tab, ['overview', 'forecast', 'reconciliation', 'expenses', 'valuation', 'cash-flow', 'reports']);
  const canEdit = s.role === 'founder' || s.role === 'accountant';
  const fl = (t: string) => q.embedded ? `/departments/finance?tab=${({ forecast: 'forecasts' } as Record<string, string>)[t] ?? t}` : `/finance?tab=${t}`;
  const [recon] = await sql<{ body: any; as_of: Date; source_period: string; recon_status: string; demo: boolean }[]>`SELECT body, as_of, source_period, recon_status, demo FROM financial_snapshots WHERE kind = 'reconciliation' ORDER BY as_of DESC LIMIT 1`;
  const exceptions = await sql<{ id: string; title: string; status: string; data: any; demo: boolean; closed_at: Date | null }[]>`SELECT id, title, status, data, demo, closed_at FROM cases WHERE kind = 'finance_exception' ORDER BY closed_at NULLS FIRST, created_at DESC LIMIT 30`;
  const [f13] = await sql<{ body: any; as_of: Date; assumption_version: number; source_period: string; demo: boolean }[]>`SELECT body, as_of, assumption_version, source_period, demo FROM financial_snapshots WHERE kind = 'forecast13w' ORDER BY as_of DESC LIMIT 1`;
  const assumptions = await sql<{ version: number; note: string; created_by: string; created_at: Date; body: any }[]>`SELECT version, note, created_by, created_at, body FROM forecast_assumptions ORDER BY version DESC`;
  const materiality = await getSetting<number | null>(sql, 'finance.materiality_cents', null);
  const used = f13 ? assumptions.find((a) => a.version === f13.assumption_version) : undefined;
  const openEx = exceptions.filter((e) => !e.closed_at);
  const exTotal = openEx.reduce((a, e) => a + Math.abs(Number(e.data.differenceCents ?? 0)), 0);
  const periodCols = (unit: string): [string, (p: any) => unknown][] => [[unit, (p) => p.label], ['Salons', (p) => p.salons], ['Bookings', (p) => p.bookings], ['GMV (not revenue)', (p) => money(p.gmvCents)], ['Revenue', (p) => money(p.revenueCents)], ['Receipts', (p) => money(p.receiptsCents)], ['Payments', (p) => money(p.paymentsCents)], ['Contribution', (p) => money(p.contributionCents)], ['Closing cash', (p) => money(p.closingCents)]];
  const exTable = (rows: typeof exceptions) => table(rows, [['Exception', (e) => html`${caseLink(e.id, e.title)} ${demo(e.demo)}`], ['Difference', (e) => money(e.data.differenceCents)], ['Age', (e) => e.data.ageDays == null ? '—' : `${e.data.ageDays} d`], ['Status', (e) => badge(e.status)]], 'No exceptions.', 'num');
  const assumptionList = (a: { body: any }) => html`<dl class="mini">${Object.entries(a.body).filter(([k]) => k !== 'note').map(([k, v]) => html`<div><dt>${humanize(k.replace(/(Cents|Bp)$/, '').replace(/([A-Z])/g, ' $1').toLowerCase())}</dt><dd>${/Cents$/.test(k) ? money(Number(v)) : /Bp$/.test(k) ? `${Number(v) / 100}%` : String(v)}</dd></div>`)}</dl>`;
  let content: Raw;
  if (tab === 'cash-flow') {
    const periods: any[] = f13?.body.periods ?? [];
    content = f13 ? html`${callout(html`<p>Forecast, not actual cash. Weeks come from assumptions v${f13.assumption_version}${f13.demo ? ' (demo data)' : ''}; inputs are placeholders until the pilot produces real figures.</p>`, 'warn', 'info')}
      ${section('Closing cash by week', html`${cashChart(periods, used?.body.reserveCents ?? null)}<p class="chart-note">AUD, computed ${time(f13.as_of)}.</p>`, 'Rolling 13 weeks')}
      ${section('Weekly movements', table(periods, periodCols('Week of'), '', 'num dense'), 'Opening, receipts and payments per week')}` : html`<section class="panel">${emptyState('No cash forecast yet.', 'It runs Mondays at 08:00 Sydney.')}</section>`;
  } else if (tab === 'reports') {
    const close = await sql<{ source_period: string; body: any }[]>`SELECT source_period, body FROM financial_snapshots WHERE kind = 'close' ORDER BY source_period DESC LIMIT 12`;
    content = html`${section('Month close packages', table(close, [['Period', (c) => c.source_period], ['Open exceptions', (c) => c.body.openExceptions], ['Charges', (c) => money(c.body.charges)]], 'No month has been closed yet. The close runs monthly on the 3rd at 09:00 Sydney.'), 'Newest first')}`;
  } else if (tab === 'forecast') {
    const [f12] = await sql<{ body: any; assumption_version: number; source_period: string }[]>`SELECT body, assumption_version, source_period FROM financial_snapshots WHERE kind = 'forecast12m' ORDER BY as_of DESC LIMIT 1`;
    const current = assumptions[0];
    const editAssumptions = current && canEdit ? html`<details class="source"><summary>${icon('chevronRight')}Edit assumptions</summary>
      <form method="post" action="/finance/assumptions" class="stack form-narrow"><input type="hidden" name="csrf" value="${s.csrf}">
        <div class="cols">${ASSUMPTION_FIELDS.map((f) => { const stored = Number(current.body[f.key]); const shown = f.unit === 'dollars' ? stored / 100 : f.unit === 'percent' ? (/Bp$/.test(f.key) ? stored / 100 : stored * 100) : stored; return html`<label class="field"><span>${f.label}${f.unit === 'dollars' ? ' (AUD)' : f.unit === 'percent' ? ' (%)' : ''}</span><input name="${f.key}" type="number" min="0" max="${f.max}" step="${f.integer ? '1' : 'any'}" value="${shown}" required></label>`; })}</div>
        <label class="field"><span>Change note</span><input name="note" maxlength="300" placeholder="What changed and why" required></label><button class="btn primary">Save as new version</button>
      </form></details>` : '';
    content = html`${q.assumptions === 'rejected' ? callout(html`<p>Those assumptions were not saved. Every field must be a number within the displayed sensible range.</p>`, 'bad', 'alert') : ''}${callout(html`<p>Forecasts, not actuals. Inputs are placeholder assumptions until the pilot produces real figures.</p>`, 'info', 'info')}
      ${section('13 weeks', f13 ? table(f13.body.periods, periodCols('Week of'), '', 'num dense') : emptyState('No forecast yet.', 'It runs Mondays at 08:00 Sydney.'), f13 ? `Assumptions v${f13.assumption_version} · AUD · computed ${ago(f13.as_of)}` : '')}
      ${section('12 months', f12 ? table(f12.body.periods, periodCols('Month'), '', 'num dense') : emptyState('No forecast yet.'), f12 ? `Assumptions v${f12.assumption_version} · AUD` : '')}
      ${section('Assumptions', html`${used ? html`<p class="dim">In use: v${used.version}. ${used.note}</p>${assumptionList(used)}` : emptyState('No assumptions recorded.')}
        ${editAssumptions}${assumptions.length > 1 ? html`<details class="source"><summary>${icon('chevronRight')}All versions (${assumptions.length})</summary>${table(assumptions, [['Version', (a) => `v${a.version}`], ['Note', (a) => a.note], ['By', (a) => a.created_by], ['When', (a) => time(a.created_at)], ['Commission', (a) => `${a.body.effectiveCommissionBp / 100}%`], ['Salons per week', (a) => a.body.salonsOnboardedPerWeek]])}</details>` : ''}`, assumptions[0] ? html`Latest v${assumptions[0].version} by ${assumptions[0].created_by}, ${time(assumptions[0].created_at)}` : '')}`;
  } else if (tab === 'reconciliation') {
    const imports = await sql<{ source: string; period: string; rows: number; imported_at: Date; demo: boolean }[]>`SELECT source, period, rows, imported_at, demo FROM fin_imports ORDER BY imported_at DESC LIMIT 10`;
    const [stripe] = await sql<{ cursor: { stripeLastSyncAt?: string; stripeCounts?: { fetched: number; mapped: number; inserted: number; skippedNonAud: number; pages: number; complete: boolean } } }[]>`SELECT cursor FROM integrations WHERE id = 'stripe-reports'`;
    const stripeCounts = stripe?.cursor.stripeCounts;
    const stripeLabel = /^(rk|sk)_test/.test(process.env.STRIPE_RESTRICTED_KEY ?? '') ? 'Stripe (test mode)' : 'Stripe';
    const close = await sql<{ source_period: string; body: any }[]>`SELECT source_period, body FROM financial_snapshots WHERE kind = 'close' ORDER BY source_period DESC LIMIT 3`;
    content = html`${q.import === 'rejected' ? callout(html`<p>The bank file was rejected: it did not match date,description,amount,reference. Nothing was imported; the reasons are in the <a href="/audit?action=finance.import">audit log</a>.</p>`, 'bad', 'alert') : ''}
      ${q.stripe === 'not-configured' ? callout(html`<p>Stripe is not configured. Set <code>STRIPE_RESTRICTED_KEY</code>, then sync again.</p>`, 'warn', 'alert') : ''}
      ${section('Latest reconciliation', recon ? html`<p class="lede">${badge(recon.recon_status)} ${demo(recon.demo)} <span><strong>${recon.body.matched}</strong> matched, <strong>${recon.body.exceptions.length}</strong> ${recon.body.exceptions.length === 1 ? 'exception' : 'exceptions'} for ${recon.source_period}.</span> <span class="dim">Computed ${time(recon.as_of)}.</span></p>${sourceRecord(recon.body.totals, 'Totals by source')}` : emptyState('No reconciliation yet.', 'Import Stripe and bank data first.'), 'Ledger, Stripe and bank, matched by provider id')}
      ${section('Exceptions', exTable(exceptions), openEx.length ? `${openEx.length} open · ${money(exTotal)}` : '')}
      <div class="cols">
        ${section('Imports', table(imports, [['Source', (i) => html`${i.source} ${demo(i.demo)}`], ['Period', (i) => i.period], ['Rows', (i) => i.rows], ['When', (i) => time(i.imported_at)]], 'No imports.'))}
        ${section('Month close', table(close, [['Period', (c) => c.source_period], ['Open exceptions', (c) => c.body.openExceptions], ['Charges', (c) => money(c.body.charges)]], 'No month closed yet.'))}
      </div>
      ${canEdit ? html`${section(stripeLabel, html`<form method="post" action="/finance/stripe/sync" class="stack form-narrow"><input type="hidden" name="csrf" value="${s.csrf}"><p>${stripe?.cursor.stripeLastSyncAt ? html`Last synced ${time(new Date(stripe.cursor.stripeLastSyncAt))}. ${stripeCounts ? `${stripeCounts.inserted} inserted from ${stripeCounts.fetched} fetched${stripeCounts.skippedNonAud ? `; ${stripeCounts.skippedNonAud} non-AUD skipped` : ''}.` : ''}` : 'Not synced yet.'}</p><button class="btn">Sync Stripe now</button></form>`, 'Read-only balance transactions; no customer data is stored.', { id: 'stripe-sync' })}
        ${section('Import a bank file', html`<form method="post" action="/finance/import" class="stack form-narrow"><input type="hidden" name="csrf" value="${s.csrf}"><label class="field" for="csv"><span>Bank CSV with columns date, description, amount, reference</span><textarea id="csv" name="csv" required rows="4" placeholder="2026-11-03,PAYOUT STRIPE,184.50,po_123"></textarea></label><div class="action-row"><label class="field"><span>Period</span><input name="period" placeholder="YYYY-MM" required size="8" pattern="\\d{4}-\\d{2}"></label><button class="btn">Import</button></div></form>`, 'Validated and checksummed. Never edits the ledger.', { id: 'import' })}` : ''}`;
  } else if (tab === 'expenses') {
    const expenses = await sql<{ vendor: string; category: string; amount_cents: number; incurred_on: Date; demo: boolean }[]>`SELECT vendor, category, amount_cents, incurred_on, demo FROM expenses ORDER BY incurred_on DESC LIMIT 100`;
    const byCat = [...expenses.reduce((m, e) => m.set(e.category, (m.get(e.category) ?? 0) + Number(e.amount_cents)), new Map<string, number>())].sort((a, b) => b[1] - a[1]);
    content = html`<div class="cols">${section('By category', byCat.length ? hbars(byCat.map(([c, v]) => ({ label: humanize(c), value: v, text: money(v) })), 'Recorded expenses by category') : emptyState('No expenses recorded.'), expenses.length ? `${plural(expenses.length, 'most recent expense')} · AUD` : '')}
      ${section('Expenses', table(expenses, [['Vendor', (e) => html`${e.vendor} ${demo(e.demo)}`], ['Category', (e) => humanize(e.category)], ['Amount', (e) => money(e.amount_cents)], ['Date', (e) => date(e.incurred_on)]], 'No expenses recorded.', 'num'), 'Newest first')}</div>`;
  } else if (tab === 'valuation') {
    const [val] = await sql<{ body: any; as_of: Date }[]>`SELECT body, as_of FROM financial_snapshots WHERE kind = 'valuation' ORDER BY as_of DESC LIMIT 1`;
    content = val ? html`${callout(html`<p>A scenario, not an appraisal. Data quality is ${badge(val.body.dataQuality)} as of ${val.body.asOf}.</p>`, 'warn', 'info')}
      <div class="cols">${section('Scenario range', html`<p class="lede"><span>Revenue multiple: <strong>${dollars(val.body.revenueMultiple.lowCents)} to ${dollars(val.body.revenueMultiple.highCents)}</strong></span></p>${table(val.body.dcf, [['Discount rate', (d: any) => `${d.rate * 100}%`], ['Discounted cash flow value', (d: any) => money(d.valueCents)]], '', 'num')}`, 'Built from the 12-month forecast')}
      ${section('Missing evidence', html`<ul class="plain bullets">${val.body.missingEvidence.map((m: string) => html`<li>${m}</li>`)}</ul>`, 'What would make this credible')}</div>` : html`<section class="panel">${emptyState('No valuation scenario yet.', 'It runs quarterly.')}</section>`;
  } else {
    const daily = await spendByDay(sql, 14);
    const byDept = await sql<{ department: string; c: number }[]>`SELECT w.department, COALESCE(sum(r.cost_cents),0)::int c FROM runs r JOIN work_orders w ON w.id = r.work_order_id WHERE r.started_at > date_trunc('month', now()) GROUP BY 1 HAVING sum(r.cost_cents) > 0 ORDER BY 2 DESC`;
    const total = await getSetting(sql, 'budget.monthly_total_cents', 30000);
    const month = byDept.reduce((a, d) => a + d.c, 0); const week = daily.slice(-7).reduce((a, d) => a + d.value, 0);
    const priorWeek = daily.slice(-14, -7).reduce((a, d) => a + d.value, 0);
    const spendDelta = week || priorWeek ? { text: priorWeek ? `${week >= priorWeek ? '↑' : '↓'} ${Math.abs(Math.round((week - priorWeek) / priorWeek * 100))}%` : `↑ ${money(week)}`, dir: (week > priorWeek ? 'down' : week < priorWeek ? 'up' : 'flat') as 'up' | 'down' | 'flat' } : undefined;
    const periods: { label: string; closingCents: number; openingCents: number }[] = f13?.body.periods ?? [];
    const low = periods.reduce<typeof periods[number] | null>((m, p) => !m || p.closingCents < m.closingCents ? p : m, null);
    const reserve = used?.body.reserveCents ?? null;
    content = html`${q.materiality === 'rejected' ? callout(html`<p>That threshold was not saved: enter a dollar amount of zero or more, or leave it blank.</p>`, 'bad', 'alert') : ''}
      ${stats(
        kpi('Opening cash, week 1', f13 ? dollars(periods[0]!.openingCents) : '—', f13 ? html`Forecast · placeholder inputs${f13.demo ? ' · demo' : ''}` : 'No forecast yet'),
        kpi('Lowest closing cash, 13 weeks', low ? dollars(low.closingCents) : '—', low ? html`Week of ${low.label}${reserve != null ? ` · reserve ${dollars(reserve)}` : ''}` : 'No forecast yet', low && reserve != null && low.closingCents < reserve ? 'bad' : ''),
        kpi('AI spend this month', money(month), html`Actual · versus prior 7 days · budget ${dollars(total)}`, total && month / total >= 0.85 ? 'warn' : '', miniBars(daily, money, 'AI spend per day, last 14 days'), spendDelta),
        kpi('Open exceptions', openEx.length, openEx.length ? `${money(exTotal)} unreconciled` : 'Ledger, Stripe and bank agree', openEx.length ? 'warn' : ''))}
      <div class="finance-visuals">
        ${section('Cash forecast, 13 weeks', f13 ? html`${cashChart(f13.body.periods, reserve)}<p class="chart-note">Closing cash per week, AUD. Forecast from assumptions v${f13.assumption_version}, computed ${time(f13.as_of)}. <a href="${fl('forecast')}">Weekly figures and assumptions</a></p>` : emptyState('No forecast yet.', 'It runs Mondays at 08:00 Sydney.'),
          f13 ? (f13.body.runwayWeek ? html`<span class="pill t-muted">Forecast on placeholder inputs</span> <span class="pill t-bad">${icon('alert')}Below reserve in week ${f13.body.runwayWeek}</span>` : html`<span class="pill t-muted">Forecast on placeholder inputs</span> <span class="pill t-good">Above reserve all 13 weeks</span>`) : '', { id: 'cash' })}
        ${section('Exceptions', html`<div class="exception-inner">${openEx.length ? html`<ul class="caselist" role="list">${openEx.slice(0, 4).map((e) => html`<li class="case-row"><div class="case-main">${caseLink(e.id, e.title)} ${demo(e.demo)}<p class="case-meta">${money(e.data.differenceCents)} · ${e.data.ageDays ?? '?'} days old</p></div><span class="case-status">${badge(e.status)}</span></li>`)}</ul>` : emptyState('Nothing to reconcile by hand.')}</div>
        <div class="exception-foot"><p class="hint">${materiality == null ? html`No materiality threshold is approved, so <strong>every difference escalates</strong>.` : html`Differences under <strong>${money(materiality)}</strong> do not escalate.`}</p><div class="exception-actions"><a class="btn" href="${fl('reconciliation')}">Open reconciliation</a>${materialityForm(s, materiality)}</div></div>`, openEx.length ? `${openEx.length} open · ${money(exTotal)}` : '', { id: 'exceptions', cls: 'finance-exceptions' })}
      </div>
      ${section('AI spend by department', byDept.length ? hbars(byDept.map((d) => ({ label: s.role === 'founder' ? html`${deptDot(d.department)}<a href="/departments/${d.department}?tab=queue">${deptName(d.department)}</a>` : html`${deptDot(d.department)}${deptName(d.department)}`, value: d.c, text: money(d.c), hue: DEPT_HUE[d.department] })), 'AI spend by department this month') : emptyState('No model spend recorded this month.'), s.role === 'founder' ? html`Actual this month · AUD · <a href="/agents">By agent</a>` : 'Actual this month · AUD', { id: 'spend' })}`;
  }
  const lead = f13 ? (f13.body.runwayWeek ? `Forecast cash falls below the reserve in week ${f13.body.runwayWeek}.` : 'Forecast cash stays above the reserve for 13 weeks.') : 'No cash forecast yet.';
  return { subtitle: html`<span>${lead}${openEx.length ? ` · ${plural(openEx.length, 'exception')} open.` : ''}</span>`,
    body: html`${q.embedded ? '' : tabs('/finance', tab, [['overview', 'Overview'], ['forecast', 'Forecast'], ['reconciliation', 'Reconciliation', openEx.length], ['expenses', 'Expenses'], ['valuation', 'Valuation']])}${content}` };
}

// ---------------------------------------------------------------- compliance, growth, knowledge

export async function compliance(sql: Sql, q: Q = {}): Promise<PageOut> {
  const tab = pick(q.tab, ['obligations', 'sources', 'policies', 'decisions']);
  const obligations = await sql<{ id: string; title: string; responsible: string; applicability: string; deadline: Date | null; next_review: Date | null; status: string; studio_ref: string | null; source_url: string | null }[]>`SELECT * FROM obligations ORDER BY next_review NULLS LAST`;
  const changes = await sql<{ source_url: string; fetched_at: Date; changed: boolean; sha256: string }[]>`SELECT source_url, fetched_at, changed, sha256 FROM source_snapshots ORDER BY fetched_at DESC LIMIT 20`;
  const policies = await sql<{ slug: string; version: number; title: string; effective_from: Date; approved_by: string | null }[]>`SELECT slug, version, title, effective_from, approved_by FROM knowledge WHERE kind = 'policy' ORDER BY slug, version DESC`;
  const decisions = await sql<{ id: string; title: string; status: string }[]>`SELECT id, title, status FROM decisions WHERE kind IN ('legal','refund','finance_exception') ORDER BY created_at DESC LIMIT 20`;
  const now = Date.now(); const due = (o: { next_review: Date | null }) => o.next_review ? (+new Date(o.next_review) - now) / 86_400_000 : Infinity;
  const overdue = obligations.filter((o) => due(o) < 0).length; const soon = obligations.filter((o) => due(o) >= 0 && due(o) <= 30).length; const changed = changes.filter((c) => c.changed).length;
  const content = tab === 'sources' ? section('Source changes', table(changes, [['Source', (c) => c.source_url.replace(/^https:\/\//, '')], ['Fetched', (c) => time(c.fetched_at)], ['Result', (c) => badge(c.changed ? 'changed' : 'unchanged')], ['Fingerprint', (c) => html`<code>${c.sha256.slice(0, 12)}</code>`]], 'No snapshots yet. Sources are checked weekly, Tuesdays at 09:00 Sydney.'), 'Official sources, checked weekly')
    : tab === 'policies' ? html`${section('Retention', html`<p>Customer content in restricted cases, and in any case holding a customer contact address, is erased 90 days after the case closes. A verified erasure request removes it immediately; identifiers, operational fields, costs and append-only audit records remain.</p>`)}${section('Policy documents', table(policies, [['Policy', (p) => html`<span class="strong">${p.title}</span> <span class="dim">v${p.version}</span>`], ['Effective', (p) => date(p.effective_from)], ['Approved by', (p) => p.approved_by ?? '—']], 'No approved policy documents.'), html`<a href="/knowledge">Knowledge</a>`)}`
    : tab === 'decisions' ? section('Professional decisions', table(decisions, [['Decision', (d) => html`<a href="/decisions#${d.id}">${d.title}</a>`], ['Status', (d) => badge(d.status)]], 'None recorded.'))
    : section('Obligations', table(obligations, [['Obligation', (o) => html`<span class="strong">${o.title}</span>${o.studio_ref ? html`<div class="dim">Studio ${o.studio_ref}</div>` : ''}`], ['Owner', (o) => humanize(o.responsible)], ['Applies', (o) => badge(o.applicability)], ['Status', (o) => badge(o.status)],
      ['Next review', (o) => o.next_review ? html`<span class="${due(o) < 0 ? 't-bad-text' : ''}">${date(o.next_review)}</span> <span class="dim">${ago(o.next_review)}</span>` : '—'], ['Source', (o) => o.source_url ? html`<a href="${o.source_url}" rel="noreferrer" target="_blank">Official source ${icon('external')}</a>` : html`<span class="dim">None recorded</span>`]]), 'Soonest review first');
  return { subtitle: html`<span>${overdue ? `${plural(overdue, 'review')} overdue.` : soon ? `${plural(soon, 'review')} due within 30 days.` : 'No reviews due within 30 days.'}</span> <span class="dim">Determinations stay with the named professional or the founder.</span>`, body: html`
    ${stats(kpi('Obligations', obligations.length, 'In the register'), kpi('Reviews overdue', overdue, overdue ? 'Past the review date' : 'None overdue', overdue ? 'bad' : ''), kpi('Due within 30 days', soon, 'By next review date', soon ? 'warn' : ''), kpi('Sources changed', changed, changes.length ? `Of the last ${changes.length} checks` : 'No checks yet', changed ? 'warn' : ''))}
    ${tabs('/compliance', tab, [['obligations', 'Obligations', obligations.length], ['sources', 'Source changes', changed], ['policies', 'Policy documents'], ['decisions', 'Decisions']])}${content}` };
}

export async function growth(sql: Sql, q: Q = {}): Promise<PageOut> {
  const tab = pick(q.tab, ['campaigns', 'calendar', 'leads']);
  const campaigns = await sql<{ id: string; name: string; channel: string; status: string; weekly_post_cap: number; spend_cents: number; weekly_spend_cap_cents: number; demo: boolean }[]>`SELECT * FROM campaigns ORDER BY created_at DESC`;
  const funnel = await sql<{ stage: string; n: number }[]>`SELECT stage, count(*)::int n FROM contacts WHERE kind = 'salon' GROUP BY stage ORDER BY n DESC`;
  const [{ suppressed }] = await sql<{ suppressed: number }[]>`SELECT count(*)::int suppressed FROM contacts WHERE suppressed`;
  const live = campaigns.filter((c) => c.status === 'active').length; const salons = funnel.reduce((a, f) => a + f.n, 0);
  let content: Raw;
  if (tab === 'calendar') {
    const items = await sql<{ scheduled_for: Date; content: string; state: string; reject_reason: string | null; name: string }[]>`SELECT i.scheduled_for, i.content, i.state, i.reject_reason, c.name FROM campaign_items i JOIN campaigns c ON c.id = i.campaign_id ORDER BY i.scheduled_for DESC LIMIT 30`;
    content = section('Content calendar', items.length ? html`<ol class="calendar">${items.map((i) => html`<li><time datetime="${new Date(i.scheduled_for).toISOString()}" class="cal-date"><span>${new Date(i.scheduled_for).toLocaleDateString('en-AU', { timeZone: 'Australia/Sydney', day: 'numeric' })}</span>${new Date(i.scheduled_for).toLocaleDateString('en-AU', { timeZone: 'Australia/Sydney', month: 'short' })}</time>
        <div><p>${i.content.slice(0, 200)}</p><p class="dim">${i.name} · ${sydney(i.scheduled_for)}</p></div><span>${badge(i.state)}${i.reject_reason ? html`<span class="dim block">${i.reject_reason}</span>` : ''}</span></li>`)}</ol>` : emptyState('Nothing scheduled.'), 'Newest first · Sydney time');
  } else if (tab === 'leads') {
    const leads = await sql<{ name: string; stage: string; consent_basis: string | null; owner: string; next_action: string | null; last_touch_at: Date | null; demo: boolean; suppressed: boolean }[]>`SELECT name, stage, consent_basis, owner, next_action, last_touch_at, demo, suppressed FROM contacts ORDER BY created_at DESC LIMIT 30`;
    content = html`${section('Salons by stage', funnel.length ? hbars(funnel.map((f) => ({ label: humanize(f.stage), value: f.n, text: String(f.n) })), 'Salons by CRM stage') : emptyState('No leads yet.'), 'Count of salon contacts in each CRM stage')}
      ${section('Leads', table(leads, [['Lead', (l) => html`${l.name} ${demo(l.demo)}`], ['Stage', (l) => humanize(l.stage)], ['Consent', (l) => l.suppressed ? badge('suppressed') : l.consent_basis ? humanize(l.consent_basis) : html`<span class="dim">None</span>`], ['Owner', (l) => roleTitle(l.owner)], ['Next', (l) => l.next_action ?? ''], ['Last touch', (l) => time(l.last_touch_at)]], 'No leads.'), 'Newest first')}`;
  } else content = section('Campaigns', table(campaigns, [['Campaign', (c) => html`<span class="strong">${c.name}</span> ${demo(c.demo)}`], ['Channel', (c) => humanize(c.channel)], ['Status', (c) => badge(c.status)], ['Weekly caps', (c) => `${plural(c.weekly_post_cap, 'post')} · ${dollars(c.weekly_spend_cap_cents)}`], ['Spend', (c) => html`${meter(c.weekly_spend_cap_cents ? c.spend_cents / c.weekly_spend_cap_cents : 0, 'Spend against weekly cap')} ${money(c.spend_cents)}`]], 'No campaigns yet.'));
  return { subtitle: html`<span>${live ? `${plural(live, 'campaign')} live.` : 'No campaign is live.'}</span> <span class="dim">Posting needs an approved campaign and the social-posting policy.</span>`, body: html`
  ${stats(kpi('Campaigns live', live, `${campaigns.length} in total`), kpi('Campaign spend', money(campaigns.reduce((a, c) => a + c.spend_cents, 0)), 'All campaigns, to date'), kpi('Salons in the CRM', salons, funnel[0] ? `Most are ${humanize(funnel[0].stage).toLowerCase()}` : 'No leads yet'), kpi('Suppressed contacts', suppressed, 'Never contacted again'))}
  ${tabs('/growth', tab, [['campaigns', 'Campaigns', campaigns.length], ['calendar', 'Content calendar'], ['leads', 'Leads', salons]])}${content}` };
}

export async function knowledge(sql: Sql): Promise<PageOut> {
  const rows = await sql<{ slug: string; version: number; title: string; kind: string; source: string; status: string; checked_at: Date; review_days: number; approved_by: string | null }[]>`SELECT * FROM knowledge ORDER BY slug, version DESC`;
  const dueAt = (k: { checked_at: Date; review_days: number }) => new Date(new Date(k.checked_at).getTime() + k.review_days * 86_400_000);
  const stale = rows.filter((k) => dueAt(k) < new Date()).length;
  return { subtitle: html`<span>${stale ? `${plural(stale, 'article')} past the review date.` : 'Every article is within its review date.'}</span> <span class="dim">Versions are immutable; a change is a new version.</span>`, body: html`
    ${section('Approved knowledge', table(rows, [['Article', (k) => html`<span class="strong">${k.title}</span> <span class="dim">v${k.version}</span>`], ['Kind', (k) => humanize(k.kind)], ['Source', (k) => k.source], ['Status', (k) => badge(k.status)],
    ['Review', (k) => dueAt(k) < new Date() ? html`${badge('stale')} <span class="dim">checked ${time(k.checked_at)}</span>` : html`Due ${time(dueAt(k))}`], ['Approved by', (k) => k.approved_by ?? '—']]), plural(rows.length, 'version'))}` };
}

// ---------------------------------------------------------------- decisions

export async function decisionsPage(sql: Sql, s: Session): Promise<PageOut> {
  const rows = await sql<{ id: string; kind: string; title: string; proposed_action: any; impact: string; evidence: any; status: string; expires_at: Date; created_at: Date; requested_by: string; case_id: string | null; work_order_id: string | null; decided_by: string | null; decided_at: Date | null; note: string | null }[]>`
    SELECT * FROM decisions ORDER BY (status = 'pending') DESC, created_at DESC LIMIT 100`;
  const proposed = await sql<{ id: string; name: string; version: number; rationale: string; tools: string[]; departments: string[]; limits: any }[]>`SELECT id, name, version, rationale, tools, departments, limits FROM policies WHERE status = 'proposed' ORDER BY name`;
  const caseTitles = new Map((await sql<{ id: string; title: string; status: string }[]>`SELECT id, title, status FROM cases WHERE id = ANY(${rows.map((r) => r.case_id).filter(Boolean) as string[]})`).map((c) => [c.id, c]));
  const founder = s.role === 'founder';
  const pending = rows.filter((d) => d.status === 'pending');
  const exec = await loadExecutions(sql, rows.filter((d) => d.status !== 'pending'));
  return {
    subtitle: pending.length ? `${plural(pending.length, 'decision')} ${pending.length === 1 ? 'waits' : 'wait'} for you. Approving resumes the waiting work.` : 'Nothing is waiting for you.',
    body: html`${approvalsCss}
  <div data-region="decisions">${pending.length ? html`<ul class="decisions" role="list">${pending.map((d) => { const c = d.case_id ? caseTitles.get(d.case_id) : undefined; const hrs = (new Date(d.expires_at).getTime() - Date.now()) / 3_600_000; return html`<li><article id="${d.id}" class="decision" aria-labelledby="d-${d.id}">
    <header class="decision-head">${avatar(d.requested_by, 36)}<div><h2 id="d-${d.id}">${d.title}</h2><p class="dim">${humanize(d.kind)} · asked by ${roleTitle(d.requested_by)} ${time(d.created_at)}</p></div>
      <span class="pill ${hrs < 24 ? 't-warn' : 't-muted'}">${icon('clock')}Expires ${time(d.expires_at)}</span></header>
    <p class="impact">${d.impact}</p>
    <p class="dim"><span class="pill ${scopeLabel(d.kind).startsWith('Standing') ? 't-warn' : 't-muted'}">${scopeLabel(d.kind)}</span> ${d.kind === 'policy_activation' ? 'Approving makes the policy active for future matching work.' : 'Approving authorises this exact action once; the authorisation then lasts 24 hours.'}</p>
    ${c ? html`<p class="decision-case">${icon('work')}${caseLink(d.case_id!, c.title)} ${badge(c.status)}</p>` : ''}
    <details class="source"><summary>${icon('chevronRight')}Exact action and evidence</summary><p>${idChip(d.id)}</p>${json({ action: d.proposed_action, evidence: d.evidence })}</details>
    ${founder ? html`<div class="decision-actions">${form(s, `/decisions/${d.id}/approve`, html`<label class="field grow"><span>Note (optional)</span><input name="note" placeholder="Recorded with your approval"></label>`, 'Approve', 'primary', { icon: 'check', confirm: `Approve “${d.title}”? ${d.impact}` })}
      ${form(s, `/decisions/${d.id}/reject`, html`<label class="field grow"><span>Reason</span><input name="note" placeholder="Required to reject" required></label>`, 'Reject', '', { danger: true, confirm: `Reject “${d.title}”? Waiting work is cancelled.` })}</div>` : html`<p class="hint">Only the founder decides.</p>`}
  </article></li>`; })}</ul>` : html`<section class="panel">${emptyState('Nothing needs your decision.', 'When an agent needs a yes (a merge, a spend change, a legal confirmation), it appears here with the exact action and evidence.')}</section>`}</div>
  ${section('Proposed standing policies', proposed.length ? html`<ul class="plain policies">${proposed.map((p) => html`<li class="policy"><div><p><span class="strong">${label(p.name)}</span> <span class="dim">v${p.version}</span></p><p>${p.rationale}</p>
      <p class="dim">Applies to ${p.departments.map((d) => d === '*' ? 'every department' : deptName(d)).join(', ')} · ${plural(p.tools.length, 'tool')}${Object.keys(p.limits ?? {}).length ? ` · ${plural(Object.keys(p.limits).length, 'limit')}` : ''}</p>
      <details class="source"><summary>${icon('chevronRight')}Tools and limits</summary><p class="tags">${p.tools.map((t) => html`<code class="tag">${t}</code>`)}${Object.entries(p.limits ?? {}).map(([k, v]) => html`<code class="tag">${k}: ${String(v)}</code>`)}</p></details></div>
      <div class="row-actions"><a class="btn btn-ghost" href="/policies/${p.id}/simulate">Simulate</a>${founder ? form(s, `/policies/${p.id}/activate`, '', 'Approve standing policy', 'primary', { confirm: `Approve the standing policy ${p.name}? Matching routine work then runs without asking again.` }) : ''}</div></li>`)}</ul>` : emptyState('No policies are proposed.', 'Agents propose a standing policy when the same approval keeps recurring.'), 'Standing: applies to future work. Approving one lets that routine work run without asking again', { id: 'policies' })}
  ${section('History', table(rows.filter((d) => d.status !== 'pending'), [['Decision', (d) => html`<span id="${d.id}" class="anchor">${d.title}</span><br><span class="pill t-muted">${scopeLabel(d.kind)}</span>`], ['Outcome', (d) => badge(d.status)],
    ['Execution', (d) => { const L = lifecycleOf(d, exec.get(d.id)!); return L.approved ? html`${badge(L.completed ? 'succeeded' : L.stage === 'failed' || L.stage === 'unverified' || L.stage === 'cancelled' ? 'failed' : 'pending')} <span class="dim">${L.completed ? 'Completed, with evidence' : humanize(L.stage)}</span>${L.lapse ? html`<br><span class="dim">${L.lapse.state === 'lapsed' ? 'Authorisation lapsed' : 'Authorisation lapses'} ${time(L.lapse.at)}</span>` : ''}` : html`<span class="dim">Not run</span>`; }],
    ['By', (d) => d.decided_by ?? '—'], ['When', (d) => time(d.decided_at)], ['Note', (d) => d.note ?? ''],
    ['Lifecycle', (d) => html`<details class="source"><summary>${icon('chevronRight')}Show</summary>${lifecycleView(s, d, exec.get(d.id)!)}</details>`]], 'No decisions yet.'), '', { id: 'history' })}` };
}

// ---------------------------------------------------------------- audit, settings

/** Audit action prefixes that concern restricted data: founder only on the audit page, the CSV export and the live stream. Extend here. */
export const FOUNDER_ONLY_AUDIT = ['privacy.', 'compliance.privacy_log.', 'security.', 'support.csat'];
export const auditVisible = (sql: Sql, role: Role) => role === 'founder' ? sql`true` : sql`NOT EXISTS (SELECT 1 FROM unnest(${FOUNDER_ONLY_AUDIT}::text[]) fp WHERE starts_with(audit.action, fp))`;

export async function audit(sql: Sql, q: Q, role: Role = 'viewer'): Promise<PageOut> {
  const rows = await sql<{ id: string; at: Date; actor: string; action: string; result: string; policy: string | null; resource: string | null; case_id: string | null; evidence_digest: string | null }[]>`
    SELECT id, at, actor, action, result, policy, resource, case_id, evidence_digest FROM audit
     WHERE (${q.actor ?? null}::text IS NULL OR actor ILIKE ${'%' + (q.actor ?? '') + '%'}) AND (${q.action ?? null}::text IS NULL OR action ILIKE ${'%' + (q.action ?? '') + '%'})
       AND (${q.result || null}::text IS NULL OR result = ${q.result || null}) AND ${auditVisible(sql, role)} ORDER BY id DESC LIMIT 300`;
  const qs = new URLSearchParams(Object.entries(q).filter(([k, v]) => v && ['actor', 'action', 'result'].includes(k)) as [string, string][]).toString();
  return { subtitle: `${rows.length === 300 ? 'Latest 300 entries' : plural(rows.length, 'entry', 'entries')}${qs ? ' matching your filters' : ''}. The log is append-only.`, actions: html`<a class="btn" href="/audit.csv?${qs}" download>${icon('arrowDown')}Export CSV</a>`, body: html`<form class="filters" method="get" role="search" aria-label="Search the audit log">
    <label class="field"><span>Actor</span><input name="actor" value="${q.actor ?? ''}" placeholder="e.g. founder"></label><label class="field"><span>Action</span><input name="action" value="${q.action ?? ''}" placeholder="e.g. decision"></label>
    <label class="field"><span>Result</span><input name="result" value="${q.result ?? ''}" placeholder="ok, denied…" size="10"></label><div class="filter-actions"><button class="btn">${icon('search')}Search</button>${qs ? html`<a class="btn btn-ghost" href="/audit">Clear</a>` : ''}</div></form>
  <section class="panel">${table(rows, [['When', (r) => time(r.at)], ['Actor', (r) => html`<span title="${r.actor}">${roleTitle(r.actor)}</span>`], ['Action', (r) => html`<code>${r.action}</code>`], ['Result', (r) => html`<span class="pill t-${toneOf(r.result)}">${humanize(r.result)}</span>`], ['Policy', (r) => r.policy ?? ''], ['Case', (r) => r.case_id ? caseLink(r.case_id) : ''], ['Entry', (r) => html`<code title="${r.evidence_digest ? `digest ${r.evidence_digest}` : ''}">${r.id}</code>`]], 'No entries match.', 'dense')}</section>` };
}

export async function settings(sql: Sql, s: Session, q: Q = {}): Promise<PageOut> {
  const tab = pick(q.tab, ['overview', ...SETTINGS_TABS.map(([id]) => id)]);
  const founder = s.role === 'founder';
  const integrations = await sql<{ id: string; provider: string; account_owner: string; environment: string; scopes: string[]; secret_ref: string | null; webhook_url: string | null; status: string; paused: boolean; last_success_at: Date | null; last_error: string | null; renewal_date: Date | null; failure_owner: string; next_action: string | null; cursor: { founderConfirmation?: { note: string; at: string } } }[]>`SELECT * FROM integrations ORDER BY (status = 'failing') DESC, (status = 'ok') DESC, id`;
  const scheds = await sql<{ id: string; department: string; cadence: string; timezone: string; enabled: boolean; next_run_at: Date | null; overlap: string }[]>`SELECT id, department, cadence, timezone, enabled, next_run_at, overlap FROM schedules ORDER BY next_run_at NULLS LAST`;
  const routing = await getSetting<Record<string, { provider: string; model: string }[]>>(sql, 'routing', (await import('./agents.ts')).DEFAULT_ROUTING);
  const users = await sql<{ id: string; role: string; created_at: Date }[]>`SELECT id, role, created_at FROM users`;
  const policies = await sql<{ id: string; name: string; version: number; status: string; autonomy: string; approved_by: string | null; effective_from: Date | null }[]>`SELECT id, name, version, status, autonomy, approved_by, effective_from FROM policies ORDER BY status, name`;
  const total = await getSetting(sql, 'budget.monthly_total_cents', 30000);
  const concurrency = await getSetting(sql, 'coding_concurrency', 1);
  const paused = await getSetting(sql, 'pause.global', false);
  const materiality = await getSetting<number | null>(sql, 'finance.materiality_cents', null);
  const budgets = await Promise.all(DEPARTMENTS.map((d) => budgetStatus(sql, d.id)));
  const spent = budgets.reduce((a, b) => a + b.actualCents + b.reservedCents, 0);
  const failing = integrations.filter((i) => i.status === 'failing' && !i.paused); const connected = integrations.filter((i) => i.status === 'ok' && !i.paused);
  const nextRun = scheds.find((x) => x.enabled && x.next_run_at);
  const nav = html`<nav class="tabs" aria-label="Settings categories"><a href="/settings" class="tab" ${tab === 'overview' ? raw('aria-current="page"') : ''}>Overview</a>${SETTINGS_TABS.map(([id, l]) => html`<a href="/settings?tab=${id}" class="tab" ${tab === id ? raw('aria-current="page"') : ''}>${l}</a>`)}</nav>`;
  let content: Raw;
  if (tab === 'controls') {
    content = html`${section('Emergency stop', html`<div class="emergency ${paused ? 'is-paused' : ''}"><div><p>${statePill(paused ? 'paused' : 'working')} <strong>${paused ? 'Everything is paused.' : 'The company is running.'}</strong></p><p class="dim">Pausing stops new claims and blocks side effects; running work receives cancellation. Monitoring and the emergency channel stay on.</p></div>
        ${founder ? form(s, paused ? '/pause/global/off' : '/pause/global/on', '', paused ? 'Resume everything' : 'Pause everything', paused ? 'primary' : '', { danger: !paused, icon: paused ? 'play' : 'pause', confirm: paused ? 'Resume every department? Workers start claiming work again.' : 'Pause the whole company? No new work is claimed, side effects are blocked and running work receives cancellation. Monitoring stays on.' }) : ''}</div>`, '', { id: 'emergency' })}
      ${section('Budgets', html`<p>Monthly AI budget <strong>${money(total)}</strong>; ${money(spent)} used or reserved this month. <span class="dim">Warn at 70%, defer non-urgent scheduled work at 85%, stop new spending at 100%. A 10% reserve funds reliability, security and knowledge.</span></p>
        ${founder ? html`<div class="action-row">${form(s, '/settings/budget', html`<label class="field"><span>Monthly AI budget, AUD</span><input name="dollars" type="number" min="0" step="1" value="${Math.round(Number(total) / 100)}"></label>`, 'Save budget', '', { confirm: 'Change the monthly AI budget? Department caps scale with it.' })}
          ${form(s, '/settings/concurrency', html`<label class="field"><span>Coding tasks at once (1 to 4)</span><input name="n" type="number" min="1" max="4" value="${concurrency}"></label>`, 'Save')}</div>` : ''}
        ${table(budgets, [['Department', (b) => html`${deptDot(b.department)}${deptName(b.department)}`], ['Used', (b) => html`${meter(b.capCents ? (b.actualCents + b.reservedCents) / b.capCents : 0, `${deptName(b.department)} budget used`)} ${b.capCents ? `${Math.round((b.actualCents + b.reservedCents) / b.capCents * 100)}%` : '—'}`], ['Spent', (b) => money(b.actualCents)], ['Reserved', (b) => money(b.reservedCents)], ['Cap', (b) => money(b.capCents)], ['Level', (b) => b.level === 'ok' ? html`<span class="dim">Normal</span>` : badge(b.level)]], '', 'num budgets')}`, budgets[0] ? `Period ${budgets[0].period}` : '', { id: 'budgets' })}
      ${founder ? section('Finance materiality', html`<p>${materiality == null ? 'No threshold is set, so every reconciliation difference escalates.' : html`Reconciliation differences under <strong>${money(materiality)}</strong> do not escalate.`}</p>${materialityForm(s, materiality)}`, '', { id: 'materiality' }) : ''}`;
  } else if (tab === 'integrations') {
    const intRow = (i: typeof integrations[number]) => html`<li class="integration">
        <div class="int-main"><p><span class="strong">${label(i.id)}</span> ${badge(i.paused ? 'paused' : i.status)} <span class="dim">${i.provider} · ${i.environment}</span></p>
          ${i.status === 'failing' && i.last_error ? html`<p class="int-error">${icon('alert')}${i.last_error}</p>` : ''}
          ${i.next_action && !i.cursor.founderConfirmation ? html`<p class="int-next">${icon('arrowRight')}${i.next_action}</p>` : ''}
          <p class="dim">${i.cursor.founderConfirmation ? html`Confirmed by founder: ${i.cursor.founderConfirmation.note}` : i.last_success_at ? html`Last success ${time(i.last_success_at)}` : 'Never succeeded'} · owned by ${humanize(i.failure_owner)}</p>
          <details class="source"><summary>${icon('chevronRight')}Technical details</summary><dl class="facts"><div><dt>Id</dt><dd>${idChip(i.id, i.id)}</dd></div><div><dt>Secret</dt><dd>${i.secret_ref ? html`<code>${i.secret_ref}</code> (name only; the value never appears here)` : 'None'}</dd></div>${i.scopes.length ? html`<div><dt>Scopes</dt><dd>${i.scopes.join(', ')}</dd></div>` : ''}${i.renewal_date ? html`<div><dt>Renews</dt><dd>${date(i.renewal_date)}</dd></div>` : ''}</dl></details></div>
        ${founder ? html`<div class="action-row">${(['uptime-monitor', 'trigger-dev', 'hosted-worker'].includes(i.id)) ? (i.cursor.founderConfirmation
          ? form(s, `/integrations/${i.id}/clear`, '', 'Clear', 'btn-sm', { confirm: `Clear the founder confirmation for ${i.id}?` })
          : form(s, `/integrations/${i.id}/confirm`, html`<label class="field"><span>Set-up note</span><input name="note" required maxlength="300" placeholder="Uptime Kuma watches /ready"></label>`, 'Mark as set up', 'btn-sm')) : ''}
          ${form(s, `/integrations/${i.id}/${i.paused ? 'resume' : 'pause'}`, '', i.paused ? 'Resume' : 'Pause', 'btn-sm', { confirm: i.paused ? `Resume ${i.id}?` : `Pause ${i.id}? Ops stops calling it until resumed.` })}</div>` : ''}</li>`;
    // Grouped by what the founder can do about them: fix, leave alone, or set up.
    const groups: [string, (typeof integrations)[number][]][] = [['Needs attention', integrations.filter((i) => i.status === 'failing' && !i.paused)], ['Connected', integrations.filter((i) => i.status === 'ok' && !i.paused)], ['Paused', integrations.filter((i) => i.paused)], ['Not set up', integrations.filter((i) => !i.paused && i.status !== 'ok' && i.status !== 'failing')]];
    content = section('Integrations', html`${groups.filter(([, g]) => g.length).map(([name, g]) => html`<div class="group"><h3 class="group-head">${name} <span class="n">${g.length}</span></h3><ul class="plain integrations">${g.map(intRow)}</ul></div>`)}`, `${connected.length} of ${integrations.length} connected${failing.length ? ` · ${failing.length} failing` : ''}`, { id: 'integrations' });
  } else if (tab === 'routing') {
    content = section('Model routing', html`<p class="dim">Each agent has a tier. A tier tries its models in order: risk first, then availability, then cost.</p>${table(Object.entries(routing), [['Tier', ([tier]) => html`<span class="strong">${humanize(tier)}</span>`], ['Models, in order', ([, c]) => html`<span class="tags">${c.map((x) => html`<code class="tag">${x.provider}/${x.model}</code>`)}</span>`]])}`, html`<a href="/agents?tab=infra">Provider health</a>`, { id: 'routing' });
  } else if (tab === 'policies') {
    content = section('Policies', table(policies, [['Policy', (p) => html`<a href="/policies/${p.id}/simulate" class="strong">${label(p.name)}</a> <span class="dim">v${p.version}</span>`], ['Status', (p) => badge(p.status)], ['Autonomy', (p) => humanize(p.autonomy)], ['Approved by', (p) => p.approved_by ?? '—'], ['Effective', (p) => time(p.effective_from)]]), html`Open a policy to replay recent tool calls against it · <a href="/decisions#policies">Proposed policies</a>`, { id: 'policies' });
  } else if (tab === 'schedules') {
    content = section('Schedules', table(scheds, [['Schedule', (x) => html`<span class="strong">${workflowName(x.id)}</span><div class="dim">${deptName(x.department)}</div>`], ['Runs', (x) => cadence(x.cadence)], ['Next run', (x) => !x.enabled ? html`<span class="dim">Disabled</span>` : x.next_run_at ? html`${time(x.next_run_at)} <span class="dim">${sydney(x.next_run_at)}</span>` : html`<span class="dim">Not planned yet</span>`], ['If still running', (x) => x.overlap === 'skip' ? 'Skip this run' : humanize(x.overlap)]]), `${SCHEDULES.length} schedules · Sydney time`, { id: 'schedules' });
  } else if (tab === 'people') {
    content = section('People', html`${table(users, [['User', (u) => u.id], ['Role', (u) => humanize(u.role)], ['Since', (u) => time(u.created_at)]])}<p class="hint">Accounts are added from the server: <code>node src/main.ts user:add &lt;id&gt; &lt;role&gt;</code></p>`, 'Founder, accountant, legal and viewer roles', { id: 'people' });
  } else {
    // The landing view answers "where is it?" with live state. Ids keep the old deep links working.
    const card = (id: string, tabId: string, title: string, ic: string, liveState: unknown, detail: unknown, cls = '') => html`<article id="${id}" class="setting-card ${cls}"><span class="setting-icon">${icon(ic)}</span><div class="setting-card-main"><h2>${title}</h2><div class="setting-card-state">${liveState}</div><p>${detail}</p></div><a href="/settings?tab=${tabId}${tabId === 'controls' ? `#${id}` : ''}" class="setting-manage">Manage ${icon('arrowRight')}</a></article>`;
    content = html`<div class="settings-grid">
      ${card('emergency', 'controls', 'Emergency stop', 'pause', statePill(paused ? 'paused' : 'working'), paused ? 'Everything is paused; monitoring and the emergency channel remain on.' : 'The company is running; use this to stop new claims and side effects.', 'setting-emergency')}
      ${card('budgets', 'controls', 'Budgets', 'finance', html`${meter(total ? spent / Number(total) : 0, 'Monthly budget used')} ${total ? Math.round(spent / Number(total) * 100) : 0}% used`, `${dollars(spent)} of ${dollars(total)} this month · ${plural(concurrency, 'coding task')} at once`)}
      ${card('integrations', 'integrations', 'Integrations', 'plug', failing.length ? badge('failing') : html`<span class="pill t-good">${connected.length} connected</span>`, failing.length ? `${failing.map((i) => label(i.id)).join(', ')} ${failing.length === 1 ? 'needs' : 'need'} attention` : `${integrations.length - connected.length} not set up`)}
      ${card('routing', 'routing', 'Model routing', 'cpu', `${plural(Object.keys(routing).length, 'tier')}`, 'Models each agent tier tries, in order')}
      ${card('policies', 'policies', 'Policies', 'compliance', `${policies.filter((p) => p.status === 'active').length} active`, policies.some((p) => p.status === 'proposed') ? `${plural(policies.filter((p) => p.status === 'proposed').length, 'proposal')} waiting for approval` : 'What agents may do without asking')}
      ${card('schedules', 'schedules', 'Schedules', 'calendar', `${scheds.filter((x) => x.enabled).length} enabled`, nextRun ? html`Next: ${workflowName(nextRun.id)} ${time(nextRun.next_run_at)}` : 'Nothing planned yet')}
      ${card('people', 'people', 'People', 'team', plural(users.length, 'account'), 'Who can sign in, and with which role')}
    </div>`;
  }
  return { subtitle: 'Company-wide controls · every change is audited.', body: html`${nav}${content}` };
}

// ---------------------------------------------------------------- search (command menu)

/** Case and decision search for the command menu. Only roles that can open /work reach this (server.ts). */
export async function search(sql: Sql, q: string): Promise<{ label: string; href: string; group: string; hint?: string }[]> {
  const term = q.trim().slice(0, 80);
  const decisions = await sql<{ id: string; title: string }[]>`SELECT id, title FROM decisions WHERE status = 'pending' AND (${term} = '' OR title ILIKE ${'%' + term + '%'}) ORDER BY created_at DESC LIMIT 5`;
  const cases = term.length < 2 ? [] : await sql<{ id: string; title: string; status: string; department: string }[]>`SELECT id, title, status, department FROM cases WHERE title ILIKE ${'%' + term + '%'} OR id::text LIKE ${term.toLowerCase() + '%'} ORDER BY closed_at NULLS FIRST, created_at DESC LIMIT 8`;
  return [...decisions.map((d) => ({ label: d.title, href: `/decisions#${d.id}`, group: 'Decisions waiting' })), ...cases.map((c) => ({ label: c.title, href: `/work/${c.id}`, group: 'Cases', hint: `${deptName(c.department)} · ${humanize(c.status)}` }))];
}

// ---------------------------------------------------------------- command centre (redesign-03)

/** Command Centre pages live in src/centre/ (lazy import avoids a load-time cycle with this file). */
export async function attention(sql: Sql, s: Session, q: Q = {}): Promise<PageOut> { return (await import('./centre/attention.ts')).attentionPage(sql, s, q); }

/** The AI workforce: organisation, employees, live activity, capacity, models and permissions. */
export async function workforce(sql: Sql, s: Session, q: Q = {}): Promise<PageOut> { return (await import('./centre/workforce.ts')).workforcePage(sql, s, q); }
