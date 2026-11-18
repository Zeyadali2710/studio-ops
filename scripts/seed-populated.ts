/**
 * Populated demonstration dataset: a clearly labelled, internally consistent set of rows so every department screen can be reviewed with
 * realistic content. Run: `OPS_ALLOW_DEMO_SEED=1 node scripts/seed-populated.ts [--remove]`.
 *
 * SAFETY RAILS (all enforced in assertSafeTarget before any connection is used)
 *  - refuses unless OPS_ALLOW_DEMO_SEED=1;
 *  - refuses unless the target database host is localhost, 127.0.0.1 or ::1 (also checks a ?host= override) and none of OPS_ENV, APP_ENV, NODE_ENV is production;
 *  - a localhost URL does not prove a non-production DB (tunnels), so assertSafeDatabase also requires, in the database itself, a settings row
 *    'environment' = development|test|demo, or a database name ending _test|_dev|_demo|studio_ops with no 'production' marker. 'production' always refuses;
 *  - --remove deletes ONLY the primary keys recorded in the settings manifest (written in the seeding transaction from the rows it inserted), never by
 *    prefix or title, so real rows that merely look like demo data survive.
 *  - never runs on import (the CLI entry is guarded) and nothing under src/ imports this file, so the server can never run it.
 *
 * IDENTIFICATION: every row is tagged. demo = true plus a seed marker where the column exists (cases.source = 'demo-seed', contacts.source, ...);
 * otherwise a '[Demo] ' title prefix and/or an actor / key of 'demo-seed' (idem_key 'demo-seed:...', created_by 'demo-seed').
 * REGISTRY below lists the exact predicate per table; it drives the counts, the test and --remove, so they cannot drift apart.
 *
 * IDEMPOTENT: a manifest row in `settings` stores the anchor time of the first run; a re-run sees it and inserts nothing. All keys are deterministic.
 * To refresh time-relative data (probe samples, due dates) run --remove and then seed again.
 *
 * --remove deletes exactly the registry rows in foreign-key order, each table in its own savepoint. Append-only triggers (privacy_case_log,
 * deal_stage_history, evaluation_runs, compliance_review_decisions, document_versions) would block DELETE, so for those tables only, inside the
 * same transaction, the table owner disables that one named trigger, deletes the tagged rows and re-enables it (no TRUNCATE, no superuser role,
 * transactional: a failure rolls the trigger state back). If the connecting role is not the owner the statement fails and that table is SKIPPED
 * and reported; parents that still have such children (cases, deals, reviews, documents, contacts) are skipped too. The audit table is never
 * written by the seeder, so there is nothing to remove there.
 */
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { connect, type Sql, type Tx } from '../src/db.ts';
import { type Ctx, SRC, MANIFEST_KEY } from './seed-data/tag.ts';
import { seedFinance } from './seed-data/finance.ts';
import { seedSupport, seedComplaints, seedCompliance } from './seed-data/customer.ts';
import { seedContacts, seedMarketing, seedSales, seedProduct, seedKnowledge, seedExecutive } from './seed-data/business.ts';
import { seedEngineering, seedReliability, seedSecurity, seedWork, seedDecisions, seedHandoffs } from './seed-data/ops.ts';

export { DEMO_OPENING_CENTS, buildLines, bankDepositTotal } from './seed-data/finance.ts';

// ---------------------------------------------------------------------------------------------- safety
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

/** Returns why seeding must be refused, or null when allowed. Pure: takes the environment and URL so it can be tested. */
export function refusalReason(url: string, env: Record<string, string | undefined>): string | null {
  if (env.OPS_ALLOW_DEMO_SEED !== '1') return 'OPS_ALLOW_DEMO_SEED=1 is not set. Demo data is only loaded when you ask for it explicitly.';
  for (const k of ['OPS_ENV', 'APP_ENV', 'NODE_ENV']) if (env[k]?.toLowerCase() === 'production') return `${k} is production. Demo data is never loaded into a production environment.`;
  let u: URL;
  try { u = new URL(url); } catch { return 'The database URL could not be parsed, so its host cannot be checked.'; }
  const hosts = [u.hostname, u.searchParams.get('host')].filter((h): h is string => h != null && h !== '');
  if (!hosts.length) return 'The database URL has no host, so it cannot be shown to be local.';
  const remote = hosts.find((h) => !LOCAL_HOSTS.has(h.toLowerCase()));
  return remote ? `The database host "${remote}" is not localhost, 127.0.0.1 or ::1. Demo data is only loaded into a local database.` : null;
}
export function assertSafeTarget(url: string, env: Record<string, string | undefined>): void {
  const why = refusalReason(url, env);
  if (why) throw new Error(`seed-populated refused: ${why}`);
}

