import type { DeptModule } from './types.ts';
import type { Sql } from '../db.ts';
import { html, raw, section, kpi, stats, table, badge, emptyState, inspectLink, sourceRecord, humanize, time, avatar, roleTitle, plural, short, safePanel, shared, staleNote, inlineState, type Raw } from '../ui.ts';
import { loadServices, serviceMap, statePill, RAW_ASSETS, type Svc } from './reliability-services.ts';
import { probeSummaries, listMaintenance, latestBackups, listRestoreExercises, listRunbooks } from '../svc/reliability.ts';
import type { ProbeSummary } from '../contracts/reliability.ts';

type Q = Record<string, string | undefined>;
const probeLine = (p: ProbeSummary | undefined) => p && p.samples24h ? html`${p.uptimePct24h}% up${p.avgLatencyMs24h === null ? '' : html`, ${p.avgLatencyMs24h} ms average`} <span class="dim">(24 h, ${p.samples24h} samples)</span>` : inlineState('empty', 'No probe samples recorded');
const mb = (n: number | null) => n === null ? '-' : `${(n / 1048576).toFixed(1)} MB`;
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
    const svcs = shared(() => loadServices(sql)); const open = shared(() => incSql(sql, true, null, 20)); const dr = shared(() => drills(sql)); const probes = shared(() => probeSummaries(sql));
    const [tiles, incidents, affected, map, events, agentsPanel, maint] = await Promise.all([
      safePanel('Key figures', async () => {
        const [sv, op, d, pr] = await Promise.all([svcs(), open(), dr(), probes()]);
        const monitored = sv.filter((s) => s.state !== 'unknown'); const bad = sv.filter((s) => s.state === 'degraded' || s.state === 'unavailable');
        const lastDrill = d.find((x) => x.status === 'succeeded' || x.status === 'failed');
        return stats(
          kpi('Monitored services', `${monitored.length} of ${sv.length}`, 'Services reporting a heartbeat, provider or integration signal', monitored.length < sv.length ? 'warn' : ''),
          kpi('Open incidents', op.length, op.length ? 'See the rail' : 'None open', op.length ? 'bad' : ''),
          kpi('Degraded or down', bad.length, 'Among monitored services', bad.length ? 'warn' : ''),
          kpi('Last restore drill', lastDrill ? badge(lastDrill.status) : html`<span class="pill t-muted">None yet</span>`, lastDrill ? time(lastDrill.finished_at ?? lastDrill.created_at) : 'Quarterly drill not run'),
          kpi('Probe uptime, 24 h', pr.some((p) => p.samples24h) ? `${(pr.reduce((a, p) => a + (p.uptimePct24h ?? 0) * p.samples24h, 0) / pr.reduce((a, p) => a + p.samples24h, 0)).toFixed(2)}%` : html`<span class="pill t-muted">No samples</span>`, pr.length ? `${plural(pr.length, 'probe')} declared` : 'No probes declared yet'),
        );
      }, { id: 'rel-tiles' }),
      safePanel('Active incidents', async () => { const op = await open(); return section('Active incidents', op.length ? html`<ul class="rel-incs" role="list">${op.slice(0, 5).map(incCard)}</ul>` : emptyState('No open incidents.', 'Measured from incident cases; services without monitoring can still be affected.'), op.length ? `${op.length}` : '', { actions: html`<a class="btn btn-sm" href="/departments/reliability?tab=incidents">All incidents</a>` }); }, { id: 'rel-incidents' }),
      safePanel('Affected services', async () => {
        const sv = await svcs(); const monitored = sv.filter((s) => s.state !== 'unknown'); const bad = sv.filter((s) => s.state === 'degraded' || s.state === 'unavailable');
        return section('Affected services', bad.length ? html`<ul class="rel-incs" role="list">${bad.map((v) => html`<li><span class="strong">${v.name}</span> ${statePill(v.state)}<p class="dim">${v.detail}</p></li>`)}</ul>` : emptyState('No monitored service is degraded or unavailable.', `${plural(sv.length - monitored.length, 'service')} not monitored.`));
      }, { id: 'rel-affected' }),
      safePanel('Service health map', async () => serviceMap(await svcs()), { id: 'rel-map', region: 'service-map' }),
      safePanel('Recent service events', async () => { const ev = await sql<{ at: Date; action: string; result: string; case_id: string | null }[]>`SELECT at, action, result, case_id FROM audit WHERE action LIKE 'reliability.%' OR action IN ('emergency.notify','handoff.escalated','tool.integration.pause') ORDER BY at DESC LIMIT 6`;
        return section('Recent service events', ev.length ? table(ev, [['When', (e) => time(e.at)], ['Event', (e) => humanize(e.action)], ['Result', (e) => badge(e.result)], ['Incident', (e) => caseLink(e.case_id)]]) : emptyState('No reliability events recorded yet.')); }, { id: 'rel-events' }),
      safePanel('Reliability agents', async () => section('Reliability agents', roster(await agents(sql)), html`<a href="/departments/reliability?tab=advisor">Ask the advisor</a>`), { id: 'rel-agents' }),
      safePanel('Scheduled maintenance', async () => section('Scheduled maintenance', table(await listMaintenance(sql, 10), [['Window', (m) => m.title], ['Service', (m) => m.service_id ?? 'All'], ['Starts', (m) => time(m.starts_at)], ['Ends', (m) => time(m.ends_at)], ['Status', (m) => badge(m.status)]], 'No maintenance windows scheduled.')), { id: 'rel-maintenance' }),
    ]);
    const rail = html`<aside class="rel-rail stack-4" aria-label="Active incidents">${incidents}
      ${affected}</aside>`;
    return wrap(html`${tiles}
    <div class="rel-split"><div class="stack-4 rel-main">${map}
      ${events}
      ${agentsPanel}
      ${maint}</div>${rail}</div>`);
  },

  async tab(sql, _s, slug, q: Q): Promise<Raw | null> {
    const base = '/departments/reliability?tab=' + slug;
    if (slug === 'services') {
      return wrap(await safePanel('Services', async () => {
        const [all, probes, rels] = await Promise.all([loadServices(sql), probeSummaries(sql), sql<{ target: string; status: string; created_at: Date }[]>`SELECT DISTINCT ON (target) target, status, created_at FROM releases ORDER BY target, created_at DESC`]);
        const f = q.state; const shown = f ? all.filter((s) => s.state === f) : all;
        const card = (v: Svc) => { const r = v.target ? rels.find((x) => x.target === v.target) : undefined; return html`<article class="rel-card"><header><h3>${v.name}</h3>${statePill(v.state)}</header><p class="dim">${v.group} · ${v.source}</p><p>${v.detail}</p>
          <dl class="rel-facts"><div><dt>Last signal</dt><dd>${time(v.at)}</dd></div><div><dt>Depends on</dt><dd>${v.dependsOn.map((d) => all.find((s) => s.id === d)?.name ?? d).join(', ') || '—'}</dd></div><div><dt>Last deployment</dt><dd>${r ? html`${badge(r.status)} ${time(r.created_at)}` : v.target ? html`<span class="dim">None recorded</span>` : html`<span class="dim">n/a</span>`}</dd></div><div><dt>Probe uptime and latency</dt><dd>${probeLine(probes.find((p) => p.serviceId === v.id))}</dd></div></dl></article>`; };
        return html`${chips(base, 'state', f, [['', 'All'], ['healthy', 'Operational'], ['degraded', 'Degraded'], ['unavailable', 'Unavailable'], ['unknown', 'Not monitored']], 'Filter by state')}
          ${shown.length ? html`<div class="rel-cards">${shown.map(card)}</div>` : emptyState('No services match.')}`;
      }, { id: 'rel-services' }));
    }
    if (slug === 'incidents') {
      const st = q.status; const search = q.q?.trim() || null;
      return wrap(html`<form class="rel-search" method="get" action="/departments/reliability" role="search"><input type="hidden" name="tab" value="incidents"><label class="sr-only" for="inc-q">Search incidents</label><input id="inc-q" type="search" name="q" value="${q.q ?? ''}" placeholder="Search incidents"><button class="btn btn-sm" type="submit">Search</button></form>
        ${chips(base, 'status', st, [['', 'All'], ['open', 'Open only']], 'Filter incidents')}
        ${await safePanel('Open incidents', async () => { const open = await incSql(sql, true, search, 30); return section('Open incidents', open.length ? html`<ul class="rel-incs" role="list">${open.map((i) => html`${incCard(i)}<li class="rel-timeline">${(i.data.timeline ?? []).length ? sourceRecord(i.data.timeline, `Timeline (${(i.data.timeline ?? []).length})`) : html`<span class="dim">No timeline entries. Recovery owner: ${roleTitle('rel.incident_coord')}</span>`}</li>`)}</ul>` : emptyState('No open incidents.')); }, { id: 'rel-open-incidents' })}
        ${st === 'open' ? '' : await safePanel('Archive', async () => { const archive = await incSql(sql, false, search, 60); return section('Archive', table(archive, [['Severity', (i) => badge(i.severity)], ['Incident', (i) => caseLink(i.id, i.title)], ['Detected', (i) => time(i.created_at)], ['Closed', (i) => time(i.closed_at)], ['Recovery evidence', (i) => i.data.recovery ? sourceRecord(i.data.recovery, 'View') : html`<span class="dim">None</span>`]], 'No closed incidents match.')); }, { id: 'rel-archive' })}`);
    }
    if (slug === 'performance') {
      const all = shared(() => loadServices(sql)); const probes = shared(() => probeSummaries(sql));
      return wrap(html`${await safePanel('Key figures', async () => { const [a, p] = await Promise.all([all(), probes()]); const mon = a.filter((s) => s.state !== 'unknown').length;
          return stats(kpi('Monitoring coverage', `${mon} of ${a.length}`, 'Services with any health signal', mon < a.length ? 'warn' : ''), kpi('Probes declared', p.length, p.length ? `${p.filter((x) => x.samples24h).length} reported in the last 24 h` : 'None declared', p.length ? '' : 'warn')); }, { id: 'rel-perf-tiles' })}
        ${await safePanel('Probe uptime and latency, last 24 hours', async () => { const [a, p] = await Promise.all([all(), probes()]);
          return section('Probe uptime and latency, last 24 hours', html`${staleNote(p.map((x) => x.lastAt).filter(Boolean).sort((x, y) => +y! - +x!)[0], 60)}${table(p, [['Service', (r) => a.find((v) => v.id === r.serviceId)?.name ?? r.serviceId], ['Probe', (r) => `${r.name} (${r.kind})`], ['Latest', (r) => r.lastAt ? html`${r.lastUp ? badge('ok') : badge('failed')} ${time(r.lastAt)}` : html`<span class="dim">No samples</span>`], ['Uptime', (r) => r.uptimePct24h === null ? '-' : `${r.uptimePct24h}%`], ['Avg latency', (r) => r.avgLatencyMs24h === null ? '-' : `${r.avgLatencyMs24h} ms`], ['Samples', (r) => r.samples24h]], 'No probes declared. Samples need an external prober pointed at a declared probe target.')}`, 'Request-rate and error-rate metrics are not collected'); }, { id: 'rel-probes' })}
        ${await safePanel('AI worker runs, last 7 days', async () => { const runs = await sql<{ outcome: string | null; n: number }[]>`SELECT outcome, count(*)::int AS n FROM runs WHERE started_at > now() - interval '7 days' GROUP BY outcome ORDER BY n DESC`;
          return section('AI worker runs, last 7 days', table(runs, [['Outcome', (r) => r.outcome ? badge(r.outcome) : 'Running'], ['Runs', (r) => r.n]], 'No runs in the last 7 days.'), 'Not product performance: the AI workforce only'); }, { id: 'rel-runs' })}
        ${await safePanel('Signals by service', async () => { const a = await all(); return section('Signals by service', table(a, [['Service', (v) => v.name], ['State', (v) => statePill(v.state)], ['Source', (v) => v.source], ['Last signal', (v) => time(v.at)]])); }, { id: 'rel-signals' })}`);
    }
    if (slug === 'backups-and-recovery') {
      const latestBk = (rows: { takenAt: Date | null }[]) => rows.map((r) => r.takenAt).filter(Boolean).sort((x, y) => +y! - +x!)[0] ?? null;
      return wrap(html`${await safePanel('Restore drills', async () => section('Restore drills', table(await drills(sql), [['Result', (d) => badge(d.status)], ['Started', (d) => time(d.created_at)], ['Finished', (d) => time(d.finished_at)], ['Evidence', (d) => d.result ? sourceRecord(d.result, 'View') : html`<span class="dim">None</span>`]], 'No restore drill has run yet.')), { id: 'rel-drills' })}
        ${await safePanel('Recovery schedules', async () => section('Recovery schedules', table(await sql<{ id: string; workflow: string; cadence: string; enabled: boolean; next_run_at: Date | null; last_run_at: Date | null; last_result: string | null }[]>`SELECT id, workflow, cadence, enabled, next_run_at, last_run_at, last_result FROM schedules WHERE department = 'reliability' ORDER BY id`, [['Schedule', (x) => humanize(x.workflow)], ['Cadence', (x) => x.cadence], ['Enabled', (x) => x.enabled ? 'Yes' : html`<span class="pill t-muted">Paused</span>`], ['Last run', (x) => time(x.last_run_at)], ['Next run', (x) => time(x.next_run_at)], ['Last result', (x) => x.last_result ?? '—']], 'No reliability schedules.')), { id: 'rel-schedules' })}
        ${await safePanel('Backup inventory and recovery targets', async () => { const bk = await latestBackups(sql); return section('Backup inventory and recovery targets', html`${staleNote(latestBk(bk), 26 * 60)}${table(bk, [['System', (b) => b.system], ['Latest backup', (b) => html`${badge(b.status)} ${time(b.takenAt)}`], ['Size', (b) => mb(b.sizeBytes)], ['Location', (b) => b.location], ['Retained until', (b) => time(b.retainUntil)], ['Recovery time target', (b) => b.rtoMinutes === null ? '-' : `${b.rtoMinutes} min`], ['Recovery point target', (b) => b.rpoMinutes === null ? '-' : `${b.rpoMinutes} min`]], 'No backups recorded yet. Nothing here proves a backup exists.')}`); }, { id: 'rel-backups' })}
        ${await safePanel('Restore exercises', async () => section('Restore exercises', table(await listRestoreExercises(sql), [['Result', (e) => badge(e.status)], ['System', (e) => e.system ?? '-'], ['Started', (e) => time(e.started_at)], ['Finished', (e) => time(e.finished_at)], ['Recovery time', (e) => e.rto_actual_ms === null ? '-' : `${Math.round(Number(e.rto_actual_ms) / 1000)} s`]], 'No restore exercises recorded.')), { id: 'rel-restore-ex' })}`);
    }
    if (slug === 'runbooks') {
      return wrap(html`${await safePanel('Runbooks', async () => section('Runbooks', table(await listRunbooks(sql), [['Runbook', (r) => r.title], ['Service', (r) => r.service_id ?? '-'], ['Steps', (r) => r.steps.length], ['Risk', (r) => badge(r.risk)], ['Version', (r) => r.version], ['Last reviewed', (r) => time(r.reviewed_at)], ['Last run request', (r) => time(r.last_request)]], 'No runbooks recorded yet.'), 'Run requests open a founder decision; nothing runs automatically'), { id: 'rel-runbooks' })}
        ${await safePanel('Runbook articles in the knowledge library', async () => { const docs = await sql<{ slug: string; title: string; version: number; checked_at: Date }[]>`SELECT DISTINCT ON (slug) slug, title, version, checked_at FROM knowledge WHERE status = 'approved' AND (slug ILIKE '%runbook%' OR title ILIKE '%runbook%') ORDER BY slug, version DESC`;
          return section('Runbook articles in the knowledge library', docs.length ? table(docs, [['Runbook', (d) => d.title], ['Version', (d) => d.version], ['Last checked', (d) => time(d.checked_at)]]) : emptyState('No runbook articles in the knowledge library.')); }, { id: 'rel-runbook-articles' })}
        ${await safePanel('Automated recovery actions taken', async () => { const acts = await sql<{ at: Date; action: string; result: string; case_id: string | null }[]>`SELECT at, action, result, case_id FROM audit WHERE action IN ('emergency.notify','handoff.escalated','tool.campaign.pause','tool.integration.pause') ORDER BY at DESC LIMIT 15`;
          return section('Automated recovery actions taken', table(acts, [['When', (a) => time(a.at)], ['Action', (a) => humanize(a.action)], ['Result', (a) => badge(a.result)], ['Incident', (a) => caseLink(a.case_id)]], 'No automated recovery action has run.')); }, { id: 'rel-recovery-actions' })}`);
    }
    return null;
  },
};
