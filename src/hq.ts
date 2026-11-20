/**
 * Headquarters Overview panels (BRIEF 6.1): KPI cards, company roadmap, department health, outcomes timeline and the stored briefing.
 * Every figure is read from records through the svc modules; a source that has nothing says so (Awaiting backend, Not monitored, No actual
 * revenue recorded) and nothing is generated. Rendering only: office.ts hq() decides which panels a role may see and composes the page.
 */
import type { Sql } from './db.ts';
import type { Session } from './auth.ts';
import { canOpen } from './auth.ts';
import { DEPARTMENTS } from './org.ts';
import { demoEnabled } from './demo-adapter/index.ts';
import { listMilestones } from './svc/engineering.ts';
import { moneyOverview } from './svc/finance.ts';
import { probeSummaries } from './svc/reliability.ts';
import { objectivePlan, listBriefings } from './svc/executive.ts';
import type { AttentionCounts } from './records.ts';
import type { Floor } from './office.ts';
import { html, icon, plural, badge, humanize, deptName, deptDot, statePill, emptyState, inlineState, inspectLink, section, safePanel, dollars, time, type Raw } from './ui.ts';

const DAY = 864e5;
export const sydneyIso = (d = new Date()) => d.toLocaleDateString('en-CA', { timeZone: 'Australia/Sydney' });
const addDays = (d: string, k: number) => new Date(Date.parse(d) + k * DAY).toISOString().slice(0, 10);
export const chartHref = (series: string, from: string, to: string, dept?: string) => `/records/chart?series=${series}&from=${from}&to=${to}${dept ? `&dept=${dept}` : ''}`;
const actorOf = (s: Session) => ({ userId: s.userId, role: s.role });
/** A milestone counts as ready only when its linked release was deployed or passed smoke checks. */
const READY = new Set(['deployed', 'smoke_passed']);

// ---------------------------------------------------------------- KPI cards

/** A KPI tile whose title links to the source screen; the link's ::after covers the tile (see hq.css), so the whole card navigates. */
const card = (label: string, href: string | undefined, value: unknown, meta: unknown, tone = '', extra?: unknown) =>
  html`<div class="tile hq-card ${tone ? `t-${tone}` : ''}"><dt>${href ? html`<a class="hq-card-link" href="${href}">${label}</a>` : label}</dt><dd class="tile-value">${value}</dd>${meta ? html`<dd class="tile-meta">${meta}</dd>` : ''}${extra ? html`<dd class="tile-extra">${extra}</dd>` : ''}</div>`;
const cardError = (label: string, href?: string) => card(label, href, inlineState('error'), 'This figure could not be read. Nothing was changed.');
async function safeCard(label: string, href: string | undefined, f: () => Promise<Raw>): Promise<Raw> {
  try { return await f(); } catch (e: any) { console.error(`[hq] ${label} card failed:`, e?.code ?? '', e?.message); return cardError(label, href); }
}
const delta = (now: number, before: number, upIsGood = true) => {
  if (!before) return '';
  const pct = Math.round((now - before) / before * 100);
  const dir = now === before ? 'flat' : (now > before) === upIsGood ? 'up' : 'down';
  return html`<span class="tile-delta ${dir}">${now > before ? '↑' : now < before ? '↓' : '→'} ${Math.abs(pct)}%</span>`;
};

export function launchCard(sql: Sql, today: string): Promise<Raw> {
  const href = '/departments/engineering';
  return safeCard('Launch readiness', href, async () => {
    const ms = await listMilestones(sql);
    if (!ms.length) return card('Launch readiness', href, inlineState('awaiting_backend'), 'No launch milestones are recorded in the engineering plan yet.');
    const ready = ms.filter((m) => m.releaseStatus && READY.has(m.releaseStatus));
    const open = ms.filter((m) => !ready.includes(m));
    const late = open.filter((m) => m.date < today);
    const next = open.find((m) => m.date >= today);
    return card('Launch readiness', href, html`${ready.length}<span class="of"> of ${ms.length} milestones</span>`,
      html`${late.length ? html`<strong>${late.length} late.</strong> ` : ''}${next ? `Next: ${next.title}, due ${next.date}. ` : ''}Target: all ${ms.length} by ${ms[ms.length - 1]!.date}. Ready means the linked release is deployed or passed smoke checks.`, late.length ? 'bad' : '');
  });
}

