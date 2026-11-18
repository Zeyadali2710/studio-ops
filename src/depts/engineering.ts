import type { DeptModule } from './types.ts';
import type { Sql } from '../db.ts';
import { html, raw, section, kpi, stats, table, badge, emptyState, inspectLink, humanize, time, icon, avatar, roleTitle, plural, short, idChip, type Raw, panelState, safePanel, shared } from '../ui.ts';
import { ganttView } from '../gantt.ts';
import { demoEnabled, demoGantt, unavailableGantt } from '../demo-adapter/index.ts';
import { getPlan, listMilestones, listBuildRuns, listCodeChanges } from '../svc/engineering.ts';

type Q = Record<string, string | undefined>;
const ASSETS = raw('<link rel="stylesheet" href="/assets/dept-engineering.css">');
const awaiting = (what: string) => panelState('awaiting_backend', { detail: what });
const caseLink = (id: string | null, title?: string | null) => id ? inspectLink(`/work/${id}`, title ?? short(id)) : html`<span class="dim">—</span>`;
const chips = (base: string, key: string, cur: string | undefined, opts: [string, string][], label: string) => html`<nav class="eng-filters" aria-label="${label}">${opts.map(([v, l]) => html`<a class="chip-link" href="${base}${v ? `&${key}=${encodeURIComponent(v)}` : ''}" ${(cur ?? '') === v ? raw('aria-current="true"') : ''}>${l}</a>`)}</nav>`;
const wrap = (body: unknown) => html`${ASSETS}<div class="eng stack-4">${body}</div>`;

interface WO { id: string; kind: string; role: string; case_id: string | null; status: string; wait_reason: string | null; last_error: string | null; title: string | null; updated_at: Date; attempts: number }
const woSql = (sql: Sql, all: boolean, limit = 200) => sql<WO[]>`SELECT w.id, w.kind, w.role, w.case_id, w.status, w.wait_reason, w.last_error, c.title, w.updated_at, w.attempts FROM work_orders w LEFT JOIN cases c ON c.id = w.case_id
  WHERE w.department = 'engineering' AND (${all} OR w.status IN ('queued','leased','waiting','blocked','failed')) ORDER BY w.updated_at DESC LIMIT ${limit}`;
const REVIEW_ROLES = ['eng.reviewer', 'eng.qa', 'eng.security_reviewer'];
const isBlocked = (w: WO) => w.status === 'blocked' || w.status === 'waiting' || w.status === 'failed';

const agentRoster = (sql: Sql, ids?: string[]) => sql<{ id: string; title: string; paused: boolean; active: number; queued: number }[]>`SELECT r.id, r.title, r.paused, (SELECT count(*)::int FROM work_orders w WHERE w.role = r.id AND w.status = 'leased') AS active, (SELECT count(*)::int FROM work_orders w WHERE w.role = r.id AND w.status = 'queued') AS queued FROM roles r WHERE r.department_id = 'engineering' AND (${ids ?? null}::text[] IS NULL OR r.id = ANY(${ids ?? null})) ORDER BY r.id`;
const roster = (rows: Awaited<ReturnType<typeof agentRoster>>) => html`<ul class="eng-agents" role="list">${rows.map((r) => html`<li><a href="/agents/${r.id}">${avatar(r.id, 28)}<span class="eng-agent-name">${roleTitle(r.id)}</span></a><span class="dim">${r.paused ? 'Paused' : r.active ? `Working on ${r.active}` : r.queued ? `${r.queued} queued` : 'Idle'}</span></li>`)}</ul>`;
/** Real plan items when any exist; otherwise the badged demo adapter (OPS_DEMO_UI only); otherwise the unavailable state. */
const ganttOf = async (sql: Sql, s: { userId: string; role: string; csrf: string }) => {
  const live = await getPlan(sql, s.role);
  return ganttView(live.tasks.length ? live : demoEnabled() ? demoGantt(s.userId) : unavailableGantt(), s.csrf);
};