export const MARK_SQL = `INSERT INTO settings (key, value, updated_by) VALUES ('environment', '"development"'::jsonb, 'operator') ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value;`;
const SAFE_DB_NAME = /(_test|_dev|_demo|studio_ops)$/;
/** Pure database-side rule: why this database (name + its settings 'environment' value, if any) must be refused, or null. */
export function databaseRefusal(dbName: string, marker: unknown): string | null {
  const m = marker == null ? null : String(marker).toLowerCase();
  if (m === 'production') return `the database "${dbName}" is marked environment=production in its settings table.`;
  if (m === 'development' || m === 'test' || m === 'demo') return null;
  if (SAFE_DB_NAME.test(dbName)) return null;
  return `the database "${dbName}" has no non-production marker and its name does not end in _test, _dev, _demo or studio_ops. If it really is a development database, mark it deliberately with: ${MARK_SQL}`;
}
/** Reads the connected database's name and settings marker and throws unless it is provably non-production. */
export async function assertSafeDatabase(sql: Sql | Tx): Promise<void> {
  const db = (await sql.unsafe(`SELECT current_database() AS db`))[0]!.db as string;
  const has = (await sql.unsafe(`SELECT to_regclass('public.settings') IS NOT NULL AS ok`))[0]!.ok as boolean;
  const marker = has ? (await sql.unsafe(`SELECT value FROM settings WHERE key = 'environment'`))[0]?.value : null;
  const why = databaseRefusal(db, marker);
  if (why) throw new Error(`seed-populated refused: ${why}`);
}

// ---------------------------------------------------------------------------------------------- registry
export interface Entry { table: string; where: string; guard?: string; trigger?: string }
const C = `(SELECT id FROM cases WHERE source = '${SRC}')`;
const WO = `(SELECT id FROM work_orders WHERE idem_key LIKE '${SRC}:%')`;
const REPO = `'demo-seed/studio'`;
const BK = `(SELECT id FROM backups WHERE location LIKE 'demo-seed://%')`;
const PRB = `(SELECT id FROM service_probes WHERE name LIKE '[Demo] %')`;
const PLAN = `(SELECT id FROM delivery_plan_items WHERE title LIKE '[Demo] %')`;
const CAMP = `(SELECT id FROM campaigns WHERE demo AND name LIKE '[Demo] %')`;
const CHK = `(SELECT id FROM onboarding_checklists WHERE created_by = '${SRC}')`;
const EXP = `(SELECT id FROM experiments WHERE owner = '${SRC}')`;
const IMP = `(SELECT id FROM fin_imports WHERE source = '${SRC}')`;
const KEYED = `idem_key LIKE '${SRC}:%'`;

