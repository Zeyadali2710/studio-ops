import type { DeptModule } from './types.ts';
import type { Sql } from '../db.ts';
import { html, raw, section, kpi, stats, table, badge, emptyState, inspectLink, humanize, time, deptDot, deptName, meter, plural, type Raw } from '../ui.ts';

/**
 * Executive workspace. The dominant visual is the company-objective roadmap: a swimlane matrix of owning department by status,
 * built from the objectives table. Milestones, dates, progress percentages and cross-department dependencies are not recorded by
 * the backend, so those parts say "Awaiting backend" instead of drawing invented plans.
 */
interface Obj { id: string; title: string; detail: string; status: string; owner_dept: string | null; approved_by: string | null; created_at: Date }
interface Dec { id: string; title: string; kind: string; impact: string; status: string; owner: string; requested_by: string; expires_at: Date; decided_by: string | null; decided_at: Date | null; note: string | null; created_at: Date }
const css = raw('<link rel="stylesheet" href="/assets/dept-executive.css"><script src="/assets/dept-executive.js" defer></script>');
const awaiting = (what: string) => html`<span class="pill t-muted">Awaiting backend</span> <span class="dim">${what}</span>`;
const STATUSES = ['proposed', 'approved', 'done', 'dropped'];

const objectives = (sql: Sql) => sql<Obj[]>`SELECT id, title, detail, status, owner_dept, approved_by, created_at FROM objectives ORDER BY created_at DESC LIMIT 200`;
const decisions = (sql: Sql) => sql<Dec[]>`SELECT id, title, kind, impact, status, owner, requested_by, expires_at, decided_by, decided_at, note, created_at FROM decisions ORDER BY (status = 'pending') DESC, COALESCE(decided_at, created_at) DESC LIMIT 100`;
const decLink = (d: { id: string; title: string }) => html`<a href="/decisions#${d.id}">${d.title}</a>`;

function roadmap(objs: Obj[]): Raw {
  if (!objs.length) return emptyState('No company objectives recorded.', 'Objectives are proposed by agents and approved by you.');
  const depts = [...new Set(objs.map((o) => o.owner_dept ?? ''))].sort();
  return html`<div class="xr-scroll" tabindex="0" role="region" aria-label="Objective roadmap, scrolls sideways on narrow screens"><table class="xr" aria-label="Objectives by owner and status">
    <thead><tr><th scope="col">Owner</th>${STATUSES.map((s) => html`<th scope="col">${badge(s)}</th>`)}</tr></thead>
    <tbody>${depts.map((dp) => html`<tr><th scope="row">${dp ? html`${deptDot(dp)}${deptName(dp)}` : html`<span class="dim">Unassigned</span>`}</th>${STATUSES.map((s) => { const m = objs.filter((o) => (o.owner_dept ?? '') === dp && o.status === s); return html`<td data-label="${humanize(s)}">${m.map((o) => html`<div class="xr-card st-${s}" title="${o.detail}"><span class="xr-title">${o.title}</span><span class="xr-meta">${badge(s)}${o.approved_by ? ` by ${o.approved_by}` : ''}</span></div>`)}</td>`; })}</tr>`)}</tbody></table></div>`;
}
const ownerOf = (d: string | null) => d ? html`${deptDot(d)}${deptName(d)}` : html`<span class="dim">Unassigned</span>`;