export function runwayCard(sql: Sql, s: Session): Promise<Raw> {
  const href = canOpen(s.role, '/departments/x') ? '/departments/finance?tab=cash-flow' : '/finance';
  return safeCard('Available runway', href, async () => {
    const [f13] = await sql<{ body: any; as_of: Date; demo: boolean }[]>`SELECT body, as_of, demo FROM financial_snapshots WHERE kind = 'forecast13w' ORDER BY as_of DESC LIMIT 1`;
    const [a] = await sql<{ body: any }[]>`SELECT body FROM forecast_assumptions ORDER BY version DESC LIMIT 1`;
    const bank = (await moneyOverview(sql, actorOf(s))).bank;
    const bankLine = bank.state === 'none' ? 'No bank balance recorded; a balance is never worked out from the forecast.'
      : html`Bank balance <strong>${dollars(bank.balanceCents)}</strong> ${bank.state === 'verified' ? html`<span class="pill t-good">Verified</span>` : html`<span class="pill t-warn">Unverified</span>`} as of ${bank.asOf}${bank.stale ? ' (stale)' : ''}.`;
    if (!f13) return card('Available runway', href, inlineState('awaiting_backend'), html`No 13-week forecast has run yet. ${bankLine}`);
    const w: any[] = f13.body.periods ?? [];
    const low = w.length ? Math.min(...w.map((p) => Number(p.closingCents ?? 0))) : null;
    const reserve = a ? Number(a.body.reserveCents ?? 0) : null;
    return card('Available runway', href, html`<span class="tile-text">${f13.body.runwayWeek ? `Below reserve in week ${f13.body.runwayWeek}` : `Above reserve for ${w.length || 13} weeks`}</span>`,
      html`<span class="pill t-warn">Estimate</span>${f13.demo ? html` <span class="pill t-warn demo-badge">Demonstration data</span>` : ''} Placeholder inputs${low != null ? `; lowest forecast closing cash ${dollars(low)}` : ''}${reserve != null ? ` against a ${dollars(reserve)} reserve` : ''}. ${bankLine}`, f13.body.runwayWeek ? 'bad' : '');
  });
}

export function performanceCard(sql: Sql, s: Session): Promise<Raw> {
  const href = canOpen(s.role, '/departments/x') ? '/departments/finance?tab=reports' : '/finance';
  return safeCard('Business performance', href, async () => {
    const months = (await moneyOverview(sql, actorOf(s))).months.filter((m) => m.platformRevenueBasis === 'actual' && m.platformRevenueCents != null);
    if (!months.length) return card('Business performance', href, html`<span class="pill t-muted">No actual revenue recorded</span>`, 'Platform commission is recorded under Finance, Reports. Forecast estimates are not shown as performance.');
    const [m, prev] = [months[0]!, months[1]];
    return card('Business performance', href, dollars(m.platformRevenueCents), html`${prev ? delta(m.platformRevenueCents!, prev.platformRevenueCents!) : ''}<span class="pill t-good">Actual</span> Commission for ${m.period}${prev ? `, compared with ${prev.period}` : '; no earlier actual month to compare'}. Booking value is not revenue.`);
  });
}

export function urgentCard(c: AttentionCounts): Raw {
  const total = c.decisions + c.incidents + c.blocked + c.failing;
  const parts = [c.decisions ? plural(c.decisions, 'decision') : '', c.incidents ? plural(c.incidents, 'incident') : '', c.blocked ? `${c.blocked} blocked` : '', c.failing ? `${c.failing} failing` : ''].filter(Boolean).join(' · ');
  return card('Urgent actions', '/attention', total, total ? parts : 'Nothing is waiting on you.', c.incidents || c.blocked || c.failing ? 'bad' : total ? 'warn' : '');
}

export function healthCard(sql: Sql): Promise<Raw> {
  const href = '/departments/reliability';
  return safeCard('Operational health', href, async () => {
    const ps = (await probeSummaries(sql)).filter((p) => p.enabled);
    if (!ps.length) return card('Operational health', href, html`<span class="pill t-muted">Not monitored</span>`, 'No service probes are configured, so health is unknown. It is not reported as healthy.');
    const fresh = ps.filter((p) => p.lastAt && Date.now() - +new Date(p.lastAt) <= p.intervalS * 3000);
    const down = fresh.filter((p) => p.lastUp === false);
    const quiet = ps.length - fresh.length;
    if (!fresh.length) return card('Operational health', href, html`<span class="pill t-muted">Not monitored</span>`, `${plural(ps.length, 'probe')} configured, none with a recent sample.`, 'warn');
    const ups = ps.map((p) => p.uptimePct24h).filter((v): v is number => v != null);
    return card('Operational health', href, html`${fresh.length - down.length}<span class="of"> of ${ps.length} probes up</span>`,
      [down.length ? `${down.length} down: ${down.map((p) => p.name).join(', ')}.` : '', quiet ? `${quiet} without a recent sample.` : '', ups.length ? `Uptime, last 24 h: ${(ups.reduce((a, b) => a + b, 0) / ups.length).toFixed(1)}%.` : ''].filter(Boolean).join(' '), down.length ? 'bad' : quiet ? 'warn' : '');
  });
}

