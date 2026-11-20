import type { DeptModule } from './types.ts';
import type { Sql } from '../db.ts';
import type { Session } from '../auth.ts';
import { html, raw, section, kpi, stats, table, badge, emptyState, inspectLink, humanize, time, deptDot, deptName, meter, plural, safePanel, shared, type Raw } from '../ui.ts';
import { objectivePlan, listBriefings } from '../svc/executive.ts';
import { notice, bform, field, hidden, sel } from '../svc/b-ui.ts';

/**
 * Executive workspace. The dominant visual is the company-objective roadmap: a swimlane matrix of owning department by status,
 * built from the objectives table. Target dates, percent complete, milestones, dependencies and stored briefings come from the Backend B
 * tables; where none has been entered the panel says "no records yet" instead of drawing an invented plan.
 */
interface Obj { id: string; title: string; detail: string; status: string; owner_dept: string | null; approved_by: string | null; created_at: Date; start_date: string | null }
interface Dec { id: string; title: string; kind: string; impact: string; status: string; owner: string; requested_by: string; expires_at: Date; decided_by: string | null; decided_at: Date | null; note: string | null; created_at: Date }
const css = raw('<link rel="stylesheet" href="/assets/dept-executive.css"><script src="/assets/dept-executive.js" defer></script>');
const STATUSES = ['proposed', 'approved', 'done', 'dropped'];
const noRecords = (what: string) => html`<p class="dim">No records yet. ${what}</p>`;

const objectives = (sql: Sql) => sql<Obj[]>`SELECT id, title, detail, status, owner_dept, approved_by, created_at, start_date::text FROM objectives ORDER BY created_at DESC LIMIT 200`;
const decisions = (sql: Sql) => sql<Dec[]>`SELECT id, title, kind, impact, status, owner, requested_by, expires_at, decided_by, decided_at, note, created_at FROM decisions ORDER BY (status = 'pending') DESC, COALESCE(decided_at, created_at) DESC LIMIT 100`;
const decLink = (d: { id: string; title: string }) => html`<a href="/decisions#${d.id}">${d.title}</a>`;
const actorOf = (s: Session) => ({ userId: s.userId, role: s.role });
type Plan = Awaited<ReturnType<typeof objectivePlan>>;
const founderOnly = (s: Session) => s.role === 'founder';

function roadmap(objs: Obj[]): Raw {
  if (!objs.length) return emptyState('No company objectives recorded.', 'Objectives are proposed by agents and approved by you.');
  const depts = [...new Set(objs.map((o) => o.owner_dept ?? ''))].sort();
  return html`<div class="xr-scroll" tabindex="0" role="region" aria-label="Objective roadmap, scrolls sideways on narrow screens"><table class="xr" aria-label="Objectives by owner and status">
    <thead><tr><th scope="col">Owner</th>${STATUSES.map((s) => html`<th scope="col">${badge(s)}</th>`)}</tr></thead>
    <tbody>${depts.map((dp) => html`<tr><th scope="row">${dp ? html`${deptDot(dp)}${deptName(dp)}` : html`<span class="dim">Unassigned</span>`}</th>${STATUSES.map((s) => { const m = objs.filter((o) => (o.owner_dept ?? '') === dp && o.status === s); return html`<td data-label="${humanize(s)}">${m.map((o) => html`<div class="xr-card st-${s}" title="${o.detail}"><span class="xr-title">${o.title}</span><span class="xr-meta">${badge(s)}${o.approved_by ? ` by ${o.approved_by}` : ''}</span></div>`)}</td>`; })}</tr>`)}</tbody></table></div>`;
}
const ownerOf = (d: string | null) => d ? html`${deptDot(d)}${deptName(d)}` : html`<span class="dim">Unassigned</span>`;

