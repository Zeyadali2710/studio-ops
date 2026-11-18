import type { DeptModule } from './types.ts';
import type { Sql } from '../db.ts';
import type { Session } from '../auth.ts';
import { getSetting } from '../db.ts';
import { html, raw, section, kpi, stats, table, badge, icon, emptyState, callout, inspectLink, money, dollars, humanize, time, form, deptDot, deptName, DEPT_HUE, type Raw } from '../ui.ts';

/**
 * Finance workspace. Overview = financial analytics (interactive cash chart + exceptions rail). Cash Flow is the 13-week view; the
 * other tabs reuse the live finance renderers so every existing action (materiality, assumption versions, bank CSV import, Stripe
 * sync) keeps its form and route. Nothing here invents a figure: what the system does not record is labelled "Awaiting backend",
 * forecasts say they run on placeholder assumptions, and booking value is never shown as revenue or cash.
 */
type Pt = [string, number];
interface Line { name: string; kind: 'actual' | 'forecast'; pts: Pt[]; dash?: boolean }
interface Series { id: string; label: string; note: string; lines: Line[]; reserve?: number | null }

const awaiting = (what: string) => html`<span class="pill t-muted">Awaiting backend</span> <span class="dim">${what}</span>`;
const n = (v: unknown) => Number(v ?? 0);
const css = raw('<link rel="stylesheet" href="/assets/dept-finance.css"><script src="/assets/dept-finance.js" defer></script>');

async function load(sql: Sql) {
  const [f13] = await sql<{ body: any; as_of: Date; assumption_version: number; demo: boolean }[]>`SELECT body, as_of, assumption_version, demo FROM financial_snapshots WHERE kind = 'forecast13w' ORDER BY as_of DESC LIMIT 1`;
  const [f12] = await sql<{ body: any; assumption_version: number; demo: boolean }[]>`SELECT body, assumption_version, demo FROM financial_snapshots WHERE kind = 'forecast12m' ORDER BY as_of DESC LIMIT 1`;
  const [recon] = await sql<{ body: any; as_of: Date; source_period: string; recon_status: string; demo: boolean }[]>`SELECT body, as_of, source_period, recon_status, demo FROM financial_snapshots WHERE kind = 'reconciliation' ORDER BY as_of DESC LIMIT 1`;
  const assumptions = await sql<{ version: number; body: any; note: string }[]>`SELECT version, body, note FROM forecast_assumptions ORDER BY version DESC LIMIT 1`;
  const exceptions = await sql<{ id: string; title: string; status: string; data: any; demo: boolean }[]>`SELECT id, title, status, data, demo FROM cases WHERE kind = 'finance_exception' AND closed_at IS NULL ORDER BY created_at DESC LIMIT 20`;
  const bank = await sql<{ d: string; i: string; o: string }[]>`SELECT occurred_on::text d, sum(CASE WHEN amount_cents > 0 THEN amount_cents ELSE 0 END)::text i, sum(CASE WHEN amount_cents < 0 THEN -amount_cents ELSE 0 END)::text o FROM fin_lines WHERE source = 'bank' AND occurred_on >= current_date - 365 GROUP BY 1 ORDER BY 1`;
  const exp = await sql<{ d: string; c: string }[]>`SELECT date_trunc('week', incurred_on)::date::text d, sum(amount_cents)::text c FROM expenses WHERE incurred_on >= current_date - 365 GROUP BY 1 ORDER BY 1`;
  const [spend] = await sql<{ exp30: string; ai30: string; bank30: string; bankRows: number; book30: string; demo: boolean }[]>`SELECT
    (SELECT COALESCE(sum(amount_cents),0) FROM expenses WHERE incurred_on >= current_date - 30)::text exp30,
    (SELECT COALESCE(sum(cost_cents),0) FROM runs WHERE started_at >= now() - interval '30 days')::text ai30,
    (SELECT COALESCE(sum(amount_cents),0) FROM fin_lines WHERE source = 'bank' AND occurred_on >= current_date - 30)::text bank30,
    (SELECT count(*) FROM fin_lines WHERE source = 'bank')::int "bankRows",
    (SELECT COALESCE(sum(amount_cents),0) FROM fin_lines WHERE source = 'ledger' AND kind = 'charge' AND occurred_on >= current_date - 30)::text book30,
    COALESCE((SELECT bool_or(demo) FROM fin_imports), false) demo`;
  const byKind = await sql<{ source: string; kind: string; c: string; k: number }[]>`SELECT source, kind, sum(amount_cents)::text c, count(*)::int k FROM fin_lines WHERE occurred_on >= current_date - 90 GROUP BY 1, 2 ORDER BY abs(sum(amount_cents)) DESC`;
  const recent = await sql<{ source: string; kind: string; ref: string; amount_cents: string; occurred_on: string; demo: boolean }[]>`SELECT l.source, l.kind, l.ref, l.amount_cents::text, l.occurred_on::text, i.demo FROM fin_lines l JOIN fin_imports i ON i.id = l.import_id ORDER BY l.occurred_on DESC, l.id DESC LIMIT 5`;
  const byDept = await sql<{ department: string; c: number }[]>`SELECT w.department, COALESCE(sum(r.cost_cents),0)::int c FROM runs r JOIN work_orders w ON w.id = r.work_order_id WHERE r.started_at > date_trunc('month', now()) GROUP BY 1 HAVING sum(r.cost_cents) > 0 ORDER BY 2 DESC`;
  const materiality = await getSetting<number | null>(sql, 'finance.materiality_cents', null);
  return { f13, f12, recon, a: assumptions[0], exceptions, bank, exp, spend: spend!, byKind, recent, byDept, materiality };
}