export const dept: DeptModule = {
  async overview(sql, s) {
  const wosQ = shared(() => woSql(sql, false, 100));
  const relQ = shared(() => sql<{ id: string; status: string; target: string; environment: string; created_at: Date }[]>`SELECT id, status, target, environment, created_at FROM releases ORDER BY created_at DESC LIMIT 20`);
  const [tiles, blockedP, reviewP, nextRel, gantt, planner, activity, agentsP] = await Promise.all([
    safePanel('Key figures', async () => {
      const [wos, rel] = await Promise.all([wosQ(), relQ()]);
      const blocked = wos.filter(isBlocked); const running = wos.filter((w) => w.status === 'leased'); const failedRel = rel.filter((r) => /fail/.test(r.status)).length;
      return stats(
        kpi('Open work', wos.length, 'Queued, running, waiting, blocked or failed work orders'),
        kpi('Running now', running.length, 'Leased by an agent'),
        kpi('Blocked', blocked.length, blocked.length ? 'Needs direction' : 'Nothing blocked', blocked.length ? 'warn' : ''),
        kpi('Release smoke failures', failedRel, `Of the last ${plural(rel.length, 'release')}`, failedRel ? 'bad' : ''),
      );
    }, { id: 'eng-tiles' }),
    safePanel('Blocked work', async () => { const blocked = (await wosQ()).filter(isBlocked);
      return section('Blocked work', blocked.length ? html`<ul class="eng-list" role="list">${blocked.slice(0, 5).map((w) => html`<li>${icon('alert')}<div>${caseLink(w.case_id, w.title ?? humanize(w.kind))}<p class="dim">${humanize(w.status)} · ${w.wait_reason ?? w.last_error?.slice(0, 100) ?? 'No reason recorded'}</p></div></li>`)}</ul>` : emptyState('Nothing is blocked.', 'Measured from engineering work orders.'), blocked.length ? `${blocked.length}` : ''); }, { id: 'eng-blocked' }),
    safePanel('Awaiting review', async () => { const reviews = await sql<{ id: string; title: string; created_at: Date }[]>`SELECT id, title, created_at FROM decisions WHERE status = 'pending' AND kind IN ('merge','production_release') ORDER BY created_at LIMIT 5`;
      return section('Awaiting review', reviews.length ? html`<ul class="eng-list" role="list">${reviews.map((d) => html`<li>${icon('check')}<div>${inspectLink(`/decisions/${d.id}`, d.title)}<p class="dim">${time(d.created_at)}</p></div></li>`)}</ul>` : emptyState('No merge or release decisions waiting.'), '', { actions: html`<a class="btn btn-sm" href="/departments/engineering?tab=reviews">Reviews</a>` }); }, { id: 'eng-review' }),
    safePanel('Next release', async () => { const rel = await relQ();
      return section('Next release', rel[0] ? html`<p>${badge(rel[0].status)} <span class="strong">${rel[0].target}</span> · ${humanize(rel[0].environment)} <span class="dim">${time(rel[0].created_at)}</span></p><p class="dim">Latest recorded release. A scheduled next release is not recorded yet.</p>` : awaiting('Release plans are not recorded; releases appear after a deploy.')); }, { id: 'eng-next-release' }),
    safePanel('Delivery plan', async () => ganttOf(sql, s), { id: 'eng-gantt' }),
    safePanel('Planner order', async () => { const props = await sql<{ id: string; title: string; kind: string; status: string }[]>`SELECT id, title, kind, status FROM cases WHERE department = 'engineering' AND kind IN ('engineering','eng_proposal') AND status IN ('open','waiting_files') ORDER BY (kind = 'engineering') DESC, severity, created_at LIMIT 6`;
      return section('Planner order', props.length ? html`<ol class="eng-list" role="list">${props.map((c) => html`<li>${icon('arrowRight')}<div>${caseLink(c.id, c.title)}<p class="dim">${c.kind === 'engineering' ? 'Department request' : 'Proactive proposal'} · ${humanize(c.status)}</p></div></li>`)}</ol>` : emptyState('Nothing eligible right now.'), 'What engineering picks up next'); }, { id: 'eng-planner' }),
    safePanel('Current AI activity', async () => { const running = (await wosQ()).filter((w) => w.status === 'leased');
      return section('Current AI activity', running.length ? table(running, [['Task', (w) => caseLink(w.case_id, w.title ?? humanize(w.kind))], ['Agent', (w) => html`<a href="/agents/${w.role}">${roleTitle(w.role)}</a>`], ['Updated', (w) => time(w.updated_at)]]) : emptyState('No engineering agent is working right now.')); }, { id: 'eng-activity' }),
    safePanel('Engineering agents', async () => section('Engineering agents', roster(await agentRoster(sql)), html`<a href="/departments/engineering?tab=advisor">Ask the advisor</a>`), { id: 'eng-agents' }),
  ]);
  const rail = html`<aside class="eng-rail stack-4" aria-label="Delivery context">
      ${blockedP}
      ${reviewP}
      ${nextRel}
    </aside>`;
  return wrap(html`
      ${tiles}
      <div class="eng-split"><div class="stack-4 eng-main">${gantt}
        ${planner}
        ${activity}
        ${agentsP}
      </div>${rail}</div>`);
  },

  async tab(sql, s, slug, q: Q): Promise<Raw | null> {
    const base = '/departments/engineering?tab=' + slug;
    if (slug === 'roadmap') {
      return wrap(html`${await safePanel('Delivery plan', async () => ganttOf(sql, s), { id: 'eng-gantt' })}
        ${await safePanel('Milestones', async () => section('Milestones', table(await listMilestones(sql), [['Milestone', (m) => m.title], ['Due', (m) => m.date], ['Release', (m) => m.releaseStatus ? badge(m.releaseStatus) : html`<span class="dim">Not linked</span>`]], 'No milestones recorded yet.')), { id: 'eng-milestones' })}
        ${await safePanel('Ordered backlog', async () => { const props = await sql<{ id: string; title: string; kind: string; status: string; severity: string; created_at: Date }[]>`SELECT id, title, kind, status, severity, created_at FROM cases WHERE department = 'engineering' AND kind IN ('engineering','eng_proposal') AND closed_at IS NULL ORDER BY (kind = 'engineering') DESC, severity, created_at LIMIT 40`;
          return section('Ordered backlog', table(props, [['Priority', (c) => badge(c.severity)], ['Item', (c) => caseLink(c.id, c.title)], ['Type', (c) => c.kind === 'engineering' ? 'Department request' : 'Proactive proposal'], ['Status', (c) => badge(c.status)], ['Opened', (c) => time(c.created_at)]], 'No open engineering items.'), 'Real planner order; dates are not planned yet'); }, { id: 'eng-backlog' })}`);
    }
    if (slug === 'work-board') {
      return wrap(await safePanel('Work board', async () => {
      const rows = await woSql(sql, true);
      const cols: [string, string, (w: WO) => boolean][] = [['queued', 'Queued', (w) => w.status === 'queued'], ['leased', 'In progress', (w) => w.status === 'leased'], ['blocked', 'Blocked or waiting', isBlocked], ['done', 'Done', (w) => w.status === 'succeeded']];
      const who = q.agent; const shown = who ? rows.filter((w) => w.role === who) : rows;
      const roles = [...new Set(rows.map((w) => w.role))];
      return html`${chips(base, 'agent', who, [['', 'All agents'], ...roles.map((r) => [r, roleTitle(r)] as [string, string])], 'Filter by agent')}
        <div class="eng-board">${cols.map(([id, label, f]) => { const items = shown.filter(f); return html`<section class="eng-col" aria-labelledby="col-${id}"><h3 id="col-${id}">${label} <span class="n">${items.length}</span></h3>
          ${items.length ? items.slice(0, 12).map((w) => html`<article class="eng-card">${caseLink(w.case_id, w.title ?? humanize(w.kind))}<p class="dim">${humanize(w.kind)}</p><p><a href="/agents/${w.role}">${roleTitle(w.role)}</a> ${isBlocked(w) ? badge(w.status) : ''}</p>${isBlocked(w) ? html`<p class="dim">${w.wait_reason ?? w.last_error?.slice(0, 90) ?? ''}</p>` : ''}<p class="dim">${time(w.updated_at)}</p></article>`) : html`<p class="dim">None</p>`}</section>`; })}</div>
        <p class="dim">Latest 200 engineering work orders. Cards are not draggable: status changes come from agents, not manual moves.</p>`;
      }, { id: 'eng-board' }));
    }
    if (slug === 'reviews') {
      return wrap(html`<div class="eng-split"><div class="stack-4 eng-main">
        ${await safePanel('Approvals', async () => { const decisions = await sql<{ id: string; kind: string; title: string; status: string; created_at: Date; impact: string }[]>`SELECT id, kind, title, status, created_at, impact FROM decisions WHERE kind IN ('merge','production_release') ORDER BY (status = 'pending') DESC, created_at DESC LIMIT 30`;
          return section('Approvals', table(decisions, [['Decision', (d) => inspectLink(`/decisions/${d.id}`, d.title)], ['Kind', (d) => humanize(d.kind)], ['Status', (d) => badge(d.status)], ['Impact', (d) => html`<span class="clamp">${d.impact}</span>`], ['Asked', (d) => time(d.created_at)]], 'No merge or release approvals recorded.')); }, { id: 'eng-approvals' })}
        ${await safePanel('Review and test runs', async () => { const reviewWork = await sql<WO[]>`SELECT w.id, w.kind, w.role, w.case_id, w.status, w.wait_reason, w.last_error, c.title, w.updated_at, w.attempts FROM work_orders w LEFT JOIN cases c ON c.id = w.case_id WHERE w.role = ANY(${REVIEW_ROLES}) ORDER BY w.updated_at DESC LIMIT 30`;
          return section('Review and test runs', table(reviewWork, [['Work', (w) => caseLink(w.case_id, w.title ?? humanize(w.kind))], ['Reviewer', (w) => html`<a href="/agents/${w.role}">${roleTitle(w.role)}</a>`], ['Status', (w) => badge(w.status)], ['Updated', (w) => time(w.updated_at)]], 'No review work recorded yet.')); }, { id: 'eng-review-runs' })}
        ${await safePanel('Code changes and pull requests', async () => section('Code changes and pull requests', table(await listCodeChanges(sql), [['Change', (c) => c.prUrl ? html`<a href="${c.prUrl}" rel="noopener noreferrer">${c.title}</a>` : c.title], ['Repo', (c) => c.branch ? `${c.repo} · ${c.branch}` : c.repo], ['Status', (c) => badge(c.status)], ['Diff', (c) => html`${c.filesChanged} files <span class="dim">+${c.additions} -${c.deletions}</span>`], ['Work', (c) => caseLink(c.caseId)], ['Opened', (c) => time(c.createdAt)]], 'No pull requests recorded yet. Diff bodies are not stored; counts and the provider link are.')), { id: 'eng-code-changes' })}</div>
        <aside class="eng-rail stack-4">${await safePanel('Reviewers', async () => section('Reviewers', roster(await agentRoster(sql, REVIEW_ROLES))), { id: 'eng-reviewers' })}</aside></div>`);
    }
    if (slug === 'releases') {
      const env = q.env;
      const rowsQ = shared(() => sql<{ id: string; repo: string; commit_sha: string; environment: string; target: string; status: string; compat: any; created_at: Date }[]>`SELECT id, repo, commit_sha, environment, target, status, compat, created_at FROM releases ORDER BY created_at DESC LIMIT 60`);
      return wrap(html`${await safePanel('Latest releases', async () => { const rows = await rowsQ(); const latest = [...new Map([...rows].reverse().map((r) => [`${r.target} ${r.environment}`, r])).values()];
          return latest.length ? stats(...latest.slice(0, 4).map((r) => kpi(`${r.target} · ${humanize(r.environment)}`, badge(r.status), html`${time(r.created_at)} · <code>${r.commit_sha.slice(0, 8)}</code>`))) : ''; }, { id: 'eng-latest-releases' })}
        ${chips(base, 'env', env, [['', 'All environments'], ['staging', 'Staging'], ['production', 'Production']], 'Filter by environment')}
        ${await safePanel('Release history', async () => { const rows = await rowsQ(); const shown = env ? rows.filter((r) => r.environment === env) : rows;
          return section('Release history', table(shown, [['Status', (r) => badge(r.status)], ['Target', (r) => html`<span class="strong">${r.repo} ${r.target}</span><div class="dim">${humanize(r.environment)}</div>`], ['Compatibility', (r) => r.compat?.reason ?? ''], ['When', (r) => time(r.created_at)], ['Commit', (r) => html`<code>${r.commit_sha.slice(0, 10)}</code>`], ['Record', (r) => idChip(r.id)]], 'Releases appear when an approved change deploys.'), html`<a href="/releases">Full release page</a>`); }, { id: 'eng-release-history' })}
        ${await safePanel('Build health', async () => { const builds = await listBuildRuns(sql);
          return section('Build health', builds.length ? html`<p class="dim">${builds.filter((b) => b.status === 'passed').length} of ${plural(builds.length, 'recorded run')} passed. Smoke results come from release records; build and test runs appear when a CI source records them.</p>${table(builds, [['Result', (b) => badge(b.status)], ['Check', (b) => humanize(b.kind)], ['Repo', (b) => html`${b.repo} <code>${b.commitSha.slice(0, 8)}</code>`], ['Tests', (b) => b.testsTotal === null ? '-' : `${b.testsPassed ?? 0} of ${b.testsTotal} passed`], ['Source', (b) => b.source], ['When', (b) => time(b.startedAt)]])}` : emptyState('No build or test runs recorded yet.', 'Release smoke results appear here once a release has been smoke-tested.')); }, { id: 'eng-build-health' })}`);
    }
    if (slug === 'runs') {
      const outcome = q.outcome ?? null;
      return wrap(html`${chips(base, 'outcome', q.outcome, [['', 'All runs'], ['succeeded', 'Succeeded'], ['failed', 'Failed'], ['retry', 'Retried'], ['invalid_output', 'Invalid output']], 'Filter by outcome')}
        ${await safePanel('Agent runs', async () => { const rows = await sql<{ id: string; case_id: string | null; kind: string; role: string; title: string | null; attempt: number; outcome: string | null; started_at: Date; model: string | null }[]>`SELECT r.id, w.case_id, w.kind, w.role, c.title, r.attempt, r.outcome, r.started_at, r.model FROM runs r JOIN work_orders w ON w.id = r.work_order_id LEFT JOIN cases c ON c.id = w.case_id WHERE w.department = 'engineering' AND (${outcome}::text IS NULL OR r.outcome = ${outcome}) ORDER BY r.started_at DESC LIMIT 100`;
          return section('Agent runs', table(rows, [['Task', (r) => caseLink(r.case_id, r.title ?? humanize(r.kind))], ['Agent', (r) => html`<a href="/agents/${r.role}">${roleTitle(r.role)}</a>`], ['Attempt', (r) => r.attempt], ['Outcome', (r) => r.outcome ? badge(r.outcome) : html`<span class="pill t-info">Running</span>`], ['Model', (r) => r.model ?? '—'], ['Started', (r) => time(r.started_at)]], 'No engineering runs match.'), 'Latest 100'); }, { id: 'eng-runs' })}`);
    }
    return null;
  },
};
