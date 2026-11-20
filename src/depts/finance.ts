import type { DeptModule } from './types.ts';
import type { Sql } from '../db.ts';
import type { Session } from '../auth.ts';
import { getSetting } from '../db.ts';
import { moneyOverview, upcomingExpenses, listScenarios, listValuations, listExports, exceptionDetail } from '../svc/finance.ts';
import type { Actor } from '../svc/shared-b.ts';
import { notice, bform, field, hidden, sel } from '../svc/b-ui.ts';
import { html, raw, section, kpi, stats, table, badge, icon, emptyState, callout, inspectLink, money, dollars, humanize, time, form, deptDot, deptName, DEPT_HUE, type Raw, inlineState, staleNote, safePanel, shared } from '../ui.ts';

/**
 * Finance workspace. Overview = financial analytics (interactive cash chart + exceptions rail). Cash Flow is the 13-week view; the
 * other tabs reuse the live finance renderers so every existing action (materiality, assumption versions, bank CSV import, Stripe
 * sync) keeps its form and route. Nothing here invents a figure: what the system does not record is labelled "Awaiting backend",
 * forecasts say they run on placeholder assumptions, and booking value is never shown as revenue or cash.
 */
type Pt = [string, number];
interface Line { name: string; kind: 'actual' | 'forecast'; pts: Pt[]; dash?: boolean }
interface Series { id: string; label: string; note: string; lines: Line[]; reserve?: number | null }

const n = (v: unknown) => Number(v ?? 0);
const css = raw('<link rel="stylesheet" href="/assets/dept-finance.css"><script src="/assets/dept-finance.js" defer></script>');

const RESTRICTED_EXCEPTION = 'Restricted finance exception case'; // same masked label as office.ts for non-founders
/** One shared, memoised query per data set. A panel awaits only the ones it needs, so a failed query degrades only the panels that use it. */
function parts(sql: Sql, founder = false) {
  return {
    f13: shared(async () => (await sql<{ body: any; as_of: Date; assumption_version: number; demo: boolean }[]>`SELECT body, as_of, assumption_version, demo FROM financial_snapshots WHERE kind = 'forecast13w' ORDER BY as_of DESC LIMIT 1`)[0]),
    recon: shared(async () => (await sql<{ body: any; as_of: Date; source_period: string; recon_status: string; demo: boolean }[]>`SELECT body, as_of, source_period, recon_status, demo FROM financial_snapshots WHERE kind = 'reconciliation' ORDER BY as_of DESC LIMIT 1`)[0]),
    a: shared(async () => (await sql<{ version: number; body: any; note: string }[]>`SELECT version, body, note FROM forecast_assumptions ORDER BY version DESC LIMIT 1`)[0]),
    exceptions: shared(() => sql<{ id: string; title: string; status: string; data: any; demo: boolean }[]>`SELECT id, CASE WHEN ${founder} OR sensitivity <> 'restricted' THEN title ELSE ${RESTRICTED_EXCEPTION} END AS title, status, CASE WHEN ${founder} OR sensitivity <> 'restricted' THEN data ELSE '{}'::jsonb END AS data, demo FROM cases WHERE kind = 'finance_exception' AND closed_at IS NULL ORDER BY created_at DESC LIMIT 20`),
    bank: shared(() => sql<{ d: string; i: string; o: string }[]>`SELECT occurred_on::text d, sum(CASE WHEN amount_cents > 0 THEN amount_cents ELSE 0 END)::text i, sum(CASE WHEN amount_cents < 0 THEN -amount_cents ELSE 0 END)::text o FROM fin_lines WHERE source = 'bank' AND occurred_on >= current_date - 365 GROUP BY 1 ORDER BY 1`),
    exp: shared(() => sql<{ d: string; c: string }[]>`SELECT date_trunc('week', incurred_on)::date::text d, sum(amount_cents)::text c FROM expenses WHERE incurred_on >= current_date - 365 GROUP BY 1 ORDER BY 1`),
    spend: shared(async () => (await sql<{ exp30: string; ai30: string; bank30: string; bankRows: number; book30: string; demo: boolean }[]>`SELECT
    (SELECT COALESCE(sum(amount_cents),0) FROM expenses WHERE incurred_on >= current_date - 30)::text exp30,
    (SELECT COALESCE(sum(cost_cents),0) FROM runs WHERE started_at >= now() - interval '30 days')::text ai30,
    (SELECT COALESCE(sum(amount_cents),0) FROM fin_lines WHERE source = 'bank' AND occurred_on >= current_date - 30)::text bank30,
    (SELECT count(*) FROM fin_lines WHERE source = 'bank')::int "bankRows",
    (SELECT COALESCE(sum(amount_cents),0) FROM fin_lines WHERE source = 'ledger' AND kind = 'charge' AND occurred_on >= current_date - 30)::text book30,
    COALESCE((SELECT bool_or(demo) FROM fin_imports), false) demo`)[0]!),
    byKind: shared(() => sql<{ source: string; kind: string; c: string; k: number }[]>`SELECT source, kind, sum(amount_cents)::text c, count(*)::int k FROM fin_lines WHERE occurred_on >= current_date - 90 GROUP BY 1, 2 ORDER BY abs(sum(amount_cents)) DESC`),
    recent: shared(() => sql<{ source: string; kind: string; ref: string; amount_cents: string; occurred_on: string; demo: boolean }[]>`SELECT l.source, l.kind, l.ref, l.amount_cents::text, l.occurred_on::text, i.demo FROM fin_lines l JOIN fin_imports i ON i.id = l.import_id ORDER BY l.occurred_on DESC, l.id DESC LIMIT 5`),
    byDept: shared(() => sql<{ department: string; c: number }[]>`SELECT w.department, COALESCE(sum(r.cost_cents),0)::int c FROM runs r JOIN work_orders w ON w.id = r.work_order_id WHERE r.started_at > date_trunc('month', now()) GROUP BY 1 HAVING sum(r.cost_cents) > 0 ORDER BY 2 DESC`),
    materiality: shared(() => getSetting<number | null>(sql, 'finance.materiality_cents', null)),
  };
}
type Parts = ReturnType<typeof parts>;
/** What the cash chart and the cash-flow view need. */
async function chartData(p: Parts) { const [f13, a, bank, exp] = await Promise.all([p.f13(), p.a(), p.bank(), p.exp()]); return { f13, a, bank, exp }; }
type ChartData = Awaited<ReturnType<typeof chartData>>;

