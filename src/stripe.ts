/** Read-only Stripe balance-transaction ingestion for Finance reconciliation. */
import type { Sql } from './db.ts';
import { audit, sha256 } from './db.ts';
import type { Line } from './finance.ts';

export interface StripeBalanceTransaction {
  id: string;
  amount: number;
  currency: string;
  created: number;
  type: string;
  source?: string | { id?: string } | null;
}

interface StripePage { data: StripeBalanceTransaction[]; has_more: boolean }
export type StripeFetcher = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;
export interface StripeCursor { since?: number; after?: string; windowGte?: number }

const sourceId = (t: StripeBalanceTransaction) => typeof t.source === 'string' ? t.source : t.source?.id;
const kindFor = (type: string) => ({ payment: 'charge', charge: 'charge', payment_refund: 'refund', refund: 'refund', dispute: 'dispute', payout: 'payout', stripe_fee: 'fee', application_fee: 'fee' } as Record<string, string>)[type] ?? type;

/** Maps provider IDs to the same stable reference used by ledger reconciliation. */
export function mapStripeTransaction(t: StripeBalanceTransaction): Line | null {
  if (t.currency.toLowerCase() !== 'aud') return null;
  if (!Number.isSafeInteger(t.amount) || !Number.isSafeInteger(t.created) || !t.id) return null;
  return {
    source: 'stripe',
    ref: sourceId(t) ?? t.id,
    kind: kindFor(t.type),
    amountCents: t.amount,
    occurredOn: new Date(t.created * 1000).toISOString().slice(0, 10),
  };
}

export function uniqueStripeLines(lines: Line[], existing: Set<string> = new Set()): Line[] {
  return lines.filter((line) => {
    const key = `${line.source}:${line.ref}:${line.kind}`;
    if (existing.has(key)) return false;
    existing.add(key);
    return true;
  });
}

/** Fetches at most 20 pages. A partial window resumes with starting_after next run. */
export async function fetchStripeBalanceTransactions(key: string, cursor: StripeCursor = {}, fetcher: StripeFetcher = fetch, now = new Date()): Promise<{ transactions: StripeBalanceTransaction[]; cursor: StripeCursor; pages: number; complete: boolean }> {
  const gte = cursor.after && cursor.windowGte ? cursor.windowGte : cursor.since ?? Math.floor(now.getTime() / 1000) - 90 * 86_400;
  let after = cursor.after;
  let hasMore = false;
  const transactions: StripeBalanceTransaction[] = [];
  let pages = 0;
  for (; pages < 20; pages++) {
    const q = new URLSearchParams({ limit: '100', 'created[gte]': String(gte) });
    if (after) q.set('starting_after', after);
    let res: Response;
    try {
      res = await fetcher(`https://api.stripe.com/v1/balance_transactions?${q}`, { headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(15_000) });
    } catch (e) { throw new Error(`Stripe request failed: ${String((e as Error).message ?? e).replaceAll(key, '[redacted]').slice(0, 200)}`); }
    if (!res.ok) {
      let detail = '';
      try { detail = String(((await res.json()) as { error?: { message?: unknown } }).error?.message ?? '').replaceAll(key, '[redacted]').slice(0, 200); } catch { /* status is sufficient */ }
      throw new Error(`Stripe HTTP ${res.status}${detail ? `: ${detail}` : ''}`);
    }
    const body = await res.json() as StripePage;
    transactions.push(...body.data);
    hasMore = body.has_more;
    after = body.data.at(-1)?.id;
    if (!hasMore || !after) { pages++; break; }
  }
  const complete = !hasMore;
  const newest = transactions.reduce((n, t) => Math.max(n, t.created), cursor.since ?? 0);
  return { transactions, pages, complete, cursor: complete ? { since: newest } : { since: newest, after, windowGte: gte } };
}

export interface StripeSyncCounts { fetched: number; mapped: number; inserted: number; skippedNonAud: number; pages: number; complete: boolean }
let running = false;

