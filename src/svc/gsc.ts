import { createSign } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type { Sql } from '../db.ts';
import { audit } from '../db.ts';
import { touchIntegration } from '../integrations.ts';
import { markChannelConnected } from './growth.ts';
import { SvcError, type Actor } from './common.ts';

/**
 * Google Search Console ingestion (read-only). GSC_SERVICE_ACCOUNT is either the service-account JSON itself or a path to that file.
 * A signed JWT is exchanged for a token, then searchAnalytics.query returns daily clicks and impressions, stored as measured values in
 * channel_metrics. The 'search' channel is marked connected only after the key has actually worked. Nothing here prints or stores the key.
 */
export type GscFetcher = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;
export interface GscResult { status: 'ok' | 'unavailable' | 'failed'; reason?: string; site?: string; days?: number; written?: number }

const SCOPE = 'https://www.googleapis.com/auth/webmasters.readonly';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const SYSTEM: Actor = { userId: 'system.gsc', role: 'founder' };
const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');
const dayStr = (d: Date) => d.toISOString().slice(0, 10);

export interface ServiceAccount { client_email: string; private_key: string }

export async function loadServiceAccount(raw: string): Promise<ServiceAccount> {
  const t = raw.trim();
  let parsed: Partial<ServiceAccount>;
  try { parsed = JSON.parse(t.startsWith('{') ? t : await readFile(t.replace(/^"|"$/g, ''), 'utf8')); } catch { throw new Error('GSC_SERVICE_ACCOUNT is neither valid JSON nor a readable file path'); }
  if (typeof parsed.client_email !== 'string' || typeof parsed.private_key !== 'string') throw new Error('service account JSON lacks client_email or private_key');
  return { client_email: parsed.client_email, private_key: parsed.private_key };
}

export function signJwt(sa: ServiceAccount, now: Date): string {
  const iat = Math.floor(now.getTime() / 1000);
  const unsigned = `${b64({ alg: 'RS256', typ: 'JWT' })}.${b64({ iss: sa.client_email, scope: SCOPE, aud: TOKEN_URL, iat, exp: iat + 3000 })}`;
  return `${unsigned}.${createSign('RSA-SHA256').update(unsigned).sign(sa.private_key, 'base64url')}`;
}

class HttpFail extends Error { status: number; constructor(status: number, m: string) { super(m); this.status = status; } }
async function call(fetcher: GscFetcher, url: string, init: RequestInit): Promise<any> {
  const res = await fetcher(url, { ...init, signal: AbortSignal.timeout(15_000) });
  if (!res.ok) {
    let detail = '';
    try { const b = await res.json() as { error?: { message?: string } | string; error_description?: string }; detail = typeof b.error === 'string' ? `${b.error} ${b.error_description ?? ''}` : b.error?.message ?? ''; } catch { /* status is enough */ }
    throw new HttpFail(res.status, `Google HTTP ${res.status}${detail ? `: ${detail.trim().slice(0, 160)}` : ''}`);
  }
  return res.json();
}

/** The configured property wins; otherwise a verified join-studios.com property; otherwise the first verified one. */
export function pickSite(entries: { siteUrl?: string; permissionLevel?: string }[], preferred?: string): string | null {
  if (preferred) return preferred;
  const ok = entries.filter((e) => e.siteUrl && e.permissionLevel !== 'siteUnverifiedUser');
  return (ok.find((e) => e.siteUrl!.includes('join-studios.com')) ?? ok[0])?.siteUrl ?? null;
}

export async function runGsc(sql: Sql, o: { env?: NodeJS.ProcessEnv; fetcher?: GscFetcher; now?: Date } = {}): Promise<GscResult> {
  const env = o.env ?? process.env; const fetcher = o.fetcher ?? fetch; const now = o.now ?? new Date();
  if (!env.GSC_SERVICE_ACCOUNT) return { status: 'unavailable', reason: 'GSC_SERVICE_ACCOUNT is not set' };
  try {
    const sa = await loadServiceAccount(env.GSC_SERVICE_ACCOUNT);
    const tok = await call(fetcher, TOKEN_URL, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: signJwt(sa, now) }) }) as { access_token?: string };
    if (!tok.access_token) throw new Error('Google returned no access token');
    const auth = { Authorization: `Bearer ${tok.access_token}` };
    const sites = await call(fetcher, 'https://www.googleapis.com/webmasters/v3/sites', { headers: auth }) as { siteEntry?: { siteUrl?: string; permissionLevel?: string }[] };
    const site = pickSite(sites.siteEntry ?? [], env.GSC_SITE_URL);
    if (!site) return await unavailable(sql, 'the service account has no verified Search Console property (add its email as a user on the property)');
    // Search Console data trails by about two days; ask for the last four weeks ending then.
    const body = { startDate: dayStr(new Date(now.getTime() - 30 * 86_400_000)), endDate: dayStr(new Date(now.getTime() - 2 * 86_400_000)), dimensions: ['date'], rowLimit: 100 };
    const q = await call(fetcher, `https://www.googleapis.com/webmasters/v3/sites/${encodeURIComponent(site)}/searchAnalytics/query`, { method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' }, body: JSON.stringify(body) }) as { rows?: { keys?: string[]; clicks?: number; impressions?: number }[] };
    // The key works: only now may the channel be marked connected.
    await touchIntegration(sql, 'search-console', true);
    try { await markChannelConnected(sql, SYSTEM, 'search'); }
    catch (e) { if (e instanceof SvcError) return { status: 'unavailable', reason: e.message }; throw e; }
    const days = (q.rows ?? []).filter((r) => /^\d{4}-\d{2}-\d{2}$/.test(r.keys?.[0] ?? ''));
    const written = await sql.begin(async (tx) => {
      const [c] = await tx<{ id: string }[]>`SELECT id FROM channel_connections WHERE channel = 'search' AND state = 'connected' FOR UPDATE`;
      if (!c) return 0;
      let n = 0;
      for (const r of days) for (const [metric, v] of [['clicks', r.clicks], ['impressions', r.impressions]] as const) {
        if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) continue;
        const d = r.keys![0]!;
        const w = await tx`INSERT INTO channel_metrics (connection_id, metric, period_start, period_end, value, fetched_at) VALUES (${c.id}, ${metric}, ${d}, ${d}, ${Math.round(v)}, now())
          ON CONFLICT (connection_id, metric, period_start, period_end) DO UPDATE SET value = EXCLUDED.value, fetched_at = EXCLUDED.fetched_at WHERE channel_metrics.value IS DISTINCT FROM EXCLUDED.value`;
        n += w.count;
      }
      if (n) await audit(tx, { actor: SYSTEM.userId, action: 'growth.channel.metrics_synced', result: 'ok', resource: 'search', detail: { days: days.length, written: n } });
      return n;
    });
    return { status: 'ok', site, days: days.length, written };
  } catch (e) {
    const reason = String((e as Error).message ?? e).slice(0, 200);
    await sql`UPDATE channel_connections SET last_error = ${reason}, state = CASE WHEN state = 'connected' THEN 'error' ELSE state END WHERE channel = 'search'`.catch(() => {});
    await touchIntegration(sql, 'search-console', false, reason).catch(() => {});
    return { status: e instanceof HttpFail && (e.status === 401 || e.status === 403) ? 'unavailable' : 'failed', reason };
  }
}

async function unavailable(sql: Sql, reason: string): Promise<GscResult> {
  await touchIntegration(sql, 'search-console', false, reason).catch(() => {});
  return { status: 'unavailable', reason };
}
