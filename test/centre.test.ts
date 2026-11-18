import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { Sql } from '../src/db.ts';
import { freshDb } from './helpers.ts';
import { buildServer } from '../src/server.ts';
import { createUser, totp } from '../src/auth.ts';
import { requestDecision } from '../src/policy.ts';
import { approvalScore, byPriority, ATTENTION_TABS } from '../src/centre/attention.ts';
import { elapsed, spare, WORKFORCE_TABS } from '../src/centre/workforce.ts';

// ---- pure logic (no database needed when run alone, but the file shares the DB-backed section below)
test('approval ranking weighs kind, time pressure and blocked work', () => {
  assert.ok(approvalScore('production_release', 3, true) > approvalScore('production_release', 100, true));
  assert.ok(approvalScore('refund', 100, false) > approvalScore('policy_activation', 100, false));
  assert.ok(approvalScore('unknown_kind', 100, true) > approvalScore('unknown_kind', 100, false));
  assert.deepEqual([{ score: 1 }, { score: 9 }, { score: 5 }].sort(byPriority).map((x) => x.score), [9, 5, 1]);
});

test('idle workers are not spare capacity without eligible work', () => {
  assert.deepEqual(spare(3, 0), { startNow: 0, idleNoWork: 3, workWaiting: 0 });
  assert.deepEqual(spare(1, 4), { startNow: 1, idleNoWork: 0, workWaiting: 3 });
  assert.deepEqual(spare(0, 2), { startNow: 0, idleNoWork: 0, workWaiting: 2 });
  assert.equal(elapsed(5_000), '5s'); assert.equal(elapsed(125_000), '2m 5s'); assert.equal(elapsed(3_900_000), '1h 5m');
});

test('tab sets match the specification', () => {
  assert.deepEqual(ATTENTION_TABS.map(([, l]) => l), ['Approvals', 'Blocked Work', 'Incidents', 'Decisions']);
  assert.deepEqual(WORKFORCE_TABS.map(([, l]) => l), ['Organisation', 'Employees', 'Live Activity', 'Capacity', 'Models & Permissions']);
});

// ---- rendered pages
let sql: Sql;
let app: ReturnType<typeof buildServer>;
const secrets: Record<string, string> = {};
const sessions = new Map<string, { cookie: string; csrf: string | undefined }>();
async function signIn(id: string) {
  if (sessions.has(id)) return sessions.get(id)!;
  const r = await app.inject({ method: 'POST', url: '/login', payload: `id=${id}&password=pw-${id}&code=${totp(secrets[id]!)}`, headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  assert.equal(r.statusCode, 303, `login ${id}`);
  const cookie = String(r.headers['set-cookie']).split(';')[0]!;
  const page = await app.inject({ method: 'GET', url: '/overview', headers: { cookie } });
  const s = { cookie, csrf: page.body.match(/name="csrf" value="([^"]+)"/)?.[1] };
  sessions.set(id, s);
  return s;
}
let decisionId = '';

before(async () => {
  sql = await freshDb();
  app = buildServer(sql);
  for (const [id, role] of [['founder', 'founder'], ['acct', 'accountant'], ['view', 'viewer']] as const) secrets[id] = (await createUser(sql, id, role, `pw-${id}`)).secret;
  decisionId = await sql.begin((tx) => requestDecision(tx, { kind: 'spend', title: 'Raise the <b>model</b> budget', action: { tool: 'budget.raise', cents: 5000 }, impact: 'Spend rises by A$50 this month.', evidence: [{ note: 'e' }], requestedBy: 'fin.lead' }));
});
after(async () => { await app.close(); await sql.end(); });

test('Command Centre pages are founder-only', async () => {
  for (const id of ['acct', 'view']) {
    const { cookie } = await signIn(id);
    for (const url of ['/attention', '/workforce']) assert.equal((await app.inject({ method: 'GET', url, headers: { cookie } })).statusCode, 404, `${id} ${url}`);
  }
  assert.equal((await app.inject('/attention')).statusCode, 302);
});

test('attention: every tab renders; queue, escaped detail, CSRF actions, advisor link, selection in the URL', async () => {
  const { cookie, csrf } = await signIn('founder');
  for (const [tab] of ATTENTION_TABS) {
    const r = await app.inject({ method: 'GET', url: `/attention?tab=${tab}`, headers: { cookie } });
    assert.equal(r.statusCode, 200, tab); assert.match(r.body, /class="ctr-split"/);
  }
  const r = await app.inject({ method: 'GET', url: `/attention?tab=approvals&sel=${decisionId}`, headers: { cookie } });
  assert.match(r.body, /First because:/);
  assert.match(r.body, /aria-current="true"/);
  assert.doesNotMatch(r.body, /<b>model<\/b>/, 'titles are escaped');
  assert.match(r.body, /&lt;b&gt;model&lt;\/b&gt;/);
  assert.match(r.body, new RegExp(`action="/decisions/${decisionId}/approve"`));
  assert.ok(r.body.includes(`name="csrf" value="${csrf}"`));
  assert.match(r.body, /\/departments\/finance\?tab=advisor/);
  // An unknown selection falls back to the first item instead of failing.
  assert.equal((await app.inject({ method: 'GET', url: '/attention?tab=approvals&sel=nope', headers: { cookie } })).statusCode, 200);
});

test('attention: approving keeps proposal, authorisation and execution as separate lifecycle steps', async () => {
  const { cookie, csrf } = await signIn('founder');
  const bad = await app.inject({ method: 'POST', url: `/decisions/${decisionId}/approve`, payload: 'note=x', headers: { cookie, 'content-type': 'application/x-www-form-urlencoded' } });
  assert.equal(bad.statusCode, 403, 'no CSRF, no approval');
  const ok = await app.inject({ method: 'POST', url: `/decisions/${decisionId}/approve`, payload: `csrf=${csrf}&note=ok`, headers: { cookie, 'content-type': 'application/x-www-form-urlencoded' } });
  assert.equal(ok.statusCode, 303);
  const r = await app.inject({ method: 'GET', url: `/attention?tab=decisions&sel=${decisionId}`, headers: { cookie } });
  for (const step of ['Proposed', 'Authorised', 'Execution', 'Completion']) assert.match(r.body, new RegExp(`<strong>${step}</strong>`));
  const [a] = await sql<{ n: number }[]>`SELECT count(*)::int n FROM audit WHERE action = 'decision.decided' AND result = 'approved'`;
  assert.equal(a!.n, 1, 'approval is audited');
});

test('workforce: every tab renders from live state with explicit empty and gap states', async () => {
  const { cookie } = await signIn('founder');
  for (const [tab] of WORKFORCE_TABS) {
    const r = await app.inject({ method: 'GET', url: `/workforce?tab=${tab}`, headers: { cookie } });
    assert.equal(r.statusCode, 200, tab); assert.match(r.body, /<h1>/);
    if (tab === 'organisation') { assert.match(r.body, /data-ctr-org/); assert.match(r.body, /data-inspect/); }
    if (tab === 'live-activity') assert.match(r.body, /Nothing is running|Nothing is leased/);
    if (tab === 'capacity') assert.match(r.body, /idle is not spare capacity|No worker running|Spare capacity/);
    if (tab === 'models-and-permissions') { assert.match(r.body, /Change routing|Change tools/); assert.match(r.body, /name="csrf"/); }
  }
  const emp = await app.inject({ method: 'GET', url: '/workforce?tab=employees&state=unavailable', headers: { cookie } });
  assert.match(emp.body, /Configured role/); assert.match(emp.body, /Active process/);
});
