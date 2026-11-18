import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { Sql } from '../src/db.ts';
import { digest, stableJson } from '../src/db.ts';
import { forecast12m, forecast13w, type Assumptions } from '../src/finance.ts';
import { freshDb, TEST_URL } from './helpers.ts';
import { REGISTRY, countSeeded, seedPopulated, removePopulated, refusalReason, assertSafeTarget, databaseRefusal, assertSafeDatabase, DEMO_OPENING_CENTS } from '../scripts/seed-populated.ts';

let sql: Sql;
let before0: Record<string, number>;
before(async () => { sql = await freshDb(); before0 = await allCounts(); });
after(async () => { await sql.end(); });

/** Row counts of every table in the public schema (core tables included). */
async function allCounts(): Promise<Record<string, number>> {
  const tables = await sql<{ table_name: string }[]>`SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY 1`;
  const out: Record<string, number> = {};
  for (const t of tables) out[t.table_name] = (await sql.unsafe(`SELECT count(*)::int AS n FROM "${t.table_name}"`))[0]!.n as number;
  return out;
}
const one = async <T>(q: Promise<T[]>) => (await q)[0]!;
let afterSeed: Record<string, number>;

test('safety: refuses without the flag, on a remote host, in production, and never runs from src', () => {
  const ok = { OPS_ALLOW_DEMO_SEED: '1' };
  assert.equal(refusalReason(TEST_URL, ok), null);
  assert.match(refusalReason(TEST_URL, {})!, /OPS_ALLOW_DEMO_SEED=1/);
  assert.match(refusalReason('postgres://u:p@db.example.com:5432/x', ok)!, /not localhost/);
  assert.match(refusalReason('postgres://u:p@localhost:5432/x?host=db.example.com', ok)!, /not localhost/);
  assert.equal(refusalReason('postgres://u:p@[::1]:5432/x', ok), null);
  assert.match(refusalReason('not a url', ok)!, /could not be parsed/);
  assert.match(refusalReason(TEST_URL, { ...ok, NODE_ENV: 'production' })!, /production/);
  assert.throws(() => assertSafeTarget('postgres://u:p@10.0.0.5/x', ok), /refused/);
  const walk = (d: string): string[] => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : [join(d, f)]));
  for (const f of [...walk(join(import.meta.dirname, '..', 'src')), ...walk(join(import.meta.dirname, '..', 'public'))].filter((p) => /\.(ts|js|html|css)$/.test(p)))
    assert.ok(!readFileSync(f, 'utf8').includes('seed-populated'), `${f} must not reference the demo seeder`);
});

test('seeds a populated dataset; every new row is identifiable and nothing else changes', async () => {
  const r = await seedPopulated(sql);
  assert.equal(r.seeded, true);
  afterSeed = await allCounts();
  const seeded = await countSeeded(sql);
  const empty = REGISTRY.filter((e) => !seeded[e.table]).map((e) => e.table);
  assert.deepEqual(empty, [], 'every registered table should receive demo rows');
  const registered = new Set(REGISTRY.map((e) => e.table));
  for (const [table, n] of Object.entries(afterSeed)) assert.equal(n - (before0[table] ?? 0), registered.has(table) ? seeded[table] : 0, `${table}: new rows must all match the demo registry`);
  // Where a demo column exists, every identified row is flagged.
  const withDemo = new Set((await sql<{ table_name: string }[]>`SELECT table_name FROM information_schema.columns WHERE table_schema = 'public' AND column_name = 'demo'`).map((x) => x.table_name));
  for (const e of REGISTRY.filter((x) => withDemo.has(x.table))) assert.equal((await sql.unsafe(`SELECT count(*)::int n FROM ${e.table} WHERE (${e.where}) AND NOT demo`))[0]!.n, 0, `${e.table} rows must have demo = true`);
  assert.ok(seeded.cases! >= 30 && seeded.service_metrics! > 1000 && seeded.fin_lines! >= 60, 'dataset is populated');
});

