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
import { lifecycleView, loadExecutions, approvalsCss } from './approvals.ts';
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
    <div class="action-row"><a class="btn btn-ghost" href="/policies/${p.id}/simulate">Simulate against recent calls</a>${p.status === 'proposed' && founder ? form(s, `/policies/${p.id}/activate`, '', 'Approve policy', 'primary', { confirm: `Approve the standing policy ${p.name}? Matching routine work then runs without asking again.` }) : ''}</div>`;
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
  type CaseRow = { id: string; title: string; status: string; kind: string; sensitivity: string; department: string; at: Date };
  type RunRow = { id: string; role: string; model: string | null; outcome: string | null; cost_cents: number; started_at: Date; case_id: string | null };
  let total = 0; let runCount = 0; let rows: CaseRow[] = []; let runRows: RunRow[] = []; let decRows: { id: string; title: string; status: string; created_at: Date }[] = [];
  const day = (col: string) => sql`(${sql(col)} AT TIME ZONE 'Australia/Sydney')::date`;
  if (q.series === 'spend') {
    const [t] = await sql<{ c: number; n: number }[]>`SELECT COALESCE(sum(r.cost_cents),0)::int c, count(*)::int n FROM runs r JOIN work_orders w ON w.id = r.work_order_id WHERE ${day('r.started_at')} BETWEEN ${from} AND ${to} AND (${dept}::text IS NULL OR w.department = ${dept})`;
    total = t!.c; runCount = t!.n;
    runRows = await sql<RunRow[]>`SELECT r.id, w.role, r.model, r.outcome, r.cost_cents, r.started_at, w.case_id FROM runs r JOIN work_orders w ON w.id = r.work_order_id WHERE ${day('r.started_at')} BETWEEN ${from} AND ${to} AND (${dept}::text IS NULL OR w.department = ${dept}) ORDER BY r.cost_cents DESC LIMIT 25`;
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
  const counted = q.series === 'spend' ? runCount : total;
  const period = from === to ? from : `${from} to ${to}`;
  const shown = q.series === 'spend' ? runRows.length : q.series === 'decisions' ? decRows.length : rows.length;
  const figure = def.unit === 'money' ? money(total) : String(total);
  const filters = `${dept ? deptName(dept) : 'All departments'} · ${period}`;
  const summary = html`${stats(kpi(def.label, figure, filters))}
    ${total === 0 ? callout(html`<p>Nothing recorded for this period and filter. Nothing is estimated.</p>`, 'info', 'info') : callout(html`<p><strong>${figure}</strong> ${def.unit === 'money' ? 'of model spend' : def.label.toLowerCase()} for ${filters}, rebuilt from ${shown < counted ? 'the underlying records' : plural(shown, 'record')} below.</p>`, 'info', 'chart')}`;
  const list = q.series === 'spend'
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
/**
 * Command-menu results. Every hit is filtered by whether the role may open its path, restricted cases are invisible to
 * roles other than the founder (not even a masked row, so counts and existence do not leak), and queries are bound parameters.
 */
export async function searchAll(sql: Sql, s: Session, q: string): Promise<SearchHit[]> {
  const term = q.trim().slice(0, 80); const like = `%${term.replace(/[\\%_]/g, '\\$&')}%`; const founder = s.role === 'founder';
  const hits: SearchHit[] = [];
  const pending = await sql<{ id: string; title: string }[]>`SELECT id, title FROM decisions WHERE status = 'pending' AND (${term} = '' OR title ILIKE ${like}) ORDER BY created_at DESC LIMIT 5`;
  hits.push(...pending.map((d) => ({ label: d.title, href: `/decisions/${d.id}`, group: 'Decisions waiting' })));
  if (term.length >= 2) {
    const cases = await sql<{ id: string; title: string; status: string; department: string }[]>`SELECT id, title, status, department FROM cases WHERE (title ILIKE ${like} OR id::text LIKE ${term.toLowerCase().replace(/[\\%_]/g, '') + '%'}) AND (${founder} OR sensitivity <> 'restricted') ORDER BY closed_at NULLS FIRST, created_at DESC LIMIT 8`;
    hits.push(...cases.map((c) => ({ label: c.title, href: `/work/${c.id}`, group: 'Cases', hint: `${deptName(c.department)} · ${humanize(c.status)}` })));
    const past = await sql<{ id: string; title: string; status: string }[]>`SELECT id, title, status FROM decisions WHERE status <> 'pending' AND title ILIKE ${like} ORDER BY created_at DESC LIMIT 4`;
    hits.push(...past.map((d) => ({ label: d.title, href: `/decisions/${d.id}`, group: 'Decisions', hint: humanize(d.status) })));
    const pols = await sql<{ id: string; name: string; status: string }[]>`SELECT id, name, status FROM policies WHERE name ILIKE ${like} ORDER BY name LIMIT 4`;
    hits.push(...pols.map((p) => ({ label: p.name, href: `/records/policy/${p.id}`, group: 'Policies', hint: humanize(p.status) })));
    hits.push(...DEPARTMENTS.filter((d) => d.name.toLowerCase().includes(term.toLowerCase())).map((d) => ({ label: `${d.name} department record`, href: `/records/department/${d.id}`, group: 'Department records' })));
  }
  return hits.filter((h) => canOpen(s.role, h.href.split(/[?#]/)[0]!));
}
