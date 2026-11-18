import type { DeptModule } from './types.ts';
import type { Sql } from '../db.ts';

import { html, raw, section, kpi, stats, table, badge, icon, emptyState, inspectLink, sourceRecord, humanize, money, time, plural, roleTitle, deptName, meter, safePanel, shared, inlineState, type Raw } from '../ui.ts';
import type { Session } from '../auth.ts';
import { complaintStates, listDisputes } from '../svc/complaints.ts';
import { COMPLAINT_CATEGORIES } from '../contracts/complaints.ts';
import { notice, bform, hidden } from '../svc/b-ui.ts';
import { awaiting, assets, casesOfKind, median, dur, isLate, volumeChart, type CxCase } from './support-data.ts';

const BASE = '/departments/complaints';
/** Complaint text is customer text: founder only. */
const titleOf = (c: CxCase, founder: boolean) => founder ? c.title : 'Restricted complaint';

/** Stages come from the case status plus the recorded acknowledgement (complaint_state.acknowledged_at). */
type States = Awaited<ReturnType<typeof complaintStates>>;
const catLabel = (c: string | null | undefined) => c ? humanize(c) : 'Uncategorised';
const STAGES = [['received', 'Received'], ['acknowledged', 'Acknowledged'], ['investigating', 'Investigating'], ['proposed', 'Resolution proposed'], ['resolved', 'Resolved']] as const;
type Stage = typeof STAGES[number][0];
const stageOf = (c: CxCase, ack = false): Stage => c.closed_at || ['resolved', 'closed', 'done'].includes(c.status) ? 'resolved'
  : ['recommendation_ready', 'proposed', 'awaiting_founder'].includes(c.status) ? 'proposed' : ['investigating', 'waiting', 'blocked', 'escalated'].includes(c.status) ? 'investigating' : c.status === 'acknowledged' || ack ? 'acknowledged' : 'received';

async function pendingDecisions(sql: Sql, ids: string[]) {
  return sql<{ id: string; case_id: string; title: string; impact: string; kind: string }[]>`SELECT id, case_id, title, impact, kind FROM decisions WHERE status = 'pending' AND case_id = ANY(${ids})`;
}

function pipeline(cases: CxCase[], founder: boolean, st: States, s: Session): Raw {
  return html`<ol class="co-pipe" aria-label="Resolution pipeline">${STAGES.map(([id, name]) => { const g = cases.filter((c) => stageOf(c, !!st.get(c.id)?.acknowledgedAt) === id);
    return html`<li class="co-stage"><header><h3>${name}</h3>${html`<span class="n" aria-label="${plural(g.length, 'case')}">${g.length}</span>`}</header>
      ${g.length ? html`<ul role="list">${g.slice(0, 8).map((c) => html`<li class="co-card ${isLate(c) ? 'is-late' : ''}"><p>${inspectLink(`/work/${c.id}`, titleOf(c, founder))}</p>
        <p class="dim">${roleTitle(c.owner)} · ${catLabel(st.get(c.id)?.category)}</p>${id === 'received' && s.role === 'founder' ? bform(s, 'complaints/acknowledge', hidden('caseId', c.id), 'Acknowledge', { key: false, cls: 'inline' }) : ''}<p class="co-due">${c.closed_at ? html`Closed ${time(c.closed_at)}` : c.deadline ? html`${isLate(c) ? html`<span class="pill t-bad">Overdue</span> ` : 'Due '}${time(c.deadline)}` : html`<span class="dim">No deadline set</span>`}</p></li>`)}${g.length > 8 ? html`<li class="dim">and ${g.length - 8} more in <a href="${BASE}?tab=active-cases">Active Cases</a></li>` : ''}</ul>` : html`<p class="dim co-empty">${id === 'resolved' ? 'None resolved yet' : 'None'}</p>`}</li>`; })}</ol>`;
}

