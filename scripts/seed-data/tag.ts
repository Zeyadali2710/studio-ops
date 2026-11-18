/**
 * Shared helpers for the populated demonstration dataset (scripts/seed-populated.ts).
 * Identification rule: every seeded row is tagged one of three ways, never silently:
 *   - demo = true AND a seed marker (cases.source, contacts.source, ... = 'demo-seed'), or
 *   - a deterministic key / actor of 'demo-seed' (idem_key 'demo-seed:...', created_by 'demo-seed'), or
 *   - a '[Demo] ' title prefix where no key or actor column exists.
 */
import type { Tx } from '../../src/db.ts';
import { digest } from '../../src/db.ts';

export const SRC = 'demo-seed';
export const P = '[Demo] ';
export const MANIFEST_KEY = 'demo_seed.manifest';
export const key = (...p: (string | number)[]) => `${SRC}:${p.join(':')}`;
export const MIN = 60_000;
export const HOUR = 3_600_000;
export const DAY = 86_400_000;

/** One seeding run. `now` is the anchor stored in the manifest, so a re-run derives identical keys and dates. */
export interface Ctx { tx: Tx; now: Date; ids: Map<string, string> }

export const ago = (c: Ctx, ms: number) => new Date(c.now.getTime() - ms);
export const ahead = (c: Ctx, ms: number) => new Date(c.now.getTime() + ms);
export const day = (c: Ctx, offsetDays: number) => new Date(c.now.getTime() + offsetDays * DAY).toISOString().slice(0, 10);
export const month = (c: Ctx, offsetMonths: number) => {
  const d = new Date(Date.UTC(c.now.getUTCFullYear(), c.now.getUTCMonth() + offsetMonths, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
};
export const json = (c: Ctx, v: unknown) => c.tx.json(v as never);
export const id = (c: Ctx, k: string): string => {
  const v = c.ids.get(k);
  if (!v) throw new Error(`seed: no id registered for "${k}"`);
  return v;
};
export const digestOf = (v: unknown) => digest(v);

/** Deterministic pseudo-random numbers (no Math.random: re-runs must not differ). */
export function lcg(seed: number): () => number {
  let s = seed >>> 0;
  return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 0x1_0000_0000; };
}

export interface CaseSpec {
  k: string; kind: string; dept: string; owner: string; title: string; summary?: string; severity?: 'P0' | 'P1' | 'P2' | 'P3';
  sensitivity?: 'public' | 'internal' | 'restricted'; status?: string; data?: Record<string, unknown>; next?: string | null;
  createdAgo: number; deadlineIn?: number | null; closedAgo?: number | null;
  /** [msAgo, actor, kind, body] chronology rows after the automatic "opened" event. */
  events?: [number, string, string, Record<string, unknown>][];
}

/** Inserts one demo case (demo = true, source = 'demo-seed') and its chronology. Direct SQL on purpose: openCase() would write append-only audit rows that --remove could not delete. */
export async function mkCase(c: Ctx, s: CaseSpec): Promise<string> {
  const tx = c.tx;
  const created = ago(c, s.createdAgo);
  const closed = s.closedAgo != null ? ago(c, s.closedAgo) : null;
  const [row] = await tx<{ id: string }[]>`
    INSERT INTO cases (kind, source, source_external_id, department, owner, status, severity, sensitivity, title, summary, data, next_action, deadline, demo, created_at, updated_at, closed_at)
    VALUES (${s.kind}, ${SRC}, ${key('case', s.k)}, ${s.dept}, ${s.owner}, ${s.status ?? 'open'}, ${s.severity ?? 'P3'}, ${s.sensitivity ?? 'internal'}, ${P + s.title}, ${s.summary ?? ''},
            ${json(c, { ...(s.data ?? {}), demoSeed: true })}, ${s.next ?? null}, ${s.deadlineIn != null ? ahead(c, s.deadlineIn) : null}, true, ${created}, ${closed ?? created}, ${closed})
    ON CONFLICT (source, source_external_id) DO NOTHING RETURNING id`;
  const caseId = row?.id ?? (await tx<{ id: string }[]>`SELECT id FROM cases WHERE source = ${SRC} AND source_external_id = ${key('case', s.k)}`)[0]!.id;
  c.ids.set(`case:${s.k}`, caseId);
  if (row) {
    await tx`INSERT INTO case_events (case_id, at, actor, kind, body) VALUES (${caseId}, ${created}, ${SRC}, 'opened', ${json(c, { source: SRC, title: P + s.title })})`;
    for (const [msAgo, actor, kind, body] of s.events ?? [])
      await tx`INSERT INTO case_events (case_id, at, actor, kind, body) VALUES (${caseId}, ${ago(c, msAgo)}, ${actor}, ${kind}, ${json(c, body)})`;
  }
  return caseId;
}
