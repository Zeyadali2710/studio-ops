import type { DeptModule } from './types.ts';
import type { Sql } from '../db.ts';
import { listDeals, pipelineSummary, checklists } from '../svc/sales.ts';
import { html, raw, section, kpi, stats, table, badge, emptyState, callout, humanize, time, plural, icon, roleTitle, money, ASSET_VERSION, inlineState, safePanel, shared, panelState } from '../ui.ts';

/**
 * Sales and Partnerships workspace. Real data: contacts (salon CRM: stage, fit, consent, suppression, owner, next action) and
 * campaign_items linked to a contact (outreach messages), plus deals (quoted value in cents, null until quoted), deal_stage_history, onboarding
 * checklists and account interactions. The funnel is the current contact-stage distribution, not a conversion rate; unquoted deals are counted, never valued at zero.
 */
const BASE = '/departments/sales';
const assets = html`<link rel="stylesheet" href="/assets/dept-sales.css?v=${ASSET_VERSION}">`;
const awaiting = (what: string) => inlineState('awaiting_backend', what);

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
type PS = Awaited<ReturnType<typeof pipelineSummary>>;
const dealValue = (ps: PS | null, st: string) => { if (!ps) return 'Deal values unavailable'; const r = ps.find((x) => x.stage === st); return !r ? 'No deal stage for this' : !r.deals ? 'No deals' : r.quotedValueCents == null ? `${plural(r.deals, 'deal')}, none quoted` : `${money(r.quotedValueCents)} quoted${r.unquoted ? `, ${r.unquoted} unquoted` : ''}`; };
const funnel = (cs: C[], ps: PS | null) => {
  const g = byStage(cs); const max = Math.max(1, ...g.map((x) => x.rows.length));
  return html`${ps === null ? panelState('partial', { detail: 'Deal records could not be read, so stage counts are shown without deal values.' }) : ''}<ol class="sl-funnel" aria-label="Pipeline funnel by current stage">${g.map(({ st, rows }) => html`<li class="sl-stage sl-${st}"><a href="${BASE}?tab=pipeline#stage-${st}" class="sl-stage-link"><span class="sl-stage-name">${humanize(st)}</span>
    <span class="sl-bar" role="img" aria-label="${humanize(st)}: ${plural(rows.length, 'salon')}"><span style="width:${Math.max(rows.length ? 4 : 0, Math.round(rows.length / max * 100))}%"></span></span>
    <span class="sl-count num">${rows.length}</span><span class="sl-value dim">${dealValue(ps, st)}</span></a></li>`)}</ol>
    <details class="sl-alt"><summary>${icon('chevronRight')}List view of the funnel</summary>${table(g, [['Stage', (x) => humanize(x.st)], ['Salons', (x) => x.rows.length], ['Deal value', (x) => dealValue(ps, x.st)]])}</details>
    <p class="hint">Counts are where each salon is now. Deal stages (including Proposal and Negotiation) and their history are recorded per deal; the contact stage itself has no history, so a conversion rate between these stages is not computed. Deal value is shown only where a quote was entered.</p>`;
};

const followUps = (cs: C[]) => cs.filter((c) => c.next_action && !['lost', 'live'].includes(c.stage)).sort((a, b) => (+(a.last_touch_at ?? 0)) - (+(b.last_touch_at ?? 0)));

/** Deal values are an enrichment of the funnel: if the deals table is unreadable the funnel still shows contact counts, marked partial. */
const softSummary = (sql: Sql) => pipelineSummary(sql).catch(() => null);

