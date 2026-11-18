import type { DeptModule } from './types.ts';
import type { Sql } from '../db.ts';
import type { Session } from '../auth.ts';
import { listReviews, listDocuments, privacyLog } from '../svc/compliance.ts';
import { html, raw, section, kpi, stats, table, badge, humanize, time, emptyState, callout, inspectLink, icon, plural, form, ago, sourceRecord, inlineState, safePanel, shared, panelState } from '../ui.ts';

/**
 * Legal & Compliance workspace. Real data: obligations, source_snapshots, knowledge (policies/documents), decisions, compliance cases.
 * AI-prepared items are never shown as professionally confirmed; legal determinations stay with the named human.
 */
const CSS = html`<link rel="stylesheet" href="/assets/dept-compliance.css"><script src="/assets/dept-compliance.js" defer></script>`;
const awaiting = (what: string) => inlineState('awaiting_backend', what);
const iso = (d: Date | string | null) => d ? new Date(d).toISOString().slice(0, 10) : null;
const dateOnly = (d: Date | string | null) => iso(d) ?? '—';
const dayDiff = (d: Date | string | null) => d ? Math.round((+new Date(iso(d)!) - Date.parse(iso(new Date())!)) / 86_400_000) : null;

interface Ob { id: string; title: string; jurisdiction: string; source_url: string | null; applicability: string; responsible: string; deadline: Date | null; evidence: string | null; next_review: Date | null; status: string }
const obligations = (sql: Sql) => sql<Ob[]>`SELECT id, title, jurisdiction, source_url, applicability, responsible, deadline, evidence, next_review, status FROM obligations ORDER BY COALESCE(deadline, next_review) NULLS LAST, title`;
const when = (o: Ob) => o.deadline ?? o.next_review;
const hasEvidence = (o: Ob) => !!o.evidence?.trim();

// No category column exists: group by title keywords and say so on screen.
const AREAS: [string, RegExp][] = [['Privacy', /privacy|data|erasure|breach|apps?\b/i], ['Consumer law', /consumer|refund|cancel|acl|unfair|warrant/i], ['Tax', /\btax|gst|bas\b|abn|payroll|super/i], ['Marketing consent', /spam|marketing|consent|unsubscribe|advert/i], ['Contracts', /contract|terms|agreement|licen[cs]e|vendor/i]];
const areaOf = (o: Ob) => AREAS.find(([, re]) => re.test(o.title))?.[0] ?? 'Other';
// Verified = applicability decided AND evidence recorded AND review not overdue. Anything else is incomplete or unassessed.
const stateOf = (o: Ob) => o.applicability === 'undetermined' ? 'unassessed' : hasEvidence(o) && (dayDiff(o.next_review) ?? 0) >= 0 && o.applicability === 'applies' || o.applicability === 'does_not_apply' && hasEvidence(o) ? 'verified' : 'incomplete';
const STATE_LABEL: Record<string, string> = { verified: 'Verified', incomplete: 'Incomplete', unassessed: 'Unassessed' };

function months(obs: Ob[]) {
  const base = new Date(); const out = [];
  for (let m = 0; m < 3; m++) {
    const first = new Date(Date.UTC(base.getUTCFullYear(), base.getUTCMonth() + m, 1)); const y = first.getUTCFullYear(); const mo = first.getUTCMonth();
    const len = new Date(Date.UTC(y, mo + 1, 0)).getUTCDate(); const lead = (first.getUTCDay() + 6) % 7;
    const cells = [...Array(lead).fill(null), ...Array.from({ length: len }, (_, i) => i + 1)];
    out.push(html`<table class="cal-month"><caption>${first.toLocaleDateString('en-AU', { month: 'long', year: 'numeric', timeZone: 'UTC' })}</caption><thead><tr>${['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d) => html`<th scope="col">${d}</th>`)}</tr></thead><tbody>
      ${Array.from({ length: Math.ceil(cells.length / 7) }, (_, r) => html`<tr>${cells.slice(r * 7, r * 7 + 7).map((d) => { if (!d) return html`<td class="blank"></td>`;
        const key = `${y}-${String(mo + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`; const hit = obs.filter((o) => iso(when(o)) === key);
        return hit.length ? html`<td class="has"><a href="#ob-${hit[0]!.id}" aria-label="${key}: ${hit.map((o) => `${o.title} (${o.deadline ? 'deadline' : 'review'})`).join('; ')}"><span>${d}</span><b>${hit.length}</b></a></td>` : html`<td>${d}</td>`; })}</tr>`)}</tbody></table>`);
  }
  return out;
}

