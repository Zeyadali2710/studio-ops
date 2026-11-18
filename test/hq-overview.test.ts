import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { Sql } from '../src/db.ts';
import { freshDb } from './helpers.ts';
import { buildServer } from '../src/server.ts';
import { createUser, totp } from '../src/auth.ts';
import { generateBriefing } from '../src/svc/executive.ts';
import { chartHref, renderRoadmap } from '../src/hq.ts';

// ---- pure: the roadmap draws only recorded dates and flags late ones
test('roadmap marks late objectives and milestones, and labels projection as an estimate', () => {
  const plan = { today: '2026-11-18', objectives: [{ id: 'o1', title: 'Launch pilot', status: 'approved', owner_dept: 'product', target_date: '2026-11-10', progress_pct: 40, progress_note: '', overdue: true,
    milestones: [{ id: 'm1', objective_id: 'o1', title: 'Beta signed off', due_on: '2026-10-20', status: 'planned', owner_dept: null, overdue: true }], dependsOn: [{ id: 'o0', note: '' }] },
  { id: 'o0', title: 'Hire the first agent', status: 'done', owner_dept: null, target_date: null, progress_pct: null, progress_note: '', overdue: false, milestones: [], dependsOn: [] }] };
  const out = renderRoadmap(plan as any, [{ id: 'e1', title: 'Staging cut', date: '2026-11-01', releaseId: null, releaseStatus: null }], '2026-11-18').s;
  assert.match(out, /Late milestone: Beta signed off/); assert.match(out, /Waits on: Hire the first agent/); assert.match(out, /Estimate/); assert.match(out, /Late: Staging cut/);
  assert.doesNotMatch(out, /hq-rm-title">Hire the first agent/, 'done objectives are not on the roadmap');
});
test('chart links carry series, period and department', () => assert.equal(chartHref('spend', '2026-11-01', '2026-11-14', 'finance'), '/records/chart?series=spend&from=2026-11-01&to=2026-11-14&dept=finance'));

// ---- rendered
let sql: Sql;
let app: ReturnType<typeof buildServer>;
const secrets: Record<string, string> = {};
const sessions = new Map<string, string>();
async function signIn(id: string) {
  if (sessions.has(id)) return sessions.get(id)!;
  const r = await app.inject({ method: 'POST', url: '/login', payload: `id=${id}&password=pw-${id}&code=${totp(secrets[id]!)}`, headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  assert.equal(r.statusCode, 303, `login ${id}`);
  const cookie = String(r.headers['set-cookie']).split(';')[0]!; sessions.set(id, cookie); return cookie;
}
const get = async (url: string, who = 'founder') => (await app.inject({ method: 'GET', url, headers: { cookie: await signIn(who) } })).body;

before(async () => {
  sql = await freshDb(); app = buildServer(sql);
  for (const [id, role] of [['founder', 'founder'], ['acct', 'accountant'], ['view', 'viewer']] as const) secrets[id] = (await createUser(sql, id, role, `pw-${id}`)).secret;
});
after(async () => { await app.close(); await sql.end(); });

test('empty company: every panel says what is missing instead of inventing a figure', async () => {
  const b = await get('/overview');
  for (const re of [/Launch readiness/, /Available runway/, /Business performance/, /Urgent actions/, /Operational health/]) assert.match(b, re);
  assert.match(b, /Awaiting backend/, 'no milestones: awaiting backend');
  assert.match(b, /No actual revenue recorded/); assert.match(b, /Not monitored/);
  assert.match(b, /No roadmap recorded yet/); assert.match(b, /No briefing has been stored yet/);
  assert.match(b, /data-region="attention"/); assert.match(b, /Recommended:|Nothing needs you right now/, 'the rail states what to do, or that nothing is waiting');
  // the floor views survive as the Company floor panel
  assert.match(b, /id="h-floor">Company floor/); for (const v of ['office', 'organisation', 'handoffs', 'departments', 'directory']) assert.match(b, new RegExp(`data-view-set="${v}"`), v);
  assert.match(b, /data-dept-tile="finance"[^>]*href="\/departments\/finance"|href="\/departments\/finance"[^>]*data-dept-tile="finance"/);
  assert.match(b, /href="\/assets\/hq\.css"/);
  assert.doesNotMatch(b, /<script(?![^>]*(src=|type="application\/json"))/, 'no inline script');
});

test('recorded data fills the cards, roadmap, briefing and outcomes; cards link to their source', async () => {
  const [o] = await sql<{ id: string }[]>`INSERT INTO objectives (title, status, owner_dept, target_date, progress_pct) VALUES ('Open the pilot to salons', 'approved', 'product', current_date - 5, 30) RETURNING id`;
  await sql`INSERT INTO objective_milestones (objective_id, title, due_on, owner_dept, created_by, idem_key) VALUES (${o!.id}, 'Pilot terms agreed', current_date - 20, 'executive', 't', 'hq-m1')`;
  await sql`INSERT INTO plan_milestones (title, due_date) VALUES ('Customer app beta', current_date - 2)`;
  await sql`INSERT INTO financial_snapshots (kind, source_period, assumption_version, body) VALUES ('forecast13w', '2026-11', 1, ${sql.json({ runwayWeek: 6, periods: [{ label: 'w1', openingCents: 100000, closingCents: 90000 }, { label: 'w2', openingCents: 90000, closingCents: 40000 }] } as never)})`;
  await sql`INSERT INTO bank_balances (account_label, source, as_of, amount_cents, verified, note, recorded_by, idem_key) VALUES ('Operating', 'manual_statement', current_date, 123400, false, '', 't', 'hq-bank1')`;
  const [p] = await sql<{ id: string }[]>`INSERT INTO service_probes (service_id, name, kind, target) VALUES ('api', 'API ping', 'http', 'http://x') RETURNING id`;
  await sql`INSERT INTO service_metrics (probe_id, up, latency_ms) VALUES (${p!.id}, false, 900)`;
  await generateBriefing(sql, { userId: 'founder', role: 'founder' } as any, { kind: 'daily' });
  await sql`INSERT INTO delivery_plan_items (title, start_date, end_date, status, progress) VALUES ('Booking widget', current_date - 6, current_date - 1, 'completed', 100)`;

  const b = await get('/overview');
  assert.match(b, /Open the pilot to salons/); assert.match(b, /Late milestone: Pilot terms agreed/); assert.match(b, /Late: Customer app beta/);
  assert.match(b, /href="\/departments\/engineering">Launch readiness/); assert.match(b, /0<span class="of"> of 1 milestones/);
  assert.match(b, /Below reserve in week 6/); assert.match(b, /Unverified/); assert.match(b, /A\$1,234/); assert.match(b, /Estimate/);
  assert.match(b, /href="\/departments\/finance\?tab=cash-flow">Available runway/);
  assert.match(b, /1 down: API ping/); assert.doesNotMatch(b, /No briefing has been stored yet/); assert.match(b, /not text written by a model/);
  assert.match(b, /data-outcome="features"[\s\S]*Booking widget/);
  assert.match(b, /href="\/attention">Urgent actions/);
  assert.match(b, /Recommended:/); assert.match(b, /If nothing is done:/);
  // spend sparkline opens the drawer on the same series and period
  assert.match(b, /data-inspect href="\/records\/chart\?series=spend&amp;from=\d{4}-\d\d-\d\d&amp;to=\d{4}-\d\d-\d\d"|data-inspect href="\/records\/chart\?series=spend&from=\d{4}-\d\d-\d\d&to=\d{4}-\d\d-\d\d"/);
});

test('an actual revenue record replaces the empty state, and an unrecorded month stays unrecorded', async () => {
  await sql`INSERT INTO revenue_recognition (period, platform_revenue_cents, basis, source, evidence_ref, recorded_by, idem_key) VALUES ('2026-10', 250000, 'actual', 'manual_statement', 'stmt-1', 't', 'hq-rev1')`;
  const b = await get('/overview');
  assert.doesNotMatch(b, /No actual revenue recorded/); assert.match(b, /A\$2,500/); assert.match(b, /Commission for 2026-10/);
});

test('chart-to-drawer: the cash series record and the Finance chart link', async () => {
  const to = new Date().toISOString().slice(0, 10); const from = new Date(Date.now() - 30 * 864e5).toISOString().slice(0, 10);
  const [imp] = await sql<{ id: string }[]>`INSERT INTO fin_imports (source, period, checksum, rows) VALUES ('bank', '2026-11', 'hq-c1', 1) RETURNING id`;
  await sql`INSERT INTO fin_lines (import_id, source, ref, kind, amount_cents, occurred_on) VALUES (${imp!.id}, 'bank', 'bk-1', 'settlement', 55500, current_date)`;
  const r = await get(`/records/chart?series=cash&from=${from}&to=${to}&dept=finance`);
  assert.match(r, /Bank cash movements/); assert.match(r, /bk-1/); assert.match(r, /A\$555\.00/); assert.match(r, /Finance/);
  assert.match(await get('/records/chart?series=spend&from=2026-11-01&to=2026-11-14&dept=finance'), /Model spend/);
  const fin = await get('/departments/finance');
  assert.match(fin, /data-inspect data-chart-link href="\/records\/chart\?series=cash&from=\d{4}-\d\d-\d\d&to=\d{4}-\d\d-\d\d&dept=finance"/);
  assert.equal((await app.inject({ method: 'GET', url: `/records/chart?series=cash&from=${from}&to=${to}`, headers: { cookie: await signIn('acct') } })).statusCode, 404, 'records stay founder-only');
});

test('other roles see none of the founder panels', async () => {
  for (const who of ['acct', 'view']) {
    const b = await get('/overview', who);
    for (const re of [/Company roadmap/, /Executive briefing/, /Open the pilot to salons/, /Launch readiness/, /Operational health/, /Company outcomes/, /records\/chart/]) assert.doesNotMatch(b, re, `${who} ${re}`);
    assert.match(b, /id="h-floor">Company floor/);
  }
  assert.match(await get('/overview', 'acct'), /Available runway/);
  assert.match(await get('/overview', 'acct'), /href="\/finance">Available runway/);
  assert.doesNotMatch(await get('/overview', 'view'), /Available runway/);
});
