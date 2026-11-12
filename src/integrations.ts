/**
 * Provider adapters for external effects (spec §5). Each returns an
 * ActionProvider so every send goes through performAction (idempotent,
 * reconcilable). Without credentials the adapter is the outbound journal:
 * the effect is recorded and visibly marked as not delivered.
 */
import type { Sql } from './db.ts';
import { AmbiguousError, PermanentError, type ActionProvider } from './actions.ts';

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

/** Resend honours Idempotency-Key for 24h: re-sending the same key returns the original email, which is our lookup. */
export function resend(apiKey: string, from: string): ActionProvider {
  const post = async (payload: Record<string, unknown>, key: string) => {
    let res: Response;
    try {
      res = await fetch('https://api.resend.com/emails', { method: 'POST', headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json', 'Idempotency-Key': key }, body: JSON.stringify({ from, ...payload }), signal: AbortSignal.timeout(15_000) });
    } catch (e) { throw new AmbiguousError(`resend: ${(e as Error).message}`); }
    if (res.status >= 500) throw new AmbiguousError(`resend HTTP ${res.status}`);
    if (!res.ok) throw new PermanentError(`resend HTTP ${res.status}`);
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
  await sql`UPDATE integrations SET status = ${ok ? 'ok' : 'failing'}, last_success_at = CASE WHEN ${ok} THEN now() ELSE last_success_at END,
    last_error = CASE WHEN ${ok} THEN last_error ELSE ${error} END WHERE id = ${id}`;
}