function seriesOf(d: Awaited<ReturnType<typeof load>>): Series[] {
  const w: any[] = d.f13?.body.periods ?? [];
  const f = (name: string, g: (p: any) => number): Line => ({ name, kind: 'forecast', pts: w.map((p) => [p.label, g(p)] as Pt) });
  const bankIn: Pt[] = d.bank.map((b) => [b.d, n(b.i)]); const bankOut: Pt[] = d.bank.map((b) => [b.d, n(b.o)]);
  const bankNet: Pt[] = d.bank.map((b) => [b.d, n(b.i) - n(b.o)]);
  const fc = d.f13 ? `Forecast from assumptions v${d.f13.assumption_version}; inputs are placeholders until the pilot produces actuals.` : 'No forecast has run yet.';
  const reserve = d.a ? n(d.a.body.reserveCents) : null;
  return [
    { id: 'cash', label: 'Cash balance', note: `Forecast closing cash per week, not a bank balance. ${fc}`, reserve, lines: w.length ? [f('Forecast closing cash', (p) => p.closingCents)] : [] },
    { id: 'flow', label: 'Cash in vs out', note: bankIn.length ? 'Bank-file deposits (in) and withdrawals (out) per day, from imported bank CSVs. Not a balance.' : `No bank lines imported, so this shows the forecast. ${fc}`,
      lines: bankIn.length ? [{ name: 'Cash in (bank)', kind: 'actual', pts: bankIn }, { name: 'Cash out (bank)', kind: 'actual', pts: bankOut, dash: true }] : w.length ? [f('Receipts (forecast)', (p) => p.receiptsCents), { ...f('Payments (forecast)', (p) => p.paymentsCents), dash: true }] : [] },
    { id: 'rev', label: 'Revenue vs expenses', note: `Platform revenue is not recorded as an actual; the revenue line is the forecast estimate. Recorded expenses are actual. ${fc}`,
      lines: [...(w.length ? [f('Revenue (forecast estimate)', (p) => p.revenueCents), { ...f('Payments (forecast)', (p) => p.paymentsCents), dash: true }] : []), ...(d.exp.length ? [{ name: 'Recorded expenses (actual, weekly)', kind: 'actual' as const, pts: d.exp.map((e) => [e.d, n(e.c)] as Pt) }] : [])] },
    { id: 'net', label: 'Net cash flow', note: bankNet.length ? 'Bank deposits minus withdrawals per day (actual).' : `No bank lines imported, so this shows the forecast. ${fc}`,
      lines: bankNet.length ? [{ name: 'Net movement (bank)', kind: 'actual', pts: bankNet }] : w.length ? [f('Net (forecast)', (p) => p.receiptsCents - p.paymentsCents)] : [] },
  ];
}


