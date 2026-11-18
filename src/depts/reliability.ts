import type { DeptModule } from './types.ts';
import type { Sql } from '../db.ts';
import { html, raw, section, kpi, stats, table, badge, emptyState, inspectLink, sourceRecord, humanize, time, avatar, roleTitle, plural, short, type Raw } from '../ui.ts';
import { loadServices, serviceMap, statePill, RAW_ASSETS, type Svc } from './reliability-services.ts';

type Q = Record<string, string | undefined>;
const awaiting = (what: string) => html`<div class="empty" data-state="awaiting_backend"><p><span class="pill t-muted">Awaiting backend</span></p><p>${what}</p></div>`;
const caseLink = (id: string | null, title?: string | null) => id ? inspectLink(`/work/${id}`, title ?? short(id)) : html`<span class="dim">—</span>`;
const wrap = (body: unknown) => html`${RAW_ASSETS}<div class="rel stack-4">${body}</div>`;
const chips = (base: string, key: string, cur: string | undefined, opts: [string, string][], label: string) => html`<nav class="rel-filters" aria-label="${label}">${opts.map(([v, l]) => html`<a class="chip-link" href="${base}${v ? `&${key}=${encodeURIComponent(v)}` : ''}" ${(cur ?? '') === v ? raw('aria-current="true"') : ''}>${l}</a>`)}</nav>`;

interface Inc { id: string; title: string; severity: string; status: string; data: any; next_action: string | null; created_at: Date; closed_at: Date | null }
const incSql = (sql: Sql, open: boolean | null, search: string | null, limit: number) => sql<Inc[]>`SELECT id, title, severity, status, data, next_action, created_at, closed_at FROM cases WHERE kind = 'incident' AND (${open}::boolean IS NULL OR (closed_at IS NULL) = ${open}) AND (${search}::text IS NULL OR title ILIKE ${'%' + (search ?? '') + '%'}) ORDER BY closed_at NULLS FIRST, severity, created_at DESC LIMIT ${limit}`;
const incCard = (i: Inc) => html`<li class="rel-inc"><div>${badge(i.severity)} ${caseLink(i.id, i.title)}</div>
  <dl class="rel-facts"><div><dt>Affected service</dt><dd>${i.data.service ?? html`<span class="dim">Not recorded</span>`}</dd></div><div><dt>Customer impact</dt><dd>${i.data.impact ?? html`<span class="dim">Not recorded</span>`}</dd></div><div><dt>Active</dt><dd>${time(i.created_at)}</dd></div><div><dt>Recovery</dt><dd>${i.next_action ?? html`<span class="dim">No next step recorded</span>`}</dd></div></dl></li>`;
const roster = (rows: { id: string; paused: boolean; active: number }[]) => html`<ul class="rel-agents" role="list">${rows.map((r) => html`<li><a href="/agents/${r.id}">${avatar(r.id, 28)}<span>${roleTitle(r.id)}</span></a><span class="dim">${r.paused ? 'Paused' : r.active ? 'Working' : 'Idle'}</span></li>`)}</ul>`;
const agents = (sql: Sql) => sql<{ id: string; paused: boolean; active: number }[]>`SELECT r.id, r.paused, (SELECT count(*)::int FROM work_orders w WHERE w.role = r.id AND w.status = 'leased') AS active FROM roles r WHERE r.department_id = 'reliability' ORDER BY r.id`;
const drills = (sql: Sql) => sql<{ id: string; status: string; result: any; finished_at: Date | null; created_at: Date }[]>`SELECT id, status, result, finished_at, created_at FROM work_orders WHERE kind = 'reliability.restore_drill' ORDER BY created_at DESC LIMIT 10`;

