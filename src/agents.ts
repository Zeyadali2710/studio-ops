/**
 * Model providers and the router (spec §7; M3).
 *
 * Route by risk first (tier), then availability, then cost (candidate order).
 * A usage limit marks the provider limited until its reset and the call falls
 * through to the next eligible candidate; the work order keeps its progress.
 * Invalid structured output is retried once with the validation error.
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { z } from 'zod';
import type { Sql, Tx } from './db.ts';
import { audit, getSetting } from './db.ts';
import { saveProgress, type Lease } from './queue.ts';

export class ProviderLimited extends Error {
  provider: string; resetAt: Date | null;
  constructor(provider: string, resetAt: Date | null, msg: string) { super(msg); this.provider = provider; this.resetAt = resetAt; }
}
export class ProviderDown extends Error { provider: string; constructor(provider: string, msg: string) { super(msg); this.provider = provider; } }
export class NoProvider extends Error { retryAt: Date; constructor(retryAt: Date, msg: string) { super(msg); this.retryAt = retryAt; } }
export class InvalidOutput extends Error {}

export interface ModelJob {
  prompt: string; system?: string; model: string; cwd?: string; allowedTools?: string[]; maxBudgetUsd?: number; timeoutMs?: number;
  signal?: AbortSignal; permissionMode?: 'default' | 'acceptEdits' | 'bypassPermissions' | 'plan';
}
export interface ModelResult { text: string; costUsd: number; tokensIn: number; tokensOut: number; model: string }

export interface ModelProvider { id: string; family: string; textOnly?: boolean; available(): Promise<boolean>; run(job: ModelJob): Promise<ModelResult> }

/** Workers get an allow-listed environment: never the ops DB URL, provider keys of other services, or deploy credentials (spec §4). */
export function workerEnv(extra: Record<string, string> = {}): Record<string, string> {
  const keep = ['PATH', 'HOME', 'USER', 'LANG', 'TMPDIR', 'SHELL', 'TERM'];
  const env: Record<string, string> = {};
  for (const k of keep) if (process.env[k]) env[k] = process.env[k]!;
  return { ...env, ...extra };
}

function exec(cmd: string, args: string[], o: { cwd?: string; timeoutMs?: number; signal?: AbortSignal; env?: Record<string, string>; input?: string }): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { cwd: o.cwd, env: o.env ?? workerEnv(), signal: o.signal, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = ''; let stderr = '';
    const timer = setTimeout(() => child.kill('SIGTERM'), o.timeoutMs ?? 30 * 60_000);
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('error', (e) => { clearTimeout(timer); reject(e); });
    child.on('close', (code) => { clearTimeout(timer); resolve({ code: code ?? -1, stdout, stderr }); });
    child.stdin.end(o.input ?? '');
  });
}

const LIMIT_RE = /usage limit|hit your limit|rate.?limit|quota|429|overloaded|credit balance/i;
function limitReset(text: string): Date | null {
  const epoch = text.match(/\|(\d{10})\b/);
  if (epoch) return new Date(Number(epoch[1]) * 1000);
  return null;
}

