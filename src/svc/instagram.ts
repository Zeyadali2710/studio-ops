import type { Sql } from '../db.ts';
import { touchIntegration } from '../integrations.ts';
import { markChannelConnected } from './growth.ts';
import { SvcError } from './shared-b.ts';

/**
 * Instagram (Meta Graph API) analytics into channel_metrics for the 'social' channel. Needs SOCIAL_TOKEN (long-lived token with
 * instagram_basic + instagram_manage_insights) and INSTAGRAM_USER_ID (the professional account id). The channel is marked connected only
 * after a call succeeds; a 4xx from Meta reports "unavailable" and marks a connected channel as error. Never stores or prints the token.
 */
export type IgFetcher = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;
export interface IgResult { status: 'ok' | 'unavailable' | 'failed'; reason?: string; written?: number }
// Tokens from "Instagram API with Instagram login" start with IG and use graph.instagram.com; Facebook-login tokens start with EA.
const HOSTS = ['https://graph.instagram.com/v21.0', 'https://graph.facebook.com/v21.0'];
const hostsFor = (token: string) => token.startsWith('IG') ? HOSTS : [...HOSTS].reverse(); // the other host is tried when the first refuses the token
const DAYS = 7;
const ymd = (d: Date) => d.toISOString().slice(0, 10);

export async function runInstagram(sql: Sql, o: { env?: NodeJS.ProcessEnv; fetcher?: IgFetcher; now?: Date } = {}): Promise<IgResult> {
  const env = o.env ?? process.env, f = o.fetcher ?? fetch, now = o.now ?? new Date();
  const token = env.SOCIAL_TOKEN, id = env.INSTAGRAM_USER_ID;
  if (!token) return { status: 'unavailable', reason: 'SOCIAL_TOKEN is not set' };
  if (!id || !/^\d+$/.test(id)) return { status: 'unavailable', reason: 'INSTAGRAM_USER_ID is not set (the numeric Instagram professional account id)' };
  const get = async (path: string, q: Record<string, string>) => {
    let last: Error = new Error('no host');
    for (const host of hostsFor(token)) {
      const u = new URL(`${host}/${id}${path}`); for (const [k, v] of Object.entries(q)) u.searchParams.set(k, v);
      const r = await f(u, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(15_000) });
      if (r.ok) return await r.json() as { followers_count?: number; data?: { name: string; total_value?: { value: number } }[] };
      last = Object.assign(new Error(`Instagram returned ${r.status}`), { status: r.status });
    }
    throw last;
  };
  try {
    const rows: { metric: string; day: string; value: number }[] = [];
    const prof = await get('', { fields: 'followers_count' });
    if (typeof prof.followers_count === 'number') rows.push({ metric: 'followers', day: ymd(now), value: prof.followers_count });
    for (let i = 1; i <= DAYS; i++) {
      const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - i)), end = new Date(start.getTime() + 86_400_000);
      const m = await get('/insights', { metric: 'reach,views,total_interactions', period: 'day', metric_type: 'total_value', since: String(start.getTime() / 1000), until: String(end.getTime() / 1000) });
      for (const x of m.data ?? []) {
        const metric = x.name === 'total_interactions' ? 'engagement' : x.name; const v = x.total_value?.value;
        if (['reach', 'views', 'engagement'].includes(metric) && typeof v === 'number' && v >= 0) rows.push({ metric, day: ymd(start), value: Math.round(v) });
      }
    }
    await touchIntegration(sql, 'social-channel', true);
    try { await markChannelConnected(sql, { userId: 'system.ingest', role: 'founder' }, 'social'); }
    catch (e) { if (e instanceof SvcError) return { status: 'unavailable', reason: e.message }; throw e; }
    await sql.begin(async (tx) => {
      const [c] = await tx<{ id: string }[]>`SELECT id FROM channel_connections WHERE channel = 'social' FOR UPDATE`;
      for (const r of rows) await tx`INSERT INTO channel_metrics (connection_id, metric, period_start, period_end, value, fetched_at) VALUES (${c!.id}, ${r.metric}, ${r.day}, ${r.day}, ${r.value}, now())
        ON CONFLICT (connection_id, metric, period_start, period_end) DO UPDATE SET value = EXCLUDED.value, fetched_at = EXCLUDED.fetched_at WHERE channel_metrics.value IS DISTINCT FROM EXCLUDED.value`;
    });
    return { status: 'ok', written: rows.length };
  } catch (e) {
    const status = (e as { status?: number }).status, reason = String((e as Error).message ?? e).slice(0, 200);
    await sql`UPDATE channel_connections SET last_error = ${reason}, state = CASE WHEN state = 'connected' THEN 'error' ELSE state END WHERE channel = 'social'`.catch(() => {});
    return status && status >= 400 && status < 500 ? { status: 'unavailable', reason } : { status: 'failed', reason };
  }
}