function sla(cases: CxCase[]): Raw {
  const dl = cases.filter((c) => c.deadline);
  const closed = dl.filter((c) => c.closed_at); const met = closed.filter((c) => +new Date(c.closed_at!) <= +new Date(c.deadline!)).length;
  const open = dl.filter((c) => !c.closed_at); const late = open.filter(isLate).length;
  if (!dl.length) return html`<p>${awaiting('No complaint has a recorded deadline, so no SLA can be measured.')}</p>`;
  return html`<dl class="co-sla"><div><dt>Closed on time</dt><dd class="num">${closed.length ? `${met} of ${closed.length}` : '—'}</dd></div><div><dt>Open and overdue</dt><dd class="num">${late} of ${open.length}</dd></div><div><dt>Median time to resolve</dt><dd class="num">${dur(median(cases.filter((c) => c.closed_at).map((c) => +new Date(c.closed_at!) - +new Date(c.created_at))))}</dd></div></dl>
    <p class="hint">Denominator: ${plural(dl.length, 'complaint')} with a deadline. Time to resolve uses closed complaints only.</p>`;
}

const remedy = (c: CxCase) => typeof c.data?.requestedRemedy === 'string' ? humanize(c.data.requestedRemedy) : 'None requested';

function trends(cases: CxCase[]): Raw {
  const wk = Array.from({ length: 8 }, (_, i) => { const end = Date.now() - (7 - i) * 7 * 86400000; return { start: end - 7 * 86400000, end, label: new Date(end).toLocaleDateString('en-AU', { day: 'numeric', month: 'short', timeZone: 'UTC' }) }; });
  const buckets = wk.map((w) => ({ label: `to ${w.label}`, a: cases.filter((c) => +new Date(c.created_at) > w.start && +new Date(c.created_at) <= w.end).length, b: cases.filter((c) => c.closed_at && +new Date(c.closed_at) > w.start && +new Date(c.closed_at) <= w.end).length }));
  return volumeChart(buckets, 'opened', 'resolved', 'Complaints opened and resolved by week, last 8 weeks');
}

const sel_ = (name: string, current: string | null | undefined): Raw => html`<select name="${name}" aria-label="Category">${COMPLAINT_CATEGORIES.map((c) => html`<option value="${c}" ${c === current ? raw('selected') : ''}>${humanize(c)}</option>`)}</select>`;

async function disputes(sql: Sql, s: Session, byId: Map<string, CxCase>, founder: boolean): Promise<Raw> {
  const connected = !!process.env.STRIPE_RESTRICTED_KEY;
  const rows = s.role === 'founder' || s.role === 'accountant' ? await listDisputes(sql, { userId: s.userId, role: s.role }) : [];
  return section('Card disputes and chargebacks', html`
    ${connected ? '' : html`<p>${inlineState('not_connected', html`Stripe: set <code>STRIPE_RESTRICTED_KEY</code> with read access to disputes to sync them. Nothing is listed or counted until then.`)}</p>`}
    ${rows.length ? table(rows, [['Dispute', (d) => html`<code>${d.dispute_ref}</code>`], ['Amount', (d) => money(Number(d.amount_cents))], ['Reason', (d) => humanize(d.reason)], ['Status', (d) => badge(d.status)], ['Evidence due', (d) => d.evidence_due_on ?? '—'],
      ['Complaint', (d) => { const c = d.case_id ? byId.get(d.case_id) : undefined; return c ? inspectLink(`/work/${c.id}`, titleOf(c, founder)) : html`<span class="dim">Not linked</span>`; }]], '', 'num dense') : html`<p class="dim">No records yet.${connected ? ' Sync to import disputes.' : ''}</p>`}
    ${connected && (s.role === 'founder' || s.role === 'accountant') ? bform(s, 'complaints/sync-disputes', '', 'Sync disputes from Stripe', { key: false }) : ''}
    <p class="hint">Read-only: this never contests, accepts or refunds a dispute. A dispute links to a complaint when the complaint cites its payment reference.</p>`, 'Synced from the processor', { id: 'co-disputes' });
}

const catsOf = (cases: CxCase[], st: States) => { const cats = new Map<string, number>(); for (const c of cases) cats.set(catLabel(st.get(c.id)?.category), (cats.get(catLabel(st.get(c.id)?.category)) ?? 0) + 1); return cats; };
const loaders = (sql: Sql) => {
  const C = shared(() => casesOfKind(sql, 'complaint'));
  const ST = shared(async () => complaintStates(sql, (await C()).map((c) => c.id)));
  const DEC = shared(async () => pendingDecisions(sql, (await C()).filter((c) => !c.closed_at).map((c) => c.id)));
  const needs = async () => { const [cases, st, dec] = await Promise.all([C(), ST(), DEC()]); return cases.filter((c) => !c.closed_at && (stageOf(c, !!st.get(c.id)?.acknowledgedAt) === 'proposed' || dec.some((d) => d.case_id === c.id))); };
  return { C, ST, DEC, needs };
};