export const dept: DeptModule = {
  async overview(sql) {
    const [svcs, open, ag, dr, ev] = await Promise.all([loadServices(sql), incSql(sql, true, null, 20), agents(sql), drills(sql),
      sql<{ at: Date; action: string; result: string; case_id: string | null }[]>`SELECT at, action, result, case_id FROM audit WHERE action LIKE 'reliability.%' OR action IN ('emergency.notify','handoff.escalated','tool.integration.pause') ORDER BY at DESC LIMIT 6`]);
    const monitored = svcs.filter((s) => s.state !== 'unknown'); const bad = svcs.filter((s) => s.state === 'degraded' || s.state === 'unavailable');
    const lastDrill = dr.find((d) => d.status === 'succeeded' || d.status === 'failed');
    const rail = html`<aside class="rel-rail stack-4" aria-label="Active incidents">${section('Active incidents', open.length ? html`<ul class="rel-incs" role="list">${open.slice(0, 5).map(incCard)}</ul>` : emptyState('No open incidents.', 'Measured from incident cases; services without monitoring can still be affected.'), open.length ? `${open.length}` : '', { actions: html`<a class="btn btn-sm" href="/departments/reliability?tab=incidents">All incidents</a>` })}
      ${section('Affected services', bad.length ? html`<ul class="rel-incs" role="list">${bad.map((v) => html`<li><span class="strong">${v.name}</span> ${statePill(v.state)}<p class="dim">${v.detail}</p></li>`)}</ul>` : emptyState('No monitored service is degraded or unavailable.', `${plural(svcs.length - monitored.length, 'service')} not monitored.`))}</aside>`;
    return wrap(html`${stats(
      kpi('Monitored services', `${monitored.length} of ${svcs.length}`, 'Services reporting a heartbeat, provider or integration signal', monitored.length < svcs.length ? 'warn' : ''),
      kpi('Open incidents', open.length, open.length ? 'See the rail' : 'None open', open.length ? 'bad' : ''),
      kpi('Degraded or down', bad.length, 'Among monitored services', bad.length ? 'warn' : ''),
      kpi('Last restore drill', lastDrill ? badge(lastDrill.status) : html`<span class="pill t-muted">None yet</span>`, lastDrill ? time(lastDrill.finished_at ?? lastDrill.created_at) : 'Quarterly drill not run'),
      kpi('Uptime, latency, errors', html`<span class="pill t-muted">Awaiting backend</span>`, 'No request metrics are recorded'),
    )}
    <div class="rel-split"><div class="stack-4 rel-main">${serviceMap(svcs)}
      ${section('Recent service events', ev.length ? table(ev, [['When', (e) => time(e.at)], ['Event', (e) => humanize(e.action)], ['Result', (e) => badge(e.result)], ['Incident', (e) => caseLink(e.case_id)]]) : emptyState('No reliability events recorded yet.'))}
      ${section('Reliability agents', roster(ag), html`<a href="/departments/reliability?tab=advisor">Ask the advisor</a>`)}
      ${section('Scheduled maintenance', awaiting('Maintenance windows are not recorded.'))}</div>${rail}</div>`);
  },

  async tab(sql, _s, slug, q: Q): Promise<Raw | null> {
    const base = '/departments/reliability?tab=' + slug;
    if (slug === 'services') {
      const [all, rels] = await Promise.all([loadServices(sql), sql<{ target: string; status: string; created_at: Date }[]>`SELECT DISTINCT ON (target) target, status, created_at FROM releases ORDER BY target, created_at DESC`]);
      const f = q.state; const shown = f ? all.filter((s) => s.state === f) : all;
      const card = (v: Svc) => { const r = v.target ? rels.find((x) => x.target === v.target) : undefined; return html`<article class="rel-card"><header><h3>${v.name}</h3>${statePill(v.state)}</header><p class="dim">${v.group} · ${v.source}</p><p>${v.detail}</p>
        <dl class="rel-facts"><div><dt>Last signal</dt><dd>${time(v.at)}</dd></div><div><dt>Depends on</dt><dd>${v.dependsOn.map((d) => all.find((s) => s.id === d)?.name ?? d).join(', ') || '—'}</dd></div><div><dt>Last deployment</dt><dd>${r ? html`${badge(r.status)} ${time(r.created_at)}` : v.target ? html`<span class="dim">None recorded</span>` : html`<span class="dim">n/a</span>`}</dd></div><div><dt>Request rate, latency, errors</dt><dd><span class="pill t-muted">Awaiting backend</span></dd></div></dl></article>`; };
      return wrap(html`${chips(base, 'state', f, [['', 'All'], ['healthy', 'Operational'], ['degraded', 'Degraded'], ['unavailable', 'Unavailable'], ['unknown', 'Not monitored']], 'Filter by state')}
        ${shown.length ? html`<div class="rel-cards">${shown.map(card)}</div>` : emptyState('No services match.')}`);
    }
    if (slug === 'incidents') {
      const st = q.status; const search = q.q?.trim() || null;
      const [open, archive] = await Promise.all([incSql(sql, true, search, 30), st === 'open' ? Promise.resolve([] as Inc[]) : incSql(sql, false, search, 60)]);
      return wrap(html`<form class="rel-search" method="get" action="/departments/reliability" role="search"><input type="hidden" name="tab" value="incidents"><label class="sr-only" for="inc-q">Search incidents</label><input id="inc-q" type="search" name="q" value="${q.q ?? ''}" placeholder="Search incidents"><button class="btn btn-sm" type="submit">Search</button></form>
        ${chips(base, 'status', st, [['', 'All'], ['open', 'Open only']], 'Filter incidents')}
        ${section('Open incidents', open.length ? html`<ul class="rel-incs" role="list">${open.map((i) => html`${incCard(i)}<li class="rel-timeline">${(i.data.timeline ?? []).length ? sourceRecord(i.data.timeline, `Timeline (${(i.data.timeline ?? []).length})`) : html`<span class="dim">No timeline entries. Recovery owner: ${roleTitle('rel.incident_coord')}</span>`}</li>`)}</ul>` : emptyState('No open incidents.'))}
        ${st === 'open' ? '' : section('Archive', table(archive, [['Severity', (i) => badge(i.severity)], ['Incident', (i) => caseLink(i.id, i.title)], ['Detected', (i) => time(i.created_at)], ['Closed', (i) => time(i.closed_at)], ['Recovery evidence', (i) => i.data.recovery ? sourceRecord(i.data.recovery, 'View') : html`<span class="dim">None</span>`]], 'No closed incidents match.'))}`);
    }
    if (slug === 'performance') {
      const [all, runs] = await Promise.all([loadServices(sql), sql<{ outcome: string | null; n: number }[]>`SELECT outcome, count(*)::int AS n FROM runs WHERE started_at > now() - interval '7 days' GROUP BY outcome ORDER BY n DESC`]);
      const mon = all.filter((s) => s.state !== 'unknown').length;
      return wrap(html`${stats(kpi('Monitoring coverage', `${mon} of ${all.length}`, 'Services with any health signal', mon < all.length ? 'warn' : ''), kpi('Latency, errors, volume', html`<span class="pill t-muted">Awaiting backend</span>`, 'Time series are not collected'))}
        ${section('Latency, error rate and request volume', awaiting('No request metrics, alert thresholds or anomaly detection exist yet. Charts will appear here once a metrics source is connected.'))}
        ${section('AI worker runs, last 7 days', table(runs, [['Outcome', (r) => r.outcome ? badge(r.outcome) : 'Running'], ['Runs', (r) => r.n]], 'No runs in the last 7 days.'), 'Not product performance: the AI workforce only')}
        ${section('Signals by service', table(all, [['Service', (v) => v.name], ['State', (v) => statePill(v.state)], ['Source', (v) => v.source], ['Last signal', (v) => time(v.at)]]))}`);
    }
    if (slug === 'backups-recovery') {
      const [dr, sched] = await Promise.all([drills(sql), sql<{ id: string; workflow: string; cadence: string; enabled: boolean; next_run_at: Date | null; last_run_at: Date | null; last_result: string | null }[]>`SELECT id, workflow, cadence, enabled, next_run_at, last_run_at, last_result FROM schedules WHERE department = 'reliability' ORDER BY id`]);
      return wrap(html`${section('Restore drills', table(dr, [['Result', (d) => badge(d.status)], ['Started', (d) => time(d.created_at)], ['Finished', (d) => time(d.finished_at)], ['Evidence', (d) => d.result ? sourceRecord(d.result, 'View') : html`<span class="dim">None</span>`]], 'No restore drill has run yet.'))}
        ${section('Recovery schedules', table(sched, [['Schedule', (x) => humanize(x.workflow)], ['Cadence', (x) => x.cadence], ['Enabled', (x) => x.enabled ? 'Yes' : html`<span class="pill t-muted">Paused</span>`], ['Last run', (x) => time(x.last_run_at)], ['Next run', (x) => time(x.next_run_at)], ['Last result', (x) => x.last_result ?? '—']], 'No reliability schedules.'))}
        ${section('Backup inventory and recovery targets', awaiting('Backup snapshots, retention and recovery time and point objectives are not recorded.'))}`);
    }
    if (slug === 'runbooks') {
      const [docs, acts] = await Promise.all([
        sql<{ slug: string; title: string; version: number; checked_at: Date }[]>`SELECT DISTINCT ON (slug) slug, title, version, checked_at FROM knowledge WHERE status = 'approved' AND (slug ILIKE '%runbook%' OR title ILIKE '%runbook%') ORDER BY slug, version DESC`,
        sql<{ at: Date; action: string; result: string; case_id: string | null }[]>`SELECT at, action, result, case_id FROM audit WHERE action IN ('emergency.notify','handoff.escalated','tool.campaign.pause','tool.integration.pause') ORDER BY at DESC LIMIT 15`]);
      return wrap(html`${section('Runbooks', docs.length ? table(docs, [['Runbook', (d) => d.title], ['Version', (d) => d.version], ['Last checked', (d) => time(d.checked_at)]]) : html`<div class="empty"><p><span class="pill t-muted">Awaiting backend</span></p><p>No runbook documents exist in the knowledge library. Add articles titled "runbook" and they appear here.</p></div>`)}
        ${section('Automated recovery actions taken', table(acts, [['When', (a) => time(a.at)], ['Action', (a) => humanize(a.action)], ['Result', (a) => badge(a.result)], ['Incident', (a) => caseLink(a.case_id)]], 'No automated recovery action has run.'))}`);
    }
    return null;
  },
};