const milestoneRows = (plan: Plan) => plan.objectives.flatMap((o) => o.milestones.map((m) => ({ o, m }))).sort((a, b) => a.m.due_on.localeCompare(b.m.due_on));
function milestones(plan: Plan, s: Session, limit = 8): Raw {
  const rows = milestoneRows(plan);
  return rows.length ? html`<ul class="plain">${rows.slice(0, limit).map(({ o, m }) => html`<li>${m.due_on} · <strong>${m.title}</strong> ${m.overdue ? html`<span class="pill t-bad">Overdue</span>` : badge(m.status)} <span class="dim">${o.title}</span>${founderOnly(s) && m.status !== 'done' ? bform(s, 'executive/milestone/status', html`${hidden('id', m.id)}${hidden('status', 'done')}`, 'Mark done', { key: false, cls: 'inline' }) : ''}</li>`)}</ul>${rows.length > limit ? html`<p class="dim">and ${rows.length - limit} more in Company plan.</p>` : ''}` : noRecords('Add a milestone to an objective under Company plan.');
}
function dependencies(plan: Plan): Raw {
  const title = new Map(plan.objectives.map((o) => [o.id, o.title]));
  const rows = plan.objectives.flatMap((o) => o.dependsOn.map((d) => ({ o, d })));
  return rows.length ? html`<ul class="plain">${rows.map(({ o, d }) => html`<li><strong>${o.title}</strong> depends on <strong>${title.get(d.id) ?? 'an objective not listed'}</strong>${d.note ? html` <span class="dim">${d.note}</span>` : ''}</li>`)}</ul>` : noRecords('Link objectives under Company plan.');
}