export const dept: DeptModule = {
  overview: async (sql, s) => {
    const { C, ST, DEC, needs } = loaders(sql);
    const founder = s.role === 'founder';
    const [tiles, pipe, needP, slaP, trend] = await Promise.all([
      safePanel('Key figures', async () => { const [cases, nd] = await Promise.all([C(), needs()]); const open = cases.filter((c) => !c.closed_at);
        return stats(
          kpi('Open', open.length, `of ${plural(cases.length, 'complaint')} on record`),
          kpi('Overdue', open.filter(isLate).length, 'past deadline', open.some(isLate) ? 'bad' : ''),
          kpi('Need a decision', nd.length, 'resolution proposed or decision pending', nd.length ? 'warn' : ''),
          kpi('Resolved', cases.length - open.length, 'closed complaints')); }, { id: 'co-tiles' }),
      safePanel('Resolution pipeline', async () => { const [cases, st] = await Promise.all([C(), ST()]); return section('Resolution pipeline', pipeline(cases, founder, st, s), 'Stage comes from the case status and the recorded acknowledgement', { cls: 'co-pipe-panel' }); }, { id: 'co-pipeline' }),
      safePanel('Needs a decision', async () => { const [nd, dec] = await Promise.all([needs(), DEC()]);
        return section('Needs a decision', nd.length ? html`<ul role="list" class="co-decisions">${nd.map((c) => { const d = dec.filter((x) => x.case_id === c.id); return html`<li><p>${inspectLink(`/work/${c.id}`, titleOf(c, founder))}</p><p class="dim">${c.next_action ?? 'Review the recommendation'}</p>${d.map((x) => html`<p><a href="/decisions#${x.id}">${icon('alert')}${founder ? x.title : 'Decision pending'}</a></p>`)}</li>`; })}</ul>` : emptyState('Nothing waiting on you.')); }, { id: 'co-needs' }),
      safePanel('SLA performance', async () => section('SLA performance', sla(await C())), { id: 'co-sla' }),
      safePanel('Trends', async () => { const [cases, st] = await Promise.all([C(), ST()]); const cats = catsOf(cases, st);
        return section('Trends', html`<div class="cx-pair">${trends(cases)}<div><h3 class="co-h">By category</h3><ul class="cx-cats" role="list">${[...cats.entries()].sort((a, b) => b[1] - a[1]).map(([k, n]) => html`<li><span>${k}</span><span class="n">${n}</span>${meter(n / Math.max(1, cases.length), `${k}: ${n} of ${cases.length} complaints`)}</li>`)}</ul>${cats.size ? '' : emptyState('No complaints recorded.')}</div></div>`, 'Category is set by you on each complaint; the rest show as Uncategorised'); }, { id: 'co-trends' }),
    ]);
    return html`${assets('support')}${assets('complaints')}<div class="stack-4" data-region="dept-overview">${tiles}
      <div class="co-main">${pipe}
        <aside class="co-rail" aria-label="Needs a decision">${needP}
          ${slaP}</aside></div>
      ${trend}</div>`;
  },
  tab: async (sql, s, slug, q) => {
    if (slug === 'advisor' || slug === 'overview') return null;
    const { C, ST } = loaders(sql);
    const nt = notice(q);
    const founder = s.role === 'founder';
    if (slug === 'active-cases') {
      return html`${assets('support')}${assets('complaints')}${nt}${await safePanel('Active cases', async () => {
      const cases = await C(); const st = await ST();
      const open = cases.filter((c) => !c.closed_at);
      const sel = cases.find((c) => c.id === q.c) ?? open[0];
      const list = html`<nav class="cx-list" aria-label="Complaints"><ul role="list">${cases.map((c) => html`<li><a href="${BASE}?tab=active-cases&c=${c.id}" class="cx-item" ${c.id === sel?.id ? raw('aria-current="true"') : ''}><span class="cx-item-title">${titleOf(c, founder)}</span><span class="cx-item-meta">${badge(c.status)} <span class="dim">${time(c.created_at)}</span></span></a></li>`)}</ul></nav>`;
      let detail: Raw = emptyState('No complaints on record.');
      if (sel) {
        const ids = [sel.id, ...(await sql<{ parent_id: string | null }[]>`SELECT parent_id FROM cases WHERE id = ${sel.id}`).map((r) => r.parent_id).filter((x): x is string => !!x)];
        const ev = await sql<{ at: Date; actor: string; kind: string; body: any }[]>`SELECT at, actor, kind, body FROM case_events WHERE case_id = ANY(${ids}) ORDER BY at`;
        const acts = await sql<{ id: string; kind: string; state: string; created_at: Date }[]>`SELECT id, kind, state, created_at FROM actions WHERE case_id = ANY(${ids}) ORDER BY created_at`;
        const erased = typeof sel.data?.erasedAt === 'string';
        detail = html`<div class="co-detail"><header class="cx-thread-head"><h3>${titleOf(sel, founder)}</h3>${badge(sel.status)}</header>
          <dl class="cx-dl"><dt>Acknowledged</dt><dd>${st.get(sel.id)?.acknowledgedAt ? html`${time(st.get(sel.id)!.acknowledgedAt)} <span class="dim">by ${st.get(sel.id)!.acknowledgedBy}</span>` : founder && !sel.closed_at ? bform(s, 'complaints/acknowledge', hidden('caseId', sel.id), 'Record acknowledgement', { key: false, cls: 'inline' }) : html`<span class="dim">Not acknowledged</span>`}</dd><dt>Category</dt><dd>${catLabel(st.get(sel.id)?.category)}${founder ? bform(s, 'complaints/categorise', html`${hidden('caseId', sel.id)}${sel_('category', st.get(sel.id)?.category)}`, 'Set category', { key: false, cls: 'inline' }) : ''}</dd><dt>Owner</dt><dd>${roleTitle(sel.owner)}</dd><dt>Requested remedy</dt><dd>${remedy(sel)}</dd><dt>Deadline</dt><dd>${sel.deadline ? time(sel.deadline) : html`<span class="dim">None set</span>`}</dd><dt>Next step</dt><dd>${sel.next_action ?? '—'}</dd></dl>
          <h4>Chronology</h4>${ev.length ? html`<ol class="timeline">${ev.map((e) => html`<li><span class="tl-dot" aria-hidden="true"></span><div><p><strong>${humanize(e.kind)}</strong> <span class="dim">${roleTitle(e.actor)} · ${time(e.at)}</span></p>${(e.kind === 'customer.message' || e.kind === 'customer.reply') ? (founder && !erased ? html`<blockquote class="quote">${e.body?.text ?? ''}</blockquote>` : html`<p class="dim">Customer text is restricted.</p>`) : ''}</div></li>`)}</ol>` : emptyState('No events recorded.')}
          <h4>Evidence</h4>${founder && !erased ? html`${(sel.data?.refs ?? []).length ? html`<p>Transaction references: ${(sel.data.refs as string[]).map((r) => html`<code>${r}</code> `)}</p>` : html`<p class="dim">No transaction references cited.</p>`}${sourceRecord({ transaction_facts: sel.data?.transaction_facts ?? null, policy_lookup: sel.data?.policy_lookup ?? null, recommendation: sel.data?.recommendation ?? null }, 'Facts, policy and recommendation')}` : emptyState('Evidence is restricted: founder only.')}
          <h4>Communications to the customer</h4>${acts.length ? table(acts, [['When', (a) => time(a.created_at)], ['Kind', (a) => humanize(a.kind.replace('.', ' '))], ['State', (a) => badge(a.state)]]) : emptyState('No messages have been sent for this complaint.')}</div>`;
      }
      return section('Active cases', html`<div class="cx-desk co-desk">${list}<section class="cx-thread">${detail}</section></div>`, 'Chronology includes the originating support case');
      }, { id: 'co-active' })}`;
    }
    if (slug === 'resolutions') {
      return html`${assets('support')}${assets('complaints')}${await safePanel('Resolutions', async () => {
      const cases = await C();
      const dec = await sql<{ id: string; case_id: string; status: string; title: string; kind: string }[]>`SELECT id, case_id, status, title, kind FROM decisions WHERE case_id = ANY(${cases.map((c) => c.id)}) AND kind = 'refund'`;
      const rows = cases.filter((c) => c.data?.recommendation || dec.some((d) => d.case_id === c.id) || typeof c.data?.outcome === 'string');
      return section('Resolutions', table(rows, [
        ['Complaint', (c) => inspectLink(`/work/${c.id}`, titleOf(c, founder))],
        ['Proposed outcome', (c) => founder ? String(c.data?.recommendation ?? '—') : html`<span class="dim">Restricted</span>`],
        ['Remedy decision', (c) => { const d = dec.filter((x) => x.case_id === c.id); return d.length ? d.map((x) => html`<a href="/decisions#${x.id}">${badge(x.status)}</a> `) : html`<span class="dim">None needed</span>`; }],
        ['Final outcome', (c) => typeof c.data?.outcome === 'string' && founder ? c.data.outcome : c.closed_at ? html`Closed ${time(c.closed_at)}` : html`<span class="dim">Open</span>`]],
        'No resolutions proposed yet.'), 'No remedy is offered without an approved policy or your decision'); }, { id: 'co-resolutions' })}`;
    }
    if (slug === 'disputes') {
      return html`${assets('support')}${assets('complaints')}<div class="stack-4">${nt}${await safePanel('Transaction facts requested from Finance', async () => {
        const cases = await C(); const byId = new Map(cases.map((c) => [c.id, c]));
        const hs = await sql<{ id: string; parent_case: string; status: string; deadline: Date; request: any }[]>`SELECT id, parent_case, status, deadline, request FROM handoffs WHERE kind = 'transaction_facts' AND parent_case = ANY(${cases.map((c) => c.id)}) ORDER BY deadline`;
        return section('Transaction facts requested from Finance', table(hs, [
        ['Complaint', (h) => { const c = byId.get(h.parent_case)!; return inspectLink(`/work/${c.id}`, titleOf(c, founder)); }],
        ['References', (h) => (h.request?.refs ?? []).map((r: string) => html`<code>${r}</code> `)],
        ['Status', (h) => badge(h.status)], ['Deadline', (h) => html`${new Date(h.deadline) < new Date() && h.status !== 'completed' ? html`<span class="pill t-bad">Overdue</span> ` : ''}${time(h.deadline)}`]],
        'No complaint has cited a transaction yet.'), 'Facts come from the finance ledger through a handoff'); }, { id: 'co-facts' })}
        ${await safePanel('Card disputes and chargebacks', async () => disputes(sql, s, new Map((await C()).map((c) => [c.id, c])), founder), { id: 'co-disputes' })}</div>`;
    }
    if (slug === 'trends') {
      return html`${assets('support')}${assets('complaints')}<div class="stack-4">${await safePanel('Complaints by week', async () => { const cases = await C(); return section('Complaints by week', cases.length ? trends(cases) : emptyState('No complaints recorded.'), 'Opened and resolved, last 8 weeks'); }, { id: 'co-weekly' })}
        ${await safePanel('Recurring cause by category', async () => { const [cases, st] = await Promise.all([C(), ST()]); const cats = catsOf(cases, st);
          return section('Recurring cause by category', html`<ul class="cx-cats" role="list">${[...cats.entries()].sort((a, b) => b[1] - a[1]).map(([k, n]) => html`<li><span>${k}</span><span class="n">${n}</span>${meter(n / cases.length, `${k}: ${n} of ${cases.length}`)}</li>`)}</ul>`, 'Category is set by you on each complaint; the rest show as Uncategorised'); }, { id: 'co-categories' })}
        ${await safePanel('Corrective work', async () => { const cases = await C(); const ids = [...new Set(cases.map((c) => c.id))];
          const eng = await sql<{ complaint: string; id: string; title: string; status: string; sensitivity: string }[]>`SELECT c.id AS complaint, k.id, k.title, k.status, k.sensitivity FROM cases c JOIN handoffs h ON h.parent_case = c.parent_id JOIN cases k ON k.id = h.child_case WHERE c.id = ANY(${ids}) AND h.to_dept = 'engineering'`;
          return section('Corrective work', table(eng, [['Complaint', (r) => { const c = cases.find((x) => x.id === r.complaint)!; return inspectLink(`/work/${c.id}`, titleOf(c, founder)); }], ['Engineering case', (r) => html`${inspectLink(`/work/${r.id}`, founder || r.sensitivity !== 'restricted' ? r.title : 'Restricted case')} ${badge(r.status)}`], ['Department', () => deptName('engineering')]], 'No complaint is linked to engineering work.'), 'Engineering work handed off from the originating support case'); }, { id: 'co-corrective' })}</div>`;
    }
    return null;
  },
};
