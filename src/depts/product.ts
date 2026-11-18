import type { DeptModule } from './types.ts';
import type { Sql } from '../db.ts';
import { listExperiments, listDesignAssets, listDesignReviews } from '../svc/product.ts';
import { html, raw, section, kpi, stats, table, badge, time, humanize, emptyState, callout, plural, ASSET_VERSION, type Raw, inlineState, safePanel, shared } from '../ui.ts';

/**
 * Product & Design workspace. Real data: support feedback/bug cases (frequency, recurrence), engineering cases linked by parent_id, releases,
 * objectives, pending decisions, artifacts, experiments (with a sample-sufficiency rule), design assets and design reviews. Effort and revenue
 * impact are not recorded anywhere: shown as "Awaiting backend", never estimated.
 */
const awaiting = (what?: string) => inlineState('awaiting_backend', what);
const css = raw(`<link rel="stylesheet" href="/assets/dept-product.css?v=${ASSET_VERSION}">`);
const DAYS = 90;

interface Item { id: string; title: string; sensitivity: string; status: string; created_at: Date; topic: string; category: string; source: string; weekn: number }
interface Eng { id: string; title: string; status: string; parent_id: string }
interface Theme { topic: string; n: number; weeks: number; latest: Date; first: Date; items: Item[]; eng: Eng[]; shipped: number; conf: 'High' | 'Medium' | 'Low'; x: number; y: number; id: string }

/** Customer text is never printed for restricted cases: only that one exists. */
const caseTitle = (c: { sensitivity: string; title: string }) => c.sensitivity === 'restricted' ? 'Restricted case (open to view)' : c.title;
const caseLink = (c: { id: string; sensitivity: string; title: string }) => html`<a href="/work/${c.id}" data-inspect>${caseTitle(c)}</a>`;

async function loadThemes(sql: Sql): Promise<{ themes: Theme[]; items: Item[] }> {
  const items = await sql<Item[]>`SELECT id, title, sensitivity, status, created_at, COALESCE(data->>'topic', 'general') topic, COALESCE(data->'triage'->>'category', 'unclassified') category, source,
      (extract(epoch from date_trunc('week', created_at))::bigint / 604800)::int weekn
    FROM cases WHERE kind = 'support' AND data->'triage'->>'category' IN ('feedback','bug') AND created_at > now() - make_interval(days => ${DAYS}) ORDER BY created_at DESC LIMIT 500`;
  const ids = items.map((i) => i.id);
  const eng = ids.length ? await sql<Eng[]>`SELECT id, title, status, parent_id FROM cases WHERE kind = 'engineering' AND parent_id = ANY(${ids})` : [];
  const rel = eng.length ? await sql<{ case_id: string; status: string }[]>`SELECT case_id, status FROM releases WHERE case_id = ANY(${eng.map((e) => e.id)}) AND status IN ('deployed','smoke_passed')` : [];
  const byTopic = new Map<string, Item[]>();
  for (const i of items) byTopic.set(i.topic, [...(byTopic.get(i.topic) ?? []), i]);
  const maxN = Math.max(1, ...[...byTopic.values()].map((v) => v.length));
  const themes = [...byTopic].map(([topic, its], k): Theme => {
    const weeks = new Set(its.map((i) => i.weekn)).size; const ids2 = new Set(its.map((i) => i.id));
    const te = eng.filter((e) => ids2.has(e.parent_id));
    return { topic, n: its.length, weeks, items: its, eng: te, id: `opp-${k}`, latest: its[0]!.created_at, first: its[its.length - 1]!.created_at,
      shipped: rel.filter((r) => te.some((e) => e.id === r.case_id)).length, conf: weeks >= 4 ? 'High' : weeks >= 2 ? 'Medium' : 'Low', x: Math.min(1, weeks / 6), y: its.length / maxN };
  }).sort((a, b) => b.n * b.weeks - a.n * a.weeks);
  return { themes, items };
}

const confBadge = (c: Theme['conf']) => html`<span class="pill ${c === 'High' ? 't-good' : c === 'Medium' ? 't-warn' : 't-muted'}">${c} confidence</span>`;
const basis = html`<p class="hint">Impact is the number of feedback and bug reports in the last ${DAYS} days. Confidence is how many separate weeks the issue recurred (4+ high, 2 to 3 medium, 1 low). Effort and revenue impact are not recorded.</p>`;

