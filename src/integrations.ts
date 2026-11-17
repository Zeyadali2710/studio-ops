/**
 * Provider adapters for external effects (spec §5). Each returns an
 * ActionProvider so every send goes through performAction (idempotent,
 * reconcilable). Without credentials the adapter is the outbound journal:
 * the effect is recorded and visibly marked as not delivered.
 */
import type { Sql } from './db.ts';
import { AmbiguousError, PermanentError, type ActionProvider } from './actions.ts';
import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { createHash, sign } from 'node:crypto';
import { audit, getSetting } from './db.ts';

export function journal(sql: Sql, channel: string): ActionProvider {
  return {
    name: `journal:${channel}`,
    async send(payload, key) {
      const ref = `journal:${channel}:${key}`;
      await sql`INSERT INTO outbound_journal (idempotency_key, channel, ref, payload) VALUES (${key}, ${channel}, ${ref}, ${sql.json(payload as never)}) ON CONFLICT DO NOTHING`;
      return { ref };
    },
    async lookup(key) {
      const [r] = await sql<{ ref: string }[]>`SELECT ref FROM outbound_journal WHERE idempotency_key = ${key}`;
      return r ? { ref: r.ref } : null;
    },
  };
}

/** Our `template` is an internal slug (support-ack@1); Resend's own `template` field means something else, so it is never forwarded. */
export function resendBody(from: string, payload: Record<string, unknown>) {
  const { template: _internal, subject, ...rest } = payload;
  return { from, subject: typeof subject === 'string' && subject ? subject : 'Your message to Studio Support', ...rest };
}