// ---------------------------------------------------------------- Company Roadmap

type Plan = Awaited<ReturnType<typeof objectivePlan>>;
const MS_HINT = 'Bars run from an objective’s start date (or first milestone) to its target date; the filled part is the recorded percent complete. Dates are the ones entered on objectives and milestones. A start date is the one entered on the objective; without one the bar starts at the first milestone. A projection appears only when a start and a percent are recorded, and it is labelled as an estimate.';

export function roadmapPanel(sql: Sql, s: Session, today: string): Promise<Raw> {
  return safePanel('Company roadmap', async () => {
    const [plan, eng] = await Promise.all([objectivePlan(sql, actorOf(s), today), listMilestones(sql)]);
    const starts = new Map((await sql<{ id: string; start_date: string }[]>`SELECT id, start_date::text FROM objectives WHERE start_date IS NOT NULL`).map((r) => [r.id, r.start_date]));
    return renderRoadmap(plan, eng, today, starts);
  }, { id: 'roadmap', region: 'roadmap' });
}

/** `starts` maps objective id to a recorded start date (objectives.start_date); without one the bar falls back to the first milestone. */
export function renderRoadmap(plan: Plan, eng: Awaited<ReturnType<typeof listMilestones>>, today: string, starts: Map<string, string> = new Map()): Raw {
  const open = plan.objectives.filter((o) => o.status === 'proposed' || o.status === 'approved').slice(0, 8);
  const link = html`<a href="/departments/executive?tab=company-plan">Company plan</a>`;
  if (!open.length && !eng.length) return section('Company roadmap', emptyState('No roadmap recorded yet.', html`Objectives, target dates and milestones are set under ${link}; engineering milestones under Engineering.`), '', { id: 'roadmap', region: 'roadmap' });
  const dates = [today, ...open.flatMap((o) => [starts.get(o.id), o.target_date, ...o.milestones.map((m) => m.due_on)]), ...eng.map((m) => m.date)].filter(Boolean) as string[];
  const lo = dates.reduce((a, b) => (a < b ? a : b)); const hiRaw = dates.reduce((a, b) => (a > b ? a : b));
  const hi = hiRaw === lo ? addDays(lo, 30) : hiRaw;
  const total = (Date.parse(hi) - Date.parse(lo)) / DAY;
  const pos = (d: string) => Math.max(0, Math.min(100, (Date.parse(d) - Date.parse(lo)) / DAY / total * 100)).toFixed(2);
  const width = Math.min(1800, Math.max(560, Math.round(total * 7))); // wider ranges get more room, so ticks stay apart
  const title = new Map(plan.objectives.map((o) => [o.id, o.title]));
  const lateCount = open.reduce((n, o) => n + o.milestones.filter((m) => m.overdue).length + (o.overdue ? 1 : 0), 0)
    + eng.filter((m) => !(m.releaseStatus && READY.has(m.releaseStatus)) && m.date < today).length;
  const nowLine = html`<span class="hq-today-row" style="left:${pos(today)}%" aria-hidden="true"></span>`;
  const tick = (d: string, label: string, cls: string) => html`<span class="hq-tick ${cls}" style="left:${pos(d)}%" role="img" aria-label="${label}" title="${label}"></span>`;

  const row = (o: typeof open[number]) => {
    const due = o.milestones.map((m) => m.due_on).filter((d) => !o.target_date || d <= o.target_date).sort()[0];
    const real = starts.get(o.id) ?? null;
    const start = real && (!o.target_date || real <= o.target_date) ? real : due && o.target_date && due < o.target_date ? due : null;
    const startKind = start && start === real ? 'recorded' : 'first milestone';
    const pct = o.progress_pct;
    let proj: string | null = null;
    if (start && pct && pct > 0 && pct < 100 && start < today) proj = addDays(start, Math.round((Date.parse(today) - Date.parse(start)) / DAY / (pct / 100)));
    const lateMs = o.milestones.filter((m) => m.overdue);
    const waits = o.dependsOn.map((d) => title.get(d.id)).filter(Boolean);
    return html`<li class="hq-rm-row ${o.overdue ? 'is-late' : ''}"><div class="hq-rm-label">
        <p class="hq-rm-title">${o.title}</p>
        <p class="hq-rm-meta">${o.owner_dept ? html`${deptDot(o.owner_dept)}${deptName(o.owner_dept)}` : 'No owner department'} · ${badge(o.status)}</p>
        <p class="hq-rm-meta">${pct == null ? 'Progress not recorded' : `${pct}% complete`}${start ? ` · start ${start} (${startKind})` : ' · no start date'}${o.target_date ? ` · target ${o.target_date}` : ' · no target date'}${o.overdue ? html` · <strong class="hq-late">${icon('clock')}Late</strong>` : ''}</p>
        ${proj ? html`<p class="hq-rm-meta">Projected ${proj} <span class="pill t-warn">Estimate</span>${o.target_date && proj > o.target_date ? ' after the target' : ''}</p>` : ''}
        ${waits.length ? html`<p class="hq-rm-meta">Waits on: ${waits.join(', ')}</p>` : ''}
        ${lateMs.map((m) => html`<p class="hq-rm-meta hq-late">${icon('clock')}Late milestone: ${m.title}, due ${m.due_on}</p>`)}</div>
      <div class="hq-rm-track">${nowLine}${o.target_date || o.milestones.length ? '' : html`<span class="hq-rm-none">No dates recorded</span>`}
        ${start && o.target_date ? html`<span class="hq-bar ${o.overdue ? 'late' : ''}" style="left:${pos(start)}%;width:${(Number(pos(o.target_date)) - Number(pos(start))).toFixed(2)}%"><span class="hq-bar-fill" style="width:${pct ?? 0}%"></span></span>` : ''}
        ${o.milestones.map((m) => tick(m.due_on, `Milestone: ${m.title}, due ${m.due_on}, ${humanize(m.status)}${m.overdue ? ', late' : ''}`, m.overdue ? 'late' : m.status === 'done' ? 'done' : ''))}
        ${o.target_date ? tick(o.target_date, `Target date: ${o.target_date}${o.overdue ? ', late' : ''}`, `target ${o.overdue ? 'late' : ''}`) : ''}</div></li>`;
  };
  const engLane = eng.length ? html`<li class="hq-rm-row"><div class="hq-rm-label"><p class="hq-rm-title"><a href="/departments/engineering">Engineering release milestones</a></p>
      <p class="hq-rm-meta">${plural(eng.length, 'milestone')} · ${eng.filter((m) => m.releaseStatus && READY.has(m.releaseStatus)).length} ready</p>
      ${eng.filter((m) => !(m.releaseStatus && READY.has(m.releaseStatus)) && m.date < today).map((m) => html`<p class="hq-rm-meta hq-late">${icon('clock')}Late: ${m.title}, due ${m.date}</p>`)}</div>
      <div class="hq-rm-track">${nowLine}${eng.map((m) => { const ok = !!m.releaseStatus && READY.has(m.releaseStatus); const late = !ok && m.date < today; return tick(m.date, `${m.title}, due ${m.date}${ok ? ', ready' : late ? ', late' : ''}`, late ? 'late' : ok ? 'done' : ''); })}</div></li>` : '';
  const body = html`<p class="hint">${MS_HINT}</p>
    <div class="hq-rm-scroll" tabindex="0" role="region" aria-label="Company roadmap timeline, scrolls sideways"><div class="hq-rm" style="min-width:${width + 240}px">
      <div class="hq-rm-row hq-rm-axis" aria-hidden="true"><div class="hq-rm-label">Date</div><div class="hq-rm-track"><span class="hq-ax" style="left:0">${lo}</span><span class="hq-ax mid" style="left:50%">${addDays(lo, Math.round(total / 2))}</span><span class="hq-ax end" style="left:100%">${hi}</span><span class="hq-today" style="left:${pos(today)}%"><span>Today</span></span></div></div>
      <ul class="hq-rm-rows" role="list">${open.map(row)}${engLane}</ul></div></div>`;
  return section('Company roadmap', body, lateCount ? html`<span class="pill t-bad">${icon('clock')}${lateCount} late</span>` : `${plural(open.length, 'objective')} in play`, { id: 'roadmap', region: 'roadmap', actions: html`<a class="btn btn-sm" href="/departments/executive?tab=company-plan">Open company plan</a>` });
}

