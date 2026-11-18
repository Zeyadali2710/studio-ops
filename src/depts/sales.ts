import type { DeptModule } from './types.ts';
import type { Sql } from '../db.ts';
import { html, raw, section, kpi, stats, table, badge, emptyState, callout, humanize, time, plural, icon, roleTitle, ASSET_VERSION } from '../ui.ts';

/**
 * Sales and Partnerships workspace. Real data: contacts (salon CRM: stage, fit, consent, suppression, owner, next action) and
 * campaign_items linked to a contact (outreach messages). Not recorded: deal values, proposal/negotiation stages, stage history,
 * onboarding checklists. Those say so; the funnel is the current-stage distribution, not a conversion rate.
 */
const BASE = '/departments/sales';
const assets = html`<link rel="stylesheet" href="/assets/dept-sales.css?v=${ASSET_VERSION}">`;
const awaiting = (what: string) => html`<span class="pill t-muted">Awaiting backend</span> <span class="dim">${what}</span>`;

const STAGES = ['lead', 'contacted', 'qualified', 'onboarding', 'live', 'lost'] as const;
interface C { id: string; name: string; stage: string; fit: number | null; owner: string; last_touch_at: Date | null; next_action: string | null; source: string; consent_basis: string | null; consent_source: string | null; suppressed: boolean; suppressed_reason: string | null; demo: boolean }
const load = (sql: Sql) => sql<C[]>`SELECT id, name, stage, fit, owner, last_touch_at, next_action, source, consent_basis, consent_source, suppressed, suppressed_reason, demo FROM contacts WHERE kind = 'salon' ORDER BY created_at DESC LIMIT 500`;

const canContact = (c: C) => !c.suppressed && (c.consent_basis === 'express' || c.consent_basis === 'inferred');
const consentPill = (c: C) => c.suppressed ? html`<span class="pill t-bad">${icon('ban')}Opted out</span>` : c.consent_basis === 'express' ? html`<span class="pill t-good">${icon('check')}Express consent</span>`
  : c.consent_basis === 'inferred' ? html`<span class="pill t-warn">${icon('info')}Inferred consent</span>` : html`<span class="pill t-muted">${icon('alert')}No consent</span>`;
const fit = (n: number | null) => n == null ? html`<span class="dim">Not scored</span>` : html`<span class="num">${n}</span>`;
const name = (c: C) => html`<span class="strong">${c.name}</span>${c.demo ? html` <span class="chip chip-demo">Demo</span>` : ''}`;
const byStage = (cs: C[]) => STAGES.map((st) => ({ st, rows: cs.filter((c) => c.stage === st) }));

/** Funnel: bar width is the count at that stage relative to the largest; list alternative is the table below it. */
const funnel = (cs: C[]) => {
  const g = byStage(cs); const max = Math.max(1, ...g.map((x) => x.rows.length));
  return html`<ol class="sl-funnel" aria-label="Pipeline funnel by current stage">${g.map(({ st, rows }) => html`<li class="sl-stage sl-${st}"><a href="${BASE}?tab=pipeline#stage-${st}" class="sl-stage-link"><span class="sl-stage-name">${humanize(st)}</span>
    <span class="sl-bar" role="img" aria-label="${humanize(st)}: ${plural(rows.length, 'salon')}"><span style="width:${Math.max(rows.length ? 4 : 0, Math.round(rows.length / max * 100))}%"></span></span>
    <span class="sl-count num">${rows.length}</span><span class="sl-value dim">Value: not recorded</span></a></li>`)}</ol>
    <details class="sl-alt"><summary>${icon('chevronRight')}List view of the funnel</summary>${table(g, [['Stage', (x) => humanize(x.st)], ['Salons', (x) => x.rows.length], ['Deal value', () => html`<span class="dim">Not recorded</span>`]])}</details>
    <p class="hint">Counts are where each salon is now. The system keeps no stage history, so a conversion rate between stages cannot be computed honestly. Proposal, Negotiation and deal value ${awaiting('are not recorded')}</p>`;
};

const followUps = (cs: C[]) => cs.filter((c) => c.next_action && !['lost', 'live'].includes(c.stage)).sort((a, b) => (+(a.last_touch_at ?? 0)) - (+(b.last_touch_at ?? 0)));

