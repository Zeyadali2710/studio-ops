/**
 * Universal record pattern (redesign-03). Every important record (agent, decision, department, policy, chart point,
 * case) renders as the same five panes: Summary, Conversation, Activity, Evidence, Technical Details. `recordPanes`
 * is the one renderer; the record builders below feed it real rows only. Role gating is done by the route (page()
 * in server.ts applies canOpen before any builder runs); builders additionally mask restricted cases.
 */
import type { Sql } from './db.ts';
import type { Session } from './auth.ts';
import { canOpen } from './auth.ts';
import { DEPARTMENTS, ROLES } from './org.ts';
import { slug, tabsOf } from './nav.ts';
import { DOC_VISIBLE } from './svc/compliance.ts';
import { lifecycleView, loadExecutions, approvalsCss, retireButton } from './approvals.ts';
import {
  html, raw, icon, avatar, badge, humanize, time, idChip, callout, table, emptyState, section, plural, inspectLink, short, roleTitle, deptName, form, kpi, stats, sourceRecord, money,
  type Raw, type LayoutOpts,
} from './ui.ts';

export const PANES = [['summary', 'Summary'], ['conversation', 'Conversation'], ['activity', 'Activity'], ['evidence', 'Evidence'], ['technical', 'Technical Details']] as const;
export interface RecordBlocks { summary: unknown; conversation: unknown; activity: unknown; evidence: unknown; technical: unknown }
export type RecordOut = LayoutOpts & { body: Raw };

/**
 * The five-pane record body. Same markup caseDetail has always used (tabs are anchors, panes are stacked without JS).
 * `kind` and `key` ride on a hidden marker the drawer reads for its title and per-record draft storage.
 */
export function recordPanes(b: RecordBlocks, o: { kind: string; key: string; dept?: string }): Raw {
  return html`<span data-record="${o.kind}" data-record-key="${o.key}" ${o.dept ? raw(`data-record-dept="${o.dept.replace(/[^a-z0-9_.-]/gi, '')}"`) : ''} hidden></span>
  <nav class="dtabs" role="tablist" aria-label="Record sections">${PANES.map(([k, l]) => html`<a role="tab" href="#pane-${k}" data-pane-tab="${k}">${l}</a>`)}</nav>
  ${PANES.map(([k]) => html`<div data-pane="${k}" id="pane-${k}" role="tabpanel">${b[k]}</div>`)}`;
}

// ---------------------------------------------------------------- shared pieces

const restrictedFor = (s: Session, sensitivity: string) => sensitivity === 'restricted' && s.role !== 'founder';
/** A case title for a list, never revealing restricted titles to roles that may not read them. */
const caseTitle = (s: Session, c: { title: string; sensitivity: string; kind: string }) => restrictedFor(s, c.sensitivity) ? `Restricted ${humanize(c.kind).toLowerCase()} case` : c.title;
const caseRef = (s: Session, c: { id: string; title: string; sensitivity: string; kind: string }) => canOpen(s.role, '/work/x') ? inspectLink(`/work/${c.id}`, caseTitle(s, c)) : html`${caseTitle(s, c)}`;
const deptOfRole = (roleId: string) => ROLES.find((r) => r.id === roleId)?.dept;

/**
 * Conversation pane: the department advisor thread with a follow-up composer. It posts to the department chat route
 * (CSRF, audit and the advisor work order are unchanged). The drawer script keeps drafts per record, shows send status
 * with retry, and refreshes only this thread. Proposed actions come from chatThread: each is bound to its message id and
 * digest, and /chat/:id/confirm re-checks the digest before anything runs.
 */
export async function advisorConversation(sql: Sql, s: Session, dept: string | undefined, recordKey: string, about: string): Promise<Raw> {
  const d = DEPARTMENTS.find((x) => x.id === dept) ?? DEPARTMENTS.find((x) => x.id === 'executive');
  if (!d || !canOpen(s.role, '/departments/x')) return emptyState('Advisor conversations are not available to your role.');
  const { chatThread } = await import('./dashboard.ts');
  const thread = await chatThread(sql, s, d.id);
  return html`<section class="panel chat-panel rec-chat" aria-labelledby="h-rc">
    <header class="panel-head"><h2 id="h-rc">${avatar(d.lead, 24)}${d.name} advisor</h2><span class="meta"><a href="/departments/${d.id}?tab=advisor${/^(case|decision):/.test(recordKey) ? `&ref=${recordKey}` : ''}">Ask the advisor about this</a></span></header>
    <div class="thread-scroll" data-thread data-drawer-thread>${thread}</div>
    <button type="button" class="new-msgs" data-new-msgs hidden>${icon('arrowDown')}New messages</button>
    ${s.role === 'founder' ? html`<form method="post" action="/departments/${d.id}/chat" class="composer" data-chat="${d.id}" data-draft="rec:${recordKey}"><input type="hidden" name="csrf" value="${s.csrf}">${/^(case|decision):/.test(recordKey) ? html`<input type="hidden" name="ref" value="${recordKey}">` : ''}
      <label for="rc-q" class="sr-only">Ask the ${d.name} advisor about ${about}</label>
      <textarea id="rc-q" name="body" required maxlength="4000" rows="2" placeholder="Follow up about ${about}"></textarea>
      <div class="composer-bar"><span class="hint" data-chat-status role="status">Enter to send · Shift+Enter for a new line</span><button class="btn btn-primary" type="submit">${icon('send')}Send</button></div></form>`
      : html`<p class="hint composer-off">Only the founder can message advisors.</p>`}
  </section>`;
}

const auditRows = (rows: { at: Date; actor: string; action: string; result: string; case_id?: string | null }[], s: Session) => table(rows, [
  ['When', (r) => time(r.at)], ['Who', (r) => roleTitle(r.actor)], ['Action', (r) => html`<code>${r.action}</code>`], ['Result', (r) => badge(r.result)],
  ['Case', (r) => r.case_id && canOpen(s.role, '/work/x') ? inspectLink(`/work/${r.case_id}`, short(r.case_id)) : '']], 'Nothing recorded yet.', 'dense');