function seriesOf(d: ChartData): Series[] {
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


function chartPanel(d: ChartData): Raw {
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
    <p class="fc-open"><a class="btn btn-sm" data-inspect data-chart-link href="/records/chart?series=cash&from=${new Date(Date.now() - 364 * 864e5).toISOString().slice(0, 10)}&to=${new Date().toISOString().slice(0, 10)}&dept=finance">Open recorded bank lines for this period</a></p>
    <details class="source"><summary>${icon('chevronRight')}Table alternative</summary>${tables}</details>
    <script type="application/json" id="fin-chart-data">${raw(data)}</script></div>`, html`AUD · units in whole dollars`, { id: 'cash-chart', cls: 'fc-panel' });
}

const materialityForm = (s: Session, cents: number | null) => s.role === 'founder' || s.role === 'accountant'
  ? form(s, '/finance/materiality', html`<label class="field"><span>Materiality threshold, AUD (blank escalates every difference)</span><input name="dollars" type="number" min="0" step="0.01" value="${cents == null ? '' : (cents / 100).toFixed(2)}"></label>`, 'Save threshold') : '';

const actorOf = (s: Session): Actor => ({ userId: s.userId, role: s.role });
const est0 = html`<span class="pill t-warn">Estimate</span>`;
function bankKpi(mo: Awaited<ReturnType<typeof moneyOverview>>): Raw {
  const b = mo.bank;
  if (b.state === 'none') return kpi('Actual cash', html`<span class="pill t-muted">No balance recorded</span>`, 'Bank CSVs carry movements only and the bank feed is not connected. Record a balance from a statement (Cash Flow tab). Never inferred from the forecast.');
  return kpi('Actual cash', dollars(b.balanceCents), html`${b.state === 'verified' ? html`<span class="pill t-good">Verified</span>` : html`<span class="pill t-warn">Unverified</span>`} ${b.accountLabel} as of ${b.asOf}${b.stale ? ' (stale)' : ''}. From a statement, not a feed.`, b.stale || b.state === 'unverified' ? 'warn' : '');
}
function revKpi(mo: Awaited<ReturnType<typeof moneyOverview>>, fcRev: number, hasForecast: boolean): Raw {
  const m = mo.months.find((x) => x.platformRevenueBasis === 'actual');
  if (m) return kpi('Platform revenue', dollars(m.platformRevenueCents), html`<span class="pill t-good">Actual</span> Commission for ${m.period}. Booking value ${dollars(m.bookingValueCents)} is separate and is not revenue.`);
  return kpi('Platform revenue', fcRev || hasForecast ? dollars(fcRev) : '—', html`${est0} Forecast, next 13 weeks, placeholder inputs. No actual commission is recorded yet (record it under Reports).`);
}
/** Monthly split of booking value (GMV), reductions, cash movements and platform revenue. Each column keeps its own basis. */
function moneySplit(mo: Awaited<ReturnType<typeof moneyOverview>>): Raw {
  return section('Revenue, booking value and liabilities', html`<p class="hint">${mo.definitions.bookingValue} ${mo.definitions.platformRevenue}</p>
    ${table(mo.months, [['Month', (m) => m.period], ['Booking value (GMV)', (m) => money(m.bookingValueCents)], ['Refunds', (m) => money(m.refundsCents)], ['Disputes', (m) => money(m.disputesCents)], ['Processor fees', (m) => money(m.processorFeesCents)], ['Stripe payouts', (m) => money(m.payoutsCents)],
      ['Platform revenue', (m) => m.platformRevenueCents == null ? html`<span class="dim">Not recorded</span>` : html`${money(m.platformRevenueCents)} <span class="pill t-${m.platformRevenueBasis === 'actual' ? 'good' : 'warn'}">${m.platformRevenueBasis === 'actual' ? 'Actual' : 'Estimate'}</span>`]], 'No imported lines or revenue records yet.', 'num dense')}
    <p class="hint">${mo.definitions.liabilities} Open liabilities recorded: <strong>${money(mo.liabilities.openCents)}</strong> across ${mo.liabilities.count}.</p>`, 'Imported lines de-duplicated by provider id', { id: 'fo-split' });
}

async function overview(sql: Sql, s: Session): Promise<Raw> {
  const P = parts(sql, s.role === 'founder'); const MO = shared(() => moneyOverview(sql, actorOf(s))); const UP = shared(() => upcomingExpenses(sql, actorOf(s), { days: 30 }));
  const est = html`<span class="pill t-warn">Estimate</span>`;
  const [demoNote, strip, chart, split, spendP, kindsP, forecast, tx, exceptionsP, alertsP, upcomingP, materialityP] = await Promise.all([
    (async () => { try { const [sp, f13] = await Promise.all([P.spend(), P.f13()]); return sp.demo || f13?.demo ? html`<p class="fo-demo"><span class="pill t-warn demo-badge">Demonstration data</span></p>` : ''; } catch { return ''; } })(),
    safePanel('Key figures', async () => {
      // One tile, one query: a failing source degrades its own tile (labelled, in place), not the whole strip.
      const SP = shared(() => P.spend()); const F13 = shared(() => P.f13()); const A = shared(() => P.a());
      const tile = async (label: string, fn: () => Promise<Raw>) => { try { return await fn(); } catch (e: any) { console.error(`[tile] finance ${label} failed:`, e?.code ?? '', e?.message); return kpi(label, inlineState('error'), 'This figure could not be loaded. The other figures are unaffected; reload to retry.', 'bad'); } };
      const fcRevOf = (f13: Awaited<ReturnType<typeof F13>>) => ((f13?.body.periods ?? []) as any[]).reduce((x, p) => x + n(p.revenueCents), 0);
      return stats(...await Promise.all([
        tile('Actual cash', async () => bankKpi(await MO())),
        tile('Platform revenue', async () => { const [mo, f13] = await Promise.all([MO(), F13()]); return revKpi(mo, fcRevOf(f13), !!f13); }),
        tile('Operating spend', async () => { const sp = await SP(); return kpi('Operating spend', dollars(n(sp.exp30) + n(sp.ai30)), html`<span class="pill t-good">Actual</span> Last 30 days: recorded expenses ${dollars(n(sp.exp30))} plus AI run cost ${dollars(n(sp.ai30))}.`); }),
        tile('Runway', async () => { const [f13, a] = await Promise.all([F13(), A()]); const reserve = a ? n(a.body.reserveCents) : null;
          const runway = f13 ? html`<span class="tile-text">${f13.body.runwayWeek ? `Below reserve in week ${f13.body.runwayWeek}` : 'Above reserve for 13 weeks'}</span>` : '—';
          return kpi('Runway', runway, f13 ? html`${est} 13-week forecast against a ${reserve != null ? dollars(reserve) : 'unset'} reserve.` : 'No forecast has run yet.', f13?.body.runwayWeek ? 'bad' : ''); }),
        tile('Net movement', async () => { const sp = await SP(); return kpi('Net movement', sp.bankRows ? dollars(n(sp.bank30)) : inlineState('awaiting_backend'), sp.bankRows ? html`<span class="pill t-good">Actual</span> Bank deposits minus withdrawals, last 30 days, from imported files.` : 'Import a bank file to see real movement.'); }),
      ]));
    }, { id: 'fo-tiles' }),
    safePanel('Cash analytics', async () => chartPanel(await chartData(P)), { id: 'cash-chart' }),
    safePanel('Revenue, booking value and liabilities', async () => moneySplit(await MO()), { id: 'fo-split' }),
    safePanel('AI spend by department', async () => { const byDept = await P.byDept(); const maxD = Math.max(1, ...byDept.map((x) => x.c));
      return section('AI spend by department', byDept.length ? html`<ul class="hbars" aria-label="AI spend by department this month">${byDept.map((x) => html`<li><span class="hbar-label">${deptDot(x.department)}${deptName(x.department)}</span><span class="hbar-track"><span class="hbar-fill" style="width:${(Math.abs(x.c) / maxD * 100).toFixed(1)}%;--hue:${DEPT_HUE[x.department]}"></span></span><span class="hbar-value">${money(x.c)}</span></li>`)}</ul>` : emptyState('No model spend recorded this month.'), 'Actual this month · AUD', { id: 'fo-spend' }); }, { id: 'fo-spend' }),
    safePanel('Money by type, last 90 days', async () => { const kinds = await P.byKind(); const max = Math.max(1, ...kinds.map((k) => Math.abs(n(k.c))));
      return section('Money by type, last 90 days', kinds.length ? html`<ul class="hbars" aria-label="Verified money lines by source and type">${kinds.map((k) => html`<li><span class="hbar-label">${`${humanize(k.source)} ${k.kind}`}</span><span class="hbar-track"><span class="hbar-fill" style="width:${(Math.abs(n(k.c)) / max * 100).toFixed(1)}%"></span></span><span class="hbar-value">${money(n(k.c))}</span></li>`)}</ul><p class="chart-note">Booking value (ledger charges) is what customers paid salons, not Studio revenue; payouts and bank lines are cash. Platform revenue itself is not recorded as an actual.</p>` : emptyState('No ledger, Stripe or bank lines in the last 90 days.'), 'Verified imported lines · AUD', { id: 'fo-kinds' }); }, { id: 'fo-kinds' }),
    safePanel('Forecast and assumptions', async () => {
      const [f13, a0] = await Promise.all([P.f13(), P.a()]); const w: any[] = f13?.body.periods ?? []; const a = a0?.body;
      return section('Forecast and assumptions', f13 ? html`${staleNote(f13.as_of, 8 * 24 * 60)}<p class="lede">${est} <span>13-week closing cash ranges from ${dollars(Math.min(...w.map((p) => n(p.closingCents))))} to ${dollars(Math.max(...w.map((p) => n(p.closingCents))))}.</span></p>
      <p class="hint">Stated assumptions (v${f13.assumption_version}): ${a ? `${n(a.activeSalons)} active salons, +${n(a.salonsOnboardedPerWeek)} per week, ${n(a.effectiveCommissionBp) / 100}% effective commission, ${Math.round(n(a.completionRate) * 100)}% completion, ${dollars(n(a.openingCashCents))} opening cash.` : 'not available.'} These are placeholders, not measured results. <a href="/departments/finance?tab=forecasts">Versions and edit</a></p>` : emptyState('No forecast yet.', 'It runs Mondays at 08:00 Sydney.'), f13 ? `Computed ${time(f13.as_of)}` : '', { id: 'fo-forecast' });
    }, { id: 'fo-forecast' }),
    safePanel('Recent transactions', async () => section('Recent transactions', table(await P.recent(), [['Date', (r) => r.occurred_on], ['Source', (r) => r.source], ['Type', (r) => humanize(r.kind)], ['Reference', (r) => html`<code>${r.ref}</code>${r.demo ? html` <span class="pill t-warn demo-badge">Demonstration data</span>` : ''}`], ['Amount', (r) => money(n(r.amount_cents))]], 'No transactions imported yet.', 'num dense'), 'Latest 5 imported lines · AUD', { id: 'fo-tx' }), { id: 'fo-tx' }),
    safePanel('Reconciliation exceptions', async () => {
      const [recon, exceptions] = await Promise.all([P.recon(), P.exceptions()]); const exTotal = exceptions.reduce((x, e) => x + Math.abs(n(e.data.differenceCents)), 0);
      return section('Reconciliation exceptions', html`${staleNote(recon?.as_of, 48 * 60)}${exceptions.length ? html`<ul class="caselist" role="list">${exceptions.slice(0, 5).map((e) => html`<li class="case-row"><div class="case-main">${inspectLink(`/work/${e.id}`, e.title)}<p class="case-meta">${money(e.data.differenceCents)} · ${e.data.ageDays ?? '?'} days old</p></div><span class="case-status">${badge(e.status)}</span></li>`)}</ul>` : emptyState(recon ? 'Ledger, Stripe and bank agree.' : 'Nothing to reconcile by hand.', recon ? '' : 'No reconciliation has run yet.')}
      <p><a class="btn btn-sm" href="/departments/finance?tab=reconciliation">Open reconciliation</a></p>`, exceptions.length ? `${exceptions.length} open · ${money(exTotal)}` : '', { id: 'fo-exceptions' });
    }, { id: 'fo-exceptions' }),
    safePanel('Alerts', async () => {
      const [mat, f13, sp] = await Promise.all([P.materiality(), P.f13(), P.spend()]); const alerts: Raw[] = [];
      if (mat == null) alerts.push(html`<li>${icon('alert')}<span>No materiality threshold is approved, so <strong>every difference escalates</strong>.</span></li>`);
      if (f13?.body.runwayWeek) alerts.push(html`<li>${icon('alert')}<span>Forecast cash drops below the reserve in week ${f13.body.runwayWeek} (placeholder inputs).</span></li>`);
      if (!f13) alerts.push(html`<li>${icon('info')}<span>No 13-week forecast yet. It runs Mondays at 08:00 Sydney.</span></li>`);
      if (!sp.bankRows) alerts.push(html`<li>${icon('info')}<span>No bank lines imported; cash movement and settlement checks are blind.</span></li>`);
      return section('Alerts', alerts.length ? html`<ul class="fo-alerts">${alerts}</ul>` : html`<p class="dim">No finance alerts.</p>`, '', { id: 'fo-alerts' });
    }, { id: 'fo-alerts' }),
    safePanel('Upcoming expenses', async () => {
      const [up, a] = await Promise.all([UP(), P.a()]);
      const upcoming = a ? [['Hosting', a.body.hostingPerMonthCents], ['AI', a.body.aiPerMonthCents], ['Other fixed costs', a.body.fixedPerMonthCents]] as [string, unknown][] : [];
      return section('Upcoming expenses', html`${up.items.length ? html`<ul class="plain">${up.items.slice(0, 8).map((x) => html`<li>${x.date} · ${x.vendor} <strong>${money(x.amountCents)}</strong> <span class="dim">${x.recurrence === 'once' ? '' : x.recurrence}</span></li>`)}</ul><p class="hint">Next 30 days, ${up.items.length} scheduled, total ${money(up.totalCents)}.</p>` : emptyState('No scheduled expenses in the next 30 days.', 'Add them under Expenses.')}${upcoming.length ? html`<p class="hint">Monthly cost assumptions in the forecast (${est}, not commitments):</p><dl class="fo-dl">${upcoming.map(([k, v]) => html`<div><dt>${k}</dt><dd>${money(n(v))}</dd></div>`)}</dl>` : ''}`, '', { id: 'fo-upcoming' });
    }, { id: 'fo-upcoming' }),
    materialityForm(s, null) === '' ? '' : safePanel('Materiality', async () => { const mat = await P.materiality();
      return section('Materiality', html`<p class="hint">${mat == null ? 'Not set.' : html`Differences under <strong>${money(mat)}</strong> do not escalate.`}</p>${materialityForm(s, mat)}`, '', { id: 'fo-materiality' }); }, { id: 'fo-materiality' }),
  ]);
  const rail = html`<aside class="fo-rail" aria-label="Finance exceptions and alerts">
    ${exceptionsP}
    ${alertsP}
    ${upcomingP}
    ${materialityP}
  </aside>`;
  return html`${css}<div class="fo">${demoNote}${strip}
    <div class="fo-grid"><div class="fo-main">${chart}${split}<div class="cols">
    ${spendP}
    ${kindsP}</div>${forecast}${tx}</div>${rail}</div></div>`;
}

async function cashFlow(sql: Sql): Promise<Raw> {
  const P = parts(sql);
  const [chart, weeks] = await Promise.all([
    safePanel('Cash analytics', async () => { const d = await chartData(P);
      return html`${callout(html`<p>Closing cash here is a forecast on placeholder assumptions${d.f13 ? ` (v${d.f13.assumption_version})` : ''}, not a bank balance.</p>`, 'warn', 'info')}${chartPanel(d)}`; }, { id: 'cash-chart' }),
    safePanel('13-week view', async () => { const f13 = await P.f13(); const w: any[] = f13?.body.periods ?? [];
      return section('13-week view', w.length ? html`${staleNote(f13?.as_of, 8 * 24 * 60)}${table(w, [['Week of', (p) => p.label], ['Opening', (p) => money(p.openingCents)], ['Receipts', (p) => money(p.receiptsCents)], ['Payments', (p) => money(p.paymentsCents)], ['Net', (p) => money(p.receiptsCents - p.paymentsCents)], ['Closing', (p) => money(p.closingCents)]], '', 'num dense')}` : emptyState('No cash forecast yet.', 'It runs Mondays at 08:00 Sydney.'), f13 ? html`Forecast · computed ${time(f13.as_of)}` : '', { id: 'cf-13' }); }, { id: 'cf-13' }),
  ]);
  return html`${css}<div class="fo">${chart}
    ${weeks}</div>`;
}

async function embed(sql: Sql, s: Session, tab: string, title: string, before: Raw | string = '', after: Raw | string = '') {
  const inner = await safePanel(title, async () => {
    const { finance } = await import('../dashboard.ts');
    const o = await finance(sql, s, { tab, embedded: '1' });
    return html`${'body' in o ? o.body : o}`;
  }, { id: `fo-embed-${tab}` });
  return html`${css}<div class="fo">${before}${inner}${after}</div>`;
}
const today = () => new Date().toISOString().slice(0, 10);
const canWrite = (s: Session) => s.role === 'founder' || s.role === 'accountant';
const empty = (what: string) => html`<p class="dim">No records yet. ${what}</p>`;

async function bankPanel(sql: Sql, s: Session): Promise<Raw> {
  const rows = await sql<{ id: string; account_label: string; source: string; as_of: string; amount_cents: string; verified: boolean; verified_by: string | null; recorded_by: string }[]>`SELECT id, account_label, source, as_of::text, amount_cents::text, verified, verified_by, recorded_by FROM bank_balances ORDER BY as_of DESC, created_at DESC LIMIT 12`;
  return section('Bank balance', html`<p class="hint">A balance is typed in from a bank statement and shown as <strong>Unverified</strong> until a named person confirms it. The bank feed is not connected (needs a bank-feed provider such as Basiq or Plaid with read-only access), and a balance is never worked out from the forecast.</p>
    ${rows.length ? table(rows, [['As of', (r) => r.as_of], ['Account', (r) => r.account_label], ['Balance', (r) => money(Number(r.amount_cents))], ['Source', (r) => humanize(r.source)], ['State', (r) => r.verified ? html`<span class="pill t-good">Verified</span> <span class="dim">${r.verified_by}</span>` : html`<span class="pill t-warn">Unverified</span>`],
      ['', (r) => r.verified || !canWrite(s) ? '' : bform(s, 'finance/bank-balance/verify', hidden('id', r.id), 'Verify against statement', { key: false })]], '', 'num dense') : empty('Record the first balance below.')}
    ${canWrite(s) ? bform(s, 'finance/bank-balance', html`<div class="action-row">${field('Account', html`<input name="accountLabel" required maxlength="80" value="Operating account">`)}${field('As of', html`<input name="asOf" type="date" required value="${today()}">`)}${field('Balance, AUD', html`<input name="amount" type="number" step="0.01" required>`)}</div>${hidden('source', 'manual_statement')}${field('Note', html`<input name="note" maxlength="500">`)}`, 'Record balance') : ''}`, 'Statement balances', { id: 'cf-bank' });
}

async function scheduledPanel(sql: Sql, s: Session): Promise<Raw> {
  const rows = await sql<{ id: string; vendor: string; category: string; amount_cents: number; due_on: string; recurrence: string; status: string }[]>`SELECT id, vendor, category, amount_cents, due_on::text, recurrence, status FROM scheduled_expenses WHERE status <> 'cancelled' ORDER BY due_on LIMIT 100`;
  const up = await upcomingExpenses(sql, { userId: s.userId, role: s.role }, { days: 90 });
  return section('Scheduled and upcoming expenses', html`<p class="hint">Commitments you have entered. They are not yet spent: the recorded expenses above are separate. Next 90 days: <strong>${money(up.totalCents)}</strong> across ${up.items.length} payments.</p>
    ${rows.length ? table(rows, [['Due', (r) => r.due_on], ['Vendor', (r) => r.vendor], ['Category', (r) => r.category], ['Amount', (r) => money(r.amount_cents)], ['Repeats', (r) => humanize(r.recurrence)], ['', (r) => canWrite(s) && r.status === 'scheduled' ? bform(s, 'finance/scheduled-expense/cancel', hidden('id', r.id), 'Cancel', { key: false }) : badge(r.status)]], '', 'num dense') : empty('Add a scheduled expense below.')}
    ${canWrite(s) ? bform(s, 'finance/scheduled-expense', html`<div class="action-row">${field('Vendor', html`<input name="vendor" required maxlength="120">`)}${field('Category', html`<input name="category" required maxlength="60" value="hosting">`)}${field('Amount, AUD', html`<input name="amount" type="number" step="0.01" min="0.01" required>`)}${field('Due', html`<input name="dueOn" type="date" required value="${today()}">`)}${field('Repeats', sel('recurrence', [['once', 'Once'], ['weekly', 'Weekly'], ['monthly', 'Monthly'], ['quarterly', 'Quarterly'], ['annual', 'Annual']]))}</div>`, 'Schedule expense') : ''}`, 'Entered by hand', { id: 'ex-scheduled' });
}

async function scenariosPanel(sql: Sql, s: Session): Promise<Raw> {
  const sc = await listScenarios(sql, { userId: s.userId, role: s.role });
  return section('Scenarios: Base, Conservative, Optimistic', html`<p class="hint">Each scenario freezes the assumption version it started from, any overrides, and the 12-month result it produced, so it can be reproduced. Results are <strong>estimates</strong> on placeholder inputs.</p>
    ${sc.length ? table(sc, [['Scenario', (r) => html`${humanize(r.name)} v${r.version}`], ['Assumptions', (r) => `v${r.assumption_version}${Object.keys(r.overrides).length ? ` + ${Object.keys(r.overrides).length} overrides` : ''}`], ['Starts', (r) => r.start_month], ['12-month revenue', (r) => html`${money(r.estimate.annualRevenueCents)} <span class="pill t-warn">Estimate</span>`], ['Runway', (r) => r.estimate.runwayMonth ? `Below reserve in month ${r.estimate.runwayMonth}` : 'Above reserve'], ['Reproducible', (r) => r.reproducible ? badge('done') : html`<span class="pill t-bad">Differs</span>`]], '', 'dense') : empty('Create the Base case first.')}
    ${canWrite(s) ? bform(s, 'finance/scenario', html`<div class="action-row">${field('Scenario', sel('name', [['base', 'Base'], ['conservative', 'Conservative'], ['optimistic', 'Optimistic']]))}${field('Starts', html`<input name="startMonth" pattern="\\d{4}-\\d{2}" required value="${today().slice(0, 7)}" size="8">`)}</div>${field('Note', html`<input name="note" maxlength="500">`)}<p class="hint">Uses the latest assumption version. Field overrides are available through the JSON API.</p>`, 'Create scenario version') : ''}`, 'Versioned', { id: 'fc-scenarios' });
}

async function exceptionsPanel(sql: Sql, s: Session): Promise<Raw> {
  const cases = await sql<{ id: string; title: string; status: string }[]>`SELECT id, CASE WHEN ${s.role === 'founder'} OR sensitivity <> 'restricted' THEN title ELSE ${RESTRICTED_EXCEPTION} END AS title, status FROM cases WHERE kind = 'finance_exception' AND closed_at IS NULL ORDER BY created_at DESC LIMIT 15`;
  const rows = await Promise.all(cases.map(async (c) => ({ c, d: await exceptionDetail(sql, { userId: s.userId, role: s.role }, c.id) })));
  return section('Evidence and assignment', rows.length ? html`<ul class="caselist" role="list">${rows.map(({ c, d }) => html`<li class="case-row"><div class="case-main">${inspectLink(`/work/${c.id}`, c.title)}
    <p class="case-meta">${d.assignment ? html`Owner <strong>${d.assignment.assignee}</strong>${d.assignment.due_on ? ` · due ${d.assignment.due_on}` : ''}` : 'Unassigned'} · ${d.evidence.length} evidence item${d.evidence.length === 1 ? '' : 's'}</p>
    ${d.evidence.length ? html`<ul class="plain">${d.evidence.map((e) => html`<li>${humanize(e.kind)}: ${e.description}${e.artifact_id ? html` <a href="/artifacts/${e.artifact_id}">file</a>` : ''}</li>`)}</ul>` : ''}
    ${canWrite(s) ? html`<details><summary>Assign or add evidence</summary>${bform(s, 'finance/exception/assign', html`${hidden('caseId', c.id)}<div class="action-row">${field('Owner', html`<input name="assignee" required maxlength="80" value="${d.assignment?.assignee ?? ''}">`)}${field('Due', html`<input name="dueOn" type="date">`)}</div>`, 'Assign')}
      ${bform(s, 'finance/exception/evidence', html`${hidden('caseId', c.id)}<div class="action-row">${field('Kind', sel('kind', [['note', 'Note'], ['statement', 'Statement'], ['receipt', 'Receipt'], ['email', 'Email'], ['link', 'Link']]))}${field('Description', html`<input name="description" required maxlength="2000">`)}</div>${field('Reference or pasted text', html`<textarea name="content" rows="2"></textarea>`)}`, 'Attach evidence', { key: false })}</details>` : ''}</div></li>`)}</ul>` : emptyState('No open reconciliation exceptions.'), 'Owner and evidence are recorded and audited', { id: 'rc-evidence' });
}

async function valuationPanel(sql: Sql, s: Session): Promise<Raw> {
  const v = await listValuations(sql, { userId: s.userId, role: s.role });
  return section('Valuation history', html`<p class="hint">Dated, saved valuations of a stored scenario. Low, mid and high are a range of <strong>estimates</strong>; revenue multiples stay placeholders until sourced comparables are recorded, and the evidence still missing is counted on each row.</p>
    ${v.length ? table(v, [['As of', (r) => r.as_of], ['Method', (r) => humanize(r.method)], ['Low', (r) => money(Number(r.low_cents))], ['Mid', (r) => money(Number(r.mid_cents))], ['High', (r) => money(Number(r.high_cents))], ['Scenario', (r) => r.inputs?.scenario ? `${humanize(r.inputs.scenario.name)} v${r.inputs.scenario.version}` : '—'], ['Data quality', (r) => badge(r.data_quality)], ['Missing evidence', (r) => html`<span class="dim">${r.missing_evidence.length} item${r.missing_evidence.length === 1 ? '' : 's'}</span>`]], '', 'num dense') : empty('Save one from a scenario below.')}
    ${canWrite(s) ? bform(s, 'finance/valuation', html`${field('As of', html`<input name="asOf" type="date" required value="${today()}">`)}<p class="hint">Values the latest Base scenario with placeholder multiples.</p>`, 'Save valuation') : ''}`, 'Saved by date', { id: 'va-history' });
}

async function exportsPanel(sql: Sql, s: Session): Promise<Raw> {
  const ex = await listExports(sql, { userId: s.userId, role: s.role });
  return section('Exports', html`${ex.length ? table(ex, [['When', (r) => time(r.created_at)], ['Report', (r) => humanize(r.report)], ['Rows', (r) => r.row_count ?? '—'], ['By', (r) => r.requested_by], ['File', (r) => r.artifact_id ? html`<a href="/artifacts/${r.artifact_id}">Download CSV</a>` : badge(r.status)]], '', 'dense') : empty('Run an export below.')}
    ${canWrite(s) ? bform(s, 'finance/export', html`<div class="action-row">${field('Report', sel('report', [['money_monthly', 'Monthly money split'], ['bank_balances', 'Bank balances'], ['scheduled_expenses', 'Scheduled expenses'], ['expenses', 'Recorded expenses'], ['reconciliation_exceptions', 'Reconciliation exceptions'], ['scenarios', 'Forecast scenarios']]))}${field('From', html`<input name="from" type="date">`)}${field('To', html`<input name="to" type="date">`)}</div>`, 'Export CSV') : ''}`, 'CSV files in the artifact store; PDF is not built', { id: 're-exports' });
}

async function revenuePanel(sql: Sql, s: Session): Promise<Raw> {
  const rows = await sql<{ period: string; platform_revenue_cents: string; basis: string; source: string; evidence_ref: string | null }[]>`SELECT period, platform_revenue_cents::text, basis, source, evidence_ref FROM revenue_recognition ORDER BY period DESC, basis LIMIT 24`;
  return section('Record platform revenue', html`<p class="hint">Platform revenue is Studio commission only. An <strong>actual</strong> needs an evidence reference (a Stripe application-fee report or statement line); an estimate is labelled as one. Booking value is never entered here.</p>
    ${rows.length ? table(rows, [['Month', (r) => r.period], ['Amount', (r) => money(Number(r.platform_revenue_cents))], ['Basis', (r) => r.basis === 'actual' ? html`<span class="pill t-good">Actual</span>` : html`<span class="pill t-warn">Estimate</span>`], ['Source', (r) => humanize(r.source)], ['Evidence', (r) => r.evidence_ref ?? '—']], '', 'num dense') : empty('No commission recorded.')}
    ${canWrite(s) ? bform(s, 'finance/revenue', html`<div class="action-row">${field('Month', html`<input name="period" pattern="\\d{4}-\\d{2}" required value="${today().slice(0, 7)}" size="8">`)}${field('Commission, AUD', html`<input name="amount" type="number" step="0.01" min="0" required>`)}${field('Basis', sel('basis', [['actual', 'Actual'], ['estimate', 'Estimate']]))}${field('Source', sel('source', [['stripe_application_fee', 'Stripe application fees'], ['manual_statement', 'Statement'], ['ledger_commission', 'Ledger commission'], ['forecast', 'Forecast (estimate only)']]))}</div>${field('Evidence reference (required for an actual)', html`<input name="evidenceRef" maxlength="300">`)}`, 'Record revenue') : ''}`, 'Actual or estimate, never mixed', { id: 're-revenue' });
}

export const dept: DeptModule = {
  overview,
  tab: async (sql, s, slug, q) => {
    const nt = notice(q);
    switch (slug) {
      case 'cash-flow': { const [bank, v] = [await safePanel('Bank balance', () => bankPanel(sql, s), { id: 'cf-bank' }), await cashFlow(sql)]; return html`${nt}${bank}${v}`; }
      case 'forecasts': return embed(sql, s, 'forecast', 'Forecast', nt, await safePanel('Scenarios: Base, Conservative, Optimistic', () => scenariosPanel(sql, s), { id: 'fc-scenarios' }));
      case 'reconciliation': return embed(sql, s, 'reconciliation', 'Reconciliation', nt, html`${canWrite(s) ? section('Import a bank statement', html`<p class="hint">No bank feed is connected. Paste a CSV (date, amount or debit and credit, description, reference) or an OFX file from your bank. Lines already imported are skipped by line hash, so overlapping statements are safe. A line whose reference is a Stripe payout id settles that payout.</p>${bform(s, 'finance/bank-import', html`${field('Account', html`<input name="accountLabel" maxlength="80" value="Operating account">`)}${field('Statement (CSV or OFX)', html`<textarea name="statement" rows="6" required></textarea>`)}`, 'Import statement', { key: false })}`, 'Audited; founder or accountant', { id: 'rc-bank-import' }) : ''}${await safePanel('Evidence and assignment', () => exceptionsPanel(sql, s), { id: 'rc-evidence' })}`);
      case 'expenses': return embed(sql, s, 'expenses', 'Expenses', nt, await safePanel('Scheduled and upcoming expenses', () => scheduledPanel(sql, s), { id: 'ex-scheduled' }));
      case 'valuation': return embed(sql, s, 'valuation', 'Valuation', nt, await safePanel('Valuation history', () => valuationPanel(sql, s), { id: 'va-history' }));
      case 'reports': return embed(sql, s, 'reports', 'Reports', nt, html`${await safePanel('Revenue, booking value and liabilities', async () => moneySplit(await moneyOverview(sql, actorOf(s))), { id: 'fo-split' })}${await safePanel('Record platform revenue', () => revenuePanel(sql, s), { id: 're-revenue' })}${await safePanel('Exports', () => exportsPanel(sql, s), { id: 're-exports' })}`);
      default: return null;
    }
  },
};