/** Claude Code CLI in print mode: the same harness the Agent SDK wraps, using the host's login. */
export function claudeCli(bin = process.env.CLAUDE_BIN ?? 'claude'): ModelProvider {
  return {
    id: 'claude-cli', family: 'anthropic',
    async available() { try { return (await exec(bin, ['--version'], { timeoutMs: 15_000 })).code === 0; } catch { return false; } },
    async run(job) {
      // local settings only: no user plugins, hooks or MCP servers inside a worker; project CLAUDE.md still loads.
      const args = ['-p', '--output-format', 'json', '--model', job.model, '--no-session-persistence', '--permission-mode', job.permissionMode ?? 'default',
        '--setting-sources', 'local', '--strict-mcp-config'];
      // Built-in tools are limited to what the job allows (none by default), so a worker can never read beyond its brief.
      const tools = [...new Set((job.allowedTools ?? []).map((t) => t.replace(/\(.*$/, '')))];
      args.push('--tools', tools.join(','));
      if (job.allowedTools?.length) args.push('--allowedTools', job.allowedTools.join(','));
      // Nothing under the home folder (Ops checkout, .env, credentials, ~/.ssh) is readable or writable by a worker.
      args.push('--settings', JSON.stringify({ permissions: { deny: ['Read', 'Edit', 'Write', 'Glob', 'Grep'].map((t) => `${t}(~/**)`) } }));
      if (job.maxBudgetUsd) args.push('--max-budget-usd', String(job.maxBudgetUsd));
      if (job.system) args.push('--append-system-prompt', job.system);
      // No workspace means an empty scratch directory, never the Ops checkout (which holds .env and credentials).
      const scratch = job.cwd ? null : mkdtempSync(join(tmpdir(), 'ops-call-'));
      // workerEnv drops everything else, so pass the CLI its own login (the coding worker has no interactive login, only this token).
      const token = process.env.CLAUDE_CODE_OAUTH_TOKEN;
      const r = await exec(bin, args, { cwd: job.cwd ?? scratch!, timeoutMs: job.timeoutMs, signal: job.signal, input: job.prompt, env: workerEnv(token ? { CLAUDE_CODE_OAUTH_TOKEN: token } : {}) })
        .finally(() => { if (scratch) rmSync(scratch, { recursive: true, force: true }); });
      let out: any = null;
      try { out = JSON.parse(r.stdout); } catch { /* not JSON: CLI failure below */ }
      const text = String(out?.result ?? r.stdout + r.stderr);
      if (!out || out.is_error || r.code !== 0) {
        if (LIMIT_RE.test(text)) throw new ProviderLimited('claude-cli', limitReset(text), text.slice(0, 300));
        // Killed by us (shutdown, cancellation, job timeout): the provider is fine; the step is retried.
        if (r.code === 143 || r.code === 130 || job.signal?.aborted) throw new Error(`claude-cli interrupted (exit ${r.code})`);
        throw new ProviderDown('claude-cli', text.slice(0, 300) || `exit ${r.code}`);
      }
      return { text, costUsd: Number(out.total_cost_usd ?? 0), tokensIn: Number(out.usage?.input_tokens ?? 0), tokensOut: Number(out.usage?.output_tokens ?? 0), model: job.model };
    },
  };
}

/** Codex non-interactive execution. Not installed on this host yet: available() is false until it is. */
export function codexCli(bin = process.env.CODEX_BIN ?? 'codex'): ModelProvider {
  return {
    id: 'codex-cli', family: 'openai',
    async available() { try { return (await exec(bin, ['--version'], { timeoutMs: 15_000 })).code === 0; } catch { return false; } },
    async run(job) {
      const scratch = job.cwd ? null : mkdtempSync(join(tmpdir(), 'ops-call-'));
      const cwd = job.cwd ?? scratch!;
      const last = join(mkdtempSync(join(tmpdir(), 'ops-codex-')), 'last.txt');
      const args = ['exec', '--skip-git-repo-check', ...(job.model === 'default' ? [] : ['--model', job.model]), '--sandbox', job.permissionMode === 'plan' ? 'read-only' : 'workspace-write', '--color', 'never', '-o', last, '-C', cwd, '-'];
      const r = await exec(bin, args, { cwd, timeoutMs: job.timeoutMs, signal: job.signal, input: (job.system ? `${job.system}\n\n` : '') + job.prompt, env: workerEnv(process.env.OPENAI_API_KEY ? { OPENAI_API_KEY: process.env.OPENAI_API_KEY } : {}) })
        .finally(() => { if (scratch) rmSync(scratch, { recursive: true, force: true }); });
      let text = r.stdout.trim();
      try { text = readFileSync(last, 'utf8').trim() || text; } catch { /* no final message written */ }
      rmSync(join(last, '..'), { recursive: true, force: true });
      if (r.code !== 0) {
        if (LIMIT_RE.test(r.stderr + text)) throw new ProviderLimited('codex-cli', limitReset(r.stderr), r.stderr.slice(0, 300));
        throw new ProviderDown('codex-cli', (r.stderr || text).slice(0, 300));
      }
      return { text, costUsd: 0, tokensIn: 0, tokensOut: 0, model: job.model }; // codex exec does not report cost; metered separately
    },
  };
}

/** One local inference queue (spec §7). Optional; unavailable when Ollama is not running. */
export function ollama(url = process.env.OLLAMA_URL ?? 'http://127.0.0.1:11434'): ModelProvider {
  return {
    id: 'ollama', family: 'local',
    async available() { try { return (await fetch(`${url}/api/tags`, { signal: AbortSignal.timeout(2000) })).ok; } catch { return false; } },
    async run(job) {
      const res = await fetch(`${url}/api/generate`, { method: 'POST', body: JSON.stringify({ model: job.model, prompt: (job.system ? `${job.system}\n\n` : '') + job.prompt, stream: false }), signal: job.signal });
      if (!res.ok) throw new ProviderDown('ollama', `HTTP ${res.status}`);
      const j = await res.json() as { response: string; prompt_eval_count?: number; eval_count?: number };
      return { text: j.response, costUsd: 0, tokensIn: j.prompt_eval_count ?? 0, tokensOut: j.eval_count ?? 0, model: job.model };
    },
  };
}

/** Short names the routing table and CLI use, mapped to API ids. USD per million tokens [in, out] (prompts over 100K tokens on Haiku cost more; Ops prompts are far smaller). */
const API_MODELS: Record<string, { id: string; usd: [number, number] }> = {
  haiku: { id: 'claude-haiku-5-5', usd: [0.1, 0.5] }, sonnet: { id: 'claude-sonnet-5-5', usd: [2, 10] }, opus: { id: 'claude-opus-5-5', usd: [4, 20] },
};
/** Anthropic Messages API on its own key (OPS_ANTHROPIC_API_KEY, separate workspace with a Console spend cap). Text only: no tools, so jobs that need tools skip it. */
export function anthropicApi(): ModelProvider {
  return {
    id: 'anthropic-api', family: 'anthropic', textOnly: true,
    async available() { return !!process.env.OPS_ANTHROPIC_API_KEY; },
    async run(job) {
      const m = API_MODELS[job.model] ?? Object.values(API_MODELS).find((x) => x.id === job.model);
      if (!m) throw new Error(`anthropic-api: unknown model ${job.model}`);
      const res = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: { 'x-api-key': process.env.OPS_ANTHROPIC_API_KEY!, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
        // ponytail: non-streaming at 16K max_tokens; Ops calls are short structured answers. Effort kept low to hold the cap.
        body: JSON.stringify({ model: m.id, max_tokens: 16000, output_config: { effort: job.model === 'haiku' ? 'low' : 'medium' }, ...(job.system ? { system: job.system } : {}), messages: [{ role: 'user', content: job.prompt }] }),
        signal: AbortSignal.any([AbortSignal.timeout(job.timeoutMs ?? 5 * 60_000), ...(job.signal ? [job.signal] : [])]),
      });
      const body = await res.text();
      if (!res.ok) {
        // Rate limit, overload, a spent workspace cap or credit balance all read as "limited": fall back, retry later.
        if (res.status === 429 || res.status === 529 || LIMIT_RE.test(body)) {
          const retry = Number(res.headers.get('retry-after'));
          throw new ProviderLimited('anthropic-api', retry > 0 ? new Date(Date.now() + retry * 1000) : null, body.slice(0, 300));
        }
        if (res.status === 401 || res.status === 403 || res.status >= 500) throw new ProviderDown('anthropic-api', `HTTP ${res.status} ${body.slice(0, 200)}`);
        throw new Error(`anthropic-api HTTP ${res.status}: ${body.slice(0, 300)}`);
      }
      const j = JSON.parse(body) as { content: { type: string; text?: string }[]; stop_reason: string; usage: { input_tokens: number; output_tokens: number } };
      if (j.stop_reason === 'refusal') throw new Error(`anthropic-api refused ${job.model}`);
      const { input_tokens: tin, output_tokens: tout } = j.usage;
      return { text: j.content.filter((b) => b.type === 'text').map((b) => b.text).join(''), costUsd: (tin * m.usd[0] + tout * m.usd[1]) / 1e6, tokensIn: tin, tokensOut: tout, model: job.model };
    },
  };
}