/** Delete order (children first). `trigger` marks append-only tables; `guard` stops a parent being deleted while an undeletable child remains. */
export const REGISTRY: Entry[] = [
  { table: 'runbook_executions', where: `requested_by = '${SRC}'` },
  { table: 'decisions', where: `requested_by = '${SRC}'` },
  { table: 'handoffs', where: `parent_case IN ${C}` },
  { table: 'plan_milestones', where: `title LIKE '[Demo] %'` },
  { table: 'plan_dependencies', where: `item_id IN ${PLAN}` },
  { table: 'delivery_plan_items', where: `title LIKE '[Demo] %'` },
  { table: 'build_runs', where: `repo = ${REPO}` },
  { table: 'code_changes', where: `repo = ${REPO}` },
  { table: 'releases', where: `repo = ${REPO}` },
  { table: 'restore_exercises', where: `backup_id IN ${BK}` },
  { table: 'backups', where: `location LIKE 'demo-seed://%'` },
  { table: 'runs', where: `work_order_id IN ${WO}` },
  { table: 'work_orders', where: `idem_key LIKE '${SRC}:%'` },
  { table: 'service_metrics', where: `probe_id IN ${PRB}` },
  { table: 'service_probes', where: `name LIKE '[Demo] %'` },
  { table: 'maintenance_windows', where: `created_by = '${SRC}'` },
  { table: 'runbooks', where: `slug LIKE 'demo-%'` },
  { table: 'security_findings', where: `source = '${SRC}'` },
  { table: 'vulnerabilities', where: `repo = ${REPO}` },
  { table: 'access_reviews', where: `reviewer = '${SRC}'` },
  { table: 'exception_assignments', where: `assigned_by = '${SRC}'` },
  { table: 'exception_evidence', where: `added_by = '${SRC}'` },
  { table: 'complaint_state', where: `case_id IN ${C}` },
  { table: 'complaint_disputes', where: `dispute_ref LIKE 'dp_demo_%'` },
  { table: 'csat_responses', where: `recorded_by = '${SRC}'` },
  { table: 'help_article_stats', where: `slug LIKE 'demo-%'` },
  { table: 'ticket_sla_policies', where: `updated_by = '${SRC}'` },
  { table: 'privacy_case_log', where: KEYED, trigger: 'privacy_case_log_no_change' },
  { table: 'campaign_attribution', where: KEYED },
  { table: 'campaign_items', where: `campaign_id IN ${CAMP}` },
  { table: 'creative_assets', where: `submitted_by = '${SRC}'` },
  { table: 'campaigns', where: `demo AND name LIKE '[Demo] %'` },
  { table: 'audiences', where: `created_by = '${SRC}'` },
  { table: 'onboarding_items', where: `checklist_id IN ${CHK}` },
  { table: 'onboarding_checklists', where: `created_by = '${SRC}'` },
  { table: 'account_interactions', where: `recorded_by = '${SRC}'` },
  { table: 'deal_stage_history', where: KEYED, trigger: 'deal_stage_history_no_change' },
  { table: 'deals', where: KEYED, guard: `NOT EXISTS (SELECT 1 FROM deal_stage_history h WHERE h.deal_id = deals.id)` },
  { table: 'contacts', where: `demo AND source = '${SRC}'`, guard: `NOT EXISTS (SELECT 1 FROM deals d WHERE d.contact_id = contacts.id)` },
  { table: 'experiment_results', where: `recorded_by = '${SRC}'` },
  { table: 'experiment_variants', where: `experiment_id IN ${EXP}` },
  { table: 'experiments', where: `owner = '${SRC}'` },
  { table: 'design_reviews', where: `requested_by = '${SRC}'` },
  { table: 'design_assets', where: `created_by = '${SRC}'` },
  { table: 'knowledge_department_tags', where: `tagged_by = '${SRC}'` },
  { table: 'knowledge', where: `source = '${SRC}'` },
  { table: 'evaluation_runs', where: `run_by = '${SRC}'`, trigger: 'evaluation_runs_no_change' },
  { table: 'compliance_review_decisions', where: `decided_by = '${SRC}'`, trigger: 'compliance_review_decisions_no_change' },
  { table: 'compliance_reviews', where: KEYED, guard: `NOT EXISTS (SELECT 1 FROM compliance_review_decisions d WHERE d.review_id = compliance_reviews.id)` },
  { table: 'document_versions', where: `changed_by = '${SRC}'`, trigger: 'document_versions_no_change' },
  { table: 'document_register', where: `created_by = '${SRC}'`, guard: `NOT EXISTS (SELECT 1 FROM document_versions v WHERE v.document_id = document_register.id)` },
  { table: 'obligations', where: `id LIKE 'DEMO-OBL-%'` },
  { table: 'objective_milestones', where: `created_by = '${SRC}'` },
  { table: 'objective_dependencies', where: `created_by = '${SRC}'` },
  { table: 'objectives', where: `title LIKE '[Demo] %'` },
  { table: 'valuation_history', where: `created_by = '${SRC}'` },
  { table: 'forecast_scenarios', where: `created_by = '${SRC}'` },
  { table: 'financial_snapshots', where: `demo AND body->>'demoSeed' = 'true'` },
  { table: 'forecast_assumptions', where: `created_by = '${SRC}'` },
  { table: 'liabilities', where: `recorded_by = '${SRC}'` },
  { table: 'revenue_recognition', where: `recorded_by = '${SRC}'` },
  { table: 'bank_balances', where: `recorded_by = '${SRC}'` },
  { table: 'scheduled_expenses', where: `created_by = '${SRC}'` },
  { table: 'expenses', where: `demo AND source = '${SRC}'` },
  { table: 'fin_lines', where: `import_id IN ${IMP}` },
  { table: 'fin_imports', where: `demo AND source = '${SRC}'` },
  { table: 'case_events', where: `case_id IN ${C}` },
  { table: 'cases', where: `demo AND source = '${SRC}'`, guard: `NOT EXISTS (SELECT 1 FROM privacy_case_log p WHERE p.case_id = cases.id)` },
  { table: 'settings', where: `key = '${MANIFEST_KEY}'` },
];