async function overview(sql: Sql) {
  const obsQ = shared(() => obligations(sql));
  const dated = async () => (await obsQ()).filter((o) => when(o)).sort((a, b) => +new Date(when(a)!) - +new Date(when(b)!));
  const [tiles, calendar, coverage, waiting, upcomingP] = await Promise.all([
    safePanel('Key figures', async () => {
      const [obs, changes] = await Promise.all([obsQ(), sql<{ changed: boolean }[]>`SELECT changed FROM (SELECT DISTINCT ON (source_url) source_url, changed FROM source_snapshots ORDER BY source_url, fetched_at DESC) x`]);
      const undetermined = obs.filter((o) => o.applicability === 'undetermined'); const overdue = (await dated()).filter((o) => (dayDiff(when(o)) ?? 0) < 0).length;
      return stats(kpi('Obligations tracked', obs.length, 'In the register'), kpi('Applicability undecided', undetermined.length, 'Needs a professional decision', undetermined.length ? 'warn' : ''), kpi('Dated items overdue', overdue, 'Deadline or review date passed', overdue ? 'bad' : ''), kpi('Sources changed', changes.filter((c) => c.changed).length, changes.length ? `Of ${changes.length} sources, latest check` : 'No checks yet'));
    }, { id: 'cmp-tiles' }),
    safePanel('Obligations calendar', async () => { const [obs, dt] = await Promise.all([obsQ(), dated()]);
      return section('Obligations calendar', obs.length ? html`${dt.length ? html`<div class="cal-row" tabindex="0" role="region" aria-label="Three month calendar of obligation dates (scrolls sideways)">${months(dt)}</div><p class="hint">A number marks days with a deadline (or, where none, a review date). The deadlines list is the text alternative.</p>` : emptyState('No obligation has a date yet.')}` : emptyState('No obligations are registered.', awaiting('Nothing is assessed until obligations are added to the register.')), 'Next three months', { id: 'ob-calendar' }); }, { id: 'ob-calendar' }),
    safePanel('Coverage', async () => { const obs = await obsQ();
      const groups = [...AREAS.map(([n]) => n), 'Other'].map((n) => { const g = obs.filter((o) => areaOf(o) === n); return { n, total: g.length, v: g.filter((o) => stateOf(o) === 'verified').length, i: g.filter((o) => stateOf(o) === 'incomplete').length, u: g.filter((o) => stateOf(o) === 'unassessed').length }; }).filter((g) => g.total);
      return section('Coverage', groups.length ? html`<ul class="cov">${groups.map((g) => html`<li><div class="cov-head"><span class="strong">${g.n}</span><span class="dim">${plural(g.total, 'obligation')}</span></div>
      <div class="cov-bar" role="img" aria-label="${g.n}: ${g.v} verified, ${g.i} incomplete, ${g.u} unassessed of ${g.total}">${g.v ? html`<span class="seg v" style="flex:${g.v}">Verified ${g.v}</span>` : ''}${g.i ? html`<span class="seg i" style="flex:${g.i}">Incomplete ${g.i}</span>` : ''}${g.u ? html`<span class="seg u" style="flex:${g.u}">Unassessed ${g.u}</span>` : ''}</div></li>`)}</ul>
      <details class="source"><summary>${icon('chevronRight')}What these segments mean</summary><p>Verified: applicability decided, evidence recorded, review not overdue. Incomplete: decided but evidence missing or review overdue. Unassessed: applicability still undetermined. Unassessed is never counted as compliant.</p><p>No category is stored, so obligations are grouped by words in their titles; Other holds anything unmatched.</p></details>` : emptyState('No coverage to show.'), 'Verified, incomplete and unassessed are kept apart'); }, { id: 'cmp-coverage' }),
    safePanel('Decisions waiting', async () => { const undetermined = (await obsQ()).filter((o) => o.applicability === 'undetermined');
      return section('Decisions waiting', undetermined.length ? table(undetermined, [['Obligation', (o) => html`<a href="#ob-${o.id}">${o.title}</a>`], ['Question', () => 'Does this apply to the studio?'], ['Reviewer', (o) => humanize(o.responsible)], ['Review by', (o) => o.next_review ? html`${dateOnly(o.next_review)} <span class="dim">${ago(o.next_review)}</span>` : '—']]) : emptyState('No undecided applicability.'), 'Determinations stay with the named professional or founder'); }, { id: 'cmp-decisions' }),
    safePanel('Upcoming deadlines', async () => { const upcoming = (await dated()).filter((o) => (dayDiff(when(o)) ?? 0) >= -30).slice(0, 8);
      return section('Upcoming deadlines', upcoming.length ? html`<ol class="cmp-timeline">${upcoming.map((o) => { const d = dayDiff(when(o))!; return html`<li id="ob-${o.id}"><span class="when ${d < 0 ? 'late' : d <= 14 ? 'soon' : ''}">${d < 0 ? `${-d}d overdue` : d === 0 ? 'Today' : `In ${d}d`}</span><div><p class="strong">${o.title}</p><p class="dim">${o.deadline ? 'Deadline' : 'Review'} ${dateOnly(when(o))} · Reviewer: ${humanize(o.responsible)}</p><p class="dim">Evidence needed: ${o.evidence?.trim() ? o.evidence.slice(0, 140) : 'none recorded'}</p></div></li>`; })}</ol>` : emptyState('No upcoming dates.'), 'Soonest first'); }, { id: 'cmp-upcoming' }),
  ]);
  return html`${CSS}<div class="cmp">
  ${tiles}
  <div class="cmp-split"><div class="cmp-main">
    ${calendar}
    ${coverage}
    ${waiting}
  </div>
  <aside class="cmp-rail" aria-label="Upcoming deadlines">
    ${upcomingP}
    ${callout('Nothing here is legal advice. AI-prepared material waits for a human decision.', 'info', 'compliance')}
  </aside></div></div>`;
}

