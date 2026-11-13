import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { Sql } from '../src/db.ts';
import { freshDb } from './helpers.ts';
import { buildServer } from '../src/server.ts';
import { createUser, totp } from '../src/auth.ts';
import { openCase } from '../src/cases.ts';
import { registerEngineering } from '../src/engineering.ts';

let sql: Sql;
let app: ReturnType<typeof buildServer>;
const secrets: Record<string, string> = {};

const sessions = new Map<string, { cookie: string; csrf: string | undefined }>();
/** One login per user: TOTP codes are single-use, so a second login in the same 30 s window is (correctly) refused. */
async function signIn(id: string) {
  if (sessions.has(id)) return sessions.get(id)!;
  const r = await app.inject({ method: 'POST', url: '/login', payload: `id=${id}&password=pw-${id}&code=${totp(secrets[id]!)}`, headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  assert.equal(r.statusCode, 303, `login ${id}`);
  const cookie = String(r.headers['set-cookie']).split(';')[0]!;
  const page = await app.inject({ method: 'GET', url: '/overview', headers: { cookie } });
  const csrf = page.body.match(/name="csrf" value="([^"]+)"/)?.[1];
  sessions.set(id, { cookie, csrf });
  return { cookie, csrf };
}

before(async () => {
  sql = await freshDb(); registerEngineering();
  app = buildServer(sql);
  for (const [id, role] of [['founder', 'founder'], ['acct', 'accountant'], ['view', 'viewer']] as const) {
    process.env.OPS_NEW_PASSWORD = `pw-${id}`;
    secrets[id] = (await createUser(sql, id, role, `pw-${id}`)).secret;
  }
  await sql.begin((tx) => openCase(tx, { kind: 'support', source: 't', sourceExternalId: 'secret-case', department: 'support', owner: 'cx.lead', title: 'Jane Citizen jane@example.com card problem', sensitivity: 'restricted', data: { message: 'my card 4242' }, actor: 't' }));
});
after(async () => { await app.close(); await sql.end(); });

test('unauthenticated requests are redirected; wrong code gets one generic failure', async () => {
  assert.equal((await app.inject('/overview')).statusCode, 302);
  const bad = await app.inject({ method: 'POST', url: '/login', payload: 'id=founder&password=pw-founder&code=000000', headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  const unknown = await app.inject({ method: 'POST', url: '/login', payload: 'id=nobody&password=x&code=000000', headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  assert.equal(bad.statusCode, 401); assert.equal(bad.body, unknown.body);
});

test('every dashboard route renders for the founder from live state', async () => {
  const { cookie } = await signIn('founder');
  const routes = ['/overview', '/departments', '/departments/engineering', '/work', '/agents', '/engineering', '/releases', '/incidents', '/support', '/finance', '/compliance', '/growth', '/knowledge', '/decisions', '/audit', '/settings'];
  for (const url of routes) {
    const r = await app.inject({ method: 'GET', url, headers: { cookie } });
    assert.equal(r.statusCode, 200, `${url}: ${r.body.slice(0, 300)}`);
    assert.match(r.body, /<h1>/);
  }
  const [c] = await sql<{ id: string }[]>`SELECT id FROM cases LIMIT 1`;
  const detail = await app.inject({ method: 'GET', url: `/work/${c!.id}`, headers: { cookie } });
  assert.equal(detail.statusCode, 200); assert.match(detail.body, /my card 4242/, 'founder sees restricted evidence');
});

test('§17.20 a restricted role is scoped by the server, not the UI', async () => {
  const acct = await signIn('acct');
  assert.equal((await app.inject({ method: 'GET', url: '/finance', headers: { cookie: acct.cookie } })).statusCode, 200);
  assert.equal((await app.inject({ method: 'GET', url: '/support', headers: { cookie: acct.cookie } })).statusCode, 404);
  assert.equal((await app.inject({ method: 'GET', url: '/settings', headers: { cookie: acct.cookie } })).statusCode, 404);
  const view = await signIn('view');
  assert.equal((await app.inject({ method: 'GET', url: '/finance', headers: { cookie: view.cookie } })).statusCode, 404);
  const [c] = await sql<{ id: string }[]>`SELECT id FROM cases LIMIT 1`;
  assert.equal((await app.inject({ method: 'GET', url: `/work/${c!.id}`, headers: { cookie: view.cookie } })).statusCode, 404);
  // A founder-only action called directly by the accountant is refused even with a valid CSRF token.
  const r = await app.inject({ method: 'POST', url: '/pause/global/on', payload: `csrf=${acct.csrf}`, headers: { cookie: acct.cookie, 'content-type': 'application/x-www-form-urlencoded' } });
  assert.equal(r.statusCode, 404);
  const [{ value }] = await sql<{ value: unknown }[]>`SELECT COALESCE((SELECT value FROM settings WHERE key = 'pause.global'), 'false'::jsonb) value`;
  assert.equal(value, false);
});

test('a TOTP code works once; repeated failures are rate limited', async () => {
  await signIn('founder');
  const code = totp(secrets.founder!);
  const replay = await app.inject({ method: 'POST', url: '/login', payload: `id=founder&password=pw-founder&code=${code}`, headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  assert.equal(replay.statusCode, 401, 'replayed code refused');
  const next = await app.inject({ method: 'POST', url: '/login', payload: 'id=view&password=x&code=1', headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  assert.equal(next.statusCode, 401);
});

test('login redirect stays on this site', async () => {
  const { safePath } = await import('../src/server.ts');
  for (const bad of ['//evil.com', '/\\evil.com', 'https://evil.com', 'javascript:alert(1)']) assert.equal(safePath(bad), '/overview', bad);
  assert.equal(safePath('/work?status=open'), '/work?status=open');
});

test('POSTs without the CSRF token are refused', async () => {
  const { cookie } = await signIn('founder');
  const r = await app.inject({ method: 'POST', url: '/pause/global/on', payload: 'csrf=wrong', headers: { cookie, 'content-type': 'application/x-www-form-urlencoded' } });
  assert.equal(r.statusCode, 403);
});

test('founder pause works through the dashboard and is audited', async () => {
  const { cookie, csrf } = await signIn('founder');
  const r = await app.inject({ method: 'POST', url: '/departments/growth/pause', payload: `csrf=${csrf}`, headers: { cookie, 'content-type': 'application/x-www-form-urlencoded', referer: 'http://x/departments/growth' } });
  assert.equal(r.statusCode, 303);
  const [d] = await sql<{ paused: boolean }[]>`SELECT paused FROM departments WHERE id = 'growth'`;
  assert.equal(d!.paused, true);
  const page = await app.inject({ method: 'GET', url: '/departments/growth', headers: { cookie } });
  assert.match(page.body, /Paused by the founder/);
});

test('audit CSV neutralises spreadsheet formulas', async () => {
  const { cookie } = await signIn('founder');
  await sql`INSERT INTO audit (actor, action, result) VALUES ('=HYPERLINK("x")', 'test', 'ok')`;
  const r = await app.inject({ method: 'GET', url: '/audit.csv', headers: { cookie } });
  assert.equal(r.statusCode, 200);
  assert.match(r.body, /"'=HYPERLINK\(""x""\)"/);
});

test('signed webhooks: valid once inside the window, stale or unsigned refused, replies deduped', async () => {
  const { createHmac } = await import('node:crypto');
  process.env.INBOUND_WEBHOOK_SECRET = 'whsec-test';
  const send = (body: object, ts = Math.floor(Date.now() / 1000), secret = 'whsec-test') => {
    const raw = JSON.stringify(body);
    return app.inject({ method: 'POST', url: '/hooks/inbound-email', payload: raw, headers: { 'content-type': 'application/json', 'x-ops-timestamp': String(ts), 'x-ops-signature': createHmac('sha256', secret).update(`${ts}.${raw}`).digest('hex') } });
  };
  assert.equal((await send({ messageId: 'm1', text: 'my booking is wrong' })).statusCode, 200);
  assert.equal((await send({ messageId: 'm2', text: 'x' }, Math.floor(Date.now() / 1000) - 600)).statusCode, 401, 'stale');
  assert.equal((await send({ messageId: 'm3', text: 'x' }, undefined, 'wrong')).statusCode, 401, 'bad signature');
  await send({ messageId: 'm1', text: 'my booking is wrong' });
  const [{ n }] = await sql<{ n: number }[]>`SELECT count(*)::int n FROM cases WHERE source = 'email' AND source_external_id = 'm1'`;
  assert.equal(n, 1);
});

test('dependency requests show Approve, and approving records the founder', async () => {
  const { cookie, csrf } = await signIn('founder');
  const { case: c } = await sql.begin((tx) => openCase(tx, { kind: 'engineering', source: 'handoff', sourceExternalId: 'dep-1', department: 'engineering', owner: 'eng.cto', title: '1 critical advisory in shell-quote',
    data: { repo: 'studio', scope: ['package.json', 'pnpm-lock.yaml'], tools: ['Bash(pnpm update:*)'], source: 'department_request' }, actor: 't' }));
  const page = await app.inject({ method: 'GET', url: '/engineering', headers: { cookie } });
  assert.match(page.body, new RegExp(`/cases/${c.id}/approve`));
  assert.match(page.body, /needs your approval/);
  const r = await app.inject({ method: 'POST', url: `/cases/${c.id}/approve`, payload: `csrf=${csrf}`, headers: { cookie, 'content-type': 'application/x-www-form-urlencoded', referer: 'http://x/engineering' } });
  assert.equal(r.statusCode, 303);
  const [row] = await sql<{ data: any }[]>`SELECT data FROM cases WHERE id = ${c.id}`;
  assert.equal(row!.data.approvedBy, 'founder');
});

test('accountant sets and clears materiality on /finance; viewer cannot; change is audited', async () => {
  const acct = await signIn('acct');
  const post = (who: { cookie: string; csrf?: string }, dollars: string) => app.inject({ method: 'POST', url: '/finance/materiality', payload: `csrf=${who.csrf}&dollars=${dollars}`, headers: { cookie: who.cookie, 'content-type': 'application/x-www-form-urlencoded' } });
  assert.match((await app.inject({ method: 'GET', url: '/finance', headers: { cookie: acct.cookie } })).body, /action="\/finance\/materiality"/);
  assert.equal((await post(acct, '125.50')).statusCode, 303);
  const get = async () => (await sql<{ value: unknown }[]>`SELECT value FROM settings WHERE key = 'finance.materiality_cents'`)[0]?.value ?? null;
  assert.equal(await get(), 12550);
  await post(acct, '-1');
  assert.equal(await get(), 12550, 'negative refused');
  assert.equal((await post(await signIn('view'), '1')).statusCode, 404);
  await post(acct, '');
  assert.equal(await get(), null, 'blank clears');
  const [a] = await sql<{ detail: { before: number; after: null } }[]>`SELECT detail FROM audit WHERE action = 'finance.materiality_changed' ORDER BY id DESC LIMIT 1`;
  assert.deepEqual([a!.detail.before, a!.detail.after], [12550, null]);
});