test('required scenarios are present', async () => {
  const q = <T extends object>(s: TemplateStringsArray, ...p: never[]) => sql<T[]>(s, ...p);
  assert.ok((await one(q<{ n: number }>`SELECT count(*)::int n FROM work_orders WHERE idem_key LIKE 'demo-seed:%' AND status = 'blocked' AND department = 'engineering'`)).n >= 1, 'blocked engineering work order');
  assert.ok((await one(q<{ n: number }>`SELECT count(*)::int n FROM delivery_plan_items WHERE title LIKE '[Demo] %' AND status = 'blocked' AND blocked_reason IS NOT NULL`)).n >= 1, 'blocked plan item');
  assert.ok((await one(q<{ n: number }>`SELECT count(*)::int n FROM work_orders WHERE idem_key LIKE 'demo-seed:%' AND status = 'failed' AND last_error IS NOT NULL`)).n >= 1, 'failed work order');
  const probes = await q<{ name: string; interval_s: number; last_at: Date; last_up: boolean }>`SELECT p.name, p.interval_s, l.at last_at, l.up last_up FROM service_probes p
    JOIN LATERAL (SELECT at, up FROM service_metrics m WHERE m.probe_id = p.id ORDER BY at DESC LIMIT 1) l ON true WHERE p.name LIKE '[Demo] %'`;
  const age = (p: { last_at: Date }) => Date.now() - +p.last_at;
  assert.ok(probes.some((p) => !p.last_up && age(p) < 3 * p.interval_s * 1000), 'failing probe (fresh, latest sample down)');
  assert.ok(probes.some((p) => age(p) > 3 * p.interval_s * 1000), 'stale probe (older than three intervals)');
  assert.ok(probes.some((p) => p.last_up && age(p) < 3 * p.interval_s * 1000), 'healthy probe');
  const priv = await one(q<{ n: number; logs: number }>`SELECT count(*)::int n, (SELECT count(*)::int FROM privacy_case_log WHERE idem_key LIKE 'demo-seed:%') logs FROM cases WHERE source = 'demo-seed' AND sensitivity = 'restricted'`);
  assert.ok(priv.n >= 1 && priv.logs >= 1, 'restricted privacy case with a log');
  assert.ok((await one(q<{ n: number }>`SELECT count(*)::int n FROM obligations WHERE id LIKE 'DEMO-OBL-%' AND deadline < current_date AND status = 'open'`)).n >= 1, 'overdue obligation');
  const kinds = (await q<{ kind: string }>`SELECT DISTINCT kind FROM decisions WHERE requested_by = 'demo-seed' AND status = 'pending' AND expires_at > now()`).map((k) => k.kind);
  for (const k of ['policy_activation', 'production_release', 'refund', 'legal', 'spend', 'merge', 'runbook_execution', 'policy_exception']) assert.ok(kinds.includes(k), `pending ${k} decision`);
  assert.ok((await one(q<{ n: number }>`SELECT count(*)::int n FROM decisions WHERE requested_by = 'demo-seed' AND status = 'expired' AND expires_at < now()`)).n >= 1, 'expired decision');
  assert.equal((await one(q<{ n: number }>`SELECT count(*)::int n FROM decisions WHERE requested_by = 'demo-seed' AND work_order_id IS NOT NULL`)).n, 0, 'decisions never wake a work order');
  const depts = new Set((await q<{ d: string }>`SELECT from_dept d FROM handoffs WHERE parent_case IN (SELECT id FROM cases WHERE source = 'demo-seed') UNION SELECT to_dept FROM handoffs WHERE parent_case IN (SELECT id FROM cases WHERE source = 'demo-seed')`).map((x) => x.d));
  assert.ok(depts.size >= 5, 'handoffs span departments');
  assert.ok((await one(q<{ n: number }>`SELECT count(*)::int n FROM cases c JOIN exception_evidence e ON e.case_id = c.id WHERE c.kind = 'finance_exception' AND c.source = 'demo-seed'`)).n >= 1, 'finance exception with evidence');
  assert.equal((await one(q<{ n: number }>`SELECT count(*)::int n FROM work_orders WHERE idem_key LIKE 'demo-seed:%' AND status IN ('queued','leased') AND not_before < now() + interval '1 year'`)).n, 0, 'queued demo work is parked, no live worker picks it up');
});

