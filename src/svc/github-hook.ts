import { createHmac, timingSafeEqual } from 'node:crypto';
import type { Sql } from '../db.ts';
import { ingestGithub } from './engineering.ts';
import { reconcileEngineeringPullRequests } from '../engineering-reconcile.ts';

/** GitHub signs the raw JSON body: `x-hub-signature-256: sha256=<hex hmac>` with the webhook secret. */
export function verifyGithubSignature(rawBody: string, header: string | string[] | undefined, secret: string | undefined): boolean {
  if (!secret || typeof header !== 'string' || !header.startsWith('sha256=')) return false;
  const want = Buffer.from(createHmac('sha256', secret).update(rawBody).digest('hex')), got = Buffer.from(header.slice(7));
  return want.length === got.length && timingSafeEqual(want, got);
}

export const SYNC_EVENTS = new Set(['pull_request', 'check_run', 'check_suite', 'push', 'status']);

let timer: NodeJS.Timeout | null = null, running = false, again = false;
/** Coalesces a burst of events into one ingest ~3 s later; never runs two at once (ponytail: whole-repo refresh per burst, per-PR refresh if API use matters). */
export function scheduleGithubSync(sql: Sql, delayMs = 3000, run: (sql: Sql) => Promise<unknown> = async (s) => { await ingestGithub(s); await reconcileEngineeringPullRequests(s); }): void {
  if (running) { again = true; return; }
  if (timer) return;
  timer = setTimeout(async () => {
    timer = null; running = true;
    try { await run(sql); } catch (e) { console.error('[github hook]', (e as Error).message); }
    finally { running = false; if (again) { again = false; scheduleGithubSync(sql, delayMs, run); } }
  }, delayMs);
}