function chartPanel(d: Awaited<ReturnType<typeof load>>): Raw {
  const series = seriesOf(d);
  const data = JSON.stringify(series).replace(/</g, '\\u003c');
  const tables = series.map((s) => html`<div class="fc-table" data-series="${s.id}"><h3>${s.label}</h3>${s.lines.length ? table(s.lines.flatMap((l) => l.pts.map(([t, v]) => ({ l, t, v }))), [['Date', (r) => r.t], ['Series', (r) => r.l.name], ['Basis', (r) => r.l.kind === 'actual' ? 'Actual' : 'Forecast'], ['Amount (AUD)', (r) => money(r.v)]], '', 'num dense') : emptyState('No data for this view yet.')}</div>`);
  return section('Cash analytics', html`<div class="fc" data-fin-chart>
    <div class="fc-controls"><div class="seg" role="radiogroup" aria-label="Series">${series.map((s, i) => html`<button type="button" class="seg-btn" role="radio" data-series-btn="${s.id}" aria-checked="${i === 0 ? 'true' : 'false'}">${s.label}</button>`)}</div>
      <div class="seg" role="radiogroup" aria-label="Period">${[['7', '7d'], ['30', '30d'], ['90', '90d'], ['365', '12m']].map(([v, l], i) => html`<button type="button" class="seg-btn" role="radio" data-range-btn="${v}" aria-checked="${i === 3 ? 'true' : 'false'}">${l}</button>`)}</div></div>
    <ul class="fc-legend" aria-label="Legend" data-legend></ul>
    <div class="fc-stage" tabindex="0" role="application" aria-roledescription="line chart" aria-label="Cash chart. Left and right arrow keys move between points; the values are announced below." data-stage><svg class="fc-svg" role="img" aria-label="Cash chart" data-svg></svg><div class="fc-empty" data-empty hidden>${emptyState('No data in this period.', 'Try a longer period, or import bank data and run the forecast.')}</div></div>
    <p class="fc-readout" role="status" aria-live="polite" data-readout>Select a point, or focus the chart and use the arrow keys.</p>
    <p class="chart-note" data-note></p>
    <details class="source"><summary>${icon('chevronRight')}Table alternative</summary>${tables}</details>
    <script type="application/json" id="fin-chart-data">${raw(data)}</script></div>`, html`AUD · units in whole dollars`, { id: 'cash-chart', cls: 'fc-panel' });
}

const materialityForm = (s: Session, cents: number | null) => s.role === 'founder' || s.role === 'accountant'
  ? form(s, '/finance/materiality', html`<label class="field"><span>Materiality threshold, AUD (blank escalates every difference)</span><input id="materiality" name="dollars" type="number" min="0" step="0.01" value="${cents == null ? '' : (cents / 100).toFixed(2)}"></label>`, 'Save threshold') : '';