// ---------------------------------------------------------------- decision record

export async function decisionRecord(sql: Sql, s: Session, id: string): Promise<RecordOut | null> {
  const [d] = await sql<{ id: string; kind: string; title: string; proposed_action: unknown; action_digest: string; impact: string; evidence: unknown; case_id: string | null; work_order_id: string | null; requested_by: string; status: string; expires_at: Date; decided_by: string | null; decided_at: Date | null; note: string | null; created_at: Date }[]>`
    SELECT id, kind, title, proposed_action, action_digest, impact, evidence, case_id, work_order_id, requested_by, status, expires_at, decided_by, decided_at, note, created_at FROM decisions WHERE id = ${id}`;
  if (!d) return null;
  const [c] = d.case_id ? await sql<{ id: string; title: string; status: string; kind: string; sensitivity: string; department: string }[]>`SELECT id, title, status, kind, sensitivity, department FROM cases WHERE id = ${d.case_id}` : [];
  const events = await sql<{ at: Date; actor: string; action: string; result: string; case_id: string | null }[]>`SELECT at, actor, action, result, case_id FROM audit WHERE resource = ${d.id} OR detail->>'decision' = ${d.id} OR (${d.work_order_id}::uuid IS NOT NULL AND work_order_id = ${d.work_order_id}::uuid) ORDER BY id DESC LIMIT 20`;
  const exec = (await loadExecutions(sql, [d])).get(d.id)!;
  const dept = c?.department ?? deptOfRole(d.requested_by) ?? 'executive';
  const founder = s.role === 'founder';
  const pending = d.status === 'pending';
  const summary = html`${pending ? callout(html`<p><strong>Waiting for you.</strong> ${d.impact}</p><p class="dim">Expires ${time(d.expires_at)}</p>`, 'warn', 'decisions') : callout(html`<p><strong>${humanize(d.status)}</strong>${d.decided_by ? html` by ${d.decided_by}` : ''} ${time(d.decided_at)}</p>${d.note ? html`<p>${d.note}</p>` : ''}`, d.status === 'approved' ? 'good' : 'info', d.status === 'approved' ? 'check' : 'info')}
    <dl class="facts"><div><dt>Asked by</dt><dd><span class="who-inline">${avatar(d.requested_by, 20)}${roleTitle(d.requested_by)}</span> ${time(d.created_at)}</dd></div><div><dt>Kind</dt><dd>${humanize(d.kind)}</dd></div>
      <div><dt>Impact</dt><dd>${d.impact}</dd></div>${c ? html`<div><dt>Case</dt><dd>${caseRef(s, c)} ${badge(c.status)}</dd></div>` : ''}</dl>
    ${section('Lifecycle: proposal, authorisation, execution, completion', html`${approvalsCss}${lifecycleView(s, d, exec)}`)}
    ${pending && founder ? section('Decide', html`<div class="decision-actions">${form(s, `/decisions/${d.id}/approve`, html`<label class="field grow"><span>Note (optional)</span><input name="note" placeholder="Recorded with your approval"></label>`, 'Approve', 'primary', { icon: 'check', confirm: `Approve “${d.title}”? ${d.impact}` })}
      ${form(s, `/decisions/${d.id}/reject`, html`<label class="field grow"><span>Reason</span><input name="note" placeholder="Required to reject" required></label>`, 'Reject', '', { danger: true, confirm: `Reject “${d.title}”? Waiting work is cancelled.` })}</div>`) : pending ? html`<p class="hint">Only the founder decides.</p>` : ''}`;
  const activity = html`${section('History', html`<ol class="timeline"><li><span class="tl-dot" aria-hidden="true"></span><div><p><strong>Requested</strong> <span class="dim">${roleTitle(d.requested_by)} · ${time(d.created_at)}</span></p></div></li>
    ${d.decided_at ? html`<li><span class="tl-dot" aria-hidden="true"></span><div><p><strong>${humanize(d.status)}</strong> <span class="dim">${d.decided_by ?? ''} · ${time(d.decided_at)}</span></p>${d.note ? html`<p>${d.note}</p>` : ''}</div></li>` : ''}</ol>`)}${section('Audit entries', auditRows(events, s))}`;
  const evidence = section('Exact action and evidence', html`<p>${idChip(d.id)}</p>${sourceRecord({ action: d.proposed_action, evidence: d.evidence }, 'Action and evidence')}`, 'What approving would run');
  const technical = section('Technical details', html`<dl class="facts"><div><dt>Decision id</dt><dd>${idChip(d.id)}</dd></div><div><dt>Action digest</dt><dd><code>${d.action_digest}</code></dd></div>
    ${d.work_order_id ? html`<div><dt>Work order</dt><dd><code>${d.work_order_id}</code></dd></div>` : ''}<div><dt>Expires</dt><dd>${time(d.expires_at)}</dd></div></dl>`);
  return { title: d.title, subtitle: html`${badge(d.status)} <span>${humanize(d.kind)} · asked by ${roleTitle(d.requested_by)}</span>`, crumbs: [['Needs your attention', '/attention'], ['Decisions', '/attention?tab=decisions']],
    body: recordPanes({ summary, conversation: await advisorConversation(sql, s, dept, `decision:${d.id}`, 'this decision'), activity, evidence, technical }, { kind: 'Decision', key: `decision:${d.id}`, dept }) };
}

// ---------------------------------------------------------------- department record