test('money, forecast and plan are internally consistent', async () => {
  const sum = async (source: string, kind?: string) => Number((await sql<{ s: string }[]>`SELECT COALESCE(sum(l.amount_cents), 0)::text s FROM fin_lines l JOIN fin_imports i ON i.id = l.import_id WHERE i.source = 'demo-seed' AND l.source = ${source} AND (${kind ?? null}::text IS NULL OR l.kind = ${kind ?? ''})`)[0]!.s);
  // Balance reconciles to lines: verified opening + bank deposit lines = the unverified current balance.
  const bal = await sql<{ amount_cents: string; verified: boolean }[]>`SELECT amount_cents::text, verified FROM bank_balances WHERE recorded_by = 'demo-seed' ORDER BY as_of`;
  assert.deepEqual(bal.map((b) => b.verified), [true, false], 'the current balance is unverified');
  assert.equal(Number(bal[0]!.amount_cents), DEMO_OPENING_CENTS);
  assert.equal(Number(bal[1]!.amount_cents), DEMO_OPENING_CENTS + (await sum('bank')));
  // Stripe payouts equal the stripe charges, refunds and fees they settle; every payout but one has a matching bank deposit.
  assert.equal(await sum('stripe', 'payout'), (await sum('stripe', 'charge')) + (await sum('stripe', 'refund')) + (await sum('stripe', 'fee')));
  const missing = await sql<{ ref: string }[]>`SELECT s.ref FROM fin_lines s JOIN fin_imports i ON i.id = s.import_id WHERE i.source = 'demo-seed' AND s.source = 'stripe' AND s.kind = 'payout'
    AND NOT EXISTS (SELECT 1 FROM fin_lines b WHERE b.import_id = s.import_id AND b.source = 'bank' AND b.ref = s.ref AND b.amount_cents = s.amount_cents)`;
  assert.deepEqual(missing.map((m) => m.ref), ['po_demo_3'], 'exactly one payout lacks its deposit (the open exception)');
  assert.ok((await sql`SELECT 1 FROM v_money_monthly WHERE lines > 0 AND period IN (SELECT to_char(occurred_on, 'YYYY-MM') FROM fin_lines l JOIN fin_imports i ON i.id = l.import_id WHERE i.source = 'demo-seed')`).length === 0, 'demo lines stay out of production money views');
  // Revenue: actuals for closed months, estimates labelled as estimates.
  const rev = await sql<{ basis: string; source: string }[]>`SELECT basis, source FROM revenue_recognition WHERE recorded_by = 'demo-seed'`;
  assert.ok(rev.some((r) => r.basis === 'actual') && rev.some((r) => r.basis === 'estimate' && r.source === 'forecast'));
  // Forecast reads from the demo assumption version and reproduces exactly.
  const a = await one(sql<{ version: number; body: Assumptions }[]>`SELECT version, body FROM forecast_assumptions WHERE created_by = 'demo-seed'`);
  assert.equal(a.body.openingCashCents, Number(bal[1]!.amount_cents), 'forecast opens from the recorded balance');
  const f13 = await one(sql<{ source_period: string; assumption_version: number; body: { periods: unknown[]; runwayWeek: number | null } }[]>`SELECT source_period, assumption_version, body FROM financial_snapshots WHERE kind = 'forecast13w' AND demo AND body->>'demoSeed' = 'true'`);
  assert.equal(f13.assumption_version, a.version);
  assert.equal(f13.body.periods.length, 13);
  const w = forecast13w(a.body, f13.source_period);
  assert.equal(stableJson(f13.body.periods), stableJson(w.periods));
  const periods = w.periods;
  for (const [i, p] of periods.entries()) {
    assert.equal(p.closingCents, p.openingCents + p.receiptsCents - p.paymentsCents, 'closing = opening + receipts - payments');
    if (i) assert.equal(p.openingCents, periods[i - 1]!.closingCents, 'opening = prior closing');
  }
  const scenarios = await sql<{ name: string; assumption_version: number; assumptions: Assumptions; start_month: string; result_digest: string }[]>`SELECT name, assumption_version, assumptions, start_month, result_digest FROM forecast_scenarios WHERE created_by = 'demo-seed'`;
  assert.deepEqual(scenarios.map((s) => s.name).sort(), ['base', 'conservative', 'optimistic']);
  for (const s of scenarios) { assert.equal(s.assumption_version, a.version); assert.equal(digest(forecast12m(s.assumptions, s.start_month)), s.result_digest, `${s.name} scenario reproduces`); }
  // Plan: valid dependencies, no negative durations, every dependent starts after its dependency ends.
  assert.equal((await one(sql<{ n: number }[]>`SELECT count(*)::int n FROM delivery_plan_items WHERE title LIKE '[Demo] %' AND end_date < start_date`)).n, 0);
  assert.equal((await one(sql<{ n: number }[]>`SELECT count(*)::int n FROM plan_dependencies d JOIN delivery_plan_items i ON i.id = d.item_id JOIN delivery_plan_items p ON p.id = d.depends_on_id WHERE i.title LIKE '[Demo] %' AND i.start_date <= p.end_date`)).n, 0);
  // Service SLA states cover met, at risk and breached (support section).
  assert.equal((await one(sql<{ n: number }[]>`SELECT count(*)::int n FROM ticket_sla_policies`)).n, 4);
});