async function overview(sql: Sql) {
  const cs = await load(sql);
  const dec = await sql<{ id: string; title: string; expires_at: Date }[]>`SELECT id, title, expires_at FROM decisions WHERE status = 'pending' AND (title ILIKE '%outreach%' OR title ILIKE '%sales%' OR title ILIKE '%salon%' OR title ILIKE '%partner%') ORDER BY expires_at LIMIT 5`;
  const open = cs.filter((c) => !['live', 'lost'].includes(c.stage)); const fu = followUps(cs);
  const rail = html`<div class="sl-rail">
    ${section('Next opportunities', open.length ? html`<ul class="sl-q">${[...open].sort((a, b) => (b.fit ?? -1) - (a.fit ?? -1)).slice(0, 5).map((c) => html`<li>${name(c)} ${badge(c.stage)}<br><span class="dim">Fit ${c.fit ?? 'not scored'} · ${roleTitle(c.owner)}</span></li>`)}</ul>` : emptyState('No open opportunities.'), '', { id: 'sl-opps' })}
    ${section('Follow-ups', fu.length ? html`<ul class="sl-q">${fu.slice(0, 5).map((c) => html`<li>${name(c)}<br>${c.next_action} <span class="dim">· last touch ${time(c.last_touch_at)}</span></li>`)}</ul>` : emptyState('No follow-ups are set.'), '', { id: 'sl-fu' })}
    ${section('Approvals awaiting', dec.length ? html`<ul class="sl-q">${dec.map((d) => html`<li><a href="/decisions#${d.id}">${d.title}</a> <span class="dim">expires ${time(d.expires_at)}</span></li>`)}</ul>` : emptyState('Nothing waits for approval.'), '', { id: 'sl-appr' })}</div>`;
  return html`${assets}${stats(kpi('Open salons', open.length, `${cs.length} in the CRM`), kpi('Live salons', cs.filter((c) => c.stage === 'live').length, 'Onboarded and live'), kpi('Follow-ups due', fu.length, 'Next action set'), kpi('Do not contact', cs.filter((c) => !canContact(c)).length, 'Opted out or no consent'))}
    <div class="sl-layout">${section('Pipeline funnel', funnel(cs), html`<a href="${BASE}?tab=pipeline">Open pipeline</a>`, { id: 'sl-funnel', cls: 'sl-main' })}${rail}</div>`;
}

const pipeline = async (sql: Sql) => {
  const cs = await load(sql);
  return html`${assets}${section('Stage board', html`<div class="sl-board">${byStage(cs).map(({ st, rows }) => html`<section class="sl-col" id="stage-${st}" aria-labelledby="h-${st}"><h3 id="h-${st}">${humanize(st)} <span class="n num">${rows.length}</span></h3>
    ${rows.length ? html`<ul>${rows.slice(0, 8).map((c) => html`<li class="sl-card"><span>${name(c)}</span><span class="dim">Fit ${c.fit ?? 'not scored'} · ${roleTitle(c.owner)}</span>${c.next_action ? html`<span>${c.next_action}</span>` : ''}${consentPill(c)}</li>`)}</ul>${rows.length > 8 ? html`<p class="dim">+${rows.length - 8} more in Leads</p>` : ''}` : html`<p class="dim">None</p>`}</section>`)}</div>`, 'Current stage of each salon')}
    ${section('Funnel', funnel(cs))}${section('Movements', html`<p>${awaiting('Stage changes are not logged with dates, so movements between stages cannot be shown. It needs a stage-history record.')}</p>`)}`;
};

const leads = async (sql: Sql) => {
  const cs = await load(sql);
  return html`${assets}${section('Leads', table(cs, [['Salon', name], ['Stage', (c) => badge(c.stage)], ['Source', (c) => humanize(c.source)], ['Fit', (c) => fit(c.fit)], ['Contact state', consentPill], ['Owner', (c) => roleTitle(c.owner)], ['Next action', (c) => c.next_action ?? html`<span class="dim">None</span>`], ['Last touch', (c) => time(c.last_touch_at)]], 'No leads yet. Salons enter the CRM when an agent or you add them.'), `${plural(cs.length, 'salon')}`)}`;
};

const accounts = async (sql: Sql) => {
  const cs = (await load(sql)).filter((c) => ['onboarding', 'live'].includes(c.stage));
  return html`${assets}${section('Salon relationships', table(cs, [['Salon', name], ['Relationship', (c) => badge(c.stage)], ['Owner', (c) => roleTitle(c.owner)], ['Source', (c) => humanize(c.source)], ['Last touch', (c) => time(c.last_touch_at)], ['Next action', (c) => c.next_action ?? html`<span class="dim">None</span>`]], 'No salon is onboarding or live yet.'))}
    ${section('History', html`<p>${awaiting('Account history (conversations, bookings, plan, revenue) is not recorded in Ops. It needs a link to the Studio salon account and an interaction log.')}</p>`)}`;
};