/** Deterministic provider for tests and acceptance scenarios. `script` decides each response. */
export function fakeProvider(id: string, family: string, script: (job: ModelJob, call: number) => Promise<ModelResult> | ModelResult): ModelProvider & { calls: ModelJob[] } {
  const calls: ModelJob[] = [];
  return { id, family, calls, async available() { return true; }, async run(job) { calls.push(job); return script(job, calls.length); } };
}

// ---------------------------------------------------------------- registry + router

const registry = new Map<string, ModelProvider>();
export function registerProvider(p: ModelProvider) { registry.set(p.id, p); }
export function clearProviders() { registry.clear(); }
export function registerDefaultProviders() { for (const p of [claudeCli(), anthropicApi(), codexCli(), ollama()]) registerProvider(p); }

export interface Candidate { provider: string; model: string }
export const DEFAULT_ROUTING: Record<string, Candidate[]> = {
  // Small high-volume work goes to the API key first so the subscription allowance is kept for coding and review.
  local: [{ provider: 'ollama', model: 'llama3.2:3b' }, { provider: 'anthropic-api', model: 'haiku' }, { provider: 'claude-cli', model: 'haiku' }],
  fast: [{ provider: 'anthropic-api', model: 'haiku' }, { provider: 'claude-cli', model: 'haiku' }, { provider: 'codex-cli', model: 'default' }],
  // Subscription first; the API key is only a text-only fallback when the subscription is rate limited.
  strong: [{ provider: 'claude-cli', model: 'sonnet' }, { provider: 'anthropic-api', model: 'sonnet' }, { provider: 'codex-cli', model: 'default' }],
  critical: [{ provider: 'claude-cli', model: 'opus' }, { provider: 'codex-cli', model: 'default' }],
};
/** Estimated reservation per call, AUD cents; settled to actual after the call. */
export const TIER_ESTIMATE_CENTS: Record<string, number> = { rules: 0, local: 0, fast: 10, strong: 60, critical: 200 };