// ---------------------------------------------------------------- department health grid

export async function deptHealthPanel(sql: Sql, s: Session, f: Floor, spendHtml: unknown): Promise<Raw> {
  return safePanel('Department health', async () => {
    const founder = s.role === 'founder';
    const open = canOpen(s.role, '/departments/x');
    // Case titles are Work data: only the founder sees a department's priority case, other roles get counts and state.
    const prio = !founder ? [] : await sql<{ department: string; title: string; sensitivity: string; kind: string; severity: string }[]>`SELECT DISTINCT ON (department) department, title, sensitivity, kind, severity FROM cases WHERE closed_at IS NULL AND (${demoEnabled()} OR NOT demo) ORDER BY department, severity, created_at`;
    const tiles = DEPARTMENTS.map((d) => {
      const st = f.depts.get(d.id)!;
      const team = f.agents.filter((a) => a.dept === d.id);
      const active = team.filter((a) => ['working', 'waiting', 'blocked', 'queued'].includes(a.state)).length;
      const blockers = st.counts.blocked + st.counts.failed;
      const c = prio.find((x) => x.department === d.id);
      const priority = c ? c.title : null;
      const inner = html`<span class="hq-dept-head"><span class="hq-dept-name">${deptDot(d.id)}${d.name}</span>${statePill(st.state, f.stale, true)}</span>
        ${founder ? html`<span class="hq-dept-line"><span class="dim">Priority</span> ${priority ?? 'No open case'}</span>` : ''}
        <span class="hq-dept-line"><span class="dim">Agents</span> ${active} active of ${team.length}${blockers ? html` · <strong class="hq-late">${plural(blockers, 'blocker')}</strong>` : ' · no blockers'}</span>
        <span class="hq-dept-sum">${st.state === 'idle' ? (st.why.replace(/^Idle: queue empty\.\s*/, '') || 'Queue empty.') : st.why}</span>`;
      // Clicking a tile filters the Company floor to that department (public/hq.js); without JavaScript the link opens the department as before.
      return html`<li>${open ? html`<a class="hq-dept s-${st.state}" data-dept-tile="${d.id}" data-dept-filter="${d.id}" aria-pressed="false" href="/departments/${d.id}">${inner}</a>` : html`<button type="button" class="hq-dept s-${st.state}" data-dept-tile="${d.id}" data-dept-filter="${d.id}" aria-pressed="false">${inner}</button>`}</li>`;
    });
    return section('Department health', html`<ul class="hq-depts" role="list">${tiles}</ul>`, spendHtml, { id: 'dept-health', region: 'dept-health' });
  }, { id: 'dept-health', region: 'dept-health' });
}

