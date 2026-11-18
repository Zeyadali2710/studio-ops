import { z } from 'zod';
import type { Sql, Tx } from '../db.ts';
import type { Role } from '../auth.ts';

/** Shared by the Backend B services (finance, executive, support, complaints): typed errors, role gate, zod parse, idempotent create. */
export type BCode = 'forbidden' | 'invalid' | 'not_found' | 'conflict';
export class SvcError extends Error {
  code: BCode;
  constructor(code: BCode, message: string) { super(message); this.code = code; }
}
export const HTTP: Record<BCode, number> = { forbidden: 404, invalid: 400, not_found: 404, conflict: 409 };
export interface Actor { userId: string; role: Role }

export function need(a: Actor, roles: Role[]): void {
  if (!roles.includes(a.role)) throw new SvcError('forbidden', `${a.role} may not do this`);
}
export function parse<S extends z.ZodTypeAny>(schema: S, v: unknown): z.output<S> {
  const r = schema.safeParse(v);
  if (!r.success) throw new SvcError('invalid', r.error.issues.map((i) => `${i.path.join('.') || 'input'}: ${i.message}`).join('; '));
  return r.data;
}

export const IdemKey = z.string().min(8).max(120);
export const IsoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((d) => !Number.isNaN(Date.parse(d)) && new Date(d).toISOString().slice(0, 10) === d, 'not a real date');
export const Period = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'YYYY-MM');
export const Cents = z.number().int().refine(Number.isSafeInteger, 'out of range');
export const uuid = z.string().uuid();

/** Postgres constraint failures become typed errors; anything else is a real error. */
export function mapPg(e: unknown): never {
  if (e instanceof SvcError) throw e;
  const code = (e as { code?: string })?.code;
  if (code === '23505') throw new SvcError('conflict', 'a record with the same identity already exists');
  if (code === '23503') throw new SvcError('not_found', 'a referenced record does not exist');
  if (code === '23514' || code === '22P02' || code === '22007') throw new SvcError('invalid', 'value rejected by a database constraint');
  throw e;
}

/**
 * Creates one row at most once per idempotency key. The advisory lock serialises concurrent retries of the same key; a replay returns the
 * stored row with created=false and writes nothing (so no second audit entry either). `table` is always an internal constant.
 */
export async function idempotent<T>(sql: Sql, table: string, key: string, create: (tx: Tx) => Promise<T>): Promise<{ row: T; created: boolean }> {
  try {
    return await sql.begin(async (tx) => {
      await tx`SELECT pg_advisory_xact_lock(hashtext(${`${table}:${key}`}))`;
      const [ex] = await tx.unsafe(`SELECT * FROM ${table} WHERE idem_key = $1`, [key]);
      if (ex) return { row: ex as T, created: false };
      return { row: await create(tx), created: true };
    }) as { row: T; created: boolean };
  } catch (e) { return mapPg(e); }
}

/** CSV cell: quoted when needed, and formula-leading characters neutralised (spreadsheet injection). Real numbers are not text. */
export const csvCell = (v: unknown): string => {
  if (typeof v === 'number' || typeof v === 'bigint') return String(v);
  const t = v instanceof Date ? v.toISOString() : String(v ?? '');
  return /[",\n\r]|^[=+\-@]/.test(t) ? `"${t.replace(/"/g, '""').replace(/^([=+\-@])/, "'$1")}"` : t;
};
export const toCsv = (cols: string[], rows: Record<string, unknown>[]) => [cols.join(','), ...rows.map((r) => cols.map((c) => csvCell(r[c])).join(','))].join('\n') + '\n';