async function overview(sql: Sql) {
  const csQ = shared(() => load(sql)); const psQ = shared(() => softSummary(sql));
  const openOf = (cs: C[]) => cs.filter((c) => !['live', 'lost'].includes(c.stage));
  const [tiles, funnelP, opps, fuP, approvals] = await Promise.all([
    safePanel('Key figures', async () => { const cs = await csQ(); const open = openOf(cs); const fu = followUps(cs);
      return stats(kpi('Open salons', open.length, `${cs.length} in the CRM`), kpi('Live salons', cs.filter((c) => c.stage === 'live').length, 'Onboarded and live'), kpi('Follow-ups due', fu.length, 'Next action set'), kpi('Do not contact', cs.filter((c) => !canContact(c)).length, 'Opted out or no consent')); }, { id: 'sl-tiles' }),
    safePanel('Pipeline funnel', async () => { const [cs, ps] = await Promise.all([csQ(), psQ()]); return section('Pipeline funnel', funnel(cs, ps), html`<a href="${BASE}?tab=pipeline">Open pipeline</a>`, { id: 'sl-funnel', cls: 'sl-main' }); }, { id: 'sl-funnel' }),
    safePanel('Next opportunities', async () => { const open = openOf(await csQ());
      return section('Next opportunities', open.length ? html`<ul class="sl-q">${[...open].sort((a, b) => (b.fit ?? -1) - (a.fit ?? -1)).slice(0, 5).map((c) => html`<li>${name(c)} ${badge(c.stage)}<br><span class="dim">Fit ${c.fit ?? 'not scored'} · ${roleTitle(c.owner)}</span></li>`)}</ul>` : emptyState('No open opportunities.'), '', { id: 'sl-opps' }); }, { id: 'sl-opps' }),
    safePanel('Follow-ups', async () => { const fu = followUps(await csQ());
      return section('Follow-ups', fu.length ? html`<ul class="sl-q">${fu.slice(0, 5).map((c) => html`<li>${name(c)}<br>${c.next_action} <span class="dim">· last touch ${time(c.last_touch_at)}</span></li>`)}</ul>` : emptyState('No follow-ups are set.'), '', { id: 'sl-fu' }); }, { id: 'sl-fu' }),
    safePanel('Approvals awaiting', async () => { const dec = await sql<{ id: string; title: string; expires_at: Date }[]>`SELECT id, title, expires_at FROM decisions WHERE status = 'pending' AND (title ILIKE '%outreach%' OR title ILIKE '%sales%' OR title ILIKE '%salon%' OR title ILIKE '%partner%') ORDER BY expires_at LIMIT 5`;
      return section('Approvals awaiting', dec.length ? html`<ul class="sl-q">${dec.map((d) => html`<li><a href="/decisions#${d.id}">${d.title}</a> <span class="dim">expires ${time(d.expires_at)}</span></li>`)}</ul>` : emptyState('Nothing waits for approval.'), '', { id: 'sl-appr' }); }, { id: 'sl-appr' }),
  ]);
  return html`${assets}${tiles}
    <div class="sl-layout">${funnelP}<div class="sl-rail">
    ${opps}
    ${fuP}
    ${approvals}</div></div>`;
}

const pipeline = async (sql: Sql) => {
  const csQ = shared(() => load(sql));
  return html`${assets}${await safePanel('Stage board', async () => { const cs = await csQ();
    return section('Stage board', html`<div class="sl-board">${byStage(cs).map(({ st, rows }) => html`<section class="sl-col" id="stage-${st}" aria-labelledby="h-${st}"><h3 id="h-${st}">${humanize(st)} <span class="n num">${rows.length}</span></h3>
    ${rows.length ? html`<ul>${rows.slice(0, 8).map((c) => html`<li class="sl-card"><span>${name(c)}</span><span class="dim">Fit ${c.fit ?? 'not scored'} · ${roleTitle(c.owner)}</span>${c.next_action ? html`<span>${c.next_action}</span>` : ''}${consentPill(c)}</li>`)}</ul>${rows.length > 8 ? html`<p class="dim">+${rows.length - 8} more in Leads</p>` : ''}` : html`<p class="dim">None</p>`}</section>`)}</div>`, 'Current stage of each salon'); }, { id: 'sl-board' })}
    ${await safePanel('Funnel', async () => { const [cs, ps] = await Promise.all([csQ(), softSummary(sql)]); return section('Funnel', funnel(cs, ps)); }, { id: 'sl-funnel-tab' })}
    ${await safePanel('Deals', async () => { const deals = await listDeals(sql);
      return section('Deals', table(deals, [['Deal', (d) => html`<span class="strong">${d.title}</span><div class="dim">${d.contact}</div>`], ['Stage', (d) => badge(d.stage)], ['Value', (d) => d.value_cents == null ? html`<span class="dim">Not quoted</span>` : money(Number(d.value_cents))], ['Expected close', (d) => d.expected_close ?? html`<span class="dim">Not set</span>`], ['Owner', (d) => roleTitle(d.owner)]], 'No deals recorded. Add one through the sales API.'), plural(deals.length, 'deal')); }, { id: 'sl-deals' })}
    ${await safePanel('Movements', async () => { const moves = await sql<{ at: Date; from_stage: string | null; to_stage: string; actor: string; title: string; contact: string }[]>`SELECT h.at, h.from_stage, h.to_stage, h.actor, d.title, c.name contact FROM deal_stage_history h JOIN deals d ON d.id = h.deal_id JOIN contacts c ON c.id = d.contact_id WHERE h.from_stage IS NOT NULL ORDER BY h.id DESC LIMIT 30`;
      return section('Movements', table(moves, [['Deal', (m) => html`${m.title}<div class="dim">${m.contact}</div>`], ['From', (m) => humanize(m.from_stage)], ['To', (m) => humanize(m.to_stage)], ['By', (m) => m.actor], ['When', (m) => time(m.at)]], 'No deal has changed stage yet.'), 'Recorded stage changes, newest first'); }, { id: 'sl-moves' })}`;
};