export async function departmentRecord(sql: Sql, s: Session, id: string): Promise<RecordOut | null> {
  const meta = DEPARTMENTS.find((d) => d.id === id); if (!meta) return null;
  const [d] = await sql<{ id: string; name: string; lead_role: string; owner: string; charter: string; paused: boolean; pause_reason: string | null; budget_share_bp: number }[]>`SELECT id, name, lead_role, owner, charter, paused, pause_reason, budget_share_bp FROM departments WHERE id = ${id}`;
  if (!d) return null;
  const counts = await sql<{ status: string; n: number }[]>`SELECT status, count(*)::int n FROM work_orders WHERE department = ${id} AND status IN ('queued','leased','waiting','blocked','failed') GROUP BY status`;
  const cases = await sql<{ id: string; title: string; status: string; severity: string; kind: string; sensitivity: string }[]>`SELECT id, title, status, severity, kind, sensitivity FROM cases WHERE department = ${id} AND closed_at IS NULL ORDER BY severity, created_at DESC LIMIT 12`;
  const [{ n: openCases }] = await sql<{ n: number }[]>`SELECT count(*)::int n FROM cases WHERE department = ${id} AND closed_at IS NULL`;
  const events = await sql<{ at: Date; actor: string; action: string; result: string; case_id: string | null }[]>`SELECT at, actor, action, result, case_id FROM audit WHERE resource = ${id} AND action LIKE 'department.%' ORDER BY id DESC LIMIT 15`;
  const roles = ROLES.filter((r) => r.dept === id);
  const queued = (k: string) => counts.find((c) => c.status === k)?.n ?? 0;
  const summary = html`${d.paused ? callout(html`<p><strong>Paused.</strong> ${d.pause_reason ?? 'No reason recorded.'}</p>`, 'warn', 'pause') : ''}<p class="summary">${d.charter}</p>
    ${stats(kpi('Open cases', openCases, 'Not closed'), kpi('Queued tasks', queued('queued'), 'Waiting for a worker'), kpi('Blocked tasks', queued('blocked'), 'Need a fix', queued('blocked') ? 'bad' : ''))}
    <dl class="facts"><div><dt>Lead</dt><dd><span class="who-inline">${avatar(d.lead_role, 20)}${roleTitle(d.lead_role)}</span></dd></div><div><dt>Accountable</dt><dd>${d.owner}</dd></div><div><dt>Team</dt><dd>${plural(roles.length, 'role')}</dd></div></dl>
    <p><a class="btn btn-sm" href="/departments/${d.id}">Open the ${d.name} workspace</a></p>`;
  const activity = html`${section('Pause and resume history', auditRows(events, s))}${section('Open tasks', html`<p>${['queued', 'leased', 'waiting', 'blocked', 'failed'].map((k) => queued(k) ? html`<span class="pill t-muted">${humanize(k)} ${queued(k)}</span> ` : '')}${counts.length ? '' : 'No open tasks.'}</p>`)}`;
  const evidence = section('Open cases', table(cases, [['Case', (c) => caseRef(s, c)], ['Status', (c) => badge(c.status)], ['Priority', (c) => badge(c.severity)]], 'No open cases.'), openCases > cases.length ? `Showing ${cases.length} of ${openCases}` : plural(openCases, 'case'));
  const technical = section('Technical details', html`<dl class="facts"><div><dt>Department id</dt><dd>${idChip(d.id, d.id)}</dd></div><div><dt>Lead role id</dt><dd><code>${d.lead_role}</code></dd></div><div><dt>Budget share</dt><dd>${(d.budget_share_bp / 100).toFixed(1)}% of the monthly model budget</dd></div></dl>`);
  return { title: `${d.name} department`, subtitle: html`${d.paused ? badge('paused') : badge('active')} <span>Led by ${roleTitle(d.lead_role)}</span>`, crumbs: [['Departments', '/departments']],
    body: recordPanes({ summary, conversation: await advisorConversation(sql, s, id, `department:${id}`, `${d.name.toLowerCase()}`), activity, evidence, technical }, { kind: 'Department', key: `department:${id}`, dept: id }) };
}

// ---------------------------------------------------------------- policy record

export async function policyRecord(sql: Sql, s: Session, id: string): Promise<RecordOut | null> {
  const [p] = await sql<{ id: string; name: string; version: number; owner: string; status: string; autonomy: string; departments: string[]; tools: string[]; environments: string[]; resource_scope: unknown; limits: Record<string, unknown>; required_evidence: string[]; escalation: unknown; rationale: string; approved_by: string | null; effective_from: Date | null }[]>`
    SELECT id, name, version, owner, status, autonomy, departments, tools, environments, resource_scope, limits, required_evidence, escalation, rationale, approved_by, effective_from FROM policies WHERE id = ${id}`;
  if (!p) return null;
  const events = await sql<{ at: Date; actor: string; action: string; result: string; case_id: string | null }[]>`SELECT at, actor, action, result, case_id FROM audit WHERE policy = ${p.name} ORDER BY id DESC LIMIT 20`;
  const dept = p.departments.find((x) => x !== '*' && DEPARTMENTS.some((d) => d.id === x)) ?? 'executive';
  const founder = s.role === 'founder';
  const applies = p.departments.map((d) => d === '*' ? 'every department' : deptName(d)).join(', ');
  const summary = html`<p class="summary">${p.rationale || 'No rationale recorded.'}</p>
    <dl class="facts"><div><dt>Status</dt><dd>${badge(p.status)}${p.approved_by ? html` approved by ${p.approved_by}` : ''} ${time(p.effective_from)}</dd></div><div><dt>Autonomy</dt><dd>${humanize(p.autonomy)}</dd></div><div><dt>Applies to</dt><dd>${applies}</dd></div><div><dt>Environments</dt><dd>${p.environments.join(', ')}</dd></div></dl>
    <div class="action-row"><a class="btn btn-ghost" href="/policies/${p.id}/simulate">Simulate against recent calls</a>${p.status === 'proposed' && founder ? form(s, `/policies/${p.id}/activate`, '', 'Approve policy', 'primary', { confirm: `Approve the standing policy ${p.name}? Matching routine work then runs without asking again.` }) : ''}${retireButton(s, p)}</div>`;
  const evidence = html`${section('Required evidence', p.required_evidence.length ? html`<ul class="plain">${p.required_evidence.map((e) => html`<li>${e}</li>`)}</ul>` : emptyState('No evidence is required by this policy.'))}${section('Tools and limits', html`<p class="tags">${p.tools.map((t) => html`<code class="tag">${t}</code>`)}${Object.entries(p.limits ?? {}).map(([k, v]) => html`<code class="tag">${k}: ${String(v)}</code>`)}</p>`)}`;
  const technical = section('Technical details', html`<dl class="facts"><div><dt>Policy id</dt><dd>${idChip(p.id)}</dd></div><div><dt>Version</dt><dd>${p.version}</dd></div><div><dt>Owner</dt><dd>${p.owner}</dd></div></dl>${sourceRecord({ resource_scope: p.resource_scope, escalation: p.escalation }, 'Scope and escalation')}`);
  return { title: p.name.replace(/[._-]+/g, ' '), subtitle: html`${badge(p.status)} <span>Version ${p.version} · ${humanize(p.autonomy)}</span>`, crumbs: [['Settings', '/settings'], ['Policies', '/settings?tab=policies']],
    body: recordPanes({ summary, conversation: await advisorConversation(sql, s, dept, `policy:${p.id}`, 'this policy'), activity: section('Permission checks under this policy', auditRows(events, s), 'Latest 20'), evidence, technical }, { kind: 'Policy', key: `policy:${p.id}`, dept }) };
}

