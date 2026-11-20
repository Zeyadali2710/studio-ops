import type { Sql } from '../db.ts';
import { runGsc, type GscFetcher } from './gsc.ts';
import { runInstagram } from './instagram.ts';
import { syncApplicationFees } from './finance.ts';
import { syncDisputes } from './complaints.ts';
import { queueSurveys } from './support.ts';
import { SvcError } from './shared-b.ts';

/**
 * One entry point for the supervisor: `runIngestion(sql)`. Safe to call often (every few minutes): each job is gated by its own row in
 * `heartbeats` (component `ingest:<job>`), so a restart or a second process never repeats a job inside its interval. A job whose
 * credential or permission is missing reports "unavailable" without touching the gate; a failed job may retry after an hour. It never
 * throws and never puts a secret in its result.
 */
export type IngestStatus = 'ok' | 'unavailable' | 'failed' | 'skipped';
export interface IngestOutcome { status: IngestStatus; reason?: string; [k: string]: unknown }
export type IngestSummary = Record<'gsc' | 'social' | 'commission' | 'disputes' | 'surveys', IngestOutcome>;

const DAY = 86_400;
let running = false;

async function gated(sql: Sql, job: string, everySec: number, fn: () => Promise<IngestOutcome>): Promise<IngestOutcome> {
  const component = `ingest:${job}`;
  const [claimed] = await sql`INSERT INTO heartbeats (component, status, detail) VALUES (${component}, 'running', '{}')
    ON CONFLICT (component) DO UPDATE SET at = now(), status = 'running' WHERE heartbeats.at <= now() - ${everySec}::int * interval '1 second' RETURNING 1`;
  if (!claimed) return { status: 'skipped' };
  let out: IngestOutcome;
  try { out = await fn(); } catch (e) { out = { status: 'failed', reason: String((e as Error).message ?? e).slice(0, 200) }; }
  const back = out.status === 'failed' || out.status === 'unavailable' ? Math.max(0, everySec - 3600) : 0; // a failure may retry in an hour
  await sql`UPDATE heartbeats SET status = ${out.status}, detail = ${sql.json(out as never)}, at = now() - ${back}::int * interval '1 second' WHERE component = ${component}`.catch(() => {});
  return out;
}

const unavailable = (reason: string): IngestOutcome => ({ status: 'unavailable', reason });

export async function runIngestion(sql: Sql, o: { env?: NodeJS.ProcessEnv; fetcher?: GscFetcher } = {}): Promise<IngestSummary> {
  const env = o.env ?? process.env;
  const skipped: IngestOutcome = { status: 'skipped', reason: 'a run is already in progress' };
  if (running) return { gsc: skipped, social: skipped, commission: skipped, disputes: skipped, surveys: skipped };
  running = true;
  try {
    const system = { userId: 'system.ingest', role: 'founder' as const };
    const gsc = env.GSC_SERVICE_ACCOUNT ? await gated(sql, 'gsc', DAY, async () => ({ ...(await runGsc(sql, { env, fetcher: o.fetcher })) })) : unavailable('GSC_SERVICE_ACCOUNT is not set');
    const social = env.SOCIAL_TOKEN ? await gated(sql, 'social', DAY, async () => ({ ...(await runInstagram(sql, { env, fetcher: o.fetcher })) })) : unavailable('SOCIAL_TOKEN is not set');
    const key = env.STRIPE_RESTRICTED_KEY;
    const commission = key ? await gated(sql, 'commission', DAY, async () => ({ ...(await syncApplicationFees(sql, { key, fetcher: o.fetcher })) })) : unavailable('STRIPE_RESTRICTED_KEY is not set');
    const disputes = key ? await gated(sql, 'disputes', DAY, async (): Promise<IngestOutcome> => {
      try { const r = await syncDisputes(sql, system, { key, fetcher: o.fetcher }); return r ? { status: 'ok', ...r } : unavailable('STRIPE_RESTRICTED_KEY is not set'); }
      catch (e) { // the service reports a refused key as "Stripe returned 401/403"
        const m = String((e as Error).message ?? e).slice(0, 200);
        return e instanceof SvcError && /Stripe returned (401|403)/.test(m) ? unavailable('the Stripe key cannot read disputes') : { status: 'failed', reason: m };
      }
    }) : unavailable('STRIPE_RESTRICTED_KEY is not set');
    const surveys = await gated(sql, 'surveys', 900, async () => { const r = await queueSurveys(sql, { env }); return { ...r }; });
    return { gsc, social, commission, disputes, surveys };
  } finally { running = false; }
}