export async function candidates(tx: Tx, tier: string, o: { excludeFamily?: string; requireFamilyOtherThan?: string } = {}): Promise<{ eligible: (Candidate & { family: string })[]; skipped: string[]; earliestReset: Date | null }> {
  const routing = await getSetting(tx, 'routing', DEFAULT_ROUTING);
  const health = new Map((await tx<{ provider: string; status: string; until: Date | null }[]>`SELECT provider, status, until FROM provider_health`).map((h) => [h.provider, h]));
  const eligible: (Candidate & { family: string })[] = []; const skipped: string[] = []; let earliestReset: Date | null = null;
  for (const c of routing[tier] ?? []) {
    const p = registry.get(c.provider);
    if (!p) { skipped.push(`${c.provider}: not registered`); continue; }
    const h = health.get(c.provider);
    if (h?.status === 'disabled') { skipped.push(`${c.provider}: disabled`); continue; }
    if ((h?.status === 'limited' || h?.status === 'down') && h.until && h.until > new Date()) {
      skipped.push(`${c.provider}: ${h.status} until ${h.until.toISOString()}`);
      if (!earliestReset || h.until < earliestReset) earliestReset = h.until;
      continue;
    }
    if (o.excludeFamily && p.family === o.excludeFamily) { skipped.push(`${c.provider}: same family as implementer`); continue; }
    if (!(await p.available())) { skipped.push(`${c.provider}: unavailable on this host`); continue; }
    eligible.push({ ...c, family: p.family });
  }
  return { eligible, skipped, earliestReset };
}

async function markHealth(sql: Sql, provider: string, status: 'ok' | 'limited' | 'down', until: Date | null, error: string | null) {
  await sql`INSERT INTO provider_health (provider, status, until, last_error, last_ok_at) VALUES (${provider}, ${status}, ${until}, ${error}, ${status === 'ok' ? new Date() : null})
    ON CONFLICT (provider) DO UPDATE SET status = EXCLUDED.status, until = EXCLUDED.until, last_error = COALESCE(EXCLUDED.last_error, provider_health.last_error),
      last_ok_at = COALESCE(EXCLUDED.last_ok_at, provider_health.last_ok_at), updated_at = now()`;
}

export interface CallSpec<T> {
  tier: string; prompt: string; system?: string; schema?: z.ZodType<T, z.ZodTypeDef, unknown>; cwd?: string; allowedTools?: string[]; maxBudgetUsd?: number;
  permissionMode?: ModelJob['permissionMode']; excludeFamily?: string; timeoutMs?: number; signal?: AbortSignal; label: string;
}
export interface CallResult<T> { value: T; text: string; provider: string; family: string; model: string; costCents: number }

export const usdToAudCents = async (tx: Tx, usd: number) => Math.round(usd * 100 * (await getSetting(tx, 'fx.usd_aud', 1.55)));

