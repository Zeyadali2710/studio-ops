import type { DeptModule } from './types.ts';
import type { Sql } from '../db.ts';
import { listFindings, listVulnerabilities, listAccessReviews, latestReviews, scannerSources, scannersLastRun } from '../svc/security.ts';
import { html, raw, section, kpi, stats, table, badge, humanize, time, emptyState, callout, inspectLink, icon, roleTitle, plural, safePanel, shared } from '../ui.ts';

/**
 * Security workspace. Real data: security cases (findings), their events, work runs, integrations, users, roles, policies.
 * Scanner, vulnerability and access-review tables exist but stay empty until something records into them; empty means not assessed, absence of a finding is never "secure".
 */
const link = (id: string, t: string) => inspectLink(`/work/${id}`, t);
const SEV = ['P0', 'P1', 'P2', 'P3'] as const;
const SEV_LABEL: Record<string, string> = { P0: 'Critical', P1: 'High', P2: 'Medium', P3: 'Low' };
const WEIGHT: Record<string, number> = { P0: 8, P1: 4, P2: 2, P3: 1 };
const CSS = html`<link rel="stylesheet" href="/assets/dept-security.css"><script src="/assets/dept-security.js" defer></script>`;

interface Finding { id: string; title: string; severity: string; status: string; sensitivity: string; owner: string; next_action: string | null; deadline: Date | null; created_at: Date; closed_at: Date | null; kind: string; area: string | null; system: string | null }
const findings = (sql: Sql) => sql<Finding[]>`SELECT id, title, severity, status, sensitivity, owner, next_action, deadline, created_at, closed_at, kind, data->>'area' AS area, data->>'system' AS system
  FROM cases WHERE (department = 'security' OR kind = 'security') AND NOT demo ORDER BY created_at DESC LIMIT 300`;
const open = (f: Finding) => !f.closed_at && !['done', 'rejected', 'closed', 'resolved'].includes(f.status);
// Restricted findings keep their title out of lists (the drawer enforces role masking; lists stay conservative).
const title = (f: Finding) => f.sensitivity === 'restricted' ? `Restricted ${humanize(f.kind).toLowerCase()} finding` : f.title;
const areaOf = (f: Finding) => f.area?.trim() || 'Unclassified';
const score = (f: Finding) => (WEIGHT[f.severity] ?? 1) * 1000 + Math.min(999, Math.floor((Date.now() - +new Date(f.created_at)) / 86_400_000));
const sevPill = (s: string, long = true) => html`<span class="pill sev-pill sev-${s}">${s}${long ? ` ${SEV_LABEL[s] ?? ''}` : ''}</span>`;

function heatmap(items: Finding[]) {
  const count = (a: string, s?: string) => items.filter((f) => areaOf(f) === a && (!s || f.severity === s)).length;
  const areas = [...new Set(items.map(areaOf))].sort((a, b) => count(b) - count(a) || a.localeCompare(b));
  const max = Math.max(1, ...areas.flatMap((a) => SEV.map((s) => count(a, s))));
  if (!areas.length) return emptyState('No unresolved security findings are recorded.', 'That is not proof of safety: no scanner or monitor feeds this workspace yet, so unmonitored areas are unassessed, not clean.');
  return html`<div class="tablewrap"><table class="heat"><caption class="sr">Unresolved findings by area and severity. Select a cell to list the related items below.</caption>
    <thead><tr><th scope="col">Area</th>${SEV.map((s) => html`<th scope="col">${s} ${SEV_LABEL[s]}</th>`)}</tr></thead>
    <tbody>${areas.map((a) => html`<tr><th scope="row">${a}</th>${SEV.map((s) => { const n = count(a, s);
      return n ? html`<td><button type="button" class="heat-cell sev-${s}" style="--i:${Math.round(18 + 62 * n / max)}" data-area="${a}" data-sev="${s}" aria-pressed="false" aria-label="${a}, ${SEV_LABEL[s]} severity: ${plural(n, 'unresolved finding')}"><span class="heat-sev">${s}</span><span class="heat-n">${n}</span></button></td>` : html`<td><span class="heat-zero" aria-label="${a}, ${SEV_LABEL[s]}: none recorded">0</span></td>`; })}</tr>`)}</tbody></table></div>
    <p class="hint" data-heat-status role="status" aria-live="polite">Showing all ${plural(items.length, 'unresolved finding')}.</p>
    <details class="source"><summary>${icon('chevronRight')}How severity is scored, and what is uncertain</summary>
      <p>Severity is the P0 to P3 level set when the finding was opened (Critical, High, Medium, Low). Priority score = severity weight (P0 8, P1 4, P2 2, P3 1) x 1000 plus days open, so a Critical finding always outranks a High one and age breaks ties.</p>
      <p>Uncertainty: the area comes from the finding's recorded area; findings with none are grouped as Unclassified. Severity is not recalculated from exploitability or exposure, and no scanner records exist, so a zero cell means "nothing recorded", not "verified safe".</p></details>
    <ul class="plain sec-items" data-heat-items>${items.map((f) => html`<li data-area="${areaOf(f)}" data-sev="${f.severity}">${sevPill(f.severity)} <span class="strong">${link(f.id, title(f))}</span> <span class="dim">${areaOf(f)} · ${humanize(f.status)} · opened ${time(f.created_at)}</span></li>`)}</ul>`;
}

