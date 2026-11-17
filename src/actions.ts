/**
 * Idempotent external effects (spec §6). Delivery is at least once; effects are
 * made idempotent by a unique key per intended effect. A provider that accepted
 * a request and then timed out leaves the action `ambiguous`; it is reconciled
 * with the provider (lookup by our key) before any resend. Never exactly-once.
 */
import type { Sql } from './db.ts';
import { audit, digest } from './db.ts';

export class AmbiguousError extends Error {}
export class PermanentError extends Error {}

export interface ActionProvider {
  name: string;
  /** Performs the effect. Must pass `key` to the provider when it supports idempotency keys. */
  send(payload: Record<string, unknown>, key: string): Promise<{ ref: string }>;
  /** Finds an effect previously made with `key`, or null if the provider never accepted it. */
  lookup(key: string): Promise<{ ref: string } | null>;
}

export interface ActionSpec { key: string; kind: string; target: string; payload: Record<string, unknown>; workOrderId?: string | null; caseId?: string | null; actor: string }
export interface ActionResult { ref: string; duplicate: boolean; reconciled: boolean }
export const resendWindowOpen = (createdAt: Date, now = new Date()) => now.getTime() - createdAt.getTime() < 24 * 60 * 60_000;

export async function performAction(sql: Sql, a: ActionSpec, p: ActionProvider, now = new Date()): Promise<ActionResult> {
  const hash = digest(a.payload);
  await sql`INSERT INTO actions (idempotency_key, work_order_id, case_id, kind, target, payload_hash, payload)
    VALUES (${a.key}, ${a.workOrderId ?? null}, ${a.caseId ?? null}, ${a.kind}, ${a.target}, ${hash}, ${sql.json(a.payload as never)})
    ON CONFLICT (idempotency_key) DO NOTHING`;
  // One worker holds the work order's lease, so one writer per key; no row lock needed.
  const [cur] = await sql<{ id: string; state: string; provider_ref: string | null; payload_hash: string; attempts: number; created_at: Date }[]>`
    SELECT id, state, provider_ref, payload_hash, attempts, created_at FROM actions WHERE idempotency_key = ${a.key}`;
  if (cur!.payload_hash !== hash) throw new PermanentError(`action ${a.key} reused with a different payload`);
  if (cur!.state === 'confirmed') return { ref: cur!.provider_ref!, duplicate: true, reconciled: false };

  // pending with attempts > 0 means a previous worker may have sent and crashed: reconcile first.
  if (cur!.state === 'ambiguous' || (cur!.state === 'pending' && cur!.attempts > 0)) {
    if (p.name === 'resend' && cur!.state === 'ambiguous' && !resendWindowOpen(cur!.created_at, now)) {
      await sql`UPDATE actions SET reconciliation = 'idempotency window expired; awaiting provider-list reconciliation; not resent', updated_at = ${now} WHERE id = ${cur!.id}`;
      throw new AmbiguousError('idempotency window expired; awaiting provider-list reconciliation; not resent');
    }
    const found = await p.lookup(a.key);
    if (found) {
      await sql`UPDATE actions SET state = 'confirmed', provider_ref = ${found.ref}, reconciliation = 'found at provider; not resent', updated_at = now() WHERE id = ${cur!.id}`;
      await audit(sql, { actor: a.actor, action: `${a.kind}.reconciled`, result: 'confirmed_existing', caseId: a.caseId, workOrderId: a.workOrderId, resource: a.target, detail: { key: a.key, ref: found.ref } });
      return { ref: found.ref, duplicate: true, reconciled: true };
    }
    await sql`UPDATE actions SET reconciliation = 'not found at provider; resending', updated_at = now() WHERE id = ${cur!.id}`;
  }

  await sql`UPDATE actions SET attempts = attempts + 1, updated_at = now() WHERE id = ${cur!.id}`;
  try {
    const { ref } = await p.send(a.payload, a.key);
    await sql`UPDATE actions SET state = 'confirmed', provider_ref = ${ref}, updated_at = now() WHERE id = ${cur!.id}`;
    await audit(sql, { actor: a.actor, action: a.kind, result: 'confirmed', caseId: a.caseId, workOrderId: a.workOrderId, resource: a.target, detail: { key: a.key, ref, provider: p.name } });
    return { ref, duplicate: false, reconciled: false };
  } catch (e) {
    const ambiguous = e instanceof AmbiguousError;
    await sql`UPDATE actions SET state = ${ambiguous ? 'ambiguous' : 'failed'}, reconciliation = ${String((e as Error).message).slice(0, 300)}, updated_at = now() WHERE id = ${cur!.id}`;
    await audit(sql, { actor: a.actor, action: a.kind, result: ambiguous ? 'ambiguous' : 'failed', caseId: a.caseId, workOrderId: a.workOrderId, resource: a.target, detail: { key: a.key } });
    throw e;
  }
}

/**
 * Built-in providers. `outbox-file` records the effect to a local journal and is
 * the default until a real provider (Resend, social API) is configured; it
 * supports lookup so reconciliation is exercised exactly as with a real one.
 */
export function journalProvider(name: string, journal: Map<string, string> = new Map()): ActionProvider & { journal: Map<string, string> } {
  return {
    name, journal,
    async send(_payload, key) { const ref = `${name}:${journal.size + 1}`; journal.set(key, ref); return { ref }; },
    async lookup(key) { const ref = journal.get(key); return ref ? { ref } : null; },
  };
}