const leads = async (sql: Sql) => html`${assets}${await safePanel('Leads', async () => { const cs = await load(sql);
  return section('Leads', table(cs, [['Salon', name], ['Stage', (c) => badge(c.stage)], ['Source', (c) => humanize(c.source)], ['Fit', (c) => fit(c.fit)], ['Contact state', consentPill], ['Owner', (c) => roleTitle(c.owner)], ['Next action', (c) => c.next_action ?? html`<span class="dim">None</span>`], ['Last touch', (c) => time(c.last_touch_at)]], 'No leads yet. Salons enter the CRM when an agent or you add them.'), `${plural(cs.length, 'salon')}`); }, { id: 'sl-leads' })}`;

const accounts = async (sql: Sql) => html`${assets}${await safePanel('Salon relationships', async () => { const cs = (await load(sql)).filter((c) => ['onboarding', 'live'].includes(c.stage));
  return section('Salon relationships', table(cs, [['Salon', name], ['Relationship', (c) => badge(c.stage)], ['Owner', (c) => roleTitle(c.owner)], ['Source', (c) => humanize(c.source)], ['Last touch', (c) => time(c.last_touch_at)], ['Next action', (c) => c.next_action ?? html`<span class="dim">None</span>`]], 'No salon is onboarding or live yet.')); }, { id: 'sl-relationships' })}
    ${await safePanel('Interaction log', async () => { const log = await sql<{ at: Date; kind: string; direction: string; summary: string; by: string; salon: string }[]>`SELECT i.occurred_at at, i.kind, i.direction, i.summary, i.recorded_by by, c.name salon FROM account_interactions i JOIN contacts c ON c.id = i.contact_id ORDER BY i.occurred_at DESC LIMIT 40`;
      return section('Interaction log', table(log, [['Salon', (l) => l.salon], ['Kind', (l) => humanize(l.kind)], ['Direction', (l) => humanize(l.direction)], ['Summary', (l) => l.summary], ['By', (l) => l.by], ['When', (l) => time(l.at)]], 'No interactions logged yet.'), 'Recording an entry never sends anything'); }, { id: 'sl-interactions' })}
    <p class="hint">Bookings, plan and revenue per salon are ${awaiting('not linked: they live in the Studio salon account, which Ops does not read yet.')}</p>`;