/** AI spend, last 14 days: the sparkline and its label open the universal drawer on the same series, period and (optional) department. */
export function spendLink(total: number, bars: unknown, from: string, to: string, fmt: (c: number) => string): Raw {
  return html`<a class="hq-spend" data-inspect href="${chartHref('spend', from, to)}" aria-label="AI spend, ${from} to ${to}, ${fmt(total)}. Open the underlying runs.">${bars}<span>AI spend, 14 days · ${fmt(total)}</span></a>`;
}

// ---------------------------------------------------------------- outcomes timeline (founder)

interface Outcome { id?: string; label: string; at: Date; href?: string }
export async function outcomesPanel(sql: Sql, to: string): Promise<Raw> {
  return safePanel('Company outcomes', async () => {
    const from = addDays(to, -13);
    const demo = demoEnabled();
    const features = await sql<{ title: string; at: Date }[]>`SELECT title, updated_at AS at FROM delivery_plan_items WHERE status = 'completed' AND updated_at > now() - interval '14 days' ORDER BY updated_at DESC LIMIT 50`;
    const issues = await sql<{ id: string; title: string; kind: string; at: Date }[]>`SELECT id, title, kind, closed_at AS at FROM cases WHERE closed_at > now() - interval '14 days' AND (${demo} OR NOT demo) ORDER BY closed_at DESC LIMIT 50`;
    const campaigns = await sql<{ name: string; channel: string; at: Date }[]>`SELECT c.name, c.channel, min(i.scheduled_for) AS at FROM campaigns c JOIN campaign_items i ON i.campaign_id = c.id WHERE i.state = 'sent' AND (${demo} OR NOT c.demo) GROUP BY c.id HAVING min(i.scheduled_for) > now() - interval '14 days' ORDER BY 3 DESC LIMIT 50`;
    const decisions = await sql<{ id: string; title: string; status: string; at: Date }[]>`SELECT id, title, status, decided_at AS at FROM decisions WHERE status IN ('approved','rejected') AND decided_at > now() - interval '14 days' ORDER BY decided_at DESC LIMIT 50`;
    const groups: { key: string; title: string; none: string; rows: Outcome[]; series?: string }[] = [
      { key: 'features', title: 'Features completed', none: 'No plan item was completed.', rows: features.map((r) => ({ label: r.title, at: r.at })) },
      { key: 'issues', title: 'Issues resolved', none: 'No case was closed.', series: 'cases-closed', rows: issues.map((r) => ({ id: r.id, label: `${r.title} · ${humanize(r.kind)}`, at: r.at, href: `/work/${r.id}` })) },
      { key: 'campaigns', title: 'Campaigns launched', none: 'No campaign sent its first message.', rows: campaigns.map((r) => ({ label: `${r.name} · ${humanize(r.channel)}`, at: r.at })) },
      { key: 'decisions', title: 'Decisions made', none: 'No decision was approved or rejected.', series: 'decisions', rows: decisions.map((r) => ({ id: r.id, label: `${r.title} · ${humanize(r.status)}`, at: r.at, href: `/decisions/${r.id}` })) },
    ];
    const any = groups.some((g) => g.rows.length);
    return section('Company outcomes', html`<div class="hq-outcomes">${groups.map((g) => html`<section class="hq-out" data-outcome="${g.key}" aria-label="${g.title}"><h3>${g.title} <span class="n">${g.rows.length >= 50 ? '50+' : g.rows.length}</span></h3>
        ${g.rows.length ? html`<ul class="plain">${g.rows.slice(0, 5).map((r) => html`<li>${r.href ? inspectLink(r.href, r.label) : r.label} <span class="dim">${time(r.at)}</span></li>`)}</ul>${g.rows.length > 5 ? html`<p class="hint">${g.rows.length - 5} more in the period.</p>` : ''}` : html`<p class="dim">${g.none}</p>`}
        ${g.series ? html`<p class="hint">${inspectLink(chartHref(g.series, from, to), 'Open the records behind this')}</p>` : ''}</section>`)}</div>
      ${any ? '' : html`<p class="hint">Nothing was completed, resolved, launched or decided in this period.</p>`}`, `Last 14 days · ${from} to ${to}`, { id: 'outcomes', region: 'activity' });
  }, { id: 'outcomes', region: 'activity' });
}

