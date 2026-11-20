import type { DeptModule } from './types.ts';
import type { Sql } from '../db.ts';
import type { Session } from '../auth.ts';
import { html, raw, section, kpi, stats, table, badge, icon, avatar, emptyState, callout, inspectLink, humanize, time, plural, roleTitle, deptName, meter, safePanel, shared, type Raw } from '../ui.ts';
import { slaReport, csatSummary, articleStats } from '../svc/support.ts';
import { notice, bform, field, hidden, sel } from '../svc/b-ui.ts';
import { awaiting, assets, casesOfKind, firstReplies, median, dur, isLate, days, dayKey, volumeChart, type CxCase } from './support-data.ts';

const BASE = '/departments/support';
const topic = (c: CxCase) => humanize(c.data?.triage?.category ?? c.data?.topic ?? 'uncategorised');
/** Customer text is for the founder only; every other role sees the category. */
const titleOf = (c: CxCase, founder: boolean) => founder ? c.title : `Restricted ${String(c.data?.topic ?? 'message')}`;

async function load(sql: Sql) {
  const cases = await casesOfKind(sql, 'support');
  const replies = await firstReplies(sql, cases.map((c) => c.id));
  return { cases, replies };
}

function metrics(cases: CxCase[], replies: Map<string, Date>) {
  const open = cases.filter((c) => !c.closed_at);
  const frt = cases.filter((c) => replies.has(c.id)).map((c) => +replies.get(c.id)! - +new Date(c.created_at));
  const res = cases.filter((c) => c.closed_at).map((c) => +new Date(c.closed_at!) - +new Date(c.created_at));
  return { open, late: open.filter(isLate), frt, res };
}

type Csat = Awaited<ReturnType<typeof csatSummary>>;
function kpis(cases: CxCase[], replies: Map<string, Date>, csat: Csat): Raw {
  const m = metrics(cases, replies);
  return stats(
    kpi('Open', m.open.length, `of ${plural(cases.length, 'case')} on record`),
    kpi('Overdue', m.late.length, m.open.length ? `of ${m.open.length} open, past deadline` : 'nothing open', m.late.length ? 'bad' : ''),
    kpi('First response', m.frt.length ? dur(median(m.frt)) : '—', m.frt.length ? `median, ${plural(m.frt.length, 'case')} replied` : 'no replies recorded yet'),
    kpi('Resolution', m.res.length ? dur(median(m.res)) : '—', m.res.length ? `median, ${plural(m.res.length, 'closed case')}` : 'no closed cases yet'),
    kpi('Satisfaction', csat.responses ? `${csat.average} / 5` : raw('<span class="pill t-muted">No ratings yet</span>'), csat.responses ? `average of ${plural(csat.responses, 'recorded rating')}; ${Math.round((csat.satisfiedShare ?? 0) * 100)}% scored 4 or 5` : 'ratings come from survey email links (once the support-csat template is approved and email is configured) or are recorded by hand'));
}

function list(cases: CxCase[], sel: string | undefined, founder: boolean, base: string): Raw {
  return html`<nav class="cx-list" aria-label="Conversations"><ul role="list">${cases.slice(0, 40).map((c) => html`<li><a href="${base}c=${c.id}#thread" class="cx-item" ${c.id === sel ? raw('aria-current="true"') : ''}>
    <span class="cx-item-top"><span class="cx-item-title">${titleOf(c, founder)}</span>${isLate(c) ? html`<span class="pill t-bad">Overdue</span>` : ''}</span>
    <span class="cx-item-meta">${badge(c.status)} ${badge(c.severity)} <span class="dim">${topic(c)} · ${time(c.created_at)}</span></span></a></li>`)}</ul></nav>`;
}