async function overview(sql: Sql, s: Session): Promise<Raw> {
  const d = await load(sql);
  const sp = d.spend; const w: any[] = d.f13?.body.periods ?? [];
  const reserve = d.a ? n(d.a.body.reserveCents) : null;
  const runway = d.f13 ? (d.f13.body.runwayWeek ? `Below reserve in week ${d.f13.body.runwayWeek}` : 'Above reserve for all 13 weeks') : '—';
  const burn = n(sp.exp30) + n(sp.ai30);
  const fcRev = w.reduce((a, p) => a + n(p.revenueCents), 0);
  const exTotal = d.exceptions.reduce((a, e) => a + Math.abs(n(e.data.differenceCents)), 0);
  const est = html`<span class="pill t-warn">Estimate</span>`;
  const demoNote = sp.demo || d.f13?.demo ? html` <span class="pill t-warn demo-badge">Demonstration data</span>` : '';
  const strip = stats(
    kpi('Actual cash', html`<span class="pill t-muted">Awaiting backend</span>`, 'No bank balance is recorded; bank CSVs carry movements only. Never inferred from the forecast.'),
    kpi('Platform revenue', fcRev || d.f13 ? dollars(fcRev) : '—', html`${est} Forecast, next 13 weeks, placeholder inputs. Actual platform revenue: awaiting backend.`),
    kpi('Operating spend', dollars(burn), html`<span class="pill t-good">Actual</span> Last 30 days: recorded expenses ${dollars(n(sp.exp30))} plus AI run cost ${dollars(n(sp.ai30))}.`),
    kpi('Runway', runway, d.f13 ? html`${est} 13-week forecast against a ${reserve != null ? dollars(reserve) : 'unset'} reserve.` : 'No forecast has run yet.', d.f13?.body.runwayWeek ? 'bad' : ''),
    kpi('Net movement', sp.bankRows ? dollars(n(sp.bank30)) : html`<span class="pill t-muted">Awaiting backend</span>`, sp.bankRows ? html`<span class="pill t-good">Actual</span> Bank deposits minus withdrawals, last 30 days, from imported files.` : 'Import a bank file to see real movement.'));

  const alerts: Raw[] = [];
  if (d.materiality == null) alerts.push(html`<li>${icon('alert')}<span>No materiality threshold is approved, so <strong>every difference escalates</strong>.</span></li>`);
  if (d.f13?.body.runwayWeek) alerts.push(html`<li>${icon('alert')}<span>Forecast cash drops below the reserve in week ${d.f13.body.runwayWeek} (placeholder inputs).</span></li>`);
  if (!d.f13) alerts.push(html`<li>${icon('info')}<span>No 13-week forecast yet. It runs Mondays at 08:00 Sydney.</span></li>`);
  if (!sp.bankRows) alerts.push(html`<li>${icon('info')}<span>No bank lines imported; cash movement and settlement checks are blind.</span></li>`);
  const upcoming = d.a ? [['Hosting', d.a.body.hostingPerMonthCents], ['AI', d.a.body.aiPerMonthCents], ['Other fixed costs', d.a.body.fixedPerMonthCents]] as [string, unknown][] : [];

  const rail = html`<aside class="fo-rail" aria-label="Finance exceptions and alerts">
    ${section('Reconciliation exceptions', html`${d.exceptions.length ? html`<ul class="caselist" role="list">${d.exceptions.slice(0, 5).map((e) => html`<li class="case-row"><div class="case-main">${inspectLink(`/work/${e.id}`, e.title)}<p class="case-meta">${money(e.data.differenceCents)} · ${e.data.ageDays ?? '?'} days old</p></div><span class="case-status">${badge(e.status)}</span></li>`)}</ul>` : emptyState(d.recon ? 'Ledger, Stripe and bank agree.' : 'Nothing to reconcile by hand.', d.recon ? '' : 'No reconciliation has run yet.')}
      <p><a class="btn btn-sm" href="/departments/finance?tab=reconciliation">Open reconciliation</a></p>`, d.exceptions.length ? `${d.exceptions.length} open · ${money(exTotal)}` : '', { id: 'fo-exceptions' })}
    ${section('Alerts', alerts.length ? html`<ul class="fo-alerts">${alerts}</ul>` : html`<p class="dim">No finance alerts.</p>`, '', { id: 'fo-alerts' })}
    ${section('Upcoming expenses', html`${awaiting('No scheduled or upcoming expense records exist.')}${upcoming.length ? html`<p class="hint">Monthly cost assumptions in the forecast (${est}, not commitments):</p><dl class="fo-dl">${upcoming.map(([k, v]) => html`<div><dt>${k}</dt><dd>${money(n(v))}</dd></div>`)}</dl>` : ''}`, '', { id: 'fo-upcoming' })}
    ${materialityForm(s, d.materiality) ? section('Materiality', html`<p class="hint">${d.materiality == null ? 'Not set.' : html`Differences under <strong>${money(d.materiality)}</strong> do not escalate.`}</p>${materialityForm(s, d.materiality)}`, '', { id: 'fo-materiality' }) : ''}
  </aside>`;

  const kinds = d.byKind;
  const max = Math.max(1, ...kinds.map((k) => Math.abs(n(k.c))));
  const bar = (label: unknown, v: number, text: string, hue?: string) => html`<li><span class="hbar-label">${label}</span><span class="hbar-track"><span class="hbar-fill" style="width:${(Math.abs(v) / (hue ? Math.max(1, ...d.byDept.map((x) => x.c)) : max) * 100).toFixed(1)}%${hue ? `;--hue:${hue}` : ''}"></span></span><span class="hbar-value">${text}</span></li>`;
  const support = html`<div class="cols">
    ${section('AI spend by department', d.byDept.length ? html`<ul class="hbars" aria-label="AI spend by department this month">${d.byDept.map((x) => bar(html`${deptDot(x.department)}${deptName(x.department)}`, x.c, money(x.c), DEPT_HUE[x.department]))}</ul>` : emptyState('No model spend recorded this month.'), 'Actual this month · AUD', { id: 'fo-spend' })}
    ${section('Money by type, last 90 days', kinds.length ? html`<ul class="hbars" aria-label="Verified money lines by source and type">${kinds.map((k) => bar(`${humanize(k.source)} ${k.kind}`, n(k.c), money(n(k.c))))}</ul><p class="chart-note">Booking value (ledger charges) is what customers paid salons, not Studio revenue; payouts and bank lines are cash. Platform revenue itself is not recorded as an actual.</p>` : emptyState('No ledger, Stripe or bank lines in the last 90 days.'), 'Verified imported lines · AUD', { id: 'fo-kinds' })}</div>`;

  const a = d.a?.body;
  const forecast = section('Forecast and assumptions', d.f13 ? html`<p class="lede">${est} <span>13-week closing cash ranges from ${dollars(Math.min(...w.map((p) => n(p.closingCents))))} to ${dollars(Math.max(...w.map((p) => n(p.closingCents))))}.</span></p>
      <p class="hint">Stated assumptions (v${d.f13.assumption_version}): ${a ? `${n(a.activeSalons)} active salons, +${n(a.salonsOnboardedPerWeek)} per week, ${n(a.effectiveCommissionBp) / 100}% effective commission, ${Math.round(n(a.completionRate) * 100)}% completion, ${dollars(n(a.openingCashCents))} opening cash.` : 'not available.'} These are placeholders, not measured results. <a href="/departments/finance?tab=forecasts">Versions and edit</a></p>` : emptyState('No forecast yet.', 'It runs Mondays at 08:00 Sydney.'), d.f13 ? `Computed ${time(d.f13.as_of)}` : '', { id: 'fo-forecast' });
  const tx = section('Recent transactions', table(d.recent, [['Date', (r) => r.occurred_on], ['Source', (r) => r.source], ['Type', (r) => humanize(r.kind)], ['Reference', (r) => html`<code>${r.ref}</code>${r.demo ? html` <span class="pill t-warn demo-badge">Demonstration data</span>` : ''}`], ['Amount', (r) => money(n(r.amount_cents))]], 'No transactions imported yet.', 'num dense'), 'Latest 5 imported lines · AUD', { id: 'fo-tx' });

  return html`${css}<div class="fo">${demoNote ? html`<p class="fo-demo">${demoNote}</p>` : ''}${strip}
    <div class="fo-grid"><div class="fo-main">${chartPanel(d)}${support}${forecast}${tx}</div>${rail}</div></div>`;
}