function oppMap(themes: Theme[]): Raw {
  if (!themes.length) return emptyState('No feedback or bug reports in the last 90 days.', 'Opportunities appear when support cases are triaged as feedback or bugs.');
  return html`<div class="opp-map" role="group" aria-label="Opportunity map: reports on the vertical axis, confidence on the horizontal axis. A table with the same data follows.">
    <span class="opp-axis opp-y">More reports</span><span class="opp-axis opp-x">Recurs across more weeks</span>
    <span class="opp-q opp-q-tr">Act now</span><span class="opp-q opp-q-tl">Verify</span><span class="opp-q opp-q-br">Schedule</span><span class="opp-q opp-q-bl">Watch</span>
    ${themes.slice(0, 12).map((t) => html`<a class="opp-dot ${t.eng.length ? 'has-eng' : ''}" href="/departments/product?tab=opportunities#${t.id}" style="left:${(8 + t.x * 84).toFixed(1)}%;bottom:${(10 + t.y * 78).toFixed(1)}%" aria-label="${t.topic}: ${plural(t.n, 'report')}, ${t.conf} confidence, ${plural(t.eng.length, 'engineering case')}"><span class="opp-n">${t.n}</span><span class="opp-label">${t.topic}</span></a>`)}
  </div>
  <details class="opp-table"><summary>Show as table</summary>${table(themes, [['Journey area', (t) => html`<a href="/departments/product?tab=opportunities#${t.id}">${t.topic}</a>`], ['Reports', (t) => t.n], ['Weeks seen', (t) => t.weeks], ['Confidence', (t) => confBadge(t.conf)], ['Engineering', (t) => t.eng.length], ['Shipped', (t) => t.shipped]])}</details>`;
}