async function context(sql: Sql, s: Session, c: CxCase, replyAt: Date | undefined): Promise<Raw> {
  const founder = s.role === 'founder';
  const hand = await sql<{ id: string; to_dept: string; kind: string; status: string; deadline: Date; child_case: string | null }[]>`SELECT id, to_dept, kind, status, deadline, child_case FROM handoffs WHERE parent_case = ${c.id} ORDER BY created_at`;
  const kidIds = hand.map((h) => h.child_case).filter((x): x is string => !!x);
  const kids = await sql<{ id: string; title: string; status: string; department: string; kind: string; sensitivity: string }[]>`SELECT id, title, status, department, kind, sensitivity FROM cases WHERE id = ANY(${kidIds}) OR parent_id = ${c.id}`;
  const rel = await sql<{ id: string; status: string; environment: string; case_id: string }[]>`SELECT id, status, environment, case_id FROM releases WHERE case_id = ANY(${kids.map((k) => k.id)})`;
  const [rating] = await sql<{ score: number; comment: string }[]>`SELECT score, comment FROM csat_responses WHERE case_id = ${c.id}`;
  return html`<aside class="cx-context" aria-label="Customer and case context">
    <section><h3>Case</h3><dl class="cx-dl"><dt>Status</dt><dd>${badge(c.status)} ${badge(c.severity)}</dd><dt>Topic</dt><dd>${topic(c)}</dd><dt>Opened</dt><dd>${time(c.created_at)}</dd>
      <dt>Assigned agent</dt><dd class="cx-agent">${avatar(c.owner, 24)}<span>${roleTitle(c.owner)}</span></dd>
      <dt>Reply commitment</dt><dd>${c.closed_at ? 'Closed' : c.deadline ? html`${isLate(c) ? 'Overdue, was due ' : 'Acknowledge by '}${time(c.deadline)}` : html`<span class="dim">No deadline set</span>`}</dd>
      <dt>First reply</dt><dd>${replyAt ? html`${time(replyAt)} <span class="dim">(${dur(+replyAt - +new Date(c.created_at))} after opening)</span>` : html`<span class="dim">None recorded</span>`}</dd>
      ${c.next_action ? html`<dt>Next step</dt><dd>${c.next_action}</dd>` : ''}</dl>
      <p>${inspectLink(`/work/${c.id}`, html`${icon('external')}Open full case`)}</p></section>
    <section><h3>Linked engineering and other work</h3>${kids.length ? html`<ol class="chain">${kids.map((k) => html`<li class="chain-node"><p class="chain-rel">${deptName(k.department)} · ${humanize(k.kind)}</p><p>${inspectLink(`/work/${k.id}`, founder || k.sensitivity !== 'restricted' ? k.title : 'Restricted case')} ${badge(k.status)}</p>
        ${rel.filter((r) => r.case_id === k.id).map((r) => html`<p class="dim"><a href="/releases">Release ${r.id.slice(0, 8)}</a> · ${humanize(r.environment)} ${badge(r.status)}</p>`)}</li>`)}</ol>`
      : hand.length ? html`<p class="dim">Handoffs proposed, none accepted yet.</p>` : emptyState('No linked work.')}
      ${hand.length ? html`<ul class="cx-hand">${hand.map((h) => html`<li>${deptName(h.to_dept)} · ${humanize(h.kind)} ${badge(h.status)} <span class="dim">due ${time(h.deadline)}</span></li>`)}</ul>` : ''}</section>
    <section><h3>Satisfaction</h3>${rating ? html`<p><strong>${rating.score} / 5</strong> <span class="dim">${founder && rating.comment ? rating.comment : ''}</span></p>` : c.closed_at && founder ? bform(s, 'support/csat', html`${hidden('caseId', c.id)}${field('Rating given by the customer', sel('score', [['5', '5 (very satisfied)'], ['4', '4'], ['3', '3'], ['2', '2'], ['1', '1 (very dissatisfied)']]))}${field('Comment', html`<input name="comment" maxlength="2000">`)}`, 'Record rating', { key: false }) : html`<p class="dim">${c.closed_at ? 'No rating recorded.' : 'Rating can be recorded once the case is closed.'}</p>`}</section>
    <section><h3>Customer</h3><p class="dim">Identity and contact stay in the case record; no customer profile or history is stored beyond it.</p></section></aside>`;
}

