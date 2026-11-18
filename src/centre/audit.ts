/**
 * Audit History (E17, redesign-03): a filterable timeline of autonomous and human actions, newest first.
 * Who, what, under which permission (policy), the result, and whether an evidence digest was recorded.
 * Founder-only entries stay masked for other roles through auditVisible; /audit.csv (server.ts) uses the same filters.
 * Append-only: nothing here writes.
 */
import type { Sql } from '../db.ts';
import type { Role } from '../auth.ts';
import { auditVisible, type PageOut } from '../dashboard.ts';
import { html, raw, plural, icon, humanize, roleTitle, time, toneOf, inspectLink, short, panelState, type Raw } from '../ui.ts';

type Q = Record<string, string | undefined>;
interface Row { id: string; at: Date; actor: string; action: string; result: string; policy: string | null; resource: string | null; case_id: string | null; work_order_id: string | null; evidence_digest: string | null }
const PAGE = 300;
const CATEGORIES: [string, string][] = [['tool.', 'Tool calls'], ['decision', 'Decisions'], ['pause', 'Pauses'], ['resume', 'Resumes'], ['integration', 'Integrations'], ['budget', 'Budget'], ['policy', 'Policies'], ['finance', 'Finance']];
const day = (d: Date) => new Date(d).toLocaleDateString('en-AU', { timeZone: 'Australia/Sydney', weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
const dotted = (a: string) => humanize(a.replace(/\./g, ' ').trim());

export async function auditPage(sql: Sql, q: Q, role: Role = 'viewer'): Promise<PageOut> {
  const before = /^\d{1,18}$/.test(q.before ?? '') ? q.before! : null;
  const rows = await sql<Row[]>`
    SELECT id, at, actor, action, result, policy, resource, case_id, work_order_id, evidence_digest FROM audit
     WHERE (${q.actor ?? null}::text IS NULL OR actor ILIKE ${'%' + (q.actor ?? '') + '%'}) AND (${q.action ?? null}::text IS NULL OR action ILIKE ${'%' + (q.action ?? '') + '%'})
       AND (${q.result || null}::text IS NULL OR result = ${q.result || null}) AND (${before}::bigint IS NULL OR id < ${before}::bigint) AND ${auditVisible(sql, role)} ORDER BY id DESC LIMIT ${PAGE}`;
  const filters = Object.entries(q).filter(([k, v]) => v && ['actor', 'action', 'result'].includes(k)) as [string, string][];
  const qs = new URLSearchParams(filters).toString();
  const href = (over: Q) => { const p = new URLSearchParams(filters); for (const [k, v] of Object.entries(over)) v ? p.set(k, v) : p.delete(k); const t = p.toString(); return `/audit${t ? `?${t}` : ''}`; };
  const byResult = new Map<string, number>(); for (const r of rows) byResult.set(r.result, (byResult.get(r.result) ?? 0) + 1);
  const withEvidence = rows.filter((r) => r.evidence_digest).length;

  const groups: { label: string; rows: Row[] }[] = [];
  for (const r of rows) { const l = day(r.at); const g = groups[groups.length - 1]; if (g && g.label === l) g.rows.push(r); else groups.push({ label: l, rows: [r] }); }

  const entry = (r: Row) => html`<li class="au-entry t-${toneOf(r.result)}" id="entry-${r.id}">
    <div class="au-when">${time(r.at)}</div>
    <div class="au-body"><p class="au-what"><span class="strong">${roleTitle(r.actor)}</span> <span class="au-action" title="${r.action}">${dotted(r.action)}</span> <span class="pill t-${toneOf(r.result)}">${humanize(r.result)}</span></p>
      <dl class="au-facts"><div><dt>Permission</dt><dd>${r.policy ? html`<code>${r.policy}</code>` : html`<span class="dim">None recorded</span>`}</dd></div>
        <div><dt>Evidence</dt><dd>${r.evidence_digest ? html`<span class="pill t-good" title="digest ${r.evidence_digest}">${icon('check')}Evidence digest recorded</span> <code>${r.evidence_digest.slice(0, 10)}</code>` : html`<span class="dim">No evidence digest</span>`}</dd></div>
        ${r.resource ? html`<div><dt>Resource</dt><dd><code>${r.resource}</code></dd></div>` : ''}
        ${r.case_id ? html`<div><dt>Case</dt><dd>${inspectLink(`/work/${r.case_id}`, short(r.case_id))}</dd></div>` : ''}
        <div><dt>Entry</dt><dd><code>${r.id}</code>${r.actor !== roleTitle(r.actor) ? html` <span class="dim">${r.actor}</span>` : ''}</dd></div></dl></div></li>`;

  const form = html`<form class="filters" method="get" role="search" aria-label="Search the audit log">
    <label class="field"><span>Actor</span><input name="actor" value="${q.actor ?? ''}" placeholder="e.g. founder"></label><label class="field"><span>Action</span><input name="action" value="${q.action ?? ''}" placeholder="e.g. decision"></label>
    <label class="field"><span>Result</span><input name="result" value="${q.result ?? ''}" placeholder="ok, denied…" size="10"></label><div class="filter-actions"><button class="btn">${icon('search')}Search</button>${qs ? html`<a class="btn btn-ghost" href="/audit">Clear</a>` : ''}</div></form>`;
  const chips = html`<div class="au-chips" role="group" aria-label="Quick filters by kind of action"><span class="dim">Kind</span>${CATEGORIES.map(([v, l]) => html`<a class="chip-link" href="${href({ action: q.action === v ? undefined : v })}" ${q.action === v ? raw('aria-current="true"') : ''}>${l}</a>`)}
    <span class="dim">Result</span>${['ok', 'denied', 'failed'].map((v) => html`<a class="chip-link" href="${href({ result: q.result === v ? undefined : v })}" ${q.result === v ? raw('aria-current="true"') : ''}>${humanize(v)}</a>`)}</div>`;
  const strip: Raw = rows.length ? html`<ul class="au-strip" aria-label="Summary of the entries shown"><li><span class="au-n">${rows.length}</span><span class="dim">shown</span></li>${[...byResult].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([k, n]) => html`<li class="t-${toneOf(k)}"><span class="au-n">${n}</span><span class="dim">${humanize(k)}</span></li>`)}<li><span class="au-n">${withEvidence}</span><span class="dim">with evidence digest</span></li></ul>` : html``;
  const timeline = rows.length ? html`${groups.map((g) => html`<section class="panel au-day" aria-label="${g.label}"><header class="panel-head"><h2>${g.label}</h2><span class="meta">${plural(g.rows.length, 'entry', 'entries')}</span></header><ol class="au-list">${g.rows.map(entry)}</ol></section>`)}
    ${rows.length === PAGE ? html`<p class="au-more"><a class="btn" href="${href({ before: rows[rows.length - 1]!.id })}">Older entries</a></p>` : ''}`
    : html`<section class="panel">${panelState('empty', { title: 'No entries match', detail: qs ? 'No audit entry matches these filters. Clear a filter to see more.' : 'Nothing has been recorded yet.' })}</section>`;

  return { subtitle: `${rows.length === PAGE ? `Latest ${PAGE} entries` : plural(rows.length, 'entry', 'entries')}${qs ? ' matching your filters' : ''}${before ? ' before the selected entry' : ''}. The log is append-only.`,
    actions: html`<a class="btn" href="/audit.csv?${qs}" download>${icon('arrowDown')}Export CSV</a>`,
    body: html`<link rel="stylesheet" href="/assets/settings.css"><div class="audit-page">${form}${chips}${strip}${timeline}</div>` };
}
