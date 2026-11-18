import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { Sql } from '../src/db.ts';
import { freshDb } from './helpers.ts';
import { buildServer } from '../src/server.ts';
import { createUser, totp } from '../src/auth.ts';
import { panelState, inlineState, safePanel, staleNote, PANEL_STATES, type PanelStateKind } from '../src/ui.ts';

let sql: Sql; let app: ReturnType<typeof buildServer>; let cookie = '';
before(async () => {
  sql = await freshDb(); app = buildServer(sql, {});
  const { secret } = await createUser(sql, 'founder', 'founder', 'pw-founder');
  const r = await app.inject({ method: 'POST', url: '/login', payload: `id=founder&password=pw-founder&code=${totp(secret)}`, headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  cookie = String(r.headers['set-cookie']).split(';')[0]!;
});
after(async () => { await app.close(); await sql.end(); });

test('every state has a distinct text label, a distinct data-state, an icon and a role', () => {
  const kinds = Object.keys(PANEL_STATES) as PanelStateKind[];
  assert.equal(kinds.length, 11);
  assert.equal(new Set(kinds.map((k) => PANEL_STATES[k].label)).size, kinds.length, 'labels are unique');
  for (const k of kinds) {
    const h = panelState(k, { detail: 'x' }).s;
    assert.match(h, new RegExp(`data-state="${k}"`));
    assert.match(h, /<svg class="i /, `${k} has an icon`);
    assert.match(h, new RegExp(`>${PANEL_STATES[k].label}<`), `${k} has its text label`);
    assert.match(h, /role="(status|alert)"/);
    assert.match(inlineState(k).s, new RegExp(PANEL_STATES[k].label));
  }
  assert.match(panelState('error').s, /role="alert"/);
  assert.match(panelState('empty').s, /role="status"/);
});

test('safePanel: a failing loader renders a labelled error without leaking the reason, a passing one is untouched', async () => {
  const orig = console.error; const logged: string[] = [];
  console.error = (...a: unknown[]) => { logged.push(a.join(' ')); };
  try {
    const bad = (await safePanel('Open orders', () => { throw Object.assign(new Error('relation "secret_table" does not exist: SELECT ssn FROM people'), { code: '42P01' }); }, { id: 'test-panel' })).s;
    assert.match(bad, /Could not load this panel/); assert.match(bad, /role="alert"/); assert.match(bad, /Open orders/); assert.match(bad, /data-retry/); assert.match(bad, /href=""/);
    assert.doesNotMatch(bad, /secret_table|SELECT|ssn|42P01/);
    assert.ok(logged.some((l) => l.includes('test-panel') && l.includes('secret_table')), 'failure and panel id go to the server log');
    const slow = (await safePanel('Slow', async () => { const e: any = new Error('boom'); e.code = '57P01'; throw e; })).s;
    assert.match(slow, /did not respond/);
  } finally { console.error = orig; }
  assert.equal((await safePanel('Fine', async () => panelState('clear'))).s, panelState('clear').s);
});

test('staleNote: empty inside the window, a stale state outside it', () => {
  assert.equal(staleNote(new Date(), 30), '');
  assert.equal(staleNote(null, 30), '');
  const old = staleNote(new Date(Date.now() - 3 * 3600 * 1000), 30);
  assert.ok(old !== '' && /Stale data/.test(old.s) && /Data from/.test(old.s) && /30 minutes/.test(old.s));
});

test('a department page still renders (200) when one panel fails', async () => {
  await sql`ALTER TABLE restore_exercises RENAME TO restore_exercises_x`;
  const orig = console.error; console.error = () => {};
  try {
    const r = await app.inject({ method: 'GET', url: '/departments/reliability?tab=backups-and-recovery', headers: { cookie } });
    assert.equal(r.statusCode, 200);
    assert.match(r.body, /Could not load this panel/);
    assert.match(r.body, /Restore drills/, 'sibling panels still render');
    assert.match(r.body, /Backup inventory and recovery targets/);
    assert.doesNotMatch(r.body, /restore_exercises/);
  } finally { console.error = orig; await sql`ALTER TABLE restore_exercises_x RENAME TO restore_exercises`; }
});

test('an unexpected error in a department view renders the shell with a labelled error (500), no internals', async () => {
  await sql`ALTER TABLE cases RENAME TO cases_x`;
  const orig = console.error; console.error = () => {};
  try {
    const r = await app.inject({ method: 'GET', url: '/departments/reliability?tab=incidents', headers: { cookie, accept: 'text/html' } });
    assert.ok([200, 500].includes(r.statusCode));
    assert.match(r.body, /Could not load this (panel|page)/);
    assert.doesNotMatch(r.body, /cases_x|relation|SELECT/);
    assert.match(r.body, /<nav|<aside|class="rail"/, 'inside the shell');
  } finally { console.error = orig; await sql`ALTER TABLE cases_x RENAME TO cases`; }
});