async function thread(sql: Sql, s: Session, c: CxCase | undefined): Promise<Raw> {
  if (!c) return html`<section class="cx-thread" id="thread">${emptyState('No conversation selected.', 'Support requests arrive through the support source; you can also open a case by hand.')}</section>`;
  const founder = s.role === 'founder';
  const ev = await sql<{ at: Date; actor: string; kind: string; body: any }[]>`SELECT at, actor, kind, body FROM case_events WHERE case_id = ${c.id} AND kind IN ('customer.message','customer.reply','reply') ORDER BY at`;
  const pend = await sql<{ id: string; status: string; wait_reason: string | null; input: any }[]>`SELECT id, status, wait_reason, input FROM work_orders WHERE case_id = ${c.id} AND kind = 'support.reply' AND status IN ('queued','waiting','leased')`;
  const dec = await sql<{ id: string; title: string }[]>`SELECT id, title FROM decisions WHERE case_id = ${c.id} AND status = 'pending'`;
  const erased = typeof c.data?.erasedAt === 'string';
  const tpl = (v: unknown) => humanize(String(v ?? 'reply').replace(/@.*/, '').replace(/^support-/, ''));
  const msg = (e: typeof ev[number]) => {
    const mine = e.kind === 'reply';
    const text = mine ? `Template reply: ${tpl(e.body?.template)}${e.body?.delivered === false ? ' (recorded, email not configured)' : ''}` : founder && !erased ? String(e.body?.text ?? '') : null;
    return html`<li class="cx-msg ${mine ? 'is-staff' : 'is-customer'}"><p class="cx-msg-meta"><strong>${mine ? roleTitle(e.actor) : 'Customer'}</strong> ${time(e.at)}</p><div class="cx-bubble">${text ?? html`<span class="dim">${erased ? 'Customer content erased.' : 'Customer text is restricted: founder only.'}</span>`}</div></li>`;
  };
  return html`<section class="cx-thread" id="thread" aria-label="Conversation"><header class="cx-thread-head"><h3>${titleOf(c, founder)}</h3>${badge(c.status)}</header>
    ${founder && c.summary && !erased ? html`<p class="cx-summary">${c.summary}</p>` : ''}
    ${ev.length ? html`<ol class="cx-msgs">${ev.map(msg)}</ol>` : emptyState('No messages on this case yet.')}
    ${pend.map((p) => callout(html`Reply queued: ${tpl(p.input?.template)}. ${badge(p.status)} ${p.wait_reason ?? ''}`, 'info', 'clock'))}
    ${dec.map((d) => callout(html`Waiting on you: ${d.title}. <a href="/decisions#${d.id}">Review decision</a>`, 'warn', 'alert'))}
    <p class="hint">Replies go out from approved templates under the customer-replies policy; there is no free-text reply box.</p></section>`;
}

async function helpdesk(sql: Sql, s: Session, q: Record<string, string | undefined>, base: string, cases: CxCase[], replies: Map<string, Date>): Promise<Raw> {
  const sel = cases.find((c) => c.id === q.c) ?? cases.find((c) => !c.closed_at) ?? cases[0];
  return html`<div class="cx-desk" data-region="helpdesk">${cases.length ? list(cases, sel?.id, s.role === 'founder', base) : html`<div class="cx-list">${emptyState('No support conversations yet.')}</div>`}${await safePanel('Conversation', () => thread(sql, s, sel), { id: 'cx-thread-panel' })}${sel ? await safePanel('Case context', () => context(sql, s, sel, replies.get(sel.id)), { id: 'cx-context-panel' }) : html`<aside class="cx-context">${emptyState('Select a conversation.')}</aside>`}</div>`;
}