async function overview(sql: Sql) {
  const allQ = shared(() => findings(sql));
  const openQ = async () => (await allQ()).filter(open);
  const [tiles, heat, timeline, activity, posture, queue, affected] = await Promise.all([
    safePanel('Key figures', async () => {
      const [all, sources, scanned] = await Promise.all([allQ(), scannerSources(sql), scannersLastRun(sql)]); const items = all.filter(open); const crit = items.filter((f) => f.severity === 'P0' || f.severity === 'P1').length;
      return stats(kpi('Unresolved findings', items.length, all.length ? `Of ${all.length} recorded` : 'None recorded', items.length ? 'warn' : ''), kpi('Critical or high', crit, 'P0 and P1, unresolved', crit ? 'bad' : ''), kpi('Scanner sources reporting', sources.length || 'None', (sources.length ? sources.map((x) => x.source).join(', ') : 'No scan or monitor records exist yet') + (scanned ? `. Nightly scan last ran ${time(scanned)}` : '. Nightly scan has not run yet'), sources.length ? '' : 'warn'), kpi('Past deadline', items.filter((f) => f.deadline && +new Date(f.deadline) < Date.now()).length, 'Unresolved findings'));
    }, { id: 'sec-tiles' }),
    safePanel('Risk by area and severity', async () => section('Risk by area and severity', heatmap(await openQ()), 'Unresolved findings only', { id: 'risk-heatmap' }), { id: 'risk-heatmap' }),
    safePanel('Threat timeline', async () => {
      const all = await allQ();
      const days = Array.from({ length: 14 }, (_, i) => { const d = new Date(Date.now() - (13 - i) * 86_400_000).toISOString().slice(0, 10); return { d, n: all.filter((f) => new Date(f.created_at).toISOString().slice(0, 10) === d).length }; });
      const peak = Math.max(1, ...days.map((x) => x.n));
      return section('Threat timeline', html`<ol class="sec-timeline" aria-label="Findings opened per day, last 14 days">${days.map((x) => html`<li><span class="n" aria-hidden="true">${x.n || ''}</span><span class="bar" style="height:${x.n ? Math.max(8, Math.round(x.n / peak * 56)) : 3}px" aria-hidden="true"></span><span class="sr">${x.d}: ${plural(x.n, 'finding')} opened</span><span class="lbl" aria-hidden="true">${x.d.slice(8)}</span></li>`)}</ol><p class="hint">Findings opened, last 14 days. Threat intelligence feeds are not connected.</p>`, 'Last 14 days');
    }, { id: 'sec-timeline' }),
    safePanel('Agent activity', async () => {
      const runs = await sql<{ role: string; kind: string; outcome: string | null; started_at: Date; case_id: string | null }[]>`SELECT w.role, w.kind, r.outcome, r.started_at, w.case_id FROM runs r JOIN work_orders w ON w.id = r.work_order_id WHERE w.department = 'security' ORDER BY r.started_at DESC LIMIT 8`;
      return section('Agent activity', runs.length ? table(runs, [['Agent', (r) => roleTitle(r.role)], ['Task', (r) => humanize(r.kind)], ['Outcome', (r) => badge(r.outcome ?? 'running')], ['Started', (r) => time(r.started_at)], ['Finding', (r) => r.case_id ? link(r.case_id, 'Open') : '—']]) : emptyState('No security agent runs yet.'), 'Latest runs');
    }, { id: 'sec-activity' }),
    safePanel('Posture by system', async () => {
      const [items, integ] = await Promise.all([openQ(), sql<{ id: string; provider: string; environment: string; status: string; paused: boolean; last_success_at: Date | null }[]>`SELECT id, provider, environment, status, paused, last_success_at FROM integrations ORDER BY id`]);
      return section('Posture by system', table(integ, [['System', (i) => html`<span class="strong">${humanize(i.provider)}</span> <span class="dim">${i.environment}</span>`], ['Connection', (i) => badge(i.paused ? 'paused' : i.status)], ['Open findings', (i) => items.filter((f) => f.system === i.id).length], ['Security assessment', () => html`<span class="pill t-muted">Not assessed</span>`], ['Last success', (i) => time(i.last_success_at)]], 'No integrations registered.'), 'Connected is not the same as assessed');
    }, { id: 'sec-posture' }),
    safePanel('Remediation queue', async () => { const ranked = [...await openQ()].sort((a, b) => score(b) - score(a));
      return section('Remediation queue', ranked.length ? html`<ol class="sec-queue">${ranked.slice(0, 8).map((f) => html`<li>${sevPill(f.severity, false)}<div><p class="strong">${link(f.id, title(f))}</p><p class="dim">${f.next_action ?? 'No next action recorded'}</p></div></li>`)}</ol>` : emptyState('Nothing to remediate.', 'Only findings that were recorded appear here.'), 'Highest score first'); }, { id: 'sec-queue' }),
    safePanel('Affected systems', async () => { const ranked = [...await openQ()].sort((a, b) => score(b) - score(a));
      return section('Affected systems', ranked.length ? html`<ul class="plain">${[...new Set(ranked.map((f) => f.system ?? areaOf(f)))].slice(0, 8).map((s) => html`<li><span class="strong">${humanize(s)}</span> <span class="dim">${plural(ranked.filter((f) => (f.system ?? areaOf(f)) === s).length, 'finding')}</span></li>`)}</ul>` : emptyState('No affected systems.')); }, { id: 'sec-affected' }),
  ]);
  return html`${CSS}<div class="sec">
  ${tiles}
  <div class="sec-split"><div class="sec-main">
    ${heat}
    ${timeline}
    ${activity}
    ${posture}
  </div>
  <aside class="sec-rail" aria-label="Remediation and affected systems">
    ${queue}
    ${affected}
    ${callout('Risk scoring is by recorded severity only. Systems with no scanner are unassessed.', 'warn', 'alert')}
  </aside></div></div>`;
}

