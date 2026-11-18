import type { Sql, Tx } from '../db.ts';

export class Forbidden extends Error { constructor(what = 'founder only') { super(what); } }
export const requireFounder = (role: string) => { if (role !== 'founder') throw new Forbidden(); };

/**
 * Runs `fn` once per (scope, key). A replay with the same key returns the stored result and does no work.
 * Only results with `ok !== false` are stored, so a rejected command can be retried after the state it tripped on changes.
 */
export async function idempotent<T extends { ok: boolean }>(sql: Sql, scope: string, key: string, actor: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return sql.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtext(${scope + ':' + key}))`;
    const [prev] = await tx<{ result: T }[]>`SELECT result FROM svc_commands WHERE scope = ${scope} AND idem_key = ${key}`;
    if (prev) return prev.result;
    const result = await fn(tx);
    if (result.ok) await tx`INSERT INTO svc_commands (scope, idem_key, actor, result) VALUES (${scope}, ${key}, ${actor}, ${tx.json(result as never)})`;
    return result;
  }) as Promise<T>;
}