// ---------------------------------------------------------------- chart point / anomaly record

type SeriesDef = { label: string; unit: 'money' | 'count'; source: string };
export const CHART_SERIES: Record<string, SeriesDef> = {
  spend: { label: 'Model spend', unit: 'money', source: 'Recorded model runs (runs.cost_cents)' },
  'cases-opened': { label: 'Cases opened', unit: 'count', source: 'Cases by created date' },
  'cases-closed': { label: 'Cases closed', unit: 'count', source: 'Cases by closed date' },
  decisions: { label: 'Decisions requested', unit: 'count', source: 'Founder decisions by created date' },
  'finance-exceptions': { label: 'Finance exceptions', unit: 'count', source: 'Cases of kind finance_exception by created date' },
  cash: { label: 'Bank cash movements', unit: 'money', source: 'Imported bank lines (fin_lines, source bank) and statement balances (bank_balances); forecasts are not rebuilt here' },
};
const isDate = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v));
/** Chart records carry series, period and filters in the URL; the figure is rebuilt from rows, never from the chart's own numbers. */
export async function chartRecord(sql: Sql, s: Session, q: Record<string, string | undefined>): Promise<RecordOut | null> {
  const def = q.series ? CHART_SERIES[q.series] : undefined;
  if (!def || !isDate(q.from)) return null;
  const from = q.from; const to = isDate(q.to) ? q.to : from;
  const span = (Date.parse(to) - Date.parse(from)) / 86_400_000;
  if (span < 0 || span > 366) return null;
  const dept = q.dept && DEPARTMENTS.some((d) => d.id === q.dept) ? q.dept : null;
  if (q.dept && !dept) return null;
  if (q.series === 'cash' && s.role !== 'founder' && s.role !== 'accountant') return null;
  type CaseRow = { id: string; title: string; status: string; kind: string; sensitivity: string; department: string; at: Date };
  type RunRow = { id: string; role: string; model: string | null; outcome: string | null; cost_cents: number; started_at: Date; case_id: string | null };
  let total = 0; let runCount = 0; let rows: CaseRow[] = []; let runRows: RunRow[] = []; let decRows: { id: string; title: string; status: string; created_at: Date }[] = [];
  let cashRows: { d: string; kind: string; ref: string; c: string }[] = []; let balRows: { as_of: string; account_label: string; c: string; verified: boolean }[] = [];
  const day = (col: string) => sql`(${sql(col)} AT TIME ZONE 'Australia/Sydney')::date`;
  if (q.series === 'spend') {
    const [t] = await sql<{ c: number; n: number }[]>`SELECT COALESCE(sum(r.cost_cents),0)::int c, count(*)::int n FROM runs r JOIN work_orders w ON w.id = r.work_order_id WHERE ${day('r.started_at')} BETWEEN ${from} AND ${to} AND (${dept}::text IS NULL OR w.department = ${dept})`;
    total = t!.c; runCount = t!.n;
    runRows = await sql<RunRow[]>`SELECT r.id, w.role, r.model, r.outcome, r.cost_cents, r.started_at, w.case_id FROM runs r JOIN work_orders w ON w.id = r.work_order_id WHERE ${day('r.started_at')} BETWEEN ${from} AND ${to} AND (${dept}::text IS NULL OR w.department = ${dept}) ORDER BY r.cost_cents DESC LIMIT 25`;
  } else if (q.series === 'cash') {
    const [t] = await sql<{ c: string; n: number }[]>`SELECT COALESCE(sum(amount_cents),0)::text c, count(*)::int n FROM fin_lines WHERE source = 'bank' AND occurred_on BETWEEN ${from} AND ${to}`;
    total = Number(t!.c); runCount = t!.n;
    cashRows = await sql<typeof cashRows>`SELECT occurred_on::text d, kind, ref, amount_cents::text c FROM fin_lines WHERE source = 'bank' AND occurred_on BETWEEN ${from} AND ${to} ORDER BY occurred_on DESC, id DESC LIMIT 25`;
    balRows = await sql<typeof balRows>`SELECT as_of::text, account_label, amount_cents::text c, verified FROM bank_balances WHERE as_of BETWEEN ${from} AND ${to} ORDER BY as_of DESC LIMIT 10`;
  } else if (q.series === 'decisions') {
    decRows = await sql<typeof decRows>`SELECT id, title, status, created_at FROM decisions WHERE ${day('created_at')} BETWEEN ${from} AND ${to} ORDER BY created_at DESC LIMIT 50`;
    total = decRows.length;
  } else {
    const col = q.series === 'cases-closed' ? 'closed_at' : 'created_at';
    const kindFilter = q.series === 'finance-exceptions' ? sql`AND kind = 'finance_exception'` : sql``;
    const closedOnly = q.series === 'cases-closed' ? sql`AND closed_at IS NOT NULL` : sql``;
    rows = await sql<CaseRow[]>`SELECT id, title, status, kind, sensitivity, department, ${sql(col)} AS at FROM cases WHERE ${day(col)} BETWEEN ${from} AND ${to} AND (${dept}::text IS NULL OR department = ${dept}) ${kindFilter} ${closedOnly} ORDER BY ${sql(col)} DESC LIMIT 50`;
    const [t] = await sql<{ n: number }[]>`SELECT count(*)::int n FROM cases WHERE ${day(col)} BETWEEN ${from} AND ${to} AND (${dept}::text IS NULL OR department = ${dept}) ${kindFilter} ${closedOnly}`;
    total = t!.n;
  }
  const counted = q.series === 'spend' || q.series === 'cash' ? runCount : total;
  const period = from === to ? from : `${from} to ${to}`;
  const shown = q.series === 'cash' ? cashRows.length : q.series === 'spend' ? runRows.length : q.series === 'decisions' ? decRows.length : rows.length;
  const figure = def.unit === 'money' ? money(total) : String(total);
  const filters = `${dept ? deptName(dept) : 'All departments'} · ${period}`;
  const summary = html`${stats(kpi(def.label, figure, filters))}
    ${total === 0 ? callout(html`<p>Nothing recorded for this period and filter. Nothing is estimated.</p>`, 'info', 'info') : callout(html`<p><strong>${figure}</strong> ${q.series === 'cash' ? 'net bank movement' : def.unit === 'money' ? 'of model spend' : def.label.toLowerCase()} for ${filters}, rebuilt from ${shown < counted ? 'the underlying records' : plural(shown, 'record')} below.</p>`, 'info', 'chart')}`;
  const list = q.series === 'cash'
    ? html`${table(cashRows, [['Date', (r) => r.d], ['Type', (r) => humanize(r.kind)], ['Reference', (r) => html`<code>${r.ref}</code>`], ['Amount', (r) => money(Number(r.c))]], 'No bank lines in this period.')}${balRows.length ? html`<p class="hint">Statement balances recorded in this period</p>${table(balRows, [['As of', (r) => r.as_of], ['Account', (r) => r.account_label], ['Balance', (r) => money(Number(r.c))], ['State', (r) => r.verified ? badge('verified') : badge('unverified')]], '')}` : ''}`
    : q.series === 'spend'
    ? table(runRows, [['Run', (r) => html`${roleTitle(r.role)} <span class="dim">${r.model ?? 'rules'}</span>`], ['Outcome', (r) => badge(r.outcome ?? 'running')], ['Cost', (r) => money(r.cost_cents)], ['When', (r) => time(r.started_at)], ['Case', (r) => r.case_id && canOpen(s.role, '/work/x') ? inspectLink(`/work/${r.case_id}`, short(r.case_id)) : '']], 'No runs in this period.')
    : q.series === 'decisions' ? table(decRows, [['Decision', (d) => inspectLink(`/decisions/${d.id}`, d.title)], ['Status', (d) => badge(d.status)], ['Asked', (d) => time(d.created_at)]], 'No decisions in this period.')
      : table(rows, [['Case', (c) => caseRef(s, c)], ['Department', (c) => deptName(c.department)], ['Status', (c) => badge(c.status)], ['When', (c) => time(c.at)]], 'No cases in this period.');
  const activity = section('Underlying records', list, shown < counted ? `Showing ${shown} of ${counted}` : plural(shown, 'record'));
  const evidence = section('How this figure is built', html`<dl class="facts"><div><dt>Source</dt><dd>${def.source}</dd></div><div><dt>Period</dt><dd>${period} (Sydney days)</dd></div><div><dt>Filter</dt><dd>${dept ? deptName(dept) : 'No department filter'}</dd></div><div><dt>Rows counted</dt><dd>${counted}</dd></div></dl>`);
  const technical = section('Technical details', sourceRecord({ series: q.series, from, to, dept, unit: def.unit, asOf: new Date().toISOString() }, 'Query parameters'));
  const key = `chart:${q.series}:${from}:${to}:${dept ?? 'all'}`;
  return { title: `${def.label}: ${period}`, subtitle: filters, crumbs: [['Headquarters', '/overview']],
    body: recordPanes({ summary, conversation: await advisorConversation(sql, s, dept ?? 'executive', key, 'this figure'), activity, evidence, technical }, { kind: 'Chart record', key, dept: dept ?? 'executive' }) };
}