function categories(cases: CxCase[]): Raw {
  const by = new Map<string, number>(); for (const c of cases) by.set(topic(c), (by.get(topic(c)) ?? 0) + 1);
  const rows = [...by.entries()].sort((a, b) => b[1] - a[1]);
  if (!rows.length) return emptyState('No cases to categorise.');
  return html`<ul class="cx-cats" role="list">${rows.map(([k, n]) => html`<li><span>${k}</span><span class="n">${n}</span>${meter(n / cases.length, `${k}: ${n} of ${cases.length} cases`)}</li>`)}</ul>`;
}

function volume(cases: CxCase[], replies: Map<string, Date>): Raw {
  const opened = new Map<string, number>(), replied = new Map<string, number>();
  for (const c of cases) opened.set(dayKey(c.created_at), (opened.get(dayKey(c.created_at)) ?? 0) + 1);
  for (const at of replies.values()) replied.set(dayKey(at), (replied.get(dayKey(at)) ?? 0) + 1);
  return volumeChart(days(14).map((x) => ({ label: x.label, a: opened.get(x.key) ?? 0, b: replied.get(x.key) ?? 0 })), 'opened', 'first replies', 'Support volume and first replies, last 14 days');
}

function intake(s: Session): Raw | '' {
  if (s.role !== 'founder') return '';
  return section('Open a case by hand', html`<form method="post" action="/support/intake" class="stack form-narrow"><input type="hidden" name="csrf" value="${s.csrf}">
      <div class="action-row"><label class="field"><span>Topic</span><select name="topic"><option>booking</option><option>payment</option><option>account</option><option>business</option><option>other</option></select></label>
      <label class="field"><span>App</span><select name="app"><option>customer</option><option>business</option></select></label></div>
      <label class="field"><span>Customer message</span><textarea name="message" required rows="4" placeholder="Paste the customer's message"></textarea></label><div><button class="btn btn-primary">Open case</button></div></form>`, 'Opens a support case and triages it');
}