async function cashFlow(sql: Sql): Promise<Raw> {
  const d = await load(sql); const w: any[] = d.f13?.body.periods ?? [];
  return html`${css}<div class="fo">${callout(html`<p>Closing cash here is a forecast on placeholder assumptions${d.f13 ? ` (v${d.f13.assumption_version})` : ''}, not a bank balance.</p>`, 'warn', 'info')}${chartPanel(d)}
    ${section('13-week view', w.length ? table(w, [['Week of', (p) => p.label], ['Opening', (p) => money(p.openingCents)], ['Receipts', (p) => money(p.receiptsCents)], ['Payments', (p) => money(p.paymentsCents)], ['Net', (p) => money(p.receiptsCents - p.paymentsCents)], ['Closing', (p) => money(p.closingCents)]], '', 'num dense') : emptyState('No cash forecast yet.', 'It runs Mondays at 08:00 Sydney.'), d.f13 ? html`Forecast · computed ${time(d.f13.as_of)}` : '', { id: 'cf-13' })}</div>`;
}

async function embed(sql: Sql, s: Session, tab: string, extra: Raw | string = '') {
  const { finance } = await import('../dashboard.ts');
  const o = await finance(sql, s, { tab, embedded: '1' });
  return html`${css}<div class="fo">${extra}${'body' in o ? o.body : o}</div>`;
}
const gap = (title: string, what: string) => section(title, html`<p>${awaiting(what)}</p>`, '', { cls: 'fo-gap' });

export const dept: DeptModule = {
  overview,
  tab: async (sql, s, slug) => {
    switch (slug) {
      case 'cash-flow': return cashFlow(sql);
      case 'forecasts': return embed(sql, s, 'forecast', gap('Scenarios: Base, Conservative, Optimistic', 'Only one assumption set is stored per version (shown below as the Base case). Scenario sets over 12 months need a backend that records named scenarios.'));
      case 'reconciliation': return embed(sql, s, 'reconciliation', gap('Evidence and assignment', 'Matched and unmatched lines are computed from provider ids. Attaching evidence and assigning an exception to a named owner is not recorded yet; open an exception to work it as a case.'));
      case 'expenses': return embed(sql, s, 'expenses');
      case 'valuation': return embed(sql, s, 'valuation', gap('Dated scenarios and sensitivity', 'One scenario is stored per run. Saved, dated scenario history and editable sensitivity inputs are not recorded yet; multiples are placeholders until comparables are sourced.'));
      case 'reports': return embed(sql, s, 'reports', gap('Exports', 'Close packages are listed below when a month has been closed. Downloadable exports (CSV or PDF) are not built yet.'));
      default: return null;
    }
  },
};
