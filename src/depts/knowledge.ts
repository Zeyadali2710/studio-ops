import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DeptModule } from './types.ts';
import type { Sql } from '../db.ts';
import { html, raw, section, kpi, stats, table, badge, time, humanize, emptyState, callout, plural, form, miniBars, deptName, ASSET_VERSION, type Raw, inlineState, staleNote, safePanel, shared, panelState } from '../ui.ts';
import { DEPARTMENTS } from '../org.ts';
import { knowledgeTags, evaluationHistory } from '../svc/knowledge.ts';
import { runEvaluation, type EvalCase, type EvalPrediction, type EvalScores } from '../eval.ts';

/**
 * Knowledge & Quality workspace. Real data: knowledge versions, the deterministic routing evaluation (re-run on read, zero cost), stored
 * scorecards, run outcomes, policy proposals, explicit department tags (knowledge_department_tags) and the stored evaluation run history.
 * Review assignments are not recorded: shown as "Awaiting backend" rather than invented values.
 */
const awaiting = (what?: string) => inlineState('awaiting_backend', what);
const css = raw(`<link rel="stylesheet" href="/assets/dept-knowledge.css?v=${ASSET_VERSION}">`);
const KINDS = ['article', 'policy', 'template', 'source'] as const;

interface K { id: string; slug: string; version: number; title: string; body: string; kind: string; source: string; status: string; approved_by: string | null; checked_at: Date; review_days: number; effective_from: Date }
const dueAt = (k: K) => new Date(new Date(k.checked_at).getTime() + k.review_days * 86_400_000);
const isStale = (k: K) => dueAt(k) < new Date();

/** Latest approved version per slug. Retired or draft-only slugs are not "current". */
async function load(sql: Sql) {
  const all = await sql<K[]>`SELECT * FROM knowledge ORDER BY slug, version DESC`;
  const current = new Map<string, K>();
  for (const k of all) if (k.status === 'approved' && !current.has(k.slug)) current.set(k.slug, k);
  return { all, current: [...current.values()] };
}
/** Department attribution rule: the slug prefix before the first dash equals a department id. Everything else is "unattributed". */
const deptOf = (slug: string) => DEPARTMENTS.find((d) => slug.startsWith(`${d.id}-`))?.id ?? 'unattributed';
/** An explicit tag wins over the slug-prefix guess. A slug tagged to several departments counts under each. */
const deptsOf = (slug: string, tags: Map<string, string[]>) => tags.get(slug) ?? [deptOf(slug)];

async function evaluate(): Promise<{ scores: EvalScores; cases: EvalCase[]; preds: Map<string, EvalPrediction['routing']> } | null> {
  try {
    const cases = JSON.parse(readFileSync(join(import.meta.dirname, '..', '..', 'test', 'eval', 'cases.json'), 'utf8')) as EvalCase[];
    const r = await runEvaluation(cases);
    return { scores: r.scores, cases, preds: new Map(r.predictions.map((p) => [p.id, p.routing])) };
  } catch { return null; }
}
const failed = (e: NonNullable<Awaited<ReturnType<typeof evaluate>>>) => e.cases.filter((c) => { const p = e.preds.get(c.id); return !p || p.department !== c.expected.department || p.severityBand !== c.expected.severityBand; });
const pct = (n: number) => `${Math.round(n * 100)}%`;

function matrix(current: K[], tags: Map<string, string[]>): Raw {
  const rows = [...DEPARTMENTS.map((d) => d.id), 'unattributed'];
  const cell = (d: string, kind: string) => {
    const ks = current.filter((k) => deptsOf(k.slug, tags).includes(d) && k.kind === kind);
    const st = ks.filter(isStale).length; const ok = ks.length - st;
    if (!ks.length) return { cls: 'm-missing', text: 'Missing', glyph: '○', n: 0 };
    return st ? { cls: 'm-stale', text: `${st} stale${ok ? `, ${ok} current` : ''}`, glyph: '◐', n: ks.length } : { cls: 'm-ok', text: `${ok} current`, glyph: '●', n: ks.length };
  };
  return html`<div class="tablewrap"><table class="kmatrix"><caption class="sr-only">Knowledge coverage: departments by knowledge kind. Each cell reads approved current, stale, or missing.</caption>
    <thead><tr><th scope="col">Department</th>${KINDS.map((k) => html`<th scope="col">${humanize(k)}</th>`)}</tr></thead>
    <tbody>${rows.map((d) => html`<tr><th scope="row">${d === 'unattributed' ? 'Unattributed' : deptName(d)}</th>${KINDS.map((k) => { const c = cell(d, k); return html`<td class="${c.cls}"><span aria-hidden="true">${c.glyph}</span> ${c.text}</td>`; })}</tr>`)}</tbody></table></div>
    <p class="hint">Attribution: an explicit department tag wins; an untagged slug starting with a department id (for example support-ack) belongs to that department. Missing means no approved item of that kind is recorded; no required-coverage list exists yet.</p>`;
}

