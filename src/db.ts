import postgres from 'postgres';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export type Sql = postgres.Sql<Record<string, never>>;
/** Either the pool or a transaction handle; every helper accepts both. */
export type Tx = postgres.Sql<Record<string, never>> | postgres.TransactionSql<Record<string, never>>;

export function connect(url = process.env.OPS_DATABASE_URL ?? 'postgres://ops:ops_local_only@127.0.0.1:54330/studio_ops', max = 10): Sql {
  return postgres(url, { max, onnotice: () => {}, idle_timeout: 30, types: {} }) as unknown as Sql;
}

export const sha256 = (s: string | Buffer) => createHash('sha256').update(s).digest('hex');

/** Stable JSON (sorted keys) so digests of the same payload always match. */
export function stableJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stableJson).join(',')}]`;
  if (v && typeof v === 'object') {
    return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stableJson((v as Record<string, unknown>)[k])}`).join(',')}}`;
  }
  return JSON.stringify(v ?? null);
}
export const digest = (v: unknown) => sha256(stableJson(v));

const MIGRATIONS = join(import.meta.dirname, '..', 'migrations');

/** Applies new migrations in order; refuses if an applied file changed. */
export async function migrate(sql: Sql): Promise<string[]> {
  await sql`CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())`;
  const applied = new Map((await sql<{ name: string; checksum: string }[]>`SELECT name, checksum FROM schema_migrations`).map((r) => [r.name, r.checksum]));
  const done: string[] = [];
  for (const file of readdirSync(MIGRATIONS).filter((f) => f.endsWith('.sql')).sort()) {
    const body = readFileSync(join(MIGRATIONS, file), 'utf8');
    const sum = sha256(body);
    const prev = applied.get(file);
    if (prev) {
      if (prev !== sum) throw new Error(`migration ${file} changed after it was applied`);
      continue;
    }
    await sql.begin(async (tx) => {
      await tx.unsafe(body);
      await tx`INSERT INTO schema_migrations (name, checksum) VALUES (${file}, ${sum})`;
    });
    done.push(file);
  }
  return done;
}

export interface AuditEntry {
  actor: string;
  action: string;
  result: string;
  caseId?: string | null;
  workOrderId?: string | null;
  policy?: string | null;
  resource?: string | null;
  detail?: Record<string, unknown>;
}

export async function audit(tx: Tx, e: AuditEntry): Promise<void> {
  const detail = e.detail ?? {};
  await tx`INSERT INTO audit (actor, action, case_id, work_order_id, policy, resource, result, evidence_digest, detail)
    VALUES (${e.actor}, ${e.action}, ${e.caseId ?? null}, ${e.workOrderId ?? null}, ${e.policy ?? null}, ${e.resource ?? null},
            ${e.result}, ${digest(detail)}, ${tx.json(detail as never)})`;
}

/** Writes an event to the outbox inside the caller's transaction (spec §1). */
export async function emit(tx: Tx, type: string, payload: Record<string, unknown>, caseId: string | null = null): Promise<string> {
  const [row] = await tx<{ id: string }[]>`INSERT INTO outbox (type, case_id, payload) VALUES (${type}, ${caseId}, ${tx.json(payload as never)}) RETURNING id`;
  return row!.id;
}

export async function getSetting<T>(tx: Tx, key: string, fallback: T): Promise<T> {
  const [row] = await tx<{ value: T }[]>`SELECT value FROM settings WHERE key = ${key}`;
  return row ? row.value : fallback;
}
export async function setSetting(tx: Tx, key: string, value: unknown, by: string): Promise<void> {
  await tx`INSERT INTO settings (key, value, updated_by) VALUES (${key}, ${tx.json(value as never)}, ${by})
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now()`;
}

export async function heartbeat(tx: Tx, component: string, status: string, detail: Record<string, unknown> = {}, department: string | null = null) {
  await tx`INSERT INTO heartbeats (component, department, status, detail) VALUES (${component}, ${department}, ${status}, ${tx.json(detail as never)})
    ON CONFLICT (component) DO UPDATE SET at = now(), status = EXCLUDED.status, detail = EXCLUDED.detail, department = EXCLUDED.department`;
}