async function overview(sql: Sql, s: Session): Promise<Raw> {
  const objsQ = shared(() => objectives(sql)); const decsQ = shared(() => decisions(sql)); const planQ = shared(() => objectivePlan(sql, actorOf(s)));
  const [strip, decision, progress, outcomes, roadmapP, mile, deps] = await Promise.all([
    safePanel('Key figures', async () => {
      const [objs, decs] = await Promise.all([objsQ(), decsQ()]);
      const pending = decs.filter((d) => d.status === 'pending');
      const done = objs.filter((o) => o.status === 'done').length; const live = objs.filter((o) => o.status !== 'dropped').length;
      return stats(
        kpi('Objectives in play', objs.filter((o) => o.status === 'approved').length, `${plural(objs.length, 'objective')} recorded in total`),
        kpi('Awaiting approval', objs.filter((o) => o.status === 'proposed').length, 'Proposed, not yet approved by you', objs.some((o) => o.status === 'proposed') ? 'warn' : ''),
        kpi('Decisions waiting', pending.length, pending.length ? 'Across all departments' : 'Nothing is waiting', pending.length ? 'warn' : ''),
        kpi('Completed', `${done} of ${live}`, 'Objectives marked done, excluding dropped'));
    }, { id: 'xr-tiles' }),
    safePanel('Highest-impact decision', async () => {
      const top = (await decsQ()).filter((d) => d.status === 'pending').sort((a, b) => +a.expires_at - +b.expires_at)[0];
      return section('Highest-impact decision', top ? html`<p class="xr-lead">${decLink(top)}</p><p class="hint">${top.impact}</p><p>${badge(top.kind)} <span class="dim">owner ${top.owner} · requested by ${top.requested_by} · expires ${time(top.expires_at)}</span></p><p><a class="btn btn-sm btn-primary" href="/decisions#${top.id}">Review and decide</a></p><p class="hint">Chosen as the pending decision that expires soonest; impact is not scored by the backend.</p>` : emptyState('No decision is waiting for you.'), '', { id: 'xr-decision' });
    }, { id: 'xr-decision' }),
    safePanel('Objective progress', async () => {
      const [objs, plan] = await Promise.all([objsQ(), planQ()]);
      const done = objs.filter((o) => o.status === 'done').length; const live = objs.filter((o) => o.status !== 'dropped').length;
      const withPct = plan.objectives.filter((o) => o.progress_pct != null && !['dropped'].includes(o.status));
      return section('Objective progress', html`<p class="lede">${meter(live ? done / live : 0, 'Objectives completed')} <span>${done} of ${live} done</span></p>${withPct.length ? html`<ul class="plain">${withPct.slice(0, 6).map((o) => html`<li>${o.title} <strong>${o.progress_pct}%</strong>${o.target_date ? html` <span class="dim">target ${o.target_date}${o.overdue ? ' (overdue)' : ''}</span>` : ''}</li>`)}</ul><p class="hint">Percent complete is what you entered, not measured.</p>` : noRecords('Set a target and percent complete on an objective.')}`, '', { id: 'xr-progress' });
    }, { id: 'xr-progress' }),
    safePanel('Recent outcomes', async () => {
      const [objs, decs] = await Promise.all([objsQ(), decsQ()]);
      const recent = [...decs.filter((d) => d.decided_at).slice(0, 4).map((d) => ({ at: d.decided_at!, text: html`${decLink(d)} ${badge(d.status)}` })), ...objs.filter((o) => o.status === 'done' || o.status === 'dropped').slice(0, 3).map((o) => ({ at: o.created_at, text: html`${o.title} ${badge(o.status)}` }))].sort((a, b) => +b.at - +a.at).slice(0, 5);
      return section('Recent outcomes', recent.length ? html`<ul class="plain">${recent.map((r) => html`<li>${r.text} <span class="dim">${time(r.at)}</span></li>`)}</ul>` : emptyState('No outcomes recorded yet.'), '', { id: 'xr-outcomes' });
    }, { id: 'xr-outcomes' }),
    safePanel('Company roadmap', async () => section('Company roadmap', roadmap(await objsQ()), 'Owner by status · from the objectives table', { id: 'xr-roadmap', cls: 'xr-panel' }), { id: 'xr-roadmap' }),
    safePanel('Milestones', async () => section('Milestones', milestones(await planQ(), s), 'Soonest first', { id: 'xr-milestones' }), { id: 'xr-milestones' }),
    safePanel('Cross-department dependencies', async () => section('Cross-department dependencies', dependencies(await planQ()), '', { id: 'xr-deps' }), { id: 'xr-deps' }),
  ]);
  const rail = html`<aside class="xr-rail" aria-label="Executive context">
    ${decision}
    ${progress}
    ${outcomes}
  </aside>`;
  return html`${css}<div class="xo">${strip}<div class="xr-grid"><div>
    ${roadmapP}
    <div class="cols">${mile}
      ${deps}</div></div>${rail}</div></div>`;
}