export async function countSeeded(sql: Sql | Tx): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const e of REGISTRY) out[e.table] = (await sql.unsafe(`SELECT count(*)::int AS n FROM ${e.table} WHERE ${e.where}`))[0]!.n as number;
  return out;
}

// ---------------------------------------------------------------------------------------------- manifest
const q = (id: string) => `"${id.replace(/"/g, '""')}"`;
async function pkColumns(tx: Sql | Tx, table: string): Promise<string[]> {
  const r = await tx.unsafe(`SELECT a.attname FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY(i.indkey)
    WHERE i.indrelid = $1::regclass AND i.indisprimary ORDER BY array_position(i.indkey::int2[], a.attnum)`, [`public.${q(table)}`]);
  if (!r.length) throw new Error(`seed-populated: ${table} has no primary key, so its rows cannot be recorded in the manifest`);
  return r.map((x) => x.attname as string);
}
/** Primary keys (as text tuples) of every row the CURRENT transaction inserted, per registry table. Exact: xmin is this transaction's id
 *  (the seeder uses no savepoints), so concurrent real inserts and ON CONFLICT-skipped pre-existing rows are never included. */
async function insertedKeys(tx: Tx): Promise<Record<string, string[][]>> {
  const out: Record<string, string[][]> = {};
  for (const e of REGISTRY) {
    if (e.table === 'settings') continue;
    const cols = await pkColumns(tx, e.table);
    const r = await tx.unsafe(`SELECT jsonb_build_array(${cols.map((c) => `${q(c)}::text`).join(', ')}) AS k FROM ${q(e.table)} WHERE xmin::text = (txid_current() % 4294967296)::text AND (${e.where})`);
    if (r.length) out[e.table] = r.map((x) => x.k as string[]);
  }
  return out;
}