/** Resend honours Idempotency-Key for 24h: re-sending the same key returns the original email, which is our lookup. */
export function resend(apiKey: string, from: string): ActionProvider {
  const post = async (payload: Record<string, unknown>, key: string) => {
    if (typeof payload.to !== 'string' || !payload.to.trim()) throw new PermanentError('resend recipient is missing');
    let res: Response;
    try {
      res = await fetch('https://api.resend.com/emails', { method: 'POST', headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json', 'Idempotency-Key': key }, body: JSON.stringify(resendBody(from, payload)), signal: AbortSignal.timeout(15_000) });
    } catch (e) { throw new AmbiguousError(`resend: ${(e as Error).message.replaceAll(apiKey, '[redacted]')}`); }
    if (res.status >= 500) throw new AmbiguousError(`resend HTTP ${res.status}`);
    if (!res.ok) {
      let detail = '';
      try {
        const body = await res.json() as { name?: unknown; message?: unknown };
        detail = [body.name, body.message].filter((v): v is string => typeof v === 'string' && !!v).join(': ').replaceAll(apiKey, '[redacted]').slice(0, 200);
      } catch { /* A provider error without JSON still has the status. */ }
      throw new PermanentError(`resend HTTP ${res.status}${detail ? `: ${detail}` : ''}`);
    }
    return { ref: ((await res.json()) as { id: string }).id };
  };
  return { name: 'resend', send: post, lookup: async () => null };
}

export function emailProvider(sql: Sql): ActionProvider {
  return process.env.RESEND_API_KEY ? resend(process.env.RESEND_API_KEY, process.env.SUPPORT_FROM ?? 'Studio Support <support@join-studios.com>') : journal(sql, 'email');
}
export function socialProvider(sql: Sql): ActionProvider { return journal(sql, 'social'); }
export function emergencyProvider(sql: Sql): ActionProvider { return journal(sql, 'emergency'); }

export async function touchIntegration(sql: Sql, id: string, ok: boolean, error: string | null = null) {
  await sql`UPDATE integrations SET
    status = CASE WHEN ${ok} THEN 'ok' WHEN status = 'ok' AND COALESCE((cursor->>'probeFailures')::int, 0) < 1 THEN status ELSE 'failing' END,
    last_success_at = CASE WHEN ${ok} THEN now() ELSE last_success_at END,
    last_error = CASE WHEN ${ok} THEN NULL ELSE ${error} END,
    next_action = CASE WHEN ${ok} THEN NULL ELSE next_action END,
    cursor = CASE WHEN ${ok} THEN cursor - 'probeFailures' ELSE jsonb_set(cursor, '{probeFailures}', to_jsonb(COALESCE((cursor->>'probeFailures')::int, 0) + 1)) END
    WHERE id = ${id}`;
}

const FOUNDER_CONFIRMABLE = new Set(['uptime-monitor', 'trigger-dev', 'hosted-worker']);
export function founderConfirmation(id: string, note: string, now = new Date()) {
  if (!FOUNDER_CONFIRMABLE.has(id)) throw new Error('integration cannot be confirmed manually');
  const clean = note.trim().replace(/\s+/g, ' ').slice(0, 300);
  if (!clean) throw new Error('confirmation note is required');
  return { status: 'ok' as const, lastSuccessAt: now, cursor: { founderConfirmation: { note: clean, at: now.toISOString() } } };
}

export async function confirmIntegrationByFounder(sql: Sql, id: string, note: string, actor: string, now = new Date()): Promise<void> {
  const next = founderConfirmation(id, note, now);
  const [changed] = await sql`UPDATE integrations SET status = 'ok', last_success_at = ${next.lastSuccessAt}, last_error = NULL,
    cursor = (cursor - 'probeFailures') || ${sql.json(next.cursor as never)} WHERE id = ${id} RETURNING 1`;
  if (!changed) throw new Error('unknown integration');
  await audit(sql, { actor, action: 'integration.confirmed_by_founder', result: 'ok', resource: id, detail: { note: next.cursor.founderConfirmation.note } });
}

export async function clearIntegrationFounderConfirmation(sql: Sql, id: string, actor: string): Promise<void> {
  if (!FOUNDER_CONFIRMABLE.has(id)) throw new Error('integration cannot be confirmed manually');
  const [changed] = await sql`UPDATE integrations SET status = 'not_configured', last_success_at = NULL,
    cursor = cursor - 'founderConfirmation' WHERE id = ${id} RETURNING 1`;
  if (!changed) throw new Error('unknown integration');
  await audit(sql, { actor, action: 'integration.confirmation_cleared', result: 'ok', resource: id });
}

export interface ProbeResult { id: string; ok: boolean; error?: string; skip?: boolean }
type Fetcher = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export interface AmbiguousEmailAction {
  id: string; key: string; caseId: string | null; createdAt: Date;
  payload: { to?: unknown; text?: unknown };
}
interface ResendEmail { id: string; to?: string[]; created_at: string; text?: string | null }

/**
 * Resend's list API does not return our Idempotency-Key. We therefore shortlist
 * by exact recipient and a 15-minute creation window, then read the email and
 * compare the stored plain-text hash. A candidate is never accepted on time or
 * recipient alone, which avoids confirming the wrong customer message.
 */
export async function findResendAmbiguous(actions: AmbiguousEmailAction[], apiKey: string, fetcher: Fetcher = fetch): Promise<Map<string, string>> {
  const found = new Map<string, string>();
  let after: string | undefined;
  for (let page = 0; page < 5 && found.size < actions.length; page++) {
    const url = new URL('https://api.resend.com/emails');
    url.searchParams.set('limit', '100');
    if (after) url.searchParams.set('after', after);
    const res = await fetcher(url, { headers: { Authorization: `Bearer ${apiKey}` }, signal: AbortSignal.timeout(15_000) });
    if (!res.ok) throw new Error(`Resend list HTTP ${res.status}`);
    const body = await res.json() as { data?: ResendEmail[]; has_more?: boolean };
    const emails = Array.isArray(body.data) ? body.data : [];
    for (const email of emails) {
      const at = new Date(email.created_at).getTime();
      const candidates = actions.filter((a) => !found.has(a.id) && typeof a.payload.to === 'string' && typeof a.payload.text === 'string'
        && email.to?.includes(a.payload.to) && Math.abs(at - a.createdAt.getTime()) <= 15 * 60_000);
      if (!candidates.length) continue;
      const detailRes = await fetcher(`https://api.resend.com/emails/${encodeURIComponent(email.id)}`, { headers: { Authorization: `Bearer ${apiKey}` }, signal: AbortSignal.timeout(15_000) });
      if (!detailRes.ok) continue;
      const detail = await detailRes.json() as ResendEmail;
      for (const a of candidates) if (shaText(detail.text) === shaText(String(a.payload.text))) found.set(a.id, email.id);
    }
    if (!body.has_more || emails.length === 0) break;
    after = emails.at(-1)!.id;
  }
  return found;
}

const shaText = (text: string | null | undefined) => createHash('sha256').update(text ?? '').digest('hex');
export function resendReconciliationPlan(actions: AmbiguousEmailAction[], matches: Map<string, string>, now: Date): { action: AmbiguousEmailAction; state: 'confirmed' | 'failed' | 'ambiguous'; ref?: string }[] {
  return actions.map((action) => matches.has(action.id) ? { action, state: 'confirmed', ref: matches.get(action.id)! }
    : action.createdAt.getTime() <= now.getTime() - 48 * 60 * 60_000 ? { action, state: 'failed' } : { action, state: 'ambiguous' });
}

/** Hourly supervisor reconciliation for sends beyond Resend's 24-hour idempotency window. It never calls POST. */
export async function reconcileResendAmbiguous(sql: Sql, o: { apiKey?: string; fetcher?: Fetcher; now?: Date } = {}): Promise<void> {
  const apiKey = o.apiKey ?? process.env.RESEND_API_KEY;
  if (!apiKey) return;
  const now = o.now ?? new Date();
  const rows = await sql<{ id: string; idempotency_key: string; case_id: string | null; created_at: Date; payload: AmbiguousEmailAction['payload'] }[]>`
    SELECT id, idempotency_key, case_id, created_at, payload FROM actions
    WHERE kind = 'reply.send' AND state = 'ambiguous' AND created_at < ${new Date(now.getTime() - 24 * 60 * 60_000)}`;
  if (!rows.length) return;
  const actions = rows.map((r) => ({ id: r.id, key: r.idempotency_key, caseId: r.case_id, createdAt: r.created_at, payload: r.payload }));
  const matches = await findResendAmbiguous(actions, apiKey, o.fetcher);
  await sql.begin(async (tx) => {
    for (const result of resendReconciliationPlan(actions, matches, now)) {
      const a = result.action;
      if (result.state === 'confirmed') {
        await tx`UPDATE actions SET state = 'confirmed', provider_ref = ${result.ref!}, reconciliation = 'found at provider list; not resent', updated_at = ${now} WHERE id = ${a.id} AND state = 'ambiguous'`;
        await audit(tx, { actor: 'supervisor', action: 'reply.send.reconciled', result: 'confirmed_existing', caseId: a.caseId, detail: { key: a.key, ref: result.ref } });
      } else if (result.state === 'failed') {
        const reason = 'not found at provider after 48h; not resent';
        await tx`UPDATE actions SET state = 'failed', reconciliation = ${reason}, updated_at = ${now} WHERE id = ${a.id} AND state = 'ambiguous'`;
        if (a.caseId) await tx`INSERT INTO case_events (case_id, actor, kind, body) VALUES (${a.caseId}, 'supervisor', 'email.reconciliation_failed', ${tx.json({ action: a.id, key: a.key, note: reason } as never)})`;
        await audit(tx, { actor: 'supervisor', action: 'reply.send.reconciled', result: 'failed_not_found', caseId: a.caseId, detail: { key: a.key, note: reason } });
      }
    }
  });
}

const httpError = async (res: Response) => {
  try {
    const body = await res.json() as { error?: { message?: string }; message?: string };
    return body.error?.message ?? body.message ?? '';
  } catch { return ''; }
};

/** HTTP probe decisions are separate from persistence so tests never need the network. */
export async function probeHttpIntegration(id: 'github-app' | 'resend' | 'stripe-reports', fetcher: Fetcher = fetch, env: NodeJS.ProcessEnv = process.env): Promise<ProbeResult> {
  try {
    if (id === 'resend') {
      if (!env.RESEND_API_KEY) return { id, ok: false, skip: true };
      const res = await fetcher('https://api.resend.com/domains', { headers: { Authorization: `Bearer ${env.RESEND_API_KEY}` }, signal: AbortSignal.timeout(8_000) });
      if (res.status === 200) return { id, ok: true };
      const body = await res.text();
      if (res.status === 401 && body.includes('restricted_api_key')) return { id, ok: true };
      return { id, ok: false, error: `Resend HTTP ${res.status}` };
    }
    if (id === 'stripe-reports') {
      if (!env.STRIPE_RESTRICTED_KEY) return { id, ok: false, skip: true };
      const res = await fetcher('https://api.stripe.com/v1/balance_transactions?limit=1', { headers: { Authorization: `Bearer ${env.STRIPE_RESTRICTED_KEY}` }, signal: AbortSignal.timeout(8_000) });
      if (res.status === 200) return { id, ok: true };
      const detail = await httpError(res);
      return { id, ok: false, error: `Stripe HTTP ${res.status}${detail ? `: ${detail}` : ''}` };
    }
    if (!env.GITHUB_APP_ID || !env.GITHUB_APP_PRIVATE_KEY_PATH) return { id, ok: false, skip: true };
    const key = await readFile(env.GITHUB_APP_PRIVATE_KEY_PATH, { encoding: 'utf8', signal: AbortSignal.timeout(8_000) });
    const now = Math.floor(Date.now() / 1000);
    const enc = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');
    const unsigned = `${enc({ alg: 'RS256', typ: 'JWT' })}.${enc({ iat: now - 30, exp: now + 300, iss: env.GITHUB_APP_ID })}`;
    const jwt = `${unsigned}.${sign('RSA-SHA256', Buffer.from(unsigned), key).toString('base64url')}`;
    const res = await fetcher('https://api.github.com/app', { headers: { Authorization: `Bearer ${jwt}`, Accept: 'application/vnd.github+json', 'User-Agent': 'studio-ops' }, signal: AbortSignal.timeout(8_000) });
    return res.status === 200 ? { id, ok: true } : { id, ok: false, error: `GitHub HTTP ${res.status}` };
  } catch (e) { return { id, ok: false, error: String((e as Error).message ?? e).slice(0, 200) }; }
}

const commandProbe = (id: string, bin: string, args: string[], missing: string): Promise<ProbeResult> => new Promise((resolve) => {
  try {
    execFile(bin, args, { timeout: 8_000 }, (error) => {
      if (!error) resolve({ id, ok: true });
      else resolve({ id, ok: false, error: (error as NodeJS.ErrnoException).code === 'ENOENT' ? missing : String(error.message).slice(0, 200) });
    });
  } catch (e) { resolve({ id, ok: false, error: String((e as Error).message ?? e).slice(0, 200) }); }
});

let probesRunning = false;
/** Runs configured probes in parallel. It absorbs every error and refuses overlapping runs. */
export async function runIntegrationProbes(sql: Sql): Promise<void> {
  if (probesRunning) return;
  probesRunning = true;
  try {
    const configured = await getSetting<Record<string, { path?: string } | null>>(sql, 'repos', {});
    const studioPath = configured.studio === null ? null : configured.studio?.path ?? process.env.STUDIO_REPO ?? '/Users/zeyad/Desktop/Projects/Studio';
    const jobs: Promise<ProbeResult>[] = [
      process.env.CLAUDE_CODE_OAUTH_TOKEN ? commandProbe('claude-cli', process.env.CLAUDE_BIN ?? 'claude', ['--version'], 'Claude Code is not installed on this host') : Promise.resolve({ id: 'claude-cli', ok: false, skip: true }),
      commandProbe('codex-cli', process.env.CODEX_BIN ?? 'codex', ['--version'], 'Codex is not installed on this host'),
      ...(['github-app', 'resend', 'stripe-reports'] as const).map((id) => probeHttpIntegration(id)),
      studioPath ? commandProbe('studio-repo', 'git', ['-C', studioPath, 'rev-parse', 'HEAD'], 'Git is not installed on this host') : Promise.resolve({ id: 'studio-repo', ok: false, skip: true }),
    ];
    const results = await Promise.all(jobs);
    await Promise.all(results.filter((r) => !r.skip).map((r) => touchIntegration(sql, r.id, r.ok, r.error ?? null).catch(() => {})));
  } catch { /* Housekeeping must survive settings and probe failures. */ }
  finally { probesRunning = false; }
}