export const dept: DeptModule = {
  overview: async (sql) => {
    const themesQ = shared(() => loadThemes(sql));
    const decQ = shared(() => sql<{ id: string; title: string; kind: string; created_at: Date }[]>`SELECT id, title, kind, created_at FROM decisions WHERE status = 'pending' ORDER BY created_at LIMIT 6`);
    const [tiles, map, rail, reviewsP, roadmap] = await Promise.all([
      safePanel('Key figures', async () => { const [{ themes }, decisions] = await Promise.all([themesQ(), decQ()]); const linked = themes.filter((t) => t.eng.length).length;
        return stats(kpi('Opportunities', themes.length, `Topics with feedback or bugs, last ${DAYS} days`), kpi('Reports', themes.reduce((a, t) => a + t.n, 0), 'Triaged feedback and bug cases'),
          kpi('Linked to engineering', raw(`${linked}<span class="of"> of ${themes.length}</span>`), 'Opportunities with an engineering case', linked < themes.length ? 'warn' : ''),
          kpi('Awaiting you', decisions.length, 'Pending decisions', decisions.length ? 'warn' : '')); }, { id: 'prod-tiles' }),
      safePanel('Opportunity map', async () => { const { themes } = await themesQ(); return section('Opportunity map', html`${oppMap(themes)}${basis}`, `${themes.length} ranked`, { id: 'opp-map' }); }, { id: 'opp-map' }),
      safePanel('Decision and review rail', async () => { const decisions = await decQ();
        return section('Decision and review rail', decisions.length ? html`<ul class="rail-list">${decisions.map((d) => html`<li><a href="/decisions#${d.id}" data-inspect>${d.title}</a><span class="hint">${humanize(d.kind)} · ${time(d.created_at)}</span></li>`)}</ul>` : emptyState('Nothing is waiting for a decision.'), html`<a href="/decisions">All decisions</a>`); }, { id: 'prod-decisions' }),
      safePanel('Design reviews', async () => { const reviews = await listDesignReviews(sql);
        return section('Design reviews', reviews.length ? html`<ul class="rail-list">${reviews.slice(0, 6).map((r) => html`<li>${r.asset} v${r.version} ${badge(r.state)}<span class="hint">Reviewer ${r.reviewer} · ${time(r.created_at)}</span></li>`)}</ul>` : emptyState('No design review requests.'), html`<a href="/departments/product?tab=design-library">Design library</a>`); }, { id: 'prod-design-reviews' }),
      safePanel('Roadmap themes', async () => { const objs = await sql<{ id: string; title: string; status: string; owner_dept: string | null; created_at: Date }[]>`SELECT id, title, status, owner_dept, created_at FROM objectives WHERE status IN ('proposed','approved') ORDER BY created_at DESC LIMIT 6`;
        return section('Roadmap themes', objs.length ? table(objs, [['Theme', (o) => o.title], ['Status', (o) => badge(o.status)], ['Owner', (o) => humanize(o.owner_dept ?? 'unassigned')], ['Proposed', (o) => time(o.created_at)]]) : emptyState('No objectives proposed or approved.'), html`<a href="/departments/product?tab=roadmap">Roadmap</a>`); }, { id: 'prod-roadmap' }),
    ]);
    return html`${css}
    ${tiles}
    <div class="split prod-split">
      ${map}
      <div class="prod-rail">
        ${rail}
        ${reviewsP}
      </div>
    </div>
    ${roadmap}`;
  },

  tab: async (sql, _s, slug) => {
    if (slug === 'feedback') {
      return html`${css}${callout(`Evidence is grouped by where it came from. Each row opens the support case. Last ${DAYS} days.`)}
      ${await safePanel('Feedback evidence', async () => { const { items } = await loadThemes(sql);
        const bySource = new Map<string, Item[]>();
        for (const i of items) bySource.set(i.source, [...(bySource.get(i.source) ?? []), i]);
        return html`${bySource.size ? [...bySource].map(([src, its]) => section(humanize(src.replace(/[._]/g, ' ')), table(its.slice(0, 15), [['Case', (c) => caseLink(c)], ['Kind', (c) => humanize(c.category)], ['Area', (c) => c.topic], ['Status', (c) => badge(c.status)], ['Received', (c) => time(c.created_at)]]), plural(its.length, 'case'))) : emptyState('No feedback or bug reports in the last 90 days.')}`; }, { id: 'prod-feedback' })}`;
    }
    if (slug === 'opportunities') {
      return html`${css}${basis}${await safePanel('Opportunities', async () => { const { themes } = await loadThemes(sql);
        return html`${themes.length ? themes.map((t) => section(t.topic, html`<div class="opp-card" id="${t.id}">
        <p>${confBadge(t.conf)} <span class="pill t-info">${plural(t.n, 'report')}</span> <span class="pill t-muted">${plural(t.weeks, 'week')} seen</span></p>
        <dl class="facts"><div><dt>First reported</dt><dd>${time(t.first)}</dd></div><div><dt>Latest</dt><dd>${time(t.latest)}</dd></div><div><dt>Engineering cases</dt><dd>${t.eng.length ? t.eng.map((e) => html`<a href="/work/${e.id}" data-inspect>${e.title}</a> ${badge(e.status)} `) : 'None linked'}</dd></div>
          <div><dt>Shipped releases</dt><dd>${t.shipped}</dd></div><div><dt>Effort</dt><dd>${awaiting()}</dd></div><div><dt>Revenue impact</dt><dd>${awaiting('Needs pilot data')}</dd></div></dl>
        <p class="hint">Supporting cases: ${t.items.slice(0, 5).map((c) => html`${caseLink(c)}; `)}</p></div>`)) : emptyState('No opportunities yet.', 'Nothing to rank until feedback or bug cases exist.')}`; }, { id: 'prod-opportunities' })}`;
    }
    if (slug === 'roadmap') {
      return html`${css}${await safePanel('Commitments', async () => { const objs = await sql<{ id: string; title: string; detail: string; status: string; owner_dept: string | null; approved_by: string | null; created_at: Date }[]>`SELECT * FROM objectives ORDER BY created_at DESC LIMIT 50`;
        return section('Commitments', table(objs, [['Objective', (o) => html`<span class="strong">${o.title}</span><span class="block hint">${o.detail}</span>`], ['Status', (o) => badge(o.status)], ['Owner', (o) => humanize(o.owner_dept ?? 'unassigned')], ['Approved by', (o) => o.approved_by ?? '—'], ['Proposed', (o) => time(o.created_at)]], 'No objectives recorded.'), plural(objs.length, 'objective')); }, { id: 'prod-commitments' })}
      ${await safePanel('Engineering work in flight', async () => { const eng = await sql<{ id: string; title: string; status: string; severity: string; updated_at: Date }[]>`SELECT id, title, status, severity, updated_at FROM cases WHERE kind = 'engineering' AND closed_at IS NULL ORDER BY updated_at DESC LIMIT 15`;
        return section('Engineering work in flight', table(eng, [['Case', (c) => html`<a href="/work/${c.id}" data-inspect>${c.title}</a>`], ['Status', (c) => badge(c.status)], ['Severity', (c) => badge(c.severity)], ['Updated', (c) => time(c.updated_at)]], 'No open engineering cases.'), html`<a href="/departments/engineering">Engineering delivery</a>`); }, { id: 'prod-in-flight' })}
      <p>${awaiting('Objectives are not yet linked to engineering cases, so progress per commitment cannot be computed.')}</p>`;
    }
    if (slug === 'experiments') {
      const VERDICT: Record<string, string> = { no_data: 'No results yet', insufficient_sample: 'Inconclusive: planned sample not reached', sufficient_below_threshold: 'Sample reached, effect below the threshold', sufficient_win: 'Sample reached, a variant beats control by the threshold', sufficient_loss: 'Sample reached, every variant is worse by the threshold' };
      const pct = (n: number | null) => n == null ? '—' : `${(n * 100).toFixed(1)}%`;
      return html`${css}${callout('A result is conclusive only when every variant reached the planned sample size and the lift beats the stated minimum effect. Until then it reads Inconclusive.', 'info')}
      ${await safePanel('Experiments', async () => { const xs = await listExperiments(sql);
        return html`${xs.length ? xs.map((x) => section(x.title, html`<p>${badge(x.status)} ${x.conclusion ? html`<span class="pill ${x.conclusion === 'inconclusive' ? 't-muted' : 't-good'}">${humanize(x.conclusion)}</span>` : html`<span class="pill t-muted">${VERDICT[x.assessment.verdict]}</span>`} <span class="hint">${x.primary_metric} · minimum effect ${pct(Number(x.min_effect))} · planned ${x.planned} per variant</span></p>
        <p class="hint">${x.hypothesis}</p>${table(x.assessment.variants, [['Variant', (v) => html`${v.key}${v.isControl ? html` <span class="chip">Control</span>` : ''}`], ['Sample', (v) => v.sampleSize == null ? '—' : `${v.sampleSize} of ${x.planned}`], ['Conversions', (v) => v.conversions ?? '—'], ['Rate', (v) => pct(v.rate)], ['Lift vs control', (v) => v.isControl ? '—' : pct(v.liftVsControl)]])}`, x.key)) : emptyState('No experiments recorded.', 'Create one through the product API with a hypothesis, metric, minimum effect and planned sample size.')}`; }, { id: 'prod-experiments' })}`;
    }
    if (slug === 'design-library') {
      return html`${css}${await safePanel('Designs, specs and assets', async () => { const das = await listDesignAssets(sql);
        return section('Designs, specs and assets', das.length ? table(das, [['Name', (d) => html`<span class="strong">${d.name}</span> <span class="dim">v${d.version}</span>`], ['Kind', (d) => humanize(d.kind)], ['Status', (d) => badge(d.status)], ['Access', (d) => humanize(d.classification)], ['Approved by', (d) => d.approved_by ?? '—'], ['Added', (d) => time(d.created_at)]]) : emptyState('No design assets recorded.', 'Add a design asset and request a review through the product API.'), plural(das.length, 'asset')); }, { id: 'prod-assets' })}
      ${await safePanel('Design reviews', async () => section('Design reviews', table(await listDesignReviews(sql), [['Design', (r) => html`${r.asset} <span class="dim">v${r.version}</span>`], ['Reviewer', (r) => r.reviewer], ['State', (r) => badge(r.state)], ['Decided', (r) => r.decided_by ? html`${r.decided_by} ${time(r.decided_at)}` : '—']], 'No design reviews requested.')), { id: 'prod-reviews' })}
      ${await safePanel('Stored artifacts', async () => { const art = await sql<{ id: string; kind: string; classification: string; bytes: number; created_at: Date }[]>`SELECT id, kind, classification, bytes, created_at FROM artifacts WHERE kind IN ('design','design_spec','spec','prototype','asset') ORDER BY created_at DESC LIMIT 30`;
        return art.length ? section('Stored artifacts', table(art, [['Kind', (a) => humanize(a.kind)], ['Classification', (a) => humanize(a.classification)], ['Size', (a) => `${a.bytes} B`], ['Stored', (a) => time(a.created_at)]]), 'Files from the artifact store') : ''; }, { id: 'prod-artifacts' })}`;
    }
    return null;
  },
};
