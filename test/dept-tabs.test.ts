import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { Sql } from '../src/db.ts';
import { freshDb } from './helpers.ts';
import { buildServer } from '../src/server.ts';
import { createUser, totp } from '../src/auth.ts';
import { DEPT_TABS, slug } from '../src/nav.ts';

let sql: Sql; let app: ReturnType<typeof buildServer>; let cookie = '';
before(async () => {
  sql = await freshDb(); app = buildServer(sql, {});
  const { secret } = await createUser(sql, 'founder', 'founder', 'pw-founder');
  const r = await app.inject({ method: 'POST', url: '/login', payload: `id=founder&password=pw-founder&code=${totp(secret)}`, headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  cookie = String(r.headers['set-cookie']).split(';')[0]!;
});
after(async () => { await app.close(); await sql.end(); });

/** Every specified tab gets a real screen from its department module; only the Advisor tab may use the generic body. */
test('no department tab falls back to the generic awaiting-backend panel', async () => {
  const fallbacks: string[] = [];
  for (const [d, tabs] of Object.entries(DEPT_TABS)) for (const t of tabs) {
    if (t === 'Overview' || t === 'Advisor') continue;
    const r = await app.inject({ method: 'GET', url: `/departments/${d}?tab=${slug(t)}`, headers: { cookie } });
    assert.equal(r.statusCode, 200, `${d} ${t}`);
    if (/data-region="awaiting"/.test(r.body)) fallbacks.push(`${d}/${slug(t)}`);
  }
  assert.deepEqual(fallbacks, [], 'tabs still on the generic placeholder (slug mismatch or unbuilt)');
});
