import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { Sql } from '../src/db.ts';
import { freshDb } from './helpers.ts';
import { buildServer } from '../src/server.ts';
import { createUser, totp } from '../src/auth.ts';
import { SETTINGS_TABS } from '../src/ui.ts';
import { settingsTabOf } from '../src/centre/settings.ts';

let sql: Sql;
let app: ReturnType<typeof buildServer>;
const secrets: Record<string, string> = {};
const sessions = new Map<string, { cookie: string; csrf: string | undefined }>();
async function signIn(id: string) {
  if (sessions.has(id)) return sessions.get(id)!;
  const r = await app.inject({ method: 'POST', url: '/login', payload: `id=${id}&password=pw-${id}&code=${totp(secrets[id]!)}`, headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  assert.equal(r.statusCode, 303, `login ${id}`);
  const cookie = String(r.headers['set-cookie']).split(';')[0]!;
  const csrf = (await app.inject({ method: 'GET', url: '/overview', headers: { cookie } })).body.match(/name="csrf" value="([^"]+)"/)?.[1];
  sessions.set(id, { cookie, csrf });
  return { cookie, csrf };
}
before(async () => {
  sql = await freshDb(); app = buildServer(sql);
  for (const [id, role] of [['founder', 'founder'], ['acct', 'accountant']] as const) { process.env.OPS_NEW_PASSWORD = `pw-${id}`; secrets[id] = (await createUser(sql, id, role, `pw-${id}`)).secret; }
});
after(async () => { await app.close(); await sql.end(); });
const get = async (who: string, url: string) => app.inject({ method: 'GET', url, headers: { cookie: (await signIn(who)).cookie } });

test('tab aliases keep every old ?tab= value working', () => {
  assert.deepEqual(['controls', 'integrations', 'routing', 'policies', 'schedules', 'people', 'overview', 'nope'].map(settingsTabOf), ['budgets', 'integrations', 'ai-models', 'policies', 'schedules', 'permissions', 'general', 'general']);
  assert.deepEqual(SETTINGS_TABS.map(([id]) => id), ['general', 'permissions', 'ai-models', 'integrations', 'budgets', 'policies', 'schedules', 'emergency']);
});

test('every settings tab renders for the founder with its tab bar; old values and anchors resolve', async () => {
  for (const [id, name] of SETTINGS_TABS) {
    const r = await get('founder', `/settings?tab=${id}`);
    assert.equal(r.statusCode, 200, id);
    assert.match(r.body, new RegExp(`aria-current="page">${name.replace('&', '&amp;')}</a>`), `${id} is the current tab`);
  }
  for (const old of ['controls', 'integrations', 'routing', 'policies', 'schedules', 'people']) assert.equal((await get('founder', `/settings?tab=${old}`)).statusCode, 200, old);
  assert.match((await get('founder', '/settings?tab=emergency')).body, /id="emergency"/);
  assert.match((await get('founder', '/settings?tab=budgets')).body, /id="budgets"/);
});

test('emergency controls separate the four controls and keep every pause form', async () => {
  const b = (await get('founder', '/settings?tab=emergency')).body;
  for (const h of ['Pause new work', 'Stop active executions', 'Disable sensitive integrations', 'Restricted mode']) assert.match(b, new RegExp(h), h);
  for (const a of ['/pause/global/on', '/departments/engineering/pause']) assert.match(b, new RegExp(`action="${a}"`), a);
  assert.match(b, /action="\/integrations\/[\w-]+\/(pause|resume)"/);
  assert.match(b, /data-state="awaiting_backend"/, 'restricted mode is an honest awaiting-backend state');
  assert.match(b, /name="csrf"/);
});

test('settings stay founder-only; the accountant opens audit, not settings', async () => {
  assert.equal((await get('acct', '/settings')).statusCode, 404);
  assert.equal((await get('acct', '/settings?tab=emergency')).statusCode, 404);
  assert.equal((await get('acct', '/audit')).statusCode, 200);
});

test('permissions matrix reads the real access rules', async () => {
  const b = (await get('founder', '/settings?tab=permissions')).body;
  assert.match(b, /<th scope="row">Finance<\/th>/); assert.match(b, /<th scope="row">Settings and emergency controls<\/th>/);
  for (const view of ['agents', 'integrations']) assert.equal((await get('founder', `/settings?tab=permissions&view=${view}`)).statusCode, 200, view);
});

test('audit history is a timeline with filters, CSV export and founder-only masking', async () => {
  await sql`INSERT INTO audit (actor, action, result, policy, evidence_digest) VALUES ('founder', 'decision.approved', 'ok', 'test-policy', 'abcdef0123456789'), ('founder', 'security.scan', 'ok', NULL, NULL)`;
  const f = (await get('founder', '/audit')).body;
  assert.match(f, /class="au-entry/); assert.match(f, /test-policy/); assert.match(f, /Evidence digest recorded/); assert.match(f, /href="\/audit\.csv\?"/);
  assert.match(f, /security\.scan/, 'founder sees founder-only entries');
  const a = (await get('acct', '/audit')).body;
  assert.doesNotMatch(a, /security\.scan/, 'other roles never see them');
  assert.match((await get('founder', '/audit?action=decision&result=ok')).body, /href="\/audit\.csv\?action=decision&amp;result=ok"/);
  assert.match((await get('founder', '/audit?action=zzz-no-such')).body, /No entries match/);
});