export const dept: DeptModule = {
  overview: (sql, s) => overview(sql, s),
  tab: async (sql, s, slug, q) => {
    const nt = notice(q);
    if (slug === 'objectives') {
      return html`${css}<div class="xo">${nt}${await safePanel('Objectives', async () => {
        const plan = await objectivePlan(sql, actorOf(s)); const objs = await objectives(sql); const p = new Map(plan.objectives.map((o) => [o.id, o]));
        return section('Objectives', table(objs, [['Objective', (o) => html`<strong>${o.title}</strong>${o.detail ? html`<p class="hint">${o.detail}</p>` : ''}`], ['Owner', (o) => ownerOf(o.owner_dept)], ['Status', (o) => badge(o.status)],
        ['Start', (o) => o.start_date ?? html`<span class="dim">Not set</span>`],
        ['Target', (o) => { const x = p.get(o.id); return x?.target_date ? html`${x.target_date} ${x.overdue ? html`<span class="pill t-bad">Overdue</span>` : ''}` : html`<span class="dim">Not set</span>`; }],
        ['Progress', (o) => { const x = p.get(o.id); return x?.progress_pct != null ? html`${meter(x.progress_pct / 100, `${x.progress_pct}% complete`)} ${x.progress_pct}%` : html`<span class="dim">Not set</span>`; }],
        ['Approved by', (o) => o.approved_by ?? '—'],
        ['', (o) => founderOnly(s) ? html`<details><summary>Set dates</summary><form method="post" action="/objectives/dates" class="stack form-narrow"><input type="hidden" name="csrf" value="${s.csrf}">${hidden('objectiveId', o.id)}<div class="action-row">${field('Start date', html`<input name="startDate" type="date" value="${o.start_date ?? ''}">`)}${field('Target date', html`<input name="targetDate" type="date" value="${p.get(o.id)?.target_date ?? ''}">`)}</div><p class="hint">Bars on the roadmap start at the start date; blank means the roadmap uses the first milestone. Start may not be after target.</p><div><button class="btn btn-sm">Save dates</button></div></form></details><details><summary>Set plan</summary>${bform(s, 'executive/objective-plan', html`${hidden('objectiveId', o.id)}<div class="action-row">${field('Target date', html`<input name="targetDate" type="date" value="${p.get(o.id)?.target_date ?? ''}">`)}${field('Percent complete', html`<input name="progressPct" type="number" min="0" max="100" value="${p.get(o.id)?.progress_pct ?? ''}">`)}</div>${field('Note', html`<input name="progressNote" maxlength="500" value="${p.get(o.id)?.progress_note ?? ''}">`)}`, 'Save', { key: false })}</details>` : '']], 'No objectives recorded.', 'dense'), `${plural(objs.length, 'objective')} · newest first`, { id: 'xo-objectives' });
      }, { id: 'xo-objectives' })}
        ${section('Targets and key results', html`<p class="hint">Target date and percent complete are stored per objective and are entered by you. Key results (measurable targets with current values) are not recorded.</p>`)}</div>`;
    }
    if (slug === 'company-plan') {
      const planQ = shared(() => objectivePlan(sql, actorOf(s)));
      const live = async () => (await planQ()).objectives.filter((o) => o.status !== 'dropped');
      const opts = (objs: Awaited<ReturnType<typeof live>>): [string, string][] => objs.map((o) => [o.id, o.title]);
      return html`${css}<div class="xo">${nt}${await safePanel('Company plan', async () => { const objs = await live();
        return section('Company plan', objs.length ? html`${table(objs.slice().sort((a, b) => (a.target_date ?? '9999').localeCompare(b.target_date ?? '9999')), [['Objective', (o) => html`<strong>${o.title}</strong>`], ['Owner', (o) => ownerOf(o.owner_dept)], ['Status', (o) => badge(o.status)], ['Target', (o) => o.target_date ? html`${o.target_date} ${o.overdue ? html`<span class="pill t-bad">Overdue</span>` : ''}` : html`<span class="dim">Undated</span>`],
        ['Milestones', (o) => o.milestones.length ? html`<ul class="plain">${o.milestones.map((m) => html`<li>${m.due_on} ${m.title} ${m.overdue ? html`<span class="pill t-bad">Overdue</span>` : badge(m.status)}</li>`)}</ul>` : html`<span class="dim">None</span>`],
        ['Depends on', (o) => o.dependsOn.length ? o.dependsOn.map((d) => objs.find((x) => x.id === d.id)?.title ?? 'unlisted').join(', ') : html`<span class="dim">Nothing</span>`]], '', 'dense')}` : emptyState('No objectives to plan.'), 'Dated items you entered; undated objectives sort last', { id: 'xo-plan' }); }, { id: 'xo-plan' })}
        ${founderOnly(s) ? await safePanel('Add a milestone or dependency', async () => { const objs = await live();
          return objs.length ? html`<div class="cols">${section('Add a milestone', bform(s, 'executive/milestone', html`${field('Objective', sel('objectiveId', opts(objs)))}${field('Milestone', html`<input name="title" required maxlength="200">`)}${field('Due', html`<input name="dueOn" type="date" required>`)}`, 'Add milestone'), '', { id: 'xo-add-ms' })}
          ${section('Add a dependency', bform(s, 'executive/dependency', html`${field('Objective', sel('objectiveId', opts(objs)))}${field('Depends on', sel('dependsOnObjectiveId', opts(objs)))}${field('Note', html`<input name="note" maxlength="300">`)}<p class="hint">Loops are refused.</p>`, 'Add dependency', { key: false }), '', { id: 'xo-add-dep' })}</div>` : ''; }, { id: 'xo-add' }) : ''}</div>`;
    }
    if (slug === 'briefings') {
      return html`${css}<div class="xo">${nt}${await safePanel('Daily and weekly briefings', async () => { const bs = await listBriefings(sql, actorOf(s));
        return section('Daily and weekly briefings', html`<p class="hint">A briefing is a stored count of recorded state (decisions, incidents, overdue cases, objectives and milestones) on its date. It contains no model text and is never regenerated retroactively.</p>
        ${bs.length ? html`<ul class="plain xo-decs">${bs.map((b) => html`<li><strong>${humanize(b.kind)} ${b.brief_date}</strong> <span class="dim">${b.headline}</span><p class="hint">Objectives: ${b.body.objectives.approved} approved, ${b.body.objectives.overdue} overdue, ${b.body.objectives.dueSoon} due soon · milestones ${b.body.milestones.overdue} overdue, ${b.body.milestones.dueSoon} due soon.</p></li>`)}</ul>` : noRecords('Store today\'s briefing below.')}
        ${founderOnly(s) ? html`<div class="action-row">${bform(s, 'executive/briefing', hidden('kind', 'daily'), 'Store today\'s daily briefing', { key: false })}${bform(s, 'executive/briefing', hidden('kind', 'weekly'), 'Store this week\'s briefing', { key: false })}</div>` : ''}`, 'Stored, one per kind and day', { id: 'xo-briefs' }); }, { id: 'xo-briefs' })}
        ${await safePanel('Executive records', async () => { const rows = await sql<{ id: string; title: string; status: string; kind: string; created_at: Date }[]>`SELECT id, title, status, kind, created_at FROM cases WHERE department = 'executive' ORDER BY created_at DESC LIMIT 50`;
          return section('Executive records', table(rows, [['Record', (r) => inspectLink(`/work/${r.id}`, r.title)], ['Kind', (r) => humanize(r.kind)], ['Status', (r) => badge(r.status)], ['Dated', (r) => time(r.created_at)]], 'No executive records yet.', 'dense'), 'Cases the executive department has handled', { id: 'xo-briefing' }); }, { id: 'xo-briefing' })}</div>`;
    }
    if (slug === 'decisions') {
      const decsQ = shared(() => decisions(sql));
      return html`${css}<div class="xo">${await safePanel('Waiting for you', async () => { const pend = (await decsQ()).filter((d) => d.status === 'pending');
        return section('Waiting for you', pend.length ? html`<ul class="plain xo-decs">${pend.map((d) => html`<li><strong>${decLink(d)}</strong> ${badge(d.kind)}<p class="hint">${d.impact}</p><p class="dim">Expires ${time(d.expires_at)} · <a href="/decisions#${d.id}">Approve or reject</a></p></li>`)}</ul>` : emptyState('No decision is waiting.'), pend.length ? plural(pend.length, 'decision') : '', { id: 'xo-pending' }); }, { id: 'xo-pending' })}
        ${await safePanel('History', async () => section('History', table((await decsQ()).filter((d) => d.status !== 'pending'), [['Decision', decLink], ['Outcome', (d) => badge(d.status)], ['Decided by', (d) => d.decided_by ?? '—'], ['When', (d) => time(d.decided_at)], ['Note', (d) => d.note ?? '—']], 'No decisions made yet.', 'dense'), 'Newest first', { id: 'xo-history' }), { id: 'xo-history' })}</div>`;
    }
    return null;
  },
};