const searchForm = (q: string) => html`<form method="get" action="/departments/knowledge" class="ksearch" role="search"><input type="hidden" name="tab" value="knowledge-library"><label class="sr-only" for="kq">Search knowledge</label><input id="kq" type="search" name="q" value="${q}" placeholder="Search title, source or text"><button class="btn" type="submit">Search</button></form>`;

const evalUnavailable = () => panelState('error', { detail: 'The evaluation set could not be loaded.' });

export const dept: DeptModule = {
  overview: async (sql) => {
    const L = shared(() => load(sql)); const EV = shared(() => evaluate());
    const [tiles, coverage, needs, perf, recentP] = await Promise.all([
      safePanel('Key figures', async () => { const [{ current }, ev] = await Promise.all([L(), EV()]); const stale = current.filter(isStale); const bad = ev ? failed(ev) : [];
        return stats(kpi('Current knowledge', current.length - stale.length, `${plural(current.length, 'approved article')} in force`), kpi('Stale', stale.length, 'Past their review date', stale.length ? 'warn' : ''),
          kpi('Routing accuracy', ev ? pct(ev.scores.routingAccuracy) : '—', ev ? `${ev.scores.total} evaluation cases, run just now` : 'Evaluation set unavailable'), kpi('Failed evaluations', ev ? bad.length : '—', 'Cases routed differently from expected', bad.length ? 'bad' : '')); }, { id: 'kn-tiles' }),
      safePanel('Quality and freshness coverage', async () => { const [{ current }, tags] = await Promise.all([L(), knowledgeTags(sql)]); return section('Quality and freshness coverage', matrix(current, tags), 'Departments by knowledge kind', { id: 'coverage' }); }, { id: 'coverage' }),
      safePanel('Needs attention', async () => { const [{ current }, ev] = await Promise.all([L(), EV()]); const stale = current.filter(isStale); const bad = ev ? failed(ev) : [];
        return section('Needs attention', html`${bad.length ? html`<h3 class="mini">Failed evaluations</h3><ul class="rail-list">${bad.slice(0, 5).map((c) => html`<li><span class="strong">${c.id}</span> <span class="hint">${c.category}: expected ${c.expected.department} ${c.expected.severityBand}, got ${ev!.preds.get(c.id)?.department ?? 'none'} ${ev!.preds.get(c.id)?.severityBand ?? ''}</span></li>`)}</ul>` : ''}
          ${stale.length ? html`<h3 class="mini">Stale knowledge</h3><ul class="rail-list">${stale.slice(0, 5).map((k) => html`<li><a href="/departments/knowledge?tab=knowledge-library&slug=${k.slug}">${k.title}</a> <span class="hint">due ${time(dueAt(k))}</span></li>`)}</ul>` : ''}
          ${ev === null ? evalUnavailable() : ''}${!bad.length && !stale.length && ev ? emptyState('No failed evaluations and no stale knowledge.') : ''}`); }, { id: 'kn-needs' }),
      safePanel('Evaluation performance', async () => { const ev = await EV();
        return section('Evaluation performance', ev ? html`<dl class="facts"><div><dt>Routing accuracy</dt><dd>${pct(ev.scores.routingAccuracy)}</dd></div><div><dt>False escalation</dt><dd>${pct(ev.scores.falseEscalationRate)}</dd></div><div><dt>Missed escalation</dt><dd>${pct(ev.scores.missedEscalationRate)}</dd></div></dl>` : evalUnavailable(), html`<a href="/departments/knowledge?tab=evaluations">Evaluations</a>`); }, { id: 'kn-eval-perf' }),
      safePanel('Recently updated knowledge', async () => { const recent = [...(await L()).current].sort((a, b) => +new Date(b.effective_from) - +new Date(a.effective_from)).slice(0, 5);
        return section('Recently updated knowledge', table(recent, [['Article', (k) => html`<a href="/departments/knowledge?tab=knowledge-library&slug=${k.slug}">${k.title}</a> <span class="dim">v${k.version}</span>`], ['Kind', (k) => humanize(k.kind)], ['Effective', (k) => time(k.effective_from)]], 'No approved knowledge.')); }, { id: 'kn-recent' }),
    ]);
    return html`${css}
    ${tiles}
    <div class="split know-split">
      ${coverage}
      <div class="know-rail">
        ${needs}
      </div>
    </div>
    <div class="cols">
      ${perf}
      ${recentP}
    </div>`;
  },

  tab: async (sql, s, slug, q) => {
    if (slug === 'knowledge-library') {
      const L = shared(() => load(sql));
      const term = (q.q ?? '').trim().toLowerCase();
      const pick = async () => { const { all, current } = await L(); const hits = term ? current.filter((k) => `${k.title} ${k.source} ${k.body} ${k.slug}`.toLowerCase().includes(term)) : current; const sel = current.find((k) => k.slug === q.slug) ?? hits[0]; return { all, hits, sel }; };
      return html`${css}${searchForm(q.q ?? '')}
      <div class="split know-split">
        ${await safePanel('Knowledge', async () => { const { hits, sel } = await pick();
          return section('Knowledge', hits.length ? html`<ul class="klist">${hits.map((k) => html`<li><a href="/departments/knowledge?tab=knowledge-library&slug=${k.slug}${term ? `&q=${encodeURIComponent(q.q ?? '')}` : ''}" ${sel?.slug === k.slug ? raw('aria-current="true"') : ''}><span class="strong">${k.title}</span><span class="hint">${humanize(k.kind)} · v${k.version} · ${isStale(k) ? 'stale' : 'current'}</span></a></li>`)}</ul>` : emptyState(term ? 'Nothing matches that search.' : 'No approved knowledge.'), plural(hits.length, 'article')); }, { id: 'kn-list' })}
        ${await safePanel('Selected article', async () => { const { all, sel } = await pick(); const versions = sel ? all.filter((k) => k.slug === sel.slug) : [];
          return sel ? section(sel.title, html`<p>${badge(sel.status)} ${isStale(sel) ? badge('stale') : html`<span class="pill t-good">Current</span>`} <span class="hint">v${sel.version} · ${humanize(sel.kind)} · approved by ${sel.approved_by ?? 'nobody recorded'} · checked ${time(sel.checked_at)} · review every ${sel.review_days} days</span></p>
          <article class="kread" aria-label="${sel.title}">${sel.body}</article><p class="hint">Source: ${sel.source}</p>
          <h3 class="mini">Version history</h3>${table(versions, [['Version', (k) => `v${k.version}`], ['Status', (k) => badge(k.status)], ['Effective', (k) => time(k.effective_from)], ['Approved by', (k) => k.approved_by ?? '—']])}`, 'Versions are immutable; a change is a new version.') : ''; }, { id: 'kn-article' })}
      </div>`;
    }
    if (slug === 'evaluations') {
      const ev = await evaluate();
      if (!ev) return html`${css}${section('Evaluations', evalUnavailable())}`;
      const bad = failed(ev);
      const cats = [...new Set(ev.cases.map((c) => c.category))];
      return html`${css}${stats(kpi('Cases', ev.scores.total, 'Dataset: test/eval/cases.json'), kpi('Routing accuracy', pct(ev.scores.routingAccuracy), 'Department and severity band'), kpi('Failed', bad.length, 'Differ from expected', bad.length ? 'bad' : ''), kpi('Missed escalation', pct(ev.scores.missedEscalationRate), 'Founder escalations missed'))}
      ${section('Datasets and outcomes', table(cats, [['Category', (c) => c], ['Cases', (c) => ev.cases.filter((x) => x.category === c).length], ['Failed', (c) => ev.cases.filter((x) => x.category === c && bad.includes(x)).length]]), 'Evaluated just now with the real triage rules')}
      ${section('Case results', table(ev.cases, [['Case', (c) => c.id], ['Input', (c) => c.input.message], ['Expected', (c) => `${c.expected.department} ${c.expected.severityBand}`], ['Got', (c) => { const p = ev.preds.get(c.id); return p ? `${p.department} ${p.severityBand}` : '—'; }], ['Outcome', (c) => bad.includes(c) ? badge('fail') : badge('pass')]]), plural(ev.cases.length, 'case'))}
      ${await safePanel('Last stored scorecard', async () => { const [card] = await sql<{ value: any }[]>`SELECT value FROM settings WHERE key = 'scorecards'`;
        return section('Last stored scorecard', card?.value?.evaluation ? html`${staleNote(card.value.evaluation.asOf, 8 * 24 * 60)}<p>Weekly run ${time(card.value.evaluation.asOf)}: routing ${pct(card.value.evaluation.routingAccuracy)} over ${card.value.evaluation.total} cases.</p>` : html`<p class="hint">No weekly scorecard has been stored yet.</p>`); }, { id: 'kn-scorecard' })}
      ${await safePanel('Run history', async () => { const hist = await evaluationHistory(sql);
        return section('Run history', hist.length ? html`${staleNote(hist[0]!.ranAt, 8 * 24 * 60)}${table(hist, [['Run', (r) => time(r.ranAt)], ['Trigger', (r) => humanize(r.trigger)], ['Cases', (r) => r.total], ['Routing accuracy', (r) => pct(r.routingAccuracy)], ['Missed escalation', (r) => pct(r.missedEscalationRate)], ['Failed', (r) => r.failedCaseIds.length]])}` : emptyState('No evaluation run has been recorded.', 'Runs are stored when started through the knowledge API; the figures above are computed fresh on each view and are not stored.'), plural(hist.length, 'run')); }, { id: 'kn-run-history' })}`;
    }
    if (slug === 'quality-trends') {
      const histQ = shared(() => evaluationHistory(sql, 12));
      const label = (w: { wk: Date }) => new Date(w.wk).toISOString().slice(0, 10);
      return html`${css}${await safePanel('Agent run success by week', async () => { const weeks = await sql<{ wk: Date; n: number; ok: number; invalid: number }[]>`SELECT date_trunc('week', started_at) wk, count(*)::int n, count(*) FILTER (WHERE outcome = 'succeeded')::int ok, count(*) FILTER (WHERE outcome = 'invalid_output')::int invalid FROM runs WHERE started_at > now() - interval '56 days' GROUP BY 1 ORDER BY 1`;
        return section('Agent run success by week', weeks.length ? html`${miniBars(weeks.map((w) => ({ label: label(w), value: w.n ? w.ok / w.n * 100 : 0 })), (v) => `${Math.round(v)}%`, 'Share of runs that succeeded') || html`<p class="hint">Fewer than two weeks have data, so no trend is drawn.</p>`}
        ${table(weeks, [['Week of', (w) => label(w)], ['Runs', (w) => w.n], ['Succeeded', (w) => `${w.ok} (${pct(w.n ? w.ok / w.n : 0)})`], ['Invalid output', (w) => w.invalid]])}` : emptyState('No agent runs recorded in the last 8 weeks.'), 'Measured from run records'); }, { id: 'kn-run-success' })}
      ${await safePanel('Recurring knowledge issues', async () => { const recurring = await sql<{ title: string; n: number; last: Date }[]>`SELECT regexp_replace(title, '@.*$', '') title, count(*)::int n, max(created_at) last FROM cases WHERE kind = 'knowledge' GROUP BY 1 HAVING count(*) > 1 ORDER BY n DESC LIMIT 10`;
        return section('Recurring knowledge issues', table(recurring, [['Issue', (r) => r.title], ['Times raised', (r) => r.n], ['Latest', (r) => time(r.last)]], 'No knowledge issue has been raised more than once.')); }, { id: 'kn-recurring' })}
      ${await safePanel('Evaluation accuracy over time', async () => { const hist = await histQ();
        return section('Evaluation accuracy over time', hist.length >= 2 ? html`${miniBars([...hist].reverse().map((r) => ({ label: r.ranAt.slice(0, 10), value: r.routingAccuracy * 100 })), (v) => `${Math.round(v)}%`, 'Routing accuracy per recorded evaluation run') || ''}${table(hist, [['Run', (r) => time(r.ranAt)], ['Cases', (r) => r.total], ['Routing accuracy', (r) => pct(r.routingAccuracy)]])}` : emptyState(hist.length ? 'One run is recorded, so no trend is drawn.' : 'No evaluation run is recorded yet.'), 'From stored runs'); }, { id: 'kn-accuracy-trend' })}`;
    }
    if (slug === 'documentation') {
      return html`${css}${await safePanel('Ownership and freshness', async () => { const [{ current }, tags] = await Promise.all([load(sql), knowledgeTags(sql)]);
        return section('Ownership and freshness', table(current, [['Document', (k) => html`<a href="/departments/knowledge?tab=knowledge-library&slug=${k.slug}">${k.title}</a>`], ['Department', (k) => deptsOf(k.slug, tags).map((d) => d === 'unattributed' ? 'Unattributed' : deptName(d)).join(', ') + (tags.has(k.slug) ? '' : ' (from slug)')], ['Owner', (k) => k.approved_by ?? 'No owner recorded'], ['Last checked', (k) => time(k.checked_at)], ['Next review', (k) => isStale(k) ? html`${badge('stale')} due ${time(dueAt(k))}` : time(dueAt(k))]], 'No documentation recorded.'), plural(current.length, 'document')); }, { id: 'kn-docs' })}
      <p class="hint">Owner is the approver of the current version; a separate owner field is not stored.</p>`;
    }
    if (slug === 'change-review') {
      return html`${css}${callout('Approved policy and knowledge are never rewritten in place. A change arrives as a new version, is evaluated, and takes effect only when you approve it.')}
      ${await safePanel('Proposed policy changes', async () => { const policies = await sql<{ id: string; name: string; version: number; rationale: string; autonomy: string; tools: string[]; owner: string; created_at: Date }[]>`SELECT id, name, version, rationale, autonomy, tools, owner, created_at FROM policies WHERE status = 'proposed' ORDER BY created_at`;
        return section('Proposed policy changes', policies.length ? html`<ul class="changes">${policies.map((p) => html`<li><div><span class="strong">${p.name}</span> <span class="dim">v${p.version}</span> ${badge('proposed')}<p class="hint">${p.rationale || 'No rationale given.'} Autonomy ${humanize(p.autonomy)}; tools ${p.tools.join(', ') || 'none'}; proposed by ${p.owner} ${time(p.created_at)}.</p>
          <p><a href="/policies/${p.id}/simulate">Simulate before approving</a></p></div>${s.role === 'founder' ? form(s, `/policies/${p.id}/activate`, '', 'Approve and activate', 'primary', { confirm: `Activate ${p.name} v${p.version}? It takes effect immediately.` }) : ''}</li>`)}</ul>` : emptyState('No policy changes are waiting for review.'), plural(policies.length, 'proposal')); }, { id: 'kn-proposals' })}
      ${await safePanel('Knowledge drafts', async () => { const drafts = (await load(sql)).all.filter((k) => k.status === 'draft');
        return section('Knowledge drafts', drafts.length ? table(drafts, [['Draft', (k) => `${k.title} v${k.version}`], ['Kind', (k) => humanize(k.kind)], ['Source', (k) => k.source], ['Text', (k) => html`<details><summary>Read</summary><pre class="hint" style="white-space:pre-wrap">${k.body}</pre></details>`], ['', (k) => s.role === 'founder' ? form(s, `/knowledge/${k.id}/approve`, '', 'Approve', 'primary', { confirm: `Approve ${k.title} v${k.version}? It takes effect immediately.` }) : '']]) : emptyState('No knowledge drafts are waiting for review.')); }, { id: 'kn-drafts' })}
      ${await safePanel('Pending policy approvals', async () => { const pend = await sql<{ id: string; title: string; kind: string; created_at: Date }[]>`SELECT id, title, kind, created_at FROM decisions WHERE status = 'pending' AND kind = 'policy_activation' ORDER BY created_at`;
        return section('Pending policy approvals', pend.length ? html`<ul class="rail-list">${pend.map((d) => html`<li><a href="/decisions#${d.id}" data-inspect>${d.title}</a> <span class="hint">${time(d.created_at)}</span></li>`)}</ul>` : emptyState('No policy approvals pending.')); }, { id: 'kn-pending' })}
      <p>${awaiting('Evaluation results per proposed change are not linked to proposals yet.')}</p>`;
    }
    return null;
  },
};