export async function syncStripe(sql: Sql, o: { key?: string; fetcher?: StripeFetcher; now?: Date; actor?: string; onlyIfOlderThanMs?: number } = {}): Promise<StripeSyncCounts | null> {
  const key = o.key ?? process.env.STRIPE_RESTRICTED_KEY;
  if (!key || running) return null;
  running = true;
  try {
    const [integration] = await sql<{ cursor: Record<string, any> }[]>`SELECT cursor FROM integrations WHERE id = 'stripe-reports'`;
    const saved = integration?.cursor ?? {};
    const now = o.now ?? new Date();
    if (o.onlyIfOlderThanMs && saved.stripeLastSyncAt && now.getTime() - Date.parse(saved.stripeLastSyncAt) < o.onlyIfOlderThanMs) return null;
    const result = await fetchStripeBalanceTransactions(key, { since: saved.stripeSince, after: saved.stripeAfter, windowGte: saved.stripeWindowGte }, o.fetcher, now);
    const mapped = uniqueStripeLines(result.transactions.map(mapStripeTransaction).filter((v): v is Line => !!v));
    const counts: StripeSyncCounts = { fetched: result.transactions.length, mapped: mapped.length, inserted: 0, skippedNonAud: result.transactions.filter((t) => t.currency.toLowerCase() !== 'aud').length, pages: result.pages, complete: result.complete };
    await sql.begin(async (tx) => {
      let importId: string | undefined;
      if (mapped.length) {
        const checksum = sha256(result.transactions.map((t) => t.id).sort().join('\n'));
        const [imp] = await tx<{ id: string }[]>`INSERT INTO fin_imports (source, period, checksum, rows, demo) VALUES (${/^(rk|sk)_test_/.test(key) ? 'stripe-test' : 'stripe'}, ${mapped[0]!.occurredOn.slice(0, 7)}, ${checksum}, ${mapped.length}, ${/^(rk|sk)_test_/.test(key)}) ON CONFLICT (source, checksum) DO UPDATE SET rows = EXCLUDED.rows RETURNING id`;
        importId = imp!.id;
      }
      for (const line of mapped) {
        const [inserted] = await tx`INSERT INTO fin_lines (import_id, source, ref, kind, amount_cents, currency, occurred_on)
          VALUES (${importId!}, 'stripe', ${line.ref}, ${line.kind}, ${line.amountCents}, 'AUD', ${line.occurredOn}) ON CONFLICT DO NOTHING RETURNING 1`;
        if (inserted) counts.inserted++;
      }
      const next = {
        ...saved,
        stripeSince: result.cursor.since ?? null,
        stripeAfter: result.cursor.after ?? null,
        stripeWindowGte: result.cursor.windowGte ?? null,
        stripeLastSyncAt: now.toISOString(),
        stripeCounts: counts,
      };
      await tx`UPDATE integrations SET cursor = ${tx.json(next as never)}, status = 'ok', last_success_at = now(), last_error = NULL WHERE id = 'stripe-reports'`;
      await audit(tx, { actor: o.actor ?? 'finance.stripe_sync', action: 'finance.stripe_synced', result: 'ok', detail: { ...counts } });
    });
    return counts;
  } catch (e) {
    const safe = String((e as Error).message ?? e).replaceAll(key, '[redacted]').slice(0, 200);
    await sql`UPDATE integrations SET status = 'failing', last_error = ${safe} WHERE id = 'stripe-reports'`.catch(() => {});
    throw new Error(safe);
  } finally { running = false; }
}

/** One read-only GET /v1/<path> list, paginated (newest first). A refusal or network failure is returned, never thrown, so callers can show "unavailable". */
export type StripeList<T> = { ok: true; data: T[]; complete: boolean } | { ok: false; status: number; message: string; permission: boolean };
export async function fetchStripeList<T extends { id: string }>(key: string, path: string, params: Record<string, string>, fetcher: StripeFetcher = fetch, maxPages = 20): Promise<StripeList<T>> {
  const out: T[] = []; let after: string | undefined; let more = false;
  for (let page = 0; page < maxPages; page++) {
    const q = new URLSearchParams({ limit: '100', ...params }); if (after) q.set('starting_after', after);
    let res: Response;
    try { res = await fetcher(`https://api.stripe.com/v1/${path}?${q}`, { headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(15_000) }); }
    catch (e) { return { ok: false, status: 0, permission: false, message: `Stripe request failed: ${String((e as Error).message ?? e).replaceAll(key, '[redacted]').slice(0, 160)}` }; }
    if (!res.ok) {
      let detail = '';
      try { detail = String(((await res.json()) as { error?: { message?: unknown } }).error?.message ?? '').replaceAll(key, '[redacted]').slice(0, 160); } catch { /* status is enough */ }
      return { ok: false, status: res.status, permission: res.status === 401 || res.status === 403, message: `Stripe HTTP ${res.status}${detail ? `: ${detail}` : ''}` };
    }
    const body = await res.json() as { data?: T[]; has_more?: boolean };
    out.push(...(body.data ?? []));
    more = !!body.has_more && !!body.data?.length;
    after = body.data?.at(-1)?.id;
    if (!more) break;
  }
  return { ok: true, data: out, complete: !more };
}