const stateWord: Record<string, string> = { no_policy: 'No policy', on_track: 'On track', at_risk: 'At risk', breached: 'Breached', met: 'Met' };
async function slaSection(sql: Sql, s: Session): Promise<Raw> {
  const r = await slaReport(sql, { userId: s.userId, role: s.role });
  const mins = (m: number) => m % 60 === 0 ? `${m / 60}h` : `${m}m`;
  return section('Ticket SLA by severity', html`<p class="hint">Targets you set per severity. A ticket is measured from the time it was opened to its first recorded reply (and to closing). No policy is assumed: severities without one show "No policy".</p>
    ${r.policies.length ? table(r.policies, [['Severity', (p) => badge(p.severity)], ['First reply within', (p) => mins(p.first_response_minutes)], ['Resolved within', (p) => mins(p.resolution_minutes)]], '', 'num dense') : html`<p class="dim">No records yet. Set a target below.</p>`}
    ${r.rows.length ? html`<dl class="cx-dl">${(['met', 'on_track', 'at_risk', 'breached', 'no_policy'] as const).map((k) => html`<dt>First reply: ${stateWord[k]}</dt><dd>${r.firstResponse[k]}</dd>`)}${(['met', 'on_track', 'at_risk', 'breached', 'no_policy'] as const).map((k) => html`<dt>Resolution: ${stateWord[k]}</dt><dd>${r.resolution[k]}</dd>`)}</dl><p class="hint">Across ${plural(r.rows.length, 'support ticket')}. A closed ticket with no recorded reply is not judged on first reply.</p>` : ''}
    ${s.role === 'founder' ? bform(s, 'support/sla-policy', html`<div class="action-row">${field('Severity', sel('severity', [['P0', 'P0'], ['P1', 'P1'], ['P2', 'P2'], ['P3', 'P3']]))}${field('First reply, minutes', html`<input name="firstResponseMinutes" type="number" min="1" required>`)}${field('Resolution, minutes', html`<input name="resolutionMinutes" type="number" min="1" required>`)}</div>`, 'Save target', { key: false }) : ''}`, 'From recorded cases and replies', { id: 'cx-sla' });
}
async function csatSection(sql: Sql, s: Session): Promise<Raw> {
  const c = await csatSummary(sql, { userId: s.userId, role: s.role });
  return section('Customer satisfaction', c.responses ? html`<p class="lede"><strong>${c.average} / 5</strong> <span>${plural(c.responses, 'recorded rating')}</span></p>${table(c.distribution, [['Score', (d) => d.score], ['Ratings', (d) => d.count]], '', 'num dense')}<p class="hint">${c.basis}.</p>${c.recent.some((r) => r.comment) ? html`<ul class="plain">${c.recent.filter((r) => r.comment).map((r) => html`<li>${r.score}/5 · ${r.comment}</li>`)}</ul>` : ''}` : html`<p class="dim">No records yet. Record a rating from a closed case in the Inbox. Survey emails are sent after a case resolves once the support-csat template is approved in Knowledge and email delivery is configured.</p>`, 'Comments are customer text: founder only', { id: 'cx-csat' });
}
async function articleSection(sql: Sql, s: Session, slugs: string[]): Promise<Raw> {
  const st = await articleStats(sql, { userId: s.userId, role: s.role }, 30);
  return section('Article performance', html`${st.length ? table(st, [['Article', (r) => r.slug], ['Views', (r) => r.views], ['Helpful', (r) => r.helpful], ['Not helpful', (r) => r.unhelpful], ['Helpful share', (r) => r.helpfulShare == null ? '—' : `${Math.round(r.helpfulShare * 100)}%`], ['Deflections', (r) => r.deflections]], '', 'num dense') : html`<p class="dim">No records yet. Statistics are entered per article and day; nothing collects them from the customer apps yet.</p>`}
    <p class="hint">Last 30 days, as reported. A deflection is a help view that ended without a ticket, as counted by whatever supplies the numbers.</p>
    ${s.role === 'founder' && slugs.length ? bform(s, 'support/article-stats', html`<div class="action-row">${field('Article', sel('slug', slugs.map((x) => [x, x])))}${field('Day', html`<input name="day" type="date" required value="${new Date().toISOString().slice(0, 10)}">`)}</div><div class="action-row">${field('Views', html`<input name="views" type="number" min="0" required>`)}${field('Helpful', html`<input name="helpful" type="number" min="0" value="0">`)}${field('Not helpful', html`<input name="unhelpful" type="number" min="0" value="0">`)}${field('Deflections', html`<input name="deflections" type="number" min="0" value="0">`)}</div>`, 'Save day totals', { key: false }) : ''}`, 'Last 30 days', { id: 'cx-articles' });
}

