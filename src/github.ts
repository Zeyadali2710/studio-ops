/**
 * GitHub App integration (spec §5.7): installation tokens, branch push, PRs,
 * CI status and squash merge. The private key is read from a file path; the
 * short-lived token travels in environment config, never in process arguments.
 */
import { createSign } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { workerEnv } from './agents.ts';

const API = 'https://api.github.com';
export const githubConfigured = () => !!process.env.GITHUB_APP_ID && !!process.env.GITHUB_APP_PRIVATE_KEY_PATH;

const b64url = (b: Buffer | string) => Buffer.from(b).toString('base64url');
function appJwt(): string {
  const now = Math.floor(Date.now() / 1000);
  const body = `${b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))}.${b64url(JSON.stringify({ iat: now - 60, exp: now + 540, iss: process.env.GITHUB_APP_ID }))}`;
  const sig = createSign('RSA-SHA256').update(body).sign(readFileSync(process.env.GITHUB_APP_PRIVATE_KEY_PATH!, 'utf8'));
  return `${body}.${b64url(sig)}`;
}

async function gh<T>(path: string, auth: string, init: RequestInit = {}): Promise<{ status: number; body: T }> {
  const res = await fetch(`${API}${path}`, { ...init, signal: AbortSignal.timeout(30_000), headers: { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', Authorization: auth, 'User-Agent': 'studio-ops', ...(init.body ? { 'Content-Type': 'application/json' } : {}) } });
  const text = await res.text();
  return { status: res.status, body: (text ? JSON.parse(text) : {}) as T };
}

/** owner/repo from an https or ssh GitHub remote URL. */
export function ownerRepo(remote: string): string {
  const m = remote.trim().match(/github\.com[:/]([^/]+\/[^/]+?)(\.git)?$/);
  if (!m) throw new Error(`not a GitHub remote: ${remote}`);
  return m[1]!;
}

export async function installationToken(repo: string): Promise<string> {
  const jwt = `Bearer ${appJwt()}`;
  const inst = await gh<{ id: number }>(`/repos/${repo}/installation`, jwt);
  if (inst.status !== 200) throw new Error(`GitHub App is not installed on ${repo} (HTTP ${inst.status})`);
  const tok = await gh<{ token: string }>(`/app/installations/${inst.body.id}/access_tokens`, jwt, { method: 'POST', body: JSON.stringify({ repositories: [repo.split('/')[1]] }) });
  if (tok.status !== 201) throw new Error(`installation token refused (HTTP ${tok.status})`);
  return tok.body.token;
}

/** Pushes HEAD of `ws` to `branch`. The token goes in GIT_CONFIG_* environment variables, not argv. */
/** Pushes `ref` (in the Ops-owned release repository, never a worker clone) to `branch` on GitHub. */
export async function pushBranch(cwd: string, repo: string, ref: string, branch: string, token: string): Promise<void> {
  const env = workerEnv({ GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'http.https://github.com/.extraheader', GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${Buffer.from(`x-access-token:${token}`).toString('base64')}`, GIT_TERMINAL_PROMPT: '0' });
  const run = (args: string[]) => new Promise<string>((resolve, reject) => {
    const p = spawn('git', args, { cwd, env });
    let out = ''; let err = '';
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { err += d; });
    p.on('close', (code) => code === 0 ? resolve(out) : reject(new Error(`git ${args[0]} failed: ${err.slice(0, 300)}`)));
  });
  const url = `https://github.com/${repo}.git`;
  // A bare --force-with-lease has no remote-tracking ref to compare against here and is rejected ("stale info") whenever the branch already exists with another commit, e.g. a re-release. Lease against the tip GitHub reports now instead (empty = must not exist yet).
  const tip = (await run(['ls-remote', url, `refs/heads/${branch}`])).split(/\s/)[0] ?? '';
  await run(['push', '-q', `--force-with-lease=refs/heads/${branch}:${tip}`, url, `${ref}:refs/heads/${branch}`]);
}

export interface PullRequest { number: number; html_url: string; head: { sha: string; ref?: string }; state: string; merged: boolean; merge_commit_sha?: string | null; mergeable_state?: string; title?: string; additions?: number; deletions?: number; changed_files?: number; created_at?: string }

export type GithubFetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

async function ghGet<T>(path: string, token: string, fetcher: GithubFetch): Promise<T> {
  const res = await fetcher(`${API}${path}`, { headers: { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', Authorization: `token ${token}`, 'User-Agent': 'studio-ops' }, signal: AbortSignal.timeout(30_000) });
  const text = await res.text();
  const body = text ? JSON.parse(text) : {};
  if (res.status !== 200) throw new Error(`GitHub GET ${path.split('?')[0]} failed (HTTP ${res.status}): ${(body as { message?: string }).message ?? ''}`);
  return body as T;
}

/** Most recently updated PRs (open, closed and merged). The list payload has no diff stats or merged flag: use getPullRequest per PR for those. */
export const listPullRequests = (repo: string, token: string, fetcher: GithubFetch = fetch, perPage = 30) =>
  ghGet<(Omit<PullRequest, 'merged'> & { merged_at?: string | null })[]>(`/repos/${repo}/pulls?state=all&sort=updated&direction=desc&per_page=${perPage}`, token, fetcher);

export interface CheckRun { id: number; head_sha?: string; name: string; status: string; conclusion: string | null; started_at?: string | null; completed_at?: string | null; html_url?: string }
export const listCheckRuns = async (repo: string, token: string, sha: string, fetcher: GithubFetch = fetch): Promise<CheckRun[]> =>
  (await ghGet<{ check_runs?: CheckRun[] }>(`/repos/${repo}/commits/${encodeURIComponent(sha)}/check-runs?per_page=100`, token, fetcher)).check_runs ?? [];

/** Reads a PR through the same GitHub App installation token used to open it. */
export async function getPullRequest(repo: string, token: string, pr: number, fetcher: GithubFetch = fetch): Promise<PullRequest> {
  const res = await fetcher(`${API}/repos/${repo}/pulls/${pr}`, {
    headers: { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', Authorization: `token ${token}`, 'User-Agent': 'studio-ops' },
    signal: AbortSignal.timeout(30_000),
  });
  const text = await res.text();
  const body = (text ? JSON.parse(text) : {}) as PullRequest & { message?: string };
  if (res.status !== 200) throw new Error(`PR lookup failed (HTTP ${res.status}): ${body.message ?? ''}`);
  return body;
}

/** Opens a PR, or returns the open one for the same head branch. */
export async function openPullRequest(repo: string, token: string, p: { head: string; base: string; title: string; body: string }): Promise<PullRequest> {
  const auth = `token ${token}`;
  const existing = await gh<PullRequest[]>(`/repos/${repo}/pulls?state=open&head=${repo.split('/')[0]}:${encodeURIComponent(p.head)}`, auth);
  if (existing.status === 200 && existing.body.length) return existing.body[0]!;
  const r = await gh<PullRequest & { message?: string }>(`/repos/${repo}/pulls`, auth, { method: 'POST', body: JSON.stringify(p) });
  if (r.status !== 201) throw new Error(`PR creation failed (HTTP ${r.status}): ${r.body.message ?? ''}`);
  return r.body;
}

/** 'success' only when every check run on the commit completed successfully (or was skipped). */
export async function ciState(repo: string, token: string, sha: string): Promise<'success' | 'pending' | 'failure'> {
  const r = await gh<{ check_runs: { status: string; conclusion: string | null }[] }>(`/repos/${repo}/commits/${sha}/check-runs?per_page=100`, `token ${token}`);
  const runs = r.body.check_runs ?? [];
  if (!runs.length || runs.some((c) => c.status !== 'completed')) return 'pending';
  return runs.every((c) => ['success', 'skipped', 'neutral'].includes(c.conclusion ?? '')) ? 'success' : 'failure';
}

export async function squashMerge(repo: string, token: string, pr: number, sha: string, title: string): Promise<string> {
  const r = await gh<{ sha?: string; merged?: boolean; message?: string }>(`/repos/${repo}/pulls/${pr}/merge`, `token ${token}`, { method: 'PUT', body: JSON.stringify({ merge_method: 'squash', sha, commit_title: title }) });
  if (r.status !== 200 || !r.body.merged) throw new Error(`merge refused (HTTP ${r.status}): ${r.body.message ?? ''}`);
  return r.body.sha!;
}