// ---------------------------------------------------------------- attention (top-bar popover and the per-page counts)

export interface AttentionCounts { decisions: number; incidents: number; blocked: number; failing: number }
/** What needs the founder, counted once per page. Roles that cannot open /attention get zeros: counts and titles stay founder-only. */
export async function attentionCounts(sql: Sql, s: Session): Promise<AttentionCounts> {
  if (!canOpen(s.role, '/attention')) return { decisions: 0, incidents: 0, blocked: 0, failing: 0 };
  const [need] = await sql<AttentionCounts[]>`SELECT (SELECT count(*)::int FROM decisions WHERE status = 'pending') decisions, (SELECT count(*)::int FROM cases WHERE kind = 'incident' AND closed_at IS NULL) incidents,
      (SELECT count(DISTINCT role)::int FROM work_orders WHERE status = 'blocked') blocked, (SELECT count(*)::int FROM integrations WHERE status = 'failing' AND NOT paused) failing`;
  return need!;
}
export interface AttentionItem { label: string; hint: string; href: string; inspect: boolean; tone: 'bad' | 'warn' }
/** The top items behind the bell, each linking to the exact record. Same rows the counts come from. */
export async function attentionItems(sql: Sql, s: Session): Promise<{ total: number; items: AttentionItem[] } | null> {
  if (!canOpen(s.role, '/attention')) return null;
  const c = await attentionCounts(sql, s);
  const incidents = await sql<{ id: string; title: string; severity: string; sensitivity: string; kind: string }[]>`SELECT id, title, severity, sensitivity, kind FROM cases WHERE kind = 'incident' AND closed_at IS NULL ORDER BY severity, created_at DESC LIMIT 4`;
  const decisions = await sql<{ id: string; title: string; impact: string }[]>`SELECT id, title, impact FROM decisions WHERE status = 'pending' ORDER BY expires_at LIMIT 4`;
  const blocked = await sql<{ role: string; n: number }[]>`SELECT role, count(*)::int n FROM work_orders WHERE status = 'blocked' GROUP BY role ORDER BY n DESC LIMIT 3`;
  const failing = await sql<{ id: string }[]>`SELECT id FROM integrations WHERE status = 'failing' AND NOT paused ORDER BY id LIMIT 2`;
  const items: AttentionItem[] = [
    ...incidents.map((i) => ({ label: caseTitle(s, i), hint: `Open incident · ${humanize(i.severity)}`, href: `/work/${i.id}`, inspect: true, tone: 'bad' as const })),
    ...decisions.map((d) => ({ label: d.title, hint: 'Decision waiting for you', href: `/decisions/${d.id}`, inspect: true, tone: 'warn' as const })),
    ...blocked.map((b) => ({ label: `${roleTitle(b.role)} is blocked`, hint: plural(b.n, 'blocked task'), href: `/agents/${b.role}`, inspect: true, tone: 'bad' as const })),
    ...failing.map((f) => ({ label: `${humanize(f.id)} integration is failing`, hint: 'Integration needs attention', href: '/settings?tab=integrations', inspect: false, tone: 'bad' as const })),
  ].slice(0, 8);
  return { total: c.decisions + c.incidents + c.blocked + c.failing, items };
}