// ---------------------------------------------------------------- Executive briefing (founder)

export async function briefingPanel(sql: Sql, s: Session, today: string): Promise<Raw> {
  return safePanel('Executive briefing', async () => {
    const [b] = await listBriefings(sql, actorOf(s));
    const link = html`<a class="btn btn-sm" href="/departments/executive?tab=briefings">All briefings</a>`;
    if (!b) return section('Executive briefing', emptyState('No briefing has been stored yet.', 'A briefing is stored when you ask for one on Executive, Briefings. Nothing is generated or summarised here.'), '', { id: 'briefing', region: 'briefing', actions: link });
    const x = b.body; const overdue = Object.values(x.overdueCases ?? {}).reduce((a, n) => a + n, 0);
    return section('Executive briefing', html`<p class="lede">${b.headline}</p>
      <ul class="plain"><li>Decisions waiting: <strong>${x.decisionsPending.count}</strong>${x.decisionsPending.oldestExpiresAt ? html`, oldest expires ${time(x.decisionsPending.oldestExpiresAt)}` : ''}</li>
        <li>Open incidents: <strong>${x.incidentsOpen}</strong> · overdue cases: <strong>${overdue}</strong></li>
        <li>Objectives: ${x.objectives.proposed} proposed, ${x.objectives.approved} approved, <strong>${x.objectives.overdue}</strong> overdue, ${x.objectives.dueSoon} due soon</li>
        <li>Milestones: <strong>${x.milestones.overdue}</strong> overdue, ${x.milestones.dueSoon} due soon</li></ul>
      <p class="hint">Stored ${x.kind} briefing for ${b.brief_date}${b.brief_date < today ? html` <span class="pill t-warn">Not from today</span>` : ''}. These are counts the system recorded when it was stored, not text written by a model.</p>`,
      `${humanize(b.kind)} · ${b.brief_date}`, { id: 'briefing', region: 'briefing', actions: link });
  }, { id: 'briefing', region: 'briefing' });
}