async function overview(sql: Sql): Promise<Raw> {
  const [objs, decs] = await Promise.all([objectives(sql), decisions(sql)]);
  const pending = decs.filter((d) => d.status === 'pending').sort((a, b) => +a.expires_at - +b.expires_at);
  const top = pending[0];
  const done = objs.filter((o) => o.status === 'done').length; const live = objs.filter((o) => o.status !== 'dropped').length;
  const recent = [...decs.filter((d) => d.decided_at).slice(0, 4).map((d) => ({ at: d.decided_at!, text: html`${decLink(d)} ${badge(d.status)}` })), ...objs.filter((o) => o.status === 'done' || o.status === 'dropped').slice(0, 3).map((o) => ({ at: o.created_at, text: html`${o.title} ${badge(o.status)}` }))].sort((a, b) => +b.at - +a.at).slice(0, 5);
  const strip = stats(
    kpi('Objectives in play', objs.filter((o) => o.status === 'approved').length, `${plural(objs.length, 'objective')} recorded in total`),
    kpi('Awaiting approval', objs.filter((o) => o.status === 'proposed').length, 'Proposed, not yet approved by you', objs.some((o) => o.status === 'proposed') ? 'warn' : ''),
    kpi('Decisions waiting', pending.length, pending.length ? 'Across all departments' : 'Nothing is waiting', pending.length ? 'warn' : ''),
    kpi('Completed', `${done} of ${live}`, 'Objectives marked done, excluding dropped'));
  const rail = html`<aside class="xr-rail" aria-label="Executive context">
    ${section('Highest-impact decision', top ? html`<p class="xr-lead">${decLink(top)}</p><p class="hint">${top.impact}</p><p>${badge(top.kind)} <span class="dim">owner ${top.owner} · requested by ${top.requested_by} · expires ${time(top.expires_at)}</span></p><p><a class="btn btn-sm btn-primary" href="/decisions#${top.id}">Review and decide</a></p><p class="hint">Chosen as the pending decision that expires soonest; impact is not scored by the backend.</p>` : emptyState('No decision is waiting for you.'), '', { id: 'xr-decision' })}
    ${section('Objective progress', html`<p class="lede">${meter(live ? done / live : 0, 'Objectives completed')} <span>${done} of ${live} done</span></p><p>${awaiting('Per-objective percent complete, owners and target dates are not recorded.')}</p>`, '', { id: 'xr-progress' })}
    ${section('Recent outcomes', recent.length ? html`<ul class="plain">${recent.map((r) => html`<li>${r.text} <span class="dim">${time(r.at)}</span></li>`)}</ul>` : emptyState('No outcomes recorded yet.'), '', { id: 'xr-outcomes' })}
  </aside>`;
  return html`${css}<div class="xo">${strip}<div class="xr-grid"><div>
    ${section('Company roadmap', roadmap(objs), 'Owner by status · from the objectives table', { id: 'xr-roadmap', cls: 'xr-panel' })}
    <div class="cols">${section('Milestones', html`<p>${awaiting('No milestone records or dates exist, so no timeline is drawn.')}</p>`, '', { id: 'xr-milestones' })}
      ${section('Cross-department dependencies', html`<p>${awaiting('Objectives do not record which departments they depend on.')}</p>`, '', { id: 'xr-deps' })}</div></div>${rail}</div></div>`;
}

export const dept: DeptModule = {
  overview: (sql) => overview(sql),
  tab: async (sql, _s, slug) => {
    if (slug === 'objectives') {
      const objs = await objectives(sql);
      return html`${css}<div class="xo">${section('Objectives', table(objs, [['Objective', (o) => html`<strong>${o.title}</strong>${o.detail ? html`<p class="hint">${o.detail}</p>` : ''}`], ['Owner', (o) => ownerOf(o.owner_dept)], ['Status', (o) => badge(o.status)], ['Approved by', (o) => o.approved_by ?? '—'], ['Created', (o) => time(o.created_at)]], 'No objectives recorded.', 'dense'), `${plural(objs.length, 'objective')} · newest first`, { id: 'xo-objectives' })}
        ${section('Progress, targets and key results', html`<p>${awaiting('The backend stores a title, detail, status and owner only. Targets, key results and percent complete are not recorded.')}</p>`)}</div>`;
    }
    if (slug === 'company-plan') {
      const objs = (await objectives(sql)).filter((o) => o.status !== 'dropped');
      return html`${css}<div class="xo">${section('Company plan', html`<p>${awaiting('No dated plan items, editing or dependencies are stored, so there is no timeline to edit. Objectives are listed undated below.')}</p>${roadmap(objs)}`, 'Undated view', { id: 'xo-plan' })}</div>`;
    }
    if (slug === 'briefings') {
      const rows = await sql<{ id: string; title: string; status: string; kind: string; created_at: Date }[]>`SELECT id, title, status, kind, created_at FROM cases WHERE department = 'executive' ORDER BY created_at DESC LIMIT 50`;
      return html`${css}<div class="xo">${section('Executive records', table(rows, [['Record', (r) => inspectLink(`/work/${r.id}`, r.title)], ['Kind', (r) => humanize(r.kind)], ['Status', (r) => badge(r.status)], ['Dated', (r) => time(r.created_at)]], 'No executive records yet.', 'dense'), 'Each links to its source record', { id: 'xo-briefings' })}
        ${section('Daily and weekly briefings', html`<p>${awaiting('Generated briefings are not stored as documents yet; the records above are the cases the executive department has handled.')}</p>`)}</div>`;
    }
    if (slug === 'decisions') {
      const decs = await decisions(sql); const pend = decs.filter((d) => d.status === 'pending');
      return html`${css}<div class="xo">${section('Waiting for you', pend.length ? html`<ul class="plain xo-decs">${pend.map((d) => html`<li><strong>${decLink(d)}</strong> ${badge(d.kind)}<p class="hint">${d.impact}</p><p class="dim">Expires ${time(d.expires_at)} · <a href="/decisions#${d.id}">Approve or reject</a></p></li>`)}</ul>` : emptyState('No decision is waiting.'), pend.length ? plural(pend.length, 'decision') : '', { id: 'xo-pending' })}
        ${section('History', table(decs.filter((d) => d.status !== 'pending'), [['Decision', decLink], ['Outcome', (d) => badge(d.status)], ['Decided by', (d) => d.decided_by ?? '—'], ['When', (d) => time(d.decided_at)], ['Note', (d) => d.note ?? '—']], 'No decisions made yet.', 'dense'), 'Newest first', { id: 'xo-history' })}</div>`;
    }
    return null;
  },
};