async function tab(sql: Sql, role: string, slug: string, q: Record<string, string | undefined>) {
  if (slug === 'findings') {
    const st = q.status === 'resolved' ? 'resolved' : 'open';
    return html`${CSS}<div class="sec">${await safePanel('Findings', async () => { const all = await findings(sql); const rows = all.filter((f) => open(f) === (st === 'open'));
      return section('Findings', html`<nav class="tabs" aria-label="Finding state"><a class="tab" href="?tab=findings" ${st === 'open' ? raw('aria-current="page"') : ''}>Unresolved</a><a class="tab" href="?tab=findings&status=resolved" ${st === 'resolved' ? raw('aria-current="page"') : ''}>Resolved</a></nav>${table(rows, [['Finding', (f) => html`<span class="strong">${link(f.id, title(f))}</span><div class="dim">${areaOf(f)}</div>`], ['Severity', (f) => sevPill(f.severity)], ['Status', (f) => badge(f.status)], ['Owner', (f) => roleTitle(f.owner)], ['Next step', (f) => f.next_action ?? '—'], ['Due', (f) => time(f.deadline)], ['Opened', (f) => time(f.created_at)]], 'No findings recorded here.')}`, `${rows.length} shown`); }, { id: 'sec-findings' })}
      ${await safePanel('Scanner findings', async () => { const scan = await listFindings(sql, role, st === 'resolved');
        return section('Scanner findings', table(scan, [['Finding', (f) => html`<span class="strong">${f.caseId ? link(f.caseId, f.title) : f.title}</span><div class="dim">${f.area ?? 'Unclassified'} · ${f.source}</div>`], ['Severity', (f) => sevPill(f.severity)], ['Status', (f) => badge(f.status)], ['System', (f) => f.system ? humanize(f.system) : '—'], ['Detected', (f) => time(f.detectedAt)]], st === 'open' ? 'No scanner findings recorded. That means nothing has reported, not that nothing is wrong.' : 'No resolved scanner findings.'), 'From scanner and reviewer records'); }, { id: 'sec-scanner' })}</div>`;
  }
  if (slug === 'investigations') {
    return html`${CSS}<div class="sec">${callout('Restricted evidence stays inside its case. This list shows only status and counts; open a case to see evidence under the case drawer role rules.', 'info', 'compliance')}
      ${await safePanel('Investigations', async () => { const rows = await sql<{ id: string; kind: string; severity: string; status: string; sensitivity: string; created_at: Date; events: number; last_at: Date | null }[]>`SELECT c.id, c.kind, c.severity, c.status, c.sensitivity, c.created_at, count(e.id)::int events, max(e.at) last_at FROM cases c LEFT JOIN case_events e ON e.case_id = c.id WHERE (c.department = 'security' OR c.kind = 'security') AND (c.sensitivity = 'restricted' OR c.kind = 'incident') AND NOT c.demo GROUP BY c.id ORDER BY c.created_at DESC LIMIT 50`;
        return section('Investigations', table(rows, [['Investigation', (r) => link(r.id, r.sensitivity === 'restricted' ? `Restricted ${humanize(r.kind).toLowerCase()} investigation` : `${humanize(r.kind)} investigation`)], ['Severity', (r) => sevPill(r.severity, false)], ['Status', (r) => badge(r.status)], ['Evidence boundary', (r) => r.sensitivity === 'restricted' ? html`<span class="pill t-warn">${icon('compliance')}Founder only</span>` : badge(r.sensitivity)], ['Events', (r) => r.events], ['Last activity', (r) => time(r.last_at ?? r.created_at)]], 'No investigations recorded.')); }, { id: 'sec-investigations' })}</div>`;
  }
  if (slug === 'access') {
    const revsQ = shared(() => latestReviews(sql));
    const reviewOf = (revs: Awaited<ReturnType<typeof latestReviews>>, kind: string, id: string) => revs.find((r) => r.subject_kind === kind && r.subject_id === id);
    return html`${CSS}<div class="sec">${await safePanel('Human identities', async () => {
      const [users, revs] = await Promise.all([sql<{ id: string; role: string; created_at: Date; sessions: number }[]>`SELECT u.id, u.role, u.created_at, count(s.id) FILTER (WHERE s.expires_at > now())::int sessions FROM users u LEFT JOIN sessions s ON s.user_id = u.id GROUP BY u.id ORDER BY u.created_at`, revsQ()]);
      return section('Human identities', table(users, [['Identity', (u) => html`<span class="strong">${u.id}</span>`], ['Privilege', (u) => humanize(u.role)], ['Active sessions', (u) => u.sessions], ['Created', (u) => time(u.created_at)], ['Review status', (u) => { const r = reviewOf(revs, 'user', u.id); return r ? html`${badge(r.outcome)} <span class="dim">${time(r.reviewed_at)}</span>` : html`<span class="pill t-muted">Not reviewed</span>`; }]], 'No users.'), 'An identity with no review record is shown as not reviewed'); }, { id: 'sec-identities' })}
      ${await safePanel('Agent privileges', async () => {
        const [roles, revs] = await Promise.all([sql<{ id: string; title: string; tier: string; tools: string[]; paused: boolean }[]>`SELECT id, title, tier, tools, paused FROM roles WHERE cardinality(tools) > 0 ORDER BY id`, revsQ()]);
        return section('Agent privileges', table(roles, [['Agent role', (r) => html`<span class="strong">${r.title}</span> <span class="dim">${r.id}</span>`], ['Tier', (r) => humanize(r.tier)], ['Tools granted', (r) => r.tools.map(humanize).join(', ')], ['State', (r) => badge(r.paused ? 'paused' : 'active')], ['Review status', (r) => { const v = reviewOf(revs, 'agent_role', r.id); return v ? html`${badge(v.outcome)} <span class="dim">${time(v.reviewed_at)}</span>` : html`<span class="pill t-muted">Not reviewed</span>`; }]], 'No agent roles with tools.'), 'From the role registry'); }, { id: 'sec-privileges' })}
      ${await safePanel('Access review history', async () => section('Access review history', table(await listAccessReviews(sql, role), [['Subject', (r) => html`<span class="strong">${r.subjectId}</span> <span class="dim">${humanize(r.subjectKind)}</span>`], ['Outcome', (r) => badge(r.outcome)], ['Reviewer', (r) => r.reviewer], ['Notes', (r) => r.notes ?? html`<span class="dim">Founder only</span>`], ['Reviewed', (r) => time(r.reviewedAt)]], 'No access reviews recorded yet.')), { id: 'sec-review-history' })}</div>`;
  }
  if (slug === 'dependencies') {
    return html`${CSS}<div class="sec">${await safePanel('Dependencies and vulnerabilities', async () => section('Dependencies and vulnerabilities', table(await listVulnerabilities(sql), [['Package', (v) => html`<span class="strong">${v.package}</span> <span class="dim">${v.ecosystem} ${v.installed}</span>`], ['Severity', (v) => sevPill(v.severity)], ['Advisory', (v) => v.advisory], ['Fixed in', (v) => v.fixedIn ?? '—'], ['Repo', (v) => v.repo ?? '—'], ['Status', (v) => badge(v.status)], ['First seen', (v) => time(v.firstSeenAt)]], 'No vulnerabilities recorded. Nothing here means unassessed, not up to date: a dependency scanner has to record its results.'), 'Open and upgrade-planned only'), { id: 'sec-dependencies' })}</div>`;
  }
  if (slug === 'policies') {
    return html`${CSS}<div class="sec">${await safePanel('Agent policies', async () => { const rows = await sql<{ name: string; version: number; status: string; autonomy: string; departments: string[]; approved_by: string | null; expires_at: Date | null; rationale: string }[]>`SELECT name, version, status, autonomy, departments, approved_by, expires_at, rationale FROM policies ORDER BY ('security' = ANY(departments)) DESC, name, version DESC LIMIT 60`;
      return section('Agent policies', table(rows, [['Policy', (p) => html`<span class="strong">${humanize(p.name)}</span> <span class="dim">v${p.version}</span><div class="dim">${p.rationale.slice(0, 140)}</div>`], ['Status', (p) => badge(p.status)], ['Autonomy', (p) => humanize(p.autonomy)], ['Applies to', (p) => p.departments.map(humanize).join(', ')], ['Approved by', (p) => p.approved_by ?? '—'], ['Expires', (p) => time(p.expires_at)]], 'No policies yet.'), html`<a href="/settings?tab=policies">Manage in Settings</a>`); }, { id: 'sec-policies' })}</div>`;
  }
  return null;
}
export const dept: DeptModule = { overview: (sql) => overview(sql), tab: (sql, s, slug, q) => tab(sql, s.role, slug, q) };