export const dept: DeptModule = {
  overview: async (sql, s) => {
    const L = shared(() => load(sql));
    const [tiles, desk, vol, cats] = await Promise.all([
      safePanel('Key figures', async () => { const [{ cases, replies }, csat] = await Promise.all([L(), csatSummary(sql, { userId: s.userId, role: s.role })]); return kpis(cases, replies, csat); }, { id: 'cx-tiles' }),
      safePanel('Help desk', async () => { const { cases, replies } = await L(); return section('Help desk', await helpdesk(sql, s, {}, `${BASE}?tab=inbox&`, cases, replies), html`<a href="${BASE}?tab=inbox">Open inbox</a>`, { cls: 'cx-desk-panel' }); }, { id: 'cx-desk' }),
      safePanel('Volume and first replies', async () => { const { cases, replies } = await L(); return section('Volume and first replies', volume(cases, replies), 'Last 14 days, from recorded cases and replies'); }, { id: 'cx-volume' }),
      safePanel('Categories', async () => section('Categories', categories((await L()).cases), 'Triage category, all recorded cases'), { id: 'cx-categories' }),
    ]);
    return html`${assets('support', true)}<div class="stack-4" data-region="dept-overview">${tiles}
      ${desk}
      <div class="cx-pair">${vol}${cats}</div></div>`;
  },
  tab: async (sql, s, slug, q) => {
    if (slug === 'advisor' || slug === 'overview') return null;
    const L = shared(() => load(sql));
    const founder = s.role === 'founder';
    if (slug === 'inbox') {
      return html`${assets('support', true)}<div class="stack-4">${await safePanel('Help desk', async () => { const { cases, replies } = await L(); return helpdesk(sql, s, q, `${BASE}?tab=inbox&`, cases, replies); }, { id: 'cx-inbox' })}
        ${await safePanel('Replies waiting to send', async () => { const pending = await sql<{ id: string; case_id: string; status: string; wait_reason: string | null; input: any }[]>`SELECT id, case_id, status, wait_reason, input FROM work_orders WHERE kind = 'support.reply' AND status IN ('queued','waiting','leased') ORDER BY created_at`;
          return section('Replies waiting to send', table(pending, [['Case', (p) => inspectLink(`/work/${p.case_id}`, p.case_id.slice(0, 8))], ['Template', (p) => humanize(String(p.input?.template ?? '').replace(/^support-/, ''))], ['State', (p) => html`${badge(p.status)} <span class="dim">${p.wait_reason ?? ''}</span>`]], 'No replies pending.'), 'Approved templates only'); }, { id: 'cx-pending' })}${intake(s)}</div>`;
    }
    if (slug === 'tickets') {
      return html`${assets('support')}${await safePanel('Tickets', async () => {
      const { cases } = await L();
      const links = await sql<{ parent_case: string; child_case: string | null; to_dept: string; status: string }[]>`SELECT parent_case, child_case, to_dept, status FROM handoffs WHERE parent_case = ANY(${cases.map((c) => c.id)})`;
      const kidIds = links.map((l) => l.child_case).filter((x): x is string => !!x);
      const kids = new Map((await sql<{ id: string; title: string; status: string; sensitivity: string }[]>`SELECT id, title, status, sensitivity FROM cases WHERE id = ANY(${kidIds})`).map((k) => [k.id, k]));
      const rel = new Map((await sql<{ case_id: string; id: string; status: string; environment: string }[]>`SELECT DISTINCT ON (case_id) case_id, id, status, environment FROM releases WHERE case_id = ANY(${kidIds}) ORDER BY case_id, created_at DESC`).map((r) => [r.case_id, r]));
      return section('Tickets', table(cases, [
        ['Ticket', (c) => html`${inspectLink(`/work/${c.id}`, titleOf(c, founder))}<div class="dim">${topic(c)}</div>`],
        ['Lifecycle', (c) => html`${badge(c.status)} ${badge(c.severity)}`],
        ['Owner', (c) => html`<span class="cx-agent">${avatar(c.owner, 22)}${roleTitle(c.owner)}</span>`],
        ['Commitment', (c) => c.closed_at ? html`Closed ${time(c.closed_at)}` : c.deadline ? html`${isLate(c) ? html`<span class="pill t-bad">Overdue</span> ` : 'Due '}${time(c.deadline)}` : html`<span class="dim">None</span>`],
        ['Engineering, release, outcome', (c) => { const l = links.filter((x) => x.parent_case === c.id); if (!l.length) return html`<span class="dim">Not handed off</span>`;
          return html`<ul class="cx-trail">${l.map((x) => { const k = x.child_case ? kids.get(x.child_case) : undefined; const r = k ? rel.get(k.id) : undefined;
            return html`<li>${humanize(x.to_dept)} ${badge(x.status)}${k ? html` ${inspectLink(`/work/${k.id}`, founder || k.sensitivity !== 'restricted' ? k.title : 'Restricted case')} ${badge(k.status)}` : ''}${r ? html` <a href="/releases">release ${humanize(r.environment)} ${badge(r.status)}</a>` : ''}</li>`; })}${typeof c.data?.outcome === 'string' && founder ? html`<li class="dim">${icon('check')}Outcome: ${c.data.outcome}</li>` : ''}</ul>`; }]],
        'No tickets yet.'), 'Followable from customer to engineering, review, release and outcome'); }, { id: 'cx-tickets' })}`;
    }
    if (slug === 'service-quality') {
      const sq = async () => { const { cases, replies } = await L(); const m = metrics(cases, replies);
      const withDeadline = cases.filter((c) => c.deadline && c.closed_at);
      const met = withDeadline.filter((c) => +new Date(c.closed_at!) <= +new Date(c.deadline!)).length;
      const ack = cases.filter((c) => replies.has(c.id) && c.deadline);
      const ackMet = ack.filter((c) => +replies.get(c.id)! <= +new Date(c.deadline!)).length;
      const pct = (a: number, b: number) => b ? `${Math.round(a / b * 100)}%` : '—';
      const rows: [string, unknown, string, string][] = [
        ['Replied within target', pct(ackMet, ack.length), 'First reply came before the deadline set at intake (5 minutes)', `${ackMet} of ${ack.length} cases with both a first reply and a deadline`],
        ['Median first response', m.frt.length ? dur(median(m.frt)) : '—', 'Case opened to first recorded reply', `${m.frt.length} cases with a recorded reply`],
        ['Median resolution time', m.res.length ? dur(median(m.res)) : '—', 'Case opened to case closed', `${m.res.length} closed cases`],
        ['Closed before deadline', pct(met, withDeadline.length), 'Closed cases that closed on or before their deadline', `${met} of ${withDeadline.length} closed cases with a deadline`],
        ['Overdue now', m.late.length, 'Open cases past their deadline', `${m.open.length} open cases`]];
      return section('Service quality', table(rows, [['Measure', (r) => html`<span class="strong">${r[0]}</span>`], ['Value', (r) => html`<span class="num">${r[1]}</span>`], ['Definition', (r) => r[2]], ['Denominator', (r) => r[3]]]), 'Computed from recorded cases and replies; a dash means nothing measured yet'); };
      return html`${assets('support')}<div class="stack-4">${notice(q)}${await safePanel('Service quality', sq, { id: 'cx-quality' })}
        ${await safePanel('Ticket SLA by severity', () => slaSection(sql, s), { id: 'cx-sla' })}${await safePanel('Customer satisfaction', () => csatSection(sql, s), { id: 'cx-csat' })}
        ${section('Not measured', html`<ul class="cx-gaps"><li><strong>Reopen rate</strong> ${awaiting('Reopenings are not tracked as a separate event.')}</li><li><strong>Customer survey sending</strong> ${awaiting('Ratings are recorded by hand. Sending a survey link needs an outbound email sender with signed rating links.')}</li></ul>`)}</div>`;
    }
    if (slug === 'help-content') {
      const kbQ = shared(() => sql<{ slug: string; title: string; kind: string; approved_by: string | null; checked_at: Date; review_days: number }[]>`SELECT DISTINCT ON (slug) slug, title, kind, approved_by, checked_at, review_days FROM knowledge WHERE kind IN ('article','template') AND status = 'approved' ORDER BY slug, version DESC`);
      const stale = (k: { checked_at: Date; review_days: number }) => Date.now() - +new Date(k.checked_at) > k.review_days * 86400000;
      return html`${assets('support')}<div class="stack-4">${await safePanel('Approved customer-facing content', async () => { const kb = await kbQ();
        return section('Approved customer-facing content', table(kb, [['Title', (k) => html`<a href="/knowledge" class="strong">${k.title}</a><div class="dim">${k.slug}</div>`], ['Type', (k) => humanize(k.kind)], ['Approved by', (k) => k.approved_by ?? '—'], ['Last checked', (k) => html`${time(k.checked_at)} ${stale(k) ? html`<span class="pill t-warn">Review due</span>` : ''}`]], 'No approved articles or templates.'), 'Only approved versions are shown; drafts and retired content are excluded'); }, { id: 'cx-content' })}
        ${notice(q)}${await safePanel('Article performance', async () => articleSection(sql, s, (await kbQ()).map((k) => k.slug)), { id: 'cx-articles' })}</div>`;
    }
    return null;
  },
};