test('idempotent: a second run inserts nothing', async () => {
  const again = await seedPopulated(sql);
  assert.equal(again.seeded, false);
  assert.deepEqual(await allCounts(), afterSeed);
});

test('--remove leaves the database as it was, and a second remove is a no-op', async () => {
  const r = await removePopulated(sql);
  assert.deepEqual(r.skipped, {}, 'nothing skipped when the connecting role owns the tables');
  assert.deepEqual(await allCounts(), before0, 'core table row counts match the state before seeding');
  assert.deepEqual(Object.values(await countSeeded(sql)).filter((n) => n > 0), []);
  const triggers = await sql<{ tgname: string; tgenabled: string }[]>`SELECT tgname, tgenabled FROM pg_trigger WHERE tgname LIKE '%_no_change'`;
  assert.ok(triggers.length >= 5 && triggers.every((t) => t.tgenabled === 'O'), 'append-only triggers are enabled again');
  const second = await removePopulated(sql);
  assert.equal(Object.values(second.removed).reduce((s, n) => s + n, 0), 0);
  // And it can be seeded again after removal.
  assert.equal((await seedPopulated(sql)).seeded, true);
  assert.deepEqual(await allCounts(), afterSeed);
  await removePopulated(sql);
  assert.deepEqual(await allCounts(), before0);
});

test('--remove deletes only manifest-recorded rows: look-alike real rows survive', async () => {
  const [rb] = await sql<{ id: string }[]>`INSERT INTO runbooks (slug, title) VALUES ('demo-recovery', 'Real recovery runbook') RETURNING id`;
  const [cs] = await sql<{ id: string }[]>`INSERT INTO cases (kind, source, source_external_id, department, owner, title, sensitivity) VALUES ('engineering', 't', 'real-lookalike', 'engineering', 'o', '[Demo] real', 'internal') RETURNING id`;
  const base = await allCounts();
  assert.equal((await seedPopulated(sql)).seeded, true);
  const [m] = await sql<{ value: { rows: Record<string, string[][]> } }[]>`SELECT value FROM settings WHERE key = 'demo_seed.manifest'`;
  assert.ok(!JSON.stringify(m!.value.rows.runbooks).includes(rb!.id), 'real runbook is not in the manifest');
  const r = await removePopulated(sql);
  assert.deepEqual(r.skipped, {});
  assert.equal((await one(sql<{ n: number }[]>`SELECT count(*)::int n FROM runbooks WHERE slug = 'demo-recovery'`)).n, 1, 'real runbook survives');
  assert.equal((await one(sql<{ n: number }[]>`SELECT count(*)::int n FROM cases WHERE id = ${cs!.id}`)).n, 1, 'real case survives');
  assert.deepEqual(await allCounts(), base, 'everything seeded is gone, the look-alikes remain');
  assert.equal((await one(sql<{ n: number }[]>`SELECT count(*)::int n FROM settings WHERE key = 'demo_seed.manifest'`)).n, 0);
  await sql`DELETE FROM runbooks WHERE id = ${rb!.id}`;
  await sql`DELETE FROM cases WHERE id = ${cs!.id}`;
  assert.deepEqual(await allCounts(), before0);
});

test('database guard: production marker and unmarked unknown names are refused; dev/test names and markers accepted', async () => {
  assert.match(refusalReason(TEST_URL, { OPS_ALLOW_DEMO_SEED: '1', OPS_ENV: 'production' })!, /OPS_ENV/);
  assert.match(refusalReason(TEST_URL, { OPS_ALLOW_DEMO_SEED: '1', APP_ENV: 'production' })!, /APP_ENV/);
  assert.match(databaseRefusal('studio_ops', 'production')!, /production/);
  assert.match(databaseRefusal('studio_prod', null)!, /INSERT INTO settings/);
  assert.match(databaseRefusal('studio_prod', 'staging')!, /no non-production marker/);
  for (const n of ['studio_ops', 'studio_ops_test', 'x_dev', 'x_demo']) assert.equal(databaseRefusal(n, null), null, n);
  for (const v of ['development', 'test', 'demo']) assert.equal(databaseRefusal('studio_prod', v), null, v);
  // Against the live test database: accepted by name with no marker, refused once marked production.
  await assertSafeDatabase(sql);
  await sql`INSERT INTO settings (key, value) VALUES ('environment', '"production"'::jsonb)`;
  try { await assert.rejects(assertSafeDatabase(sql), /marked environment=production/); }
  finally { await sql`DELETE FROM settings WHERE key = 'environment'`; }
  await assertSafeDatabase(sql);
});
