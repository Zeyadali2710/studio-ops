import type { Sql, Tx } from './db.ts';
import { audit } from './db.ts';
import { completeHandoff, note } from './cases.ts';
import { getPullRequest, installationToken, type GithubFetch, type PullRequest } from './github.ts';

export type PullRequestDecision = { kind: 'open' } | { kind: 'merged'; sha: string } | { kind: 'closed' };

/** Pure mapping from GitHub's PR state to the only bookkeeping actions Ops may take. */
export function decidePullRequest(pr: Pick<PullRequest, 'state' | 'merged' | 'merge_commit_sha'>): PullRequestDecision {
  if (pr.merged) return pr.merge_commit_sha ? { kind: 'merged', sha: pr.merge_commit_sha } : { kind: 'open' };
  if (pr.state === 'closed') return { kind: 'closed' };
  return { kind: 'open' };
}

export function parsePullRequestUrl(url: string): { repo: string; number: number } | null {
  try {
    const u = new URL(url);
    const m = u.hostname === 'github.com' ? u.pathname.match(/^\/([^/]+\/[^/]+)\/pull\/(\d+)\/?$/) : null;
    return m ? { repo: m[1]!, number: Number(m[2]) } : null;
  } catch { return null; }
}

export async function markEngineeringMerged(tx: Tx, c: { id: string; data: Record<string, any> }, pr: string, sha: string, actor: string, externally = false, releaseId?: string): Promise<void> {
  const outcome = externally ? `merged on GitHub (${sha})` : `merged as ${sha.slice(0, 10)} via ${pr}; staging redeploy is manual today (Studio docs/RUNBOOKS.md, BACKLOG OPS-ENG-10)`;
  const review = c.data.review ?? {};
  const evidence = await tx<{ kind: string; sha256: string }[]>`SELECT kind, sha256 FROM artifacts WHERE case_id = ${c.id} ORDER BY created_at`;
  if (releaseId) await tx`UPDATE releases SET status = 'merged', artifact_digest = ${sha} WHERE id = ${releaseId}`;
  else await tx`UPDATE releases SET status = 'merged', artifact_digest = ${sha} WHERE id =
    (SELECT id FROM releases WHERE case_id = ${c.id} ORDER BY created_at DESC LIMIT 1)`;
  await tx`UPDATE cases SET status = 'done', closed_at = now(), next_action = NULL, version = version + 1,
    data = data || ${tx.json({ outcome, mergedSha: sha } as never)} WHERE id = ${c.id}`;
  await tx`DELETE FROM file_reservations WHERE work_order_id IN (SELECT id FROM work_orders WHERE case_id = ${c.id})`;
  await note(tx, c.id, actor, 'merged', { pr, sha, external: externally });
  const [h] = await tx<{ id: string }[]>`SELECT id FROM handoffs WHERE child_case = ${c.id} AND status = 'accepted'`;
  if (h) await completeHandoff(tx, h.id, { outcome, pr, mergedSha: sha, review: review.verdict, evidence }, actor);
  if (externally) await audit(tx, { actor, action: 'release.merged_externally', result: 'ok', caseId: c.id, detail: { pr, sha } });
}

/** Reconciles PRs without invoking merge.execute or any other policy-gated tool. */
export async function reconcileEngineeringPullRequests(sql: Sql, fetcher: GithubFetch = fetch): Promise<number> {
  const rows = await sql<{ id: string; data: Record<string, any> }[]>`SELECT id, data FROM cases
    WHERE department = 'engineering' AND status IN ('pr_open','ready_to_merge') AND data->>'pr' LIKE 'https://github.com/%'`;
  let changed = 0;
  for (const c of rows) {
    const parsed = parsePullRequestUrl(String(c.data.pr));
    if (!parsed) continue;
    const token = await installationToken(parsed.repo);
    const decision = decidePullRequest(await getPullRequest(parsed.repo, token, parsed.number, fetcher));
    if (decision.kind === 'open') continue;
    await sql.begin(async (tx) => {
      const [current] = await tx<{ id: string; status: string; data: Record<string, any> }[]>`SELECT id, status, data FROM cases WHERE id = ${c.id} FOR UPDATE`;
      if (!current || !['pr_open', 'ready_to_merge'].includes(current.status)) return;
      if (decision.kind === 'merged') await markEngineeringMerged(tx, current, String(current.data.pr), decision.sha, 'eng.release', true);
      else {
        await tx`UPDATE cases SET status = 'blocked', closed_at = NULL, next_action = 'PR closed without merging: rescope or close', version = version + 1, updated_at = now() WHERE id = ${c.id}`;
        await tx`DELETE FROM file_reservations WHERE work_order_id IN (SELECT id FROM work_orders WHERE case_id = ${c.id})`;
        await note(tx, c.id, 'eng.release', 'pr.closed_without_merge', { pr: current.data.pr });
      }
      changed++;
    });
  }
  return changed;
}