const outreach = async (sql: Sql) => {
  const csQ = shared(() => load(sql));
  const n = (cs: C[], f: (c: C) => boolean) => cs.filter(f).length;
  return html`${assets}${callout(html`<strong>Consent comes first.</strong> Only contacts with express or inferred consent who have not opted out can be contacted. Opt-outs are permanent and checked before every send.`, 'warn', 'ban')}
    ${await safePanel('Consent counts', async () => { const cs = await csQ(); const none = n(cs, (c) => !c.suppressed && !['express', 'inferred'].includes(c.consent_basis ?? ''));
      return stats(kpi('Express consent', n(cs, (c) => !c.suppressed && c.consent_basis === 'express'), 'Can be contacted'), kpi('Inferred consent', n(cs, (c) => !c.suppressed && c.consent_basis === 'inferred'), 'Can be contacted, with care'), kpi('No consent', none, 'Do not contact', none ? 'warn' : ''), kpi('Opted out', n(cs, (c) => c.suppressed), 'Suppressed, never contacted again')); }, { id: 'sl-consent' })}
    ${await safePanel('Suppression list', async () => section('Suppression list', table((await csQ()).filter((c) => c.suppressed), [['Salon', name], ['Reason', (c) => c.suppressed_reason ?? 'Not recorded'], ['Consent source', (c) => c.consent_source ?? '—']], 'Nobody has opted out.')), { id: 'sl-suppression' })}
    ${await safePanel('Messages', async () => { const msgs = await sql<{ id: string; scheduled_for: Date; content: string; state: string; reject_reason: string | null; cname: string; contact: string }[]>`SELECT i.id, i.scheduled_for, i.content, i.state, i.reject_reason, c.name cname, ct.name contact FROM campaign_items i JOIN campaigns c ON c.id = i.campaign_id JOIN contacts ct ON ct.id = i.contact_id ORDER BY i.scheduled_for DESC LIMIT 30`;
      return section('Messages', table(msgs, [['Contact', (m) => m.contact], ['Campaign', (m) => m.cname], ['Message', (m) => m.content.length > 100 ? m.content.slice(0, 99) + '…' : m.content], ['State', (m) => badge(m.state === 'sent' ? 'done' : m.state)], ['Scheduled', (m) => time(m.scheduled_for)]], 'No outreach messages yet. Sending requires an approved campaign and the outreach policy.'), 'Governed by the approved outreach policy'); }, { id: 'sl-messages' })}
    ${await safePanel('Follow-up', async () => section('Follow-up', table(followUps(await csQ()), [['Salon', name], ['Consent', consentPill], ['Next action', (c) => c.next_action], ['Last touch', (c) => time(c.last_touch_at)]], 'No follow-ups are set.')), { id: 'sl-followup' })}`;
};

const onboarding = async (sql: Sql) => {
  const steps = ['lead', 'contacted', 'qualified', 'onboarding', 'live'];
  return html`${assets}${await safePanel('Onboarding', async () => { const cs = (await load(sql)).filter((c) => c.stage === 'onboarding');
    return section('Onboarding', cs.length ? html`<ul class="sl-onb">${cs.map((c) => html`<li class="sl-onb-item"><div>${name(c)}<br><span class="dim">Responsible: ${roleTitle(c.owner)}</span></div>
    <ol class="sl-steps" aria-label="Progress for ${c.name}">${steps.map((s, i) => html`<li ${i < 3 ? raw('data-done="1"') : i === 3 ? raw('aria-current="step" data-now="1"') : ''}>${i < 3 ? icon('check') : ''}${humanize(s)}</li>`)}</ol>
    <div>${c.next_action ? html`Next: ${c.next_action}` : html`<span class="pill t-warn">${icon('alert')}No next action set</span>`}</div></li>`)}</ul>` : emptyState('No salon is onboarding.'), 'Stage position only'); }, { id: 'sl-onboarding' })}
    ${await safePanel('Checklist and blockers', async () => { const items = await checklists(sql);
      const lists = [...new Set(items.map((i) => i.checklist_id))].map((id) => ({ id, contact: items.find((i) => i.checklist_id === id)!.contact, rows: items.filter((i) => i.checklist_id === id) }));
      return section('Checklist and blockers', lists.length ? html`<ul class="sl-onb">${lists.map((l) => html`<li class="sl-onb-item"><div><span class="strong">${l.contact}</span><br><span class="dim">${l.rows.filter((r) => r.done).length} of ${l.rows.length} done${l.rows.some((r) => r.blocked_reason) ? `, ${l.rows.filter((r) => r.blocked_reason).length} blocked` : ''}</span></div><ol class="sl-steps" aria-label="Checklist for ${l.contact}">${l.rows.map((r) => html`<li ${r.done ? raw('data-done="1"') : ''}>${r.done ? icon('check') : ''}${r.label}${r.blocked_reason ? html` <span class="pill t-warn">Blocked: ${r.blocked_reason}</span>` : ''}</li>`)}</ol></li>`)}</ul>` : emptyState('No onboarding checklist exists yet.', 'A checklist is created per salon through the sales API.')); }, { id: 'sl-checklists' })}`;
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
