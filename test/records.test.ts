import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { Sql } from '../src/db.ts';
import { freshDb } from './helpers.ts';
import { buildServer } from '../src/server.ts';
import { createUser, totp } from '../src/auth.ts';
import { openCase } from '../src/cases.ts';
import { recordPanes } from '../src/records.ts';

let sql: Sql;
let app: ReturnType<typeof buildServer>;
const secrets: Record<string, string> = {};
const sessions = new Map<string, string>();
async function signIn(id: string) {
  if (sessions.has(id)) return sessions.get(id)!;
  const r = await app.inject({ method: 'POST', url: '/login', payload: `id=${id}&password=pw-${id}&code=${totp(secrets[id]!)}`, headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  assert.equal(r.statusCode, 303, `login ${id}`);
  const cookie = String(r.headers['set-cookie']).split(';')[0]!;
  sessions.set(id, cookie);
  return cookie;
}
const get = async (url: string, cookie?: string, partial = false) => app.inject({ method: 'GET', url, headers: { ...(cookie ? { cookie } : {}), ...(partial ? { 'x-partial': '1' } : {}) } });
const PANES = ['summary', 'conversation', 'activity', 'evidence', 'technical'];
const hasPanes = (body: string) => PANES.forEach((k) => { assert.match(body, new RegExp(`data-pane-tab="${k}"`)); assert.match(body, new RegExp(`data-pane="${k}"`)); });

before(async () => {
  sql = await freshDb(); app = buildServer(sql);
  for (const [id, role] of [['founder', 'founder'], ['acct', 'accountant'], ['view', 'viewer']] as const) { process.env.OPS_NEW_PASSWORD = `pw-${id}`; secrets[id] = (await createUser(sql, id, role, `pw-${id}`)).secret; }
  await sql.begin((tx) => openCase(tx, { kind: 'incident', source: 't', sourceExternalId: 'rec-restricted', department: 'reliability', owner: 'rel.incident_coord', title: 'Jane Citizen card leak', severity: 'P1', sensitivity: 'restricted', actor: 't' }));
});
after(async () => { await app.close(); await sql.end(); });

test('recordPanes renders the five tabs and panes, escapes content, and carries the record marker', () => {
  const out = recordPanes({ summary: '<b>x</b>', conversation: 'c', activity: 'a', evidence: 'e', technical: 't' }, { kind: 'Policy', key: 'policy:1', dept: 'finance' }).s;
  hasPanes(out); assert.match(out, /data-record="Policy"/); assert.match(out, /data-record-key="policy:1"/); assert.doesNotMatch(out, /<b>x<\/b>/);
});

test('agent, department, policy and decision records use the five-pane pattern and load as drawer partials', async () => {
  const cookie = await signIn('founder');
  const [pol] = await sql<{ id: string }[]>`SELECT id FROM policies LIMIT 1`;
  const [dec] = await sql<{ id: string }[]>`INSERT INTO decisions (kind, title, proposed_action, action_digest, impact, requested_by, expires_at) VALUES ('spend', 'Raise the model budget', '{}', 'd', 'Adds A$10', 'eng.cto', now() + interval '1 day') RETURNING id`;
  const urls = ['/agents/eng.cto', `/decisions/${dec!.id}`, '/records/department/finance', ...(pol ? [`/records/policy/${pol.id}`] : [])];
  for (const u of urls) for (const partial of [false, true]) { const r = await get(u, cookie, partial); assert.equal(r.statusCode, 200, u); hasPanes(r.body); assert.match(r.body, /data-record="/, u); }
  assert.match((await get(`/decisions/${dec!.id}`, cookie, true)).body, /data-chat="executive"|data-chat="engineering"/, 'conversation tab embeds the advisor composer');
  assert.equal((await get('/decisions/00000000-0000-0000-0000-000000000000', cookie)).statusCode, 404);
  assert.equal((await get('/records/department/nope', cookie)).statusCode, 404);
});

test('chart records rebuild from rows, validate their inputs and say so when a period is empty', async () => {
  const cookie = await signIn('founder');
  const today = new Date().toISOString().slice(0, 10);
  const from30 = new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10);
  const ok = await get(`/records/chart?series=cases-opened&from=${from30}&to=${today}&dept=reliability`, cookie, true);
  assert.equal(ok.statusCode, 200); hasPanes(ok.body); assert.match(ok.body, /Cases opened/);
  const empty = await get('/records/chart?series=decisions&from=1999-01-01&to=1999-01-02', cookie, true);
  assert.match(empty.body, /Nothing recorded for this period/);
  for (const bad of ['', '?series=nope&from=2026-01-01', '?series=spend', '?series=spend&from=2026-02-01&to=2026-01-01', '?series=spend&from=2020-01-01&to=2026-01-01', '?series=spend&from=2026-01-01&dept=bogus', '?series=spend&from=2026-01-01&series=x'])
    assert.equal((await get(`/records/chart${bad}`, cookie)).statusCode, 404, bad);
});

test('records, attention list and search stay founder-only and never leak restricted titles', async () => {
  const founder = await signIn('founder');
  for (const who of ['view', 'acct']) {
    const c = await signIn(who);
    for (const u of ['/agents/eng.cto', '/decisions/00000000-0000-0000-0000-000000000000', '/records/department/finance', '/records/policy/00000000-0000-0000-0000-000000000000', '/records/chart?series=spend&from=2026-01-01', '/attention.json', '/search.json?q=card'])
      for (const partial of [false, true]) { const r = await get(u, c, partial); assert.equal(r.statusCode, 404, `${who} ${u}`); if (partial && !u.includes('.json')) assert.equal(r.body, ''); }
    assert.doesNotMatch((await get('/overview', c)).body, /data-notify/, `${who} gets no notifications popover`);
    assert.doesNotMatch((await get('/overview', c)).body, /class="count" aria-hidden="true"/, `${who} sees no attention count`);
  }
  assert.equal((await get('/attention.json')).statusCode, 404);
  const att = JSON.parse((await get('/attention.json', founder)).body);
  assert.ok(att.total >= 1 && att.items.every((i: any) => i.label && i.href.startsWith('/')), 'items link to exact records');
  assert.match((await get('/overview', founder)).body, /data-notify/);
  const hits = JSON.parse((await get('/search.json?q=Jane', founder)).body);
  assert.ok(hits.every((h: any) => typeof h.href === 'string' && h.href.startsWith('/')));
});

test('the environment slot appears only when the demonstration adapter is on', async () => {
  const cookie = await signIn('founder');
  const prev = process.env.OPS_DEMO_UI;
  try {
    delete process.env.OPS_DEMO_UI; assert.doesNotMatch((await get('/overview', cookie)).body, /id="env-slot"/);
    process.env.OPS_DEMO_UI = '1'; assert.match((await get('/overview', cookie)).body, /id="env-slot"[^>]*>Demonstration data</);
  } finally { if (prev === undefined) delete process.env.OPS_DEMO_UI; else process.env.OPS_DEMO_UI = prev; }
});