/**
 * Runs one model call for a leased work order with fallback across eligible
 * providers. Records each attempt (provider, model, cost) into the work
 * order's progress so a resumed worker sees what already happened.
 */
export async function callModel<T = string>(sql: Sql, l: Lease, s: CallSpec<T>): Promise<CallResult<T>> {
  const { eligible, skipped, earliestReset } = await candidates(sql, s.tier, { excludeFamily: s.excludeFamily });
  const log: unknown[] = [];
  for (const c of eligible) {
    const p = registry.get(c.provider)!;
    if (p.textOnly && s.allowedTools?.length) { log.push({ provider: c.provider, model: c.model, outcome: 'skipped_needs_tools' }); continue; }
    let prompt = s.prompt;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const r = await p.run({ prompt, system: s.system, model: c.model, cwd: s.cwd, allowedTools: s.allowedTools, maxBudgetUsd: s.maxBudgetUsd, permissionMode: s.permissionMode, timeoutMs: s.timeoutMs, signal: s.signal });
        await markHealth(sql, c.provider, 'ok', null, null);
        const costCents = await usdToAudCents(sql, r.costUsd);
        await sql`UPDATE runs SET provider = ${c.provider}, model = ${c.model}, cost_cents = cost_cents + ${costCents}, tokens_in = tokens_in + ${r.tokensIn}, tokens_out = tokens_out + ${r.tokensOut} WHERE id = ${l.runId}`;
        let value: T = r.text as unknown as T;
        if (s.schema) {
          const parsed = s.schema.safeParse(extractJson(r.text));
          if (!parsed.success) {
            log.push({ provider: c.provider, model: c.model, outcome: 'invalid_output', error: parsed.error.message.slice(0, 300) });
            await audit(sql, { actor: l.wo.role, action: 'model.invalid_output', result: attempt === 0 ? 'retrying' : 'rejected', workOrderId: l.wo.id, caseId: l.wo.case_id, detail: { provider: c.provider, label: s.label } });
            if (attempt === 0) { prompt = `${s.prompt}\n\nYour previous answer failed validation:\n${parsed.error.message.slice(0, 1500)}\nReply with only valid JSON matching the requested shape.`; continue; }
            throw new InvalidOutput(`${c.provider} returned invalid output twice for ${s.label}`);
          }
          value = parsed.data;
        }
        log.push({ provider: c.provider, model: c.model, outcome: 'ok', costCents });
        await saveProgress(sql, l, { [`calls.${s.label}`]: log });
        return { value, text: r.text, provider: c.provider, family: c.family, model: c.model, costCents };
      } catch (e) {
        if (e instanceof InvalidOutput) throw e;
        if (e instanceof ProviderLimited) {
          const until = e.resetAt ?? new Date(Date.now() + 30 * 60_000);
          await markHealth(sql, c.provider, 'limited', until, e.message);
          await audit(sql, { actor: l.wo.role, action: 'provider.limited', result: 'fallback', workOrderId: l.wo.id, caseId: l.wo.case_id, detail: { provider: c.provider, until } });
          log.push({ provider: c.provider, model: c.model, outcome: 'limited', until });
          break;
        }
        if (e instanceof ProviderDown) {
          await markHealth(sql, c.provider, 'down', new Date(Date.now() + 5 * 60_000), e.message);
          log.push({ provider: c.provider, model: c.model, outcome: 'down', error: e.message.slice(0, 200) });
          break;
        }
        throw e;
      }
    }
  }
  await saveProgress(sql, l, { [`calls.${s.label}`]: log });
  const retryAt = earliestReset && earliestReset > new Date() ? earliestReset : new Date(Date.now() + 10 * 60_000);
  throw new NoProvider(retryAt, `no eligible provider for tier ${s.tier} (${[...skipped, ...log.map((x: any) => `${x.provider}: ${x.outcome}`)].join('; ')})`);
}

/** Accepts bare JSON or the first fenced/braced JSON object in the text. */
export function extractJson(text: string): unknown {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  const body = fenced ? fenced[1]! : text;
  const start = body.indexOf('{');
  const end = body.lastIndexOf('}');
  try { return JSON.parse(start >= 0 && end > start ? body.slice(start, end + 1) : body); } catch { return null; }
}