const outreach = async (sql: Sql) => {
  const cs = await load(sql);
  const msgs = await sql<{ id: string; scheduled_for: Date; content: string; state: string; reject_reason: string | null; cname: string; contact: string }[]>`SELECT i.id, i.scheduled_for, i.content, i.state, i.reject_reason, c.name cname, ct.name contact FROM campaign_items i JOIN campaigns c ON c.id = i.campaign_id JOIN contacts ct ON ct.id = i.contact_id ORDER BY i.scheduled_for DESC LIMIT 30`;
  const n = (f: (c: C) => boolean) => cs.filter(f).length;
  return html`${assets}${callout(html`<strong>Consent comes first.</strong> Only contacts with express or inferred consent who have not opted out can be contacted. Opt-outs are permanent and checked before every send.`, 'warn', 'ban')}
    ${stats(kpi('Express consent', n((c) => !c.suppressed && c.consent_basis === 'express'), 'Can be contacted'), kpi('Inferred consent', n((c) => !c.suppressed && c.consent_basis === 'inferred'), 'Can be contacted, with care'), kpi('No consent', n((c) => !c.suppressed && !['express', 'inferred'].includes(c.consent_basis ?? '')), 'Do not contact', n((c) => !c.suppressed && !['express', 'inferred'].includes(c.consent_basis ?? '')) ? 'warn' : ''), kpi('Opted out', n((c) => c.suppressed), 'Suppressed, never contacted again'))}
    ${section('Suppression list', table(cs.filter((c) => c.suppressed), [['Salon', name], ['Reason', (c) => c.suppressed_reason ?? 'Not recorded'], ['Consent source', (c) => c.consent_source ?? '—']], 'Nobody has opted out.'))}
    ${section('Messages', table(msgs, [['Contact', (m) => m.contact], ['Campaign', (m) => m.cname], ['Message', (m) => m.content.length > 100 ? m.content.slice(0, 99) + '…' : m.content], ['State', (m) => badge(m.state === 'sent' ? 'done' : m.state)], ['Scheduled', (m) => time(m.scheduled_for)]], 'No outreach messages yet. Sending requires an approved campaign and the outreach policy.'), 'Governed by the approved outreach policy')}
    ${section('Follow-up', table(followUps(cs), [['Salon', name], ['Consent', consentPill], ['Next action', (c) => c.next_action], ['Last touch', (c) => time(c.last_touch_at)]], 'No follow-ups are set.'))}`;
};

const onboarding = async (sql: Sql) => {
  const cs = (await load(sql)).filter((c) => c.stage === 'onboarding');
  const steps = ['lead', 'contacted', 'qualified', 'onboarding', 'live'];
  return html`${assets}${section('Onboarding', cs.length ? html`<ul class="sl-onb">${cs.map((c) => html`<li class="sl-onb-item"><div>${name(c)}<br><span class="dim">Responsible: ${roleTitle(c.owner)}</span></div>
    <ol class="sl-steps" aria-label="Progress for ${c.name}">${steps.map((s, i) => html`<li ${i < 3 ? raw('data-done="1"') : i === 3 ? raw('aria-current="step" data-now="1"') : ''}>${i < 3 ? icon('check') : ''}${humanize(s)}</li>`)}</ol>
    <div>${c.next_action ? html`Next: ${c.next_action}` : html`<span class="pill t-warn">${icon('alert')}No next action set</span>`}</div></li>`)}</ul>` : emptyState('No salon is onboarding.'), 'Stage position only')}
    ${section('Checklist and blockers', html`<p>${awaiting('Onboarding checklist items and blockers are not recorded. Progress above shows pipeline stage only, not completed setup tasks.')}</p>`)}`;
};

export const dept: DeptModule = {
  overview: async (sql) => overview(sql),
  tab: async (sql, _s, slug) => {
    switch (slug) {
      case 'pipeline': return pipeline(sql);
      case 'leads': return leads(sql);
      case 'accounts': return accounts(sql);
      case 'outreach': return outreach(sql);
      case 'onboarding': return onboarding(sql);
      default: return null;
    }
  },
};
