/** Engineering delivery data: dated plan (with dependency-enforced moves), milestones, code changes, build/test results. No external effects. */
import type { Sql, Tx } from '../db.ts';
import { audit, heartbeat } from '../db.ts';
import { ownerRepo, installationToken, listPullRequests, listCheckRuns, getPullRequest, type GithubFetch, type CheckRun } from '../github.ts';
import type { GanttResponse, GanttTask, MoveResult } from '../contracts/gantt.ts';
import { CreatePlanItem, type BuildRunRow, type CodeChangeRow, type MilestoneRow } from '../contracts/engineering.ts';
import { idempotent, requireFounder } from './idem.ts';
import { requestCancel } from '../queue.ts';
import { updateCase } from '../cases.ts';

const ms = (d: string) => Date.parse(d + 'T00:00:00Z');
const valid = (d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(ms(d)) && new Date(ms(d)).toISOString().slice(0, 10) === d;
const today = () => new Date().toISOString().slice(0, 10);

interface ItemRow { id: string; title: string; grp: string; start: string; end: string; status: GanttTask['status']; progress: number; agent: string | null; blocked_reason: string | null; deps: string[]; restricted: boolean }
const ITEMS = (tx: Tx, id: string | null = null) => tx<ItemRow[]>`SELECT p.id, p.title, p.grp, to_char(p.start_date, 'YYYY-MM-DD') AS start, to_char(p.end_date, 'YYYY-MM-DD') AS "end", p.status, p.progress, p.agent, p.blocked_reason,
  COALESCE((SELECT array_agg(d.depends_on_id::text ORDER BY d.depends_on_id) FROM plan_dependencies d WHERE d.item_id = p.id), '{}') AS deps, COALESCE(c.sensitivity = 'restricted', false) AS restricted
  FROM delivery_plan_items p LEFT JOIN cases c ON c.id = p.case_id WHERE (${id}::uuid IS NULL OR p.id = ${id}) ORDER BY p.start_date, p.end_date, p.created_at`;

const task = (r: ItemRow, role: string): GanttTask => {
  const mask = r.restricted && role !== 'founder';
  return { id: r.id, title: mask ? 'Restricted work item' : r.title, group: r.grp, start: r.start, end: r.end, progress: r.progress, status: r.status, agent: r.agent, blockedReason: mask ? null : r.blocked_reason, dependsOn: r.deps };
};

export async function hasPlan(sql: Sql): Promise<boolean> {
  const [r] = await sql<{ n: number }[]>`SELECT (SELECT count(*) FROM delivery_plan_items)::int AS n`;
  return r!.n > 0;
}

/** The real plan in the shared Gantt contract. `tasks` is empty when nothing is planned: that is "no records yet", not "unavailable". */
export async function getPlan(sql: Sql, role: string): Promise<GanttResponse> {
  const [items, ms_] = await Promise.all([ITEMS(sql), listMilestones(sql)]);
  return { source: 'live', state: 'ready', asOf: new Date().toISOString(), today: today(), tasks: items.map((r) => task(r, role)), milestones: ms_.map((m) => ({ id: m.id, title: m.title, date: m.date })) };
}

export async function listMilestones(sql: Sql): Promise<MilestoneRow[]> {
  const rows = await sql<{ id: string; title: string; due: string; release_id: string | null; status: string | null }[]>`SELECT m.id, m.title, to_char(m.due_date, 'YYYY-MM-DD') AS due, m.release_id, r.status FROM plan_milestones m LEFT JOIN releases r ON r.id = m.release_id ORDER BY m.due_date, m.created_at`;
  return rows.map((r) => ({ id: r.id, title: r.title, date: r.due, releaseId: r.release_id, releaseStatus: r.status }));
}

const fail = (error: NonNullable<MoveResult['error']>, detail?: string): MoveResult => ({ ok: false, simulated: false, error, ...(detail ? { detail } : {}) });

/** Moves an item. Dependencies must end on or before the new start, dependents must start on or after the new end, completed work is frozen. */
export async function movePlanItem(sql: Sql, actor: string, role: string, req: { id: string; start: string; end: string; idempotencyKey: string }): Promise<MoveResult> {
  requireFounder(role);
  return idempotent<MoveResult>(sql, 'plan.move', req.idempotencyKey, actor, async (tx) => {
    const refuse = async (r: MoveResult) => { await audit(tx, { actor, action: 'engineering.plan.move', result: 'denied', resource: req.id, detail: { error: r.error, start: req.start, end: req.end } }); return r; };
    if (!/^[0-9a-f-]{36}$/i.test(req.id)) return refuse(fail('unknown_task'));
    await tx`SELECT pg_advisory_xact_lock(hashtext('plan_graph'))`; // one lock for graph creation and moves (ponytail: single plan, per-plan key if plans multiply). Idempotency replay returns before this runs.
    // Lock the item and its neighbours in id order so two concurrent moves of connected items cannot both pass the check.
    await tx`SELECT id FROM delivery_plan_items WHERE id = ${req.id} OR id IN (SELECT depends_on_id FROM plan_dependencies WHERE item_id = ${req.id}) OR id IN (SELECT item_id FROM plan_dependencies WHERE depends_on_id = ${req.id}) ORDER BY id FOR UPDATE`;
    const [t] = await ITEMS(tx, req.id);
    if (!t) return refuse(fail('unknown_task'));
    if (t.status === 'completed') return refuse(fail('task_completed'));
    if (!valid(req.start) || !valid(req.end) || ms(req.end) < ms(req.start)) return refuse(fail('invalid_range'));
    const all = await ITEMS(tx);
    for (const dep of t.deps) { const d = all.find((x) => x.id === dep); if (d && ms(req.start) < ms(d.end)) return refuse(fail('dependency_violation', `"${d.title}" ends ${d.end}; "${t.title}" cannot start before it.`)); }
    for (const dn of all.filter((x) => x.deps.includes(t.id))) if (ms(dn.start) < ms(req.end)) return refuse(fail('dependency_violation', `"${dn.title}" starts ${dn.start}, before this item would end.`));
    await tx`UPDATE delivery_plan_items SET start_date = ${req.start}, end_date = ${req.end}, version = version + 1, updated_at = now() WHERE id = ${t.id}`;
    const [moved] = await ITEMS(tx, t.id);
    await audit(tx, { actor, action: 'engineering.plan.move', result: 'ok', resource: t.id, detail: { from: { start: t.start, end: t.end }, to: { start: req.start, end: req.end } } });
    return { ok: true, simulated: false, task: task(moved!, role) };
  });
}

export type CreatePlanResult = { ok: true; task: GanttTask } | { ok: false; error: 'invalid_range' | 'unknown_dependency' | 'dependency_violation' | 'unknown_agent' | 'unknown_case'; detail?: string };

export async function createPlanItem(sql: Sql, actor: string, role: string, input: unknown): Promise<CreatePlanResult> {
  requireFounder(role);
  const c = CreatePlanItem.parse(input);
  return idempotent<CreatePlanResult>(sql, 'plan.create', c.idempotencyKey, actor, async (tx) => {
    const refuse = async (error: Extract<CreatePlanResult, { ok: false }>['error'], detail?: string): Promise<CreatePlanResult> => { await audit(tx, { actor, action: 'engineering.plan.create', result: 'denied', detail: { error } }); return { ok: false, error, detail }; };
    if (!valid(c.start) || !valid(c.end) || ms(c.end) < ms(c.start)) return refuse('invalid_range');
    if (c.agent && !(await tx`SELECT 1 FROM roles WHERE id = ${c.agent}`).length) return refuse('unknown_agent');
    if (c.caseId && !(await tx`SELECT 1 FROM cases WHERE id = ${c.caseId}`).length) return refuse('unknown_case');
    await tx`SELECT pg_advisory_xact_lock(hashtext('plan_graph'))`; // one lock for graph creation and moves (ponytail: single plan, per-plan key if plans multiply). Idempotency replay returns before this runs.
    const deps = [...new Set(c.dependsOn)];
    const have = deps.length ? await ITEMS(tx).then((r) => r.filter((x) => deps.includes(x.id))) : [];
    if (have.length !== deps.length) return refuse('unknown_dependency');
    for (const d of have) if (ms(c.start) < ms(d.end)) return refuse('dependency_violation', `"${d.title}" ends ${d.end}.`);
    const [row] = await tx<{ id: string }[]>`INSERT INTO delivery_plan_items (title, grp, start_date, end_date, agent, case_id) VALUES (${c.title}, ${c.group}, ${c.start}, ${c.end}, ${c.agent}, ${c.caseId}) RETURNING id`;
    for (const d of deps) await tx`INSERT INTO plan_dependencies (item_id, depends_on_id) VALUES (${row!.id}, ${d})`;
    await audit(tx, { actor, action: 'engineering.plan.create', result: 'ok', caseId: c.caseId, resource: row!.id, detail: { title: c.title, start: c.start, end: c.end, dependsOn: deps } });
    return { ok: true, task: task((await ITEMS(tx, row!.id))[0]!, role) };
  });
}

export async function listBuildRuns(sql: Sql, limit = 60): Promise<BuildRunRow[]> {
  const rows = await sql<{ id: string; repo: string; commit_sha: string; kind: BuildRunRow['kind']; status: BuildRunRow['status']; tests_total: number | null; tests_passed: number | null; tests_failed: number | null; duration_ms: number | null; source: string; started_at: Date; case_id: string | null }[]>`SELECT id, repo, commit_sha, kind, status, tests_total, tests_passed, tests_failed, duration_ms, source, started_at, case_id FROM build_runs ORDER BY started_at DESC LIMIT ${limit}`;
  return rows.map((r) => ({ id: r.id, repo: r.repo, commitSha: r.commit_sha, kind: r.kind, status: r.status, testsTotal: r.tests_total, testsPassed: r.tests_passed, testsFailed: r.tests_failed, durationMs: r.duration_ms, source: r.source, startedAt: r.started_at.toISOString(), caseId: r.case_id }));
}

export async function listCodeChanges(sql: Sql, limit = 40): Promise<CodeChangeRow[]> {
  const rows = await sql<{ id: string; repo: string; branch: string | null; pr_number: number | null; pr_url: string | null; title: string; status: CodeChangeRow['status']; files_changed: number; additions: number; deletions: number; case_id: string | null; created_at: Date }[]>`SELECT id, repo, branch, pr_number, pr_url, title, status, files_changed, additions, deletions, case_id, created_at FROM code_changes ORDER BY created_at DESC LIMIT ${limit}`;
  return rows.map((r) => ({ id: r.id, repo: r.repo, branch: r.branch, prNumber: r.pr_number, prUrl: r.pr_url, title: r.title, status: r.status, filesChanged: r.files_changed, additions: r.additions, deletions: r.deletions, caseId: r.case_id, createdAt: r.created_at.toISOString() }));
}

// ---------------------------------------------------------------- GitHub ingestion

const checkKind = (name: string): BuildRunRow['kind'] => /lint/i.test(name) ? 'lint' : /type/i.test(name) ? 'typecheck' : /smoke/i.test(name) ? 'smoke' : /test|spec/i.test(name) ? 'test' : 'build';
const checkStatus = (c: CheckRun): BuildRunRow['status'] => c.status !== 'completed' ? 'running' : c.conclusion === 'skipped' ? 'skipped' : ['success', 'neutral'].includes(c.conclusion ?? '') ? 'passed' : 'failed';

/** owner/repo for each configured repo that has a GitHub remote; others are skipped. */
async function githubRepos(sql: Sql): Promise<Record<string, string>> {
  const { repos, sh } = await import('../engineering.ts'); // lazy: engineering.ts imports the supervisor, which imports this file
  const out: Record<string, string> = {};
  for (const [id, r] of Object.entries(await repos(sql))) {
    try {
      const url = r.remote && r.remote !== 'origin' ? r.remote : (await sh('git remote get-url origin', r.path)).out;
      out[id] = ownerRepo(url);
    } catch { /* not a GitHub repo, or checkout missing */ }
  }
  return out;
}

/**
 * Stores recent PRs (code_changes, counts and links only, never diffs) and the check runs on their head commits (build_runs).
 * Idempotent: PRs upsert on (repo, pr_number); a check run is one row keyed by its GitHub id inside detail. Tests inject everything.
 */
export async function ingestGithub(sql: Sql, o: { fetcher?: GithubFetch; token?: (gh: string) => Promise<string>; repos?: Record<string, string> } = {}): Promise<{ prs: number; checks: number }> {
  const fetcher = o.fetcher ?? fetch; const tokenFor = o.token ?? installationToken;
  let prs = 0; let checks = 0;
  for (const [repoId, gh] of Object.entries(o.repos ?? await githubRepos(sql))) {
    const token = await tokenFor(gh);
    for (const item of await listPullRequests(gh, token, fetcher)) {
      const pr = await getPullRequest(gh, token, item.number, fetcher);
      const status = pr.merged ? 'merged' : pr.state === 'closed' ? 'closed' : 'open';
      const runs = await listCheckRuns(gh, token, pr.head.sha, fetcher);
      await sql.begin(async (tx) => {
        await tx`SELECT pg_advisory_xact_lock(hashtext('ingest-github'))`;
        const [c] = await tx<{ id: string }[]>`SELECT id FROM cases WHERE data->>'pr' = ${pr.html_url} LIMIT 1`;
        const [row] = await tx<{ case_id: string | null }[]>`INSERT INTO code_changes (case_id, repo, branch, pr_number, pr_url, title, status, files_changed, additions, deletions, created_at)
          VALUES (${c?.id ?? null}, ${repoId}, ${pr.head.ref ?? null}, ${pr.number}, ${pr.html_url}, ${(pr.title ?? `PR #${pr.number}`).slice(0, 300)}, ${status}, ${pr.changed_files ?? 0}, ${pr.additions ?? 0}, ${pr.deletions ?? 0}, ${pr.created_at ?? new Date().toISOString()})
          ON CONFLICT (repo, pr_number) WHERE pr_number IS NOT NULL DO UPDATE SET title = EXCLUDED.title, branch = EXCLUDED.branch, status = EXCLUDED.status, files_changed = EXCLUDED.files_changed,
            additions = EXCLUDED.additions, deletions = EXCLUDED.deletions, case_id = COALESCE(code_changes.case_id, EXCLUDED.case_id) RETURNING case_id`;
        for (const r of runs) {
          const upd = { kind: checkKind(r.name), status: checkStatus(r), ms: r.started_at && r.completed_at ? Math.max(0, Date.parse(r.completed_at) - Date.parse(r.started_at)) : null };
          const detail = { checkRunId: r.id, name: r.name.slice(0, 200), conclusion: r.conclusion, url: r.html_url ?? null, repoFullName: gh, pr: pr.number };
          const done = await tx`UPDATE build_runs SET kind = ${upd.kind}, status = ${upd.status}, duration_ms = ${upd.ms}, case_id = COALESCE(case_id, ${row?.case_id ?? null}), detail = ${tx.json(detail as never)}
            WHERE source = 'github' AND repo = ${repoId} AND detail->>'checkRunId' = ${String(r.id)} RETURNING 1`;
          if (!done.length) await tx`INSERT INTO build_runs (case_id, repo, commit_sha, kind, status, duration_ms, source, detail, started_at)
            VALUES (${row?.case_id ?? null}, ${repoId}, ${pr.head.sha}, ${upd.kind}, ${upd.status}, ${upd.ms}, 'github', ${tx.json(detail as never)}, ${r.started_at ?? new Date().toISOString()})`;
          checks++;
        }
        prs++;
      });
    }
  }
  // Base-branch CI: the latest checks on main are stored (detail.ref = 'main') and, once all of them have passed, stale "CI is red on main" cases close.
  for (const [repoId, gh] of Object.entries(o.repos ?? await githubRepos(sql))) {
    const runs = await listCheckRuns(gh, await tokenFor(gh), 'main', fetcher).catch(() => [] as CheckRun[]);
    for (const r of runs) {
      const detail = { checkRunId: r.id, name: r.name.slice(0, 200), conclusion: r.conclusion, url: r.html_url ?? null, repoFullName: gh, ref: 'main' };
      const upd = { kind: checkKind(r.name), status: checkStatus(r) };
      const done = await sql`UPDATE build_runs SET kind = ${upd.kind}, status = ${upd.status}, detail = ${sql.json(detail as never)} WHERE source = 'github' AND repo = ${repoId} AND detail->>'checkRunId' = ${String(r.id)} AND detail->>'pr' IS NULL RETURNING 1`;
      if (!done.length) await sql`INSERT INTO build_runs (repo, commit_sha, kind, status, source, detail, started_at) VALUES (${repoId}, ${r.head_sha ?? 'main'}, ${upd.kind}, ${upd.status}, 'github', ${sql.json(detail as never)}, ${r.started_at ?? new Date().toISOString()})`;
    }
    if (runs.length && runs.every((r) => r.status === 'completed' && ['success', 'skipped', 'neutral'].includes(r.conclusion ?? ''))) await closeResolvedCiCases(sql, repoId);
  }
  await heartbeat(sql, 'ingest:github', 'ok', { prs, checks });
  return { prs, checks };
}

/** Main is green on GitHub: close the open "CI is red on main" cases for that repo and cancel their parked work. */
export async function closeResolvedCiCases(sql: Sql, repoId: string): Promise<number> {
  return sql.begin(async (tx) => {
    const cases = await tx<{ id: string; version: number }[]>`SELECT id, version FROM cases WHERE source = 'eng.failed_check' AND fingerprint LIKE ${`ci:${repoId}:%`} AND closed_at IS NULL FOR UPDATE`;
    for (const c of cases) {
      const wos = await tx<{ id: string }[]>`SELECT id FROM work_orders WHERE case_id = ${c.id} AND status IN ('queued','waiting','blocked')`;
      for (const w of wos) await requestCancel(tx, w.id, 'github-ingest');
      await updateCase(tx, c.id, c.version, { status: 'closed', next_action: null }, 'github-ingest', 'Closed automatically: every check on main now passes on GitHub.');
    }
    return cases.length;
  });
}
