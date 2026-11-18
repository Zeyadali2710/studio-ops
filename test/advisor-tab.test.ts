import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { Sql } from '../src/db.ts';
import { freshDb } from './helpers.ts';
import { buildServer } from '../src/server.ts';
import { createUser, totp } from '../src/auth.ts';
import { openCase } from '../src/cases.ts';
import { DEPARTMENTS } from '../src/org.ts';
import { parseCommand, parseRef, recordFacts } from '../src/advisor.ts';

let sql: Sql; let app: ReturnType<typeof buildServer>; let cookie = ''; let caseId = ''; let restrictedId = '';
before(async () => {
  sql = await freshDb(); app = buildServer(sql, {});
  const { secret } = await createUser(sql, 'founder', 'founder', 'pw-founder');
  const r = await app.inject({ method: 'POST', url: '/login', payload: `id=founder&password=pw-founder&code=${totp(secret)}`, headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  cookie = String(r.headers['set-cookie']).split(';')[0]!;
  const open = (ext: string, title: string, sensitivity: string) => sql.begin((tx) => openCase(tx, { kind: 'incident', source: 't', sourceExternalId: ext, department: 'reliability', owner: 'rel.incident_coord', title, severity: 'P2', sensitivity, actor: 't' } as never));
  await open('adv-1', 'Checkout latency spike', 'internal');
  caseId = (await sql<{ id: string }[]>`SELECT id FROM cases WHERE source_external_id = 'adv-1'`)[0]!.id;
  await open('adv-2', 'Jane Citizen card leak', 'restricted');
  restrictedId = (await sql<{ id: string }[]>`SELECT id FROM cases WHERE source_external_id = 'adv-2'`)[0]!.id;
});
after(async () => { await app.close(); await sql.end(); });

test('every department has a dedicated advisor tab without a docked duplicate thread', async () => {
  for (const d of DEPARTMENTS) for (const t of ['advisor', 'chat']) {
    const r = await app.inject({ method: 'GET', url: `/departments/${d.id}?tab=${t}`, headers: { cookie } });
    assert.equal(r.statusCode, 200, `${d.id} ${t}`);
    assert.match(r.body, /data-region="advisor"/);
    assert.equal((r.body.match(/data-region="chat"/g) ?? []).length, 1, 'one thread only');
    assert.match(r.body, /Recent proposals/); assert.match(r.body, /What I can reference/);
  }
});

test('suggested questions and references come from real rows', async () => {
  const r = await app.inject({ method: 'GET', url: '/departments/reliability?tab=advisor', headers: { cookie } });
  assert.match(r.body, /Checkout latency spike|Jane Citizen/);
});

test('ref context is stored on the chat message and facts resolve', async () => {
  const page = await app.inject({ method: 'GET', url: `/departments/reliability?tab=advisor&ref=case:${caseId}`, headers: { cookie } });
  assert.match(page.body, new RegExp(`name="ref" value="case:${caseId}"`));
  const csrf = page.body.match(/name="csrf" value="([^"]+)"/)![1]!;
  const p = await app.inject({ method: 'POST', url: '/departments/reliability/chat', headers: { cookie, 'content-type': 'application/x-www-form-urlencoded' }, payload: `csrf=${csrf}&body=${encodeURIComponent('Why is this open?')}&ref=case:${caseId}` });
  assert.ok(p.statusCode < 400);
  const [m] = await sql<{ context: { kind: string; id: string } }[]>`SELECT context FROM chat_messages WHERE body = 'Why is this open?'`;
  assert.deepEqual(m!.context, { kind: 'case', id: caseId });
  assert.match((await recordFacts(sql, { kind: 'case', id: caseId }, 'founder'))!, /Checkout latency spike/);
});

test('restricted case facts are masked for non-founders; bad refs are ignored', async () => {
  assert.match((await recordFacts(sql, { kind: 'case', id: restrictedId }, 'viewer'))!, /restricted/);
  assert.doesNotMatch((await recordFacts(sql, { kind: 'case', id: restrictedId }, 'viewer'))!, /Jane/);
  assert.equal(parseRef('case:nope'), null); assert.equal(parseRef("case:1' OR 1=1"), null);
});

test('context does not change command parsing', () => {
  assert.equal(parseCommand('pause growth')?.op, 'pause');
});