// ---------------------------------------------------------------------------------------------- seed
export async function seedPopulated(sql: Sql, now = new Date()): Promise<{ seeded: boolean; anchor: string }> {
  return sql.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtext('demo_seed'))`;
    const [m] = await tx<{ value: { anchor: string } }[]>`SELECT value FROM settings WHERE key = ${MANIFEST_KEY}`;
    if (m) return { seeded: false, anchor: m.value.anchor };
    const c: Ctx = { tx, now, ids: new Map() };
    await seedContacts(c);
    await seedFinance(c);
    await seedSupport(c);
    await seedComplaints(c);
    await seedCompliance(c);
    await seedMarketing(c);
    await seedSales(c);
    await seedProduct(c);
    await seedKnowledge(c);
    await seedExecutive(c);
    await seedEngineering(c);
    await seedReliability(c);
    await seedSecurity(c);
    await seedWork(c);
    await seedDecisions(c);
    await seedHandoffs(c);
    const rows = await insertedKeys(tx);
    await tx`INSERT INTO settings (key, value, updated_by) VALUES (${MANIFEST_KEY}, ${tx.json({ anchor: now.toISOString(), version: 2, note: 'Populated demonstration dataset; remove with scripts/seed-populated.ts --remove', rows } as never)}, ${SRC})`;
    return { seeded: true, anchor: now.toISOString() };
  }) as Promise<{ seeded: boolean; anchor: string }>;
}

// ---------------------------------------------------------------------------------------------- remove
export interface RemoveResult { removed: Record<string, number>; skipped: Record<string, string>; leftover: Record<string, number>; note?: string }
/** Deletes only the rows recorded in the manifest. `leftover` is the count-based fallback: rows still matching a registry predicate afterwards
 *  (unrecorded look-alikes that were deliberately kept, or recorded rows a skipped table could not delete). */
export async function removePopulated(sql: Sql): Promise<RemoveResult> {
  const removed: Record<string, number> = {};
  const skipped: Record<string, string> = {};
  let note: string | undefined;
  await sql.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtext('demo_seed'))`;
    const [m] = await tx<{ value: { rows?: Record<string, string[][]> } }[]>`SELECT value FROM settings WHERE key = ${MANIFEST_KEY}`;
    if (!m) { note = 'No manifest found: nothing was seeded (or it was already removed), so nothing was deleted.'; return; }
    if (!m.value.rows) { note = 'The manifest predates key recording (version 1), so exact ownership is unknown and nothing was deleted. Remove the demo rows by hand, then delete the settings row.'; return; }
    for (const e of REGISTRY) {
      if (e.table === 'settings') continue;
      const keys = m.value.rows[e.table];
      if (!keys?.length) continue;
      try {
        await tx.savepoint(async (sp) => {
          const cols = await pkColumns(sp, e.table);
          const where = `jsonb_build_array(${cols.map((c) => `${q(e.table)}.${q(c)}::text`).join(', ')}) IN (SELECT jsonb_array_elements(($1::text)::jsonb))${e.guard ? ` AND ${e.guard}` : ''}`;
          if (e.trigger) await sp.unsafe(`ALTER TABLE ${q(e.table)} DISABLE TRIGGER ${e.trigger}`);
          const r = await sp.unsafe(`DELETE FROM ${q(e.table)} WHERE ${where}`, [JSON.stringify(keys)]);
          if (e.trigger) await sp.unsafe(`ALTER TABLE ${q(e.table)} ENABLE TRIGGER ${e.trigger}`);
          removed[e.table] = r.count;
        });
      } catch (err) { skipped[e.table] = (err as Error).message; }
    }
    // The manifest goes only when everything it listed is gone; otherwise it stays so a later --remove can finish the job.
    if (!Object.keys(skipped).length) await tx`DELETE FROM settings WHERE key = ${MANIFEST_KEY}`;
  });
  const leftover = Object.fromEntries(Object.entries(await countSeeded(sql)).filter(([t, n]) => n > 0 && t !== 'settings'));
  return { removed, skipped, leftover, ...(note ? { note } : {}) };
}

// ---------------------------------------------------------------------------------------------- CLI
async function main(): Promise<void> {
  const url = process.env.OPS_DATABASE_URL ?? 'postgres://ops:ops_local_only@127.0.0.1:54330/studio_ops';
  try { assertSafeTarget(url, process.env); } catch (e) { console.error((e as Error).message); process.exit(1); }
  const sql = connect(url, 2);
  try {
    try { await assertSafeDatabase(sql); } catch (e) { console.error((e as Error).message); process.exitCode = 1; return; }
    if (process.argv.includes('--remove')) {
      const { removed, skipped, leftover, note } = await removePopulated(sql);
      if (note) console.warn(note);
      console.log('Removed rows:', removed);
      if (Object.keys(skipped).length) console.warn('SKIPPED (not removed):', skipped);
      if (Object.keys(leftover).length) console.warn('Still matching demo tags (kept: not in the manifest, or not deletable):', leftover);
    } else {
      const r = await seedPopulated(sql);
      console.log(r.seeded ? `Seeded the populated demonstration dataset (anchor ${r.anchor}).` : `Already seeded (anchor ${r.anchor}); nothing inserted. Use --remove first to refresh.`);
      console.log(await countSeeded(sql));
    }
  } finally { await sql.end(); }
}
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) await main();