// ---------------------------------------------------------------- command-menu search

export type SearchHit = { label: string; href: string; group: string; hint?: string };
export type SearchItem = { label: string; href: string; hint: string };
export type SearchGroup = { label: string; items: SearchItem[] };

/** Sydney calendar day (YYYY-MM-DD) plus whole-day offset; done in UTC on the date parts so DST never shifts it. */
export const sydneyDay = (offset = 0, now = new Date()): string => {
  const [y, m, d] = new Intl.DateTimeFormat('en-CA', { timeZone: 'Australia/Sydney' }).format(now).split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d + offset)).toISOString().slice(0, 10);
};
/** Day words in a phrase to a Sydney date range. No day word means the last 7 days. */
export function sydneyRange(phrase: string, now = new Date()): { from: string; to: string; label: string } {
  const p = phrase.toLowerCase(); const today = sydneyDay(0, now);
  const dow = (new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7; // Monday = 0
  if (/\byesterday\b/.test(p)) { const d = sydneyDay(-1, now); return { from: d, to: d, label: 'yesterday' }; }
  if (/\btoday\b/.test(p)) return { from: today, to: today, label: 'today' };
  if (/\blast week\b/.test(p)) return { from: sydneyDay(-dow - 7, now), to: sydneyDay(-dow - 1, now), label: 'last week' };
  if (/\bthis week\b/.test(p)) return { from: sydneyDay(-dow, now), to: today, label: 'this week' };
  if (/\bthis month\b/.test(p)) return { from: `${today.slice(0, 8)}01`, to: today, label: 'this month' };
  return { from: sydneyDay(-6, now), to: today, label: 'the last 7 days' };
}

const STOP = new Set('the and for are was were why how what when where who which did does done show shows tell about with from that this have has had you our out its can any all get got now please find look give list there their them they than then into over per let may might should would could will not but yet too very just also been being off her him his she your mine more most some such only own same few other each both between through during before after above below again further once here whom while'.split(' '));
const DEPT_ALIAS: [RegExp, string][] = [[/\b(engineer\w*|developers?)\b/, 'engineering'], [/\b(executive|ceo)\b/, 'executive'], [/\b(reliab\w*|sre)\b/, 'reliability'], [/\bsecurity\b/, 'security'], [/\b(customer experience|cx|support)\b/, 'support'], [/\bcomplaints?\b/, 'complaints'], [/\b(finance|accounting)\b/, 'finance'], [/\b(legal|compliance)\b/, 'compliance'], [/\b(marketing|growth)\b/, 'growth'], [/\b(sales|partnerships?)\b/, 'sales'], [/\b(product|design)\b/, 'product'], [/\b(knowledge|quality)\b/, 'knowledge']];
const tabHref = (dept: string, tab: string) => `/departments/${dept}?tab=${slug(tab)}`;
const deptIn = (p: string) => DEPT_ALIAS.find(([re]) => re.test(p))?.[1];

/** Ordinary-language phrases to "Suggested" links. Plain keyword rules: no model call, the same input always gives the same links. */
export function searchIntents(phrase: string, now = new Date()): SearchItem[] {
  const p = phrase.toLowerCase(); const out: SearchItem[] = []; const dept = deptIn(p);
  const add = (label: string, href: string, opens: string) => out.push({ label, href, hint: `Opens ${opens}` });
  if (/\b(spen[dt]|spending|costs?)\b/.test(p)) {
    const r = sydneyRange(p, now); const period = r.from === r.to ? r.from : `${r.from} to ${r.to}`;
    add(`Model spend ${r.label}`, `/records/chart?series=spend&from=${r.from}&to=${r.to}${dept ? `&dept=${dept}` : ''}`, `the spend chart record for ${period} (Sydney days)${dept ? `, ${deptName(dept)} only` : ''}`);
  }
  if (/\b(agents?|workers?|employees?|workforce|working on|working now)\b/.test(p)) {
    if (dept) add(`Ask the ${deptName(dept)} advisor what its agents are doing`, tabHref(dept, 'Advisor'), `the ${deptName(dept)} advisor tab`);
    add('AI Workforce: live activity', '/workforce?tab=live-activity', 'what every agent is working on right now');
  }
  if (/\b(launch\w*|delay\w*|late|slipp\w*|roadmap|behind schedule)\b/.test(p)) {
    add('Engineering roadmap', tabHref('engineering', 'Roadmap'), 'the Engineering roadmap tab');
    add('Executive objectives', tabHref('executive', 'Objectives'), 'the Executive objectives tab');
  }
  if (/\b(blocked|stuck|waiting on)\b/.test(p)) { add('Needs attention', '/attention', 'the list of blocked work and open decisions'); add('AI Workforce: live activity', '/workforce?tab=live-activity', 'what each agent is working on, including blocked tasks'); }
  if (/\b(incidents?|outage|down ?time|went down)\b/.test(p)) { add('Incidents', '/incidents', 'the incident list'); add('Reliability: incidents', tabHref('reliability', 'Incidents'), 'the Reliability incidents tab'); }
  if (/\b(approv\w*|decisions?|decide)\b/.test(p)) { add('Decisions waiting', '/attention?tab=decisions', 'the decisions waiting for you'); add('Executive decisions', tabHref('executive', 'Decisions'), 'the Executive decisions tab'); }
  if (/\bcomplain\w*\b/.test(p)) add('Complaints: active cases', tabHref('complaints', 'Active Cases'), 'the open complaint cases');
  if (/\b(customers?|refunds?|tickets?)\b/.test(p)) add('Customer experience: tickets', tabHref('support', 'Tickets'), 'the customer ticket list');
  if (/\brefunds?\b/.test(p)) add('Complaints: resolutions', tabHref('complaints', 'Resolutions'), 'how complaints and refunds were resolved');
  if (/\b(cash|runway|burn)\b/.test(p)) { add('Finance: cash flow', tabHref('finance', 'Cash Flow'), 'the cash flow and runway view'); add('Finance', '/finance', 'the finance page'); }
  if (/\breleases?\b/.test(p)) { add('Engineering releases', tabHref('engineering', 'Releases'), 'the Engineering releases tab'); add('Releases', '/releases', 'the release list'); }
  if (/\b(security|vulnerab\w*|breach)\b/.test(p)) add('Security: findings', tabHref('security', 'Findings'), 'the Security findings tab');
  if (/\b(policy|policies)\b/.test(p)) { add('Legal and compliance: policies', tabHref('compliance', 'Policies'), 'the policies tab'); add('Compliance', '/compliance', 'the compliance page'); }
  return out.filter((v, i) => out.findIndex((o) => o.href === v.href) === i);
}

const PAGES: [string, string][] = [['Overview', '/overview'], ['Work', '/work'], ['Conversations', '/conversations'], ['AI Workforce', '/workforce'], ['Engineering', '/engineering'], ['Releases', '/releases'], ['Incidents', '/incidents'], ['Support', '/support'], ['Finance', '/finance'], ['Compliance', '/compliance'], ['Knowledge', '/knowledge'], ['Audit', '/audit']];

/**
 * Command-menu results in labelled groups, top 5 each. Every query is a bound parameter. A group's queries only run when the
 * role may open that group's pages, restricted cases are excluded in SQL for non-founders (no title, no count), and every
 * href is checked against ACCESS at the end. Nothing is logged.
 */
export async function searchGrouped(sql: Sql, s: Session, q: string, now = new Date()): Promise<SearchGroup[]> {
  const term = q.trim().slice(0, 80); const founder = s.role === 'founder'; const ok = (path: string) => canOpen(s.role, path);
  const groups: SearchGroup[] = [];
  const push = (label: string, items: SearchItem[]) => { const keep = items.filter((i) => ok(i.href.split(/[?#]/)[0]!)).slice(0, 5); if (keep.length) groups.push({ label, items: keep }); };
  if (ok('/decisions/x')) {
    const pending = await sql<{ id: string; title: string }[]>`SELECT id, title FROM decisions WHERE status = 'pending' AND (${term} = '' OR title ILIKE ${'%' + term.replace(/[\\%_]/g, '\\$&') + '%'}) ORDER BY created_at DESC LIMIT 5`;
    push('Decisions waiting', pending.map((d) => ({ label: d.title, href: `/decisions/${d.id}`, hint: 'Decision waiting for you' })));
  }
  if (term.length < 2) return groups;
  groups.unshift(...(() => { const g: SearchGroup[] = []; const keep = searchIntents(term, now).filter((i) => ok(i.href.split(/[?#]/)[0]!)); if (keep.length) g.push({ label: 'Suggested', items: keep.slice(0, 5) }); return g; })());
  const words = [...new Set((term.toLowerCase().match(/[a-z0-9]+/g) ?? []).filter((w) => w.length >= 3 && !STOP.has(w)).map((w) => (w.length > 5 ? w.replace(/(ing|ed|es|s)$/, '') : w)))].slice(0, 6);
  const pats = (words.length ? words : [term.toLowerCase().replace(/[^a-z0-9 ]/g, '')]).map((w) => `%${w}%`);
  const sc = (col: string) => sql`(SELECT count(*)::int FROM unnest(${pats}::text[]) AS p(x) WHERE ${sql(col)} ILIKE p.x)`;
  const idPrefix = /^[0-9a-f-]{6,}$/i.test(term) ? term.toLowerCase() + '%' : null;
  type C = { id: string; title: string; status: string; department: string; kind: string };
  const ISSUE_KINDS = ['incident', 'finance_exception', 'security'];
  const cases = async (inKinds: boolean) => ok('/work/x') ? sql<C[]>`SELECT id, title, status, department, kind FROM cases WHERE (${sc('title')} > 0 OR id::text LIKE ${idPrefix}) AND (kind = ANY(${ISSUE_KINDS}::text[])) = ${inKinds} AND (${founder} OR sensitivity <> 'restricted') ORDER BY ${sc('title')} DESC, closed_at NULLS FIRST, created_at DESC LIMIT 5` : Promise.resolve([] as C[]);
  const caseItem = (c: C): SearchItem => ({ label: c.title, href: `/work/${c.id}`, hint: `${deptName(c.department)} · ${humanize(c.status)}` });
  push('Work', (await cases(false)).map(caseItem));
  const ql = term.toLowerCase();
  push('Agents', ROLES.filter((r) => words.some((w) => `${r.title} ${r.id} ${deptName(r.dept)}`.toLowerCase().includes(w)) || r.title.toLowerCase().includes(ql)).slice(0, 5).map((r) => ({ label: r.title, href: `/agents/${r.id}`, hint: `${deptName(r.dept)} agent` })));
  if (founder) {
    const msgs = await sql<{ id: string; department: string; body: string }[]>`SELECT id, department, body FROM chat_messages WHERE ${sc('body')} > 0 ORDER BY ${sc('body')} DESC, at DESC LIMIT 5`;
    push('Conversations', msgs.map((m) => ({ label: m.body.length > 90 ? m.body.slice(0, 89) + '…' : m.body, href: tabHref(m.department, 'Advisor'), hint: `${deptName(m.department)} advisor conversation` })));
  }
  const docs: SearchItem[] = [];
  if (ok('/knowledge')) {
    const hide = founder ? [] : ['founder_only', 'restricted'];
    const k = await sql<{ slug: string; title: string; kind: string }[]>`SELECT slug, title, kind FROM knowledge k WHERE ${sc('title')} > 0 AND status = 'approved' AND classification <> ALL(${hide}::text[]) AND version = (SELECT max(version) FROM knowledge k2 WHERE k2.slug = k.slug) ORDER BY ${sc('title')} DESC, title LIMIT 5`;
    docs.push(...k.map((d) => ({ label: d.title, href: '/knowledge', hint: `Knowledge ${d.kind}` })));
  }
  if (ok('/compliance')) {
    const vis = DOC_VISIBLE[s.role];
    const r = await sql<{ ref: string; title: string; access_class: string }[]>`SELECT ref, title, access_class FROM document_register WHERE access_class = ANY(${vis}::text[]) AND retired_at IS NULL AND (${sc('title')} > 0 OR ref ILIKE ANY(${pats}::text[])) ORDER BY ${sc('title')} DESC, ref LIMIT 5`;
    docs.push(...r.map((d) => ({ label: d.title, href: '/compliance', hint: `Document ${d.ref} · ${humanize(d.access_class)}` })));
  }
  if (ok('/records/policy/x')) {
    const pol = await sql<{ id: string; name: string; status: string }[]>`SELECT id, name, status FROM policies WHERE ${sc('name')} > 0 ORDER BY ${sc('name')} DESC, name LIMIT 5`;
    docs.push(...pol.map((x) => ({ label: x.name, href: `/records/policy/${x.id}`, hint: `Policy · ${humanize(x.status)}` })));
  }
  push('Documents', docs);
  const issues = (await cases(true)).map(caseItem);
  if (ok('/departments/x')) {
    const f = await sql<{ title: string; severity: string; status: string }[]>`SELECT title, severity, status FROM security_findings WHERE ${sc('title')} > 0 ORDER BY ${sc('title')} DESC, detected_at DESC LIMIT 5`;
    issues.push(...f.map((x) => ({ label: x.title, href: tabHref('security', 'Findings'), hint: `Security finding · ${x.severity} · ${humanize(x.status)}` })));
  }
  push('Issues', issues);
  if (ok('/decisions/x')) {
    const past = await sql<{ id: string; title: string; status: string }[]>`SELECT id, title, status FROM decisions WHERE status <> 'pending' AND ${sc('title')} > 0 ORDER BY ${sc('title')} DESC, created_at DESC LIMIT 5`;
    push('Decisions', past.map((d) => ({ label: d.title, href: `/decisions/${d.id}`, hint: humanize(d.status) })));
  }
  const pages: SearchItem[] = PAGES.filter(([l]) => words.some((w) => l.toLowerCase().includes(w))).map(([l, h]) => ({ label: l, href: h, hint: 'Page' }));
  for (const d of DEPARTMENTS) {
    if (words.some((w) => d.name.toLowerCase().includes(w))) pages.push({ label: `${d.name} department record`, href: `/records/department/${d.id}`, hint: 'Department record' });
    for (const t of tabsOf(d.id).slice(1)) { const hay = `${d.name} ${t.label}`.toLowerCase(); if (words.length && words.every((w) => hay.includes(w))) pages.push({ label: `${d.name}: ${t.label}`, href: `/departments/${d.id}?tab=${t.slug}`, hint: 'Department view' }); }
  }
  push('Pages', pages);
  return groups;
}

/** Old flat shape, kept for callers that have not moved to groups. */
export async function searchAll(sql: Sql, s: Session, q: string): Promise<SearchHit[]> {
  return (await searchGrouped(sql, s, q)).flatMap((g) => g.items.map((i) => ({ ...i, group: g.label })));
}