const lines = (b: string) => b.split(/\r?\n/).map((l) => l.trimEnd()).filter(Boolean);
function compare(a: string, b: string) { const A = new Set(lines(a)); const B = new Set(lines(b)); return { removed: lines(a).filter((l) => !B.has(l)), added: lines(b).filter((l) => !A.has(l)) }; }

async function tab(sql: Sql, s: Session, slug: string, q: Record<string, string | undefined>) {
  if (slug === 'obligations') {
    return html`${CSS}<div class="cmp">${await safePanel('Obligations', async () => { const obs = await obligations(sql);
      return section('Obligations', table(obs, [['Obligation', (o) => html`<span class="strong" id="ob-${o.id}">${o.title}</span><div class="dim">${o.jurisdiction}</div>`], ['Owner', (o) => humanize(o.responsible)], ['Applies', (o) => badge(o.applicability)], ['Coverage', (o) => html`<span class="pill cov-${stateOf(o)}">${STATE_LABEL[stateOf(o)]}</span>`], ['Evidence', (o) => hasEvidence(o) ? o.evidence : html`<span class="pill t-muted">None recorded</span>`], ['Source', (o) => o.source_url ? html`<a href="${o.source_url}" rel="noreferrer" target="_blank">Official source ${icon('external')}</a>` : html`<span class="dim">None recorded</span>`], ['Due', (o) => o.deadline ? html`Deadline ${dateOnly(o.deadline)}` : o.next_review ? html`Review ${dateOnly(o.next_review)} <span class="dim">${ago(o.next_review)}</span>` : '—']], 'No obligations registered.'), 'Soonest first'); }, { id: 'cmp-obligations' })}</div>`;
  }
  if (slug === 'policies') {
    return html`${CSS}<div class="cmp">${await safePanel('Policies', async () => {
    const rows = await sql<{ slug: string; version: number; title: string; body: string; status: string; approved_by: string | null; effective_from: Date }[]>`SELECT slug, version, title, body, status, approved_by, effective_from FROM knowledge WHERE kind = 'policy' ORDER BY slug, version DESC`;
    const bySlug = [...new Set(rows.map((r) => r.slug))].map((sl) => rows.filter((r) => r.slug === sl));
    return section('Policies', bySlug.length ? html`<ul class="plain cmp-pol">${bySlug.map((vs) => { const [cur, prev] = vs; const d = prev ? compare(prev.body, cur!.body) : null;
      return html`<li><p><span class="strong">${cur!.title}</span> ${badge(cur!.status)} <span class="dim">v${cur!.version} · effective ${dateOnly(cur!.effective_from)} · ${cur!.approved_by ? `approved by ${cur!.approved_by}` : 'not yet approved'}</span></p>
        ${d ? html`<details class="source"><summary>${icon('chevronRight')}Changes from v${prev!.version} to v${cur!.version}</summary>${d.added.length || d.removed.length ? html`<ul class="diff">${d.removed.map((l) => html`<li class="rm"><span class="sr">Removed: </span>- ${l}</li>`)}${d.added.map((l) => html`<li class="ad"><span class="sr">Added: </span>+ ${l}</li>`)}</ul>` : html`<p class="dim">Wording is identical.</p>`}</details>` : html`<p class="dim">Only one version, nothing to compare.</p>`}</li>`; })}</ul>` : emptyState('No policy documents.'), html`<a href="/compliance?tab=policies">Retention rules</a>`); }, { id: 'cmp-policies' })}</div>`;
  }
  if (slug === 'reviews') {
    const obsQ = shared(() => obligations(sql));
    return html`${CSS}<div class="cmp">${callout('AI can prepare a review. Only a named human can confirm a legal determination, and the two are labelled separately below.', 'info', 'compliance')}
      ${await safePanel('Professional decisions', async () => { const dec = await sql<{ id: string; kind: string; title: string; status: string; requested_by: string; decided_by: string | null; decided_at: Date | null; created_at: Date }[]>`SELECT id, kind, title, status, requested_by, decided_by, decided_at, created_at FROM decisions WHERE kind IN ('legal','refund','finance_exception') ORDER BY (status = 'pending') DESC, created_at DESC LIMIT 40`;
        return section('Professional decisions', table(dec, [['Decision', (d) => html`<a href="/decisions#${d.id}">${d.title}</a><div class="dim">${humanize(d.kind)} · asked ${ago(d.created_at)}</div>`], ['Prepared by', (d) => html`<span class="pill t-info">${icon('cpu')}AI-prepared</span> <span class="dim">${d.requested_by}</span>`], ['Confirmation', (d) => d.status === 'pending' ? html`<span class="pill t-warn">Awaiting human decision</span>` : d.decided_by ? html`<span class="pill t-good">${icon('check')}${d.status === 'approved' ? 'Confirmed' : 'Declined'} by ${d.decided_by}</span> <span class="dim">${ago(d.decided_at)}</span>` : badge(d.status)]], 'No professional decisions recorded.'), html`<a href="/decisions">Decide in Decisions</a>`); }, { id: 'cmp-prof-decisions' })}
      ${await safePanel('Review records', async () => { const revs = await listReviews(sql);
        return section('Review records', revs.length ? table(revs, [['Review', (r) => html`<span class="strong">${r.title}</span><div class="dim">${humanize(r.subject_kind)}</div>`], ['Prepared by', (r) => r.prepared_by_ai ? html`<span class="pill t-info">${icon('cpu')}AI-prepared</span> <span class="dim">${r.prepared_by}</span>` : r.prepared_by], ['Decision', (r) => r.decision ? html`<span class="pill ${r.decision === 'confirmed' ? 't-good' : r.decision === 'declined' ? 't-bad' : 't-warn'}">${humanize(r.decision)} by ${r.decided_by} (${r.decided_role})</span> <span class="dim">${ago(r.decided_at)}</span>` : html`<span class="pill t-warn">Awaiting human decision</span>`]], 'No reviews recorded.') : emptyState('No review records yet.', 'A review is prepared by an AI role or a person; only a signed-in founder or legal user can record the decision.'), plural(revs.length, 'review')); }, { id: 'cmp-review-records' })}
      ${await safePanel('Applicability to decide', async () => { const undecided = (await obsQ()).filter((o) => o.applicability === 'undetermined');
        return section('Applicability to decide', table(undecided, [['Obligation', (o) => o.title], ['Reviewer', (o) => humanize(o.responsible)], ['State', () => html`<span class="pill t-muted">Unassessed</span>`]], 'None waiting.')); }, { id: 'cmp-applicability' })}
      ${await safePanel('Sources changed since last review', async () => { const src = await sql<{ source_url: string; fetched_at: Date }[]>`SELECT source_url, fetched_at FROM (SELECT DISTINCT ON (source_url) source_url, fetched_at, changed FROM source_snapshots ORDER BY source_url, fetched_at DESC) x WHERE changed`;
        return section('Sources changed since last review', table(src, [['Source', (c) => c.source_url.replace(/^https:\/\//, '')], ['Checked', (c) => time(c.fetched_at)], ['State', () => html`<span class="pill t-warn">Needs review</span>`]], 'No source has changed.')); }, { id: 'cmp-sources' })}</div>`;
  }
  if (slug === 'privacy-cases') {
    const isFounder = s.role === 'founder'; // the log is restricted: other roles get no rows and no counts
    const rowsQ = shared(() => sql<{ id: string; kind: string; severity: string; status: string; deadline: Date | null; created_at: Date; erased: boolean }[]>`SELECT id, kind, severity, status, deadline, created_at, (data->>'erasedAt') IS NOT NULL AS erased FROM cases WHERE department = 'compliance' AND (sensitivity = 'restricted' OR kind = 'compliance') AND NOT demo ORDER BY created_at DESC LIMIT 50`);
    return html`${CSS}<div class="cmp">${callout('Restricted, founder-only handling. Customer text is never printed here; open a case to read it under its access rules.', 'warn', 'compliance')}
      ${await safePanel('Privacy cases', async () => { const rows = await rowsQ();
        return section('Privacy cases', table(rows, [['Case', (r) => inspectLink(`/work/${r.id}`, `Restricted ${humanize(r.kind).toLowerCase()} case`)], ['Severity', (r) => badge(r.severity)], ['Status', (r) => badge(r.status)], ['Due', (r) => time(r.deadline)], ['Opened', (r) => time(r.created_at)], ['Customer content', (r) => r.erased ? html`<span class="pill t-good">${icon('check')}Erased</span>` : s.role === 'founder' ? form(s, `/cases/${r.id}/erase`, html`<input name="reason" placeholder="Verified request reason" aria-label="Reason for erasing customer content in case ${r.id.slice(0, 8)}" size="18" required>`, 'Erase', 'btn-sm', { danger: true, confirm: 'Erase the customer content in this case? Identifiers, operational fields and the audit trail remain. This cannot be undone.' }) : html`<span class="dim">Founder only</span>`]], 'No privacy cases recorded.')); }, { id: 'cmp-privacy-cases' })}
      ${isFounder ? await safePanel('Case log', async () => { const rows = await rowsQ(); const logs = await Promise.all(rows.map(async (r) => (await privacyLog(sql, { userId: s.userId, role: s.role }, r.id)) ?? []));
        return section('Case log', logs.some((l) => l.length) ? table(rows.flatMap((r, n) => logs[n]!.map((l) => ({ r, l }))), [['Case', (x) => inspectLink(`/work/${x.r.id}`, `Restricted case ${x.r.id.slice(0, 8)}`)], ['Entry', (x) => humanize(x.l.kind)], ['By', (x) => x.l.actor], ['When', (x) => time(x.l.at)]]) : emptyState('No log entries yet.', 'Entry text stays inside the case; only the kind, person and time are listed here.'), 'Founder only'); }, { id: 'cmp-case-log' }) : section('Case log', panelState('restricted', { detail: 'The privacy case log is visible to the founder only.' }), 'Founder only')}</div>`;
  }
  if (slug === 'documents') {
    const term = (q.q ?? '').trim().slice(0, 80); const like = `%${term.replace(/[%_\\]/g, '\\$&')}%`;
    return html`${CSS}<div class="cmp">${await safePanel('Documents', async () => {
    const rows = await sql<{ slug: string; version: number; title: string; kind: string; classification: string; status: string; approved_by: string | null; effective_from: Date }[]>`SELECT slug, version, title, kind, classification, status, approved_by, effective_from FROM knowledge WHERE ${term ? sql`(title ILIKE ${like} OR slug ILIKE ${like})` : sql`true`} ORDER BY slug, version DESC LIMIT 100`;
    return section('Documents', html`<form method="get" class="doc-search" role="search"><input type="hidden" name="tab" value="documents"><label class="sr" for="doc-q">Search documents by title</label><input id="doc-q" name="q" type="search" value="${term}" placeholder="Search title or reference"><button class="btn" type="submit">Search</button></form>
      ${table(rows, [['Document', (d) => html`<span class="strong">${d.title}</span><div class="dim">${d.slug}</div>`], ['Version', (d) => `v${d.version}`], ['Type', (d) => humanize(d.kind)], ['Access', (d) => html`<span class="pill t-muted">${humanize(d.classification)}</span>`], ['Status', (d) => badge(d.status)], ['Effective', (d) => dateOnly(d.effective_from)], ['Approved by', (d) => d.approved_by ?? '—']], term ? 'No document matches.' : 'No documents yet.')}
      <p class="hint">Versions are immutable. Access follows the classification; per-person access grants are ${awaiting('not recorded (only the four access classes are).')}</p>
      ${await safePanel('Document register', async () => { const reg = await listDocuments(sql, { userId: s.userId, role: s.role }, term);
        return section('Document register', reg.length ? table(reg, [['Document', (d) => html`<span class="strong">${d.title}</span><div class="dim">${d.ref}</div>`], ['Version', (d) => d.current_version ? `v${d.current_version}` : html`<span class="dim">No version stored</span>`], ['Owner', (d) => humanize(d.owner)], ['Access class', (d) => html`<span class="pill t-muted">${humanize(d.access_class)}</span>`], ['Last changed', (d) => time(d.last_changed_at)]], 'No documents registered.') : emptyState('No documents in the register yet.', 'Register a document and add versions through the compliance API.'), plural(reg.length, 'document')); }, { id: 'cmp-register' })}${term ? sourceRecord({ search: term, results: rows.length }, 'Search details') : ''}`, plural(rows.length, 'version')); }, { id: 'cmp-documents' })}</div>`;
  }
  return null;
}
export const dept: DeptModule = { overview: (sql) => overview(sql), tab: (sql, s, slug, q) => tab(sql, s, slug, q) };
void raw;
