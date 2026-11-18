import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { Sql } from '../src/db.ts';
import { freshDb } from './helpers.ts';
import { openCase } from '../src/cases.ts';
import { canOpen, type Role, type Session } from '../src/auth.ts';
import { searchGrouped, searchAll, searchIntents, sydneyRange, sydneyDay } from '../src/records.ts';

let sql: Sql;
const as = (role: Role): Session => ({ userId: role, role, csrf: 'x' });
const flat = (g: { items: { label: string; href: string; hint: string }[] }[]) => g.flatMap((x) => x.items);
const NOW = new Date('2026-11-18T01:00:00Z'); // 12:00 Sydney on Wed 18 Nov (UTC+11)

before(async () => {
  sql = await freshDb();
  const mk = (id: string, o: Record<string, unknown>) => sql.begin((tx) => openCase(tx, { kind: 'engineering', source: 't', sourceExternalId: id, department: 'engineering', owner: 'eng.cto', title: 'x', actor: 't', ...o } as never));
  await mk('s1', { title: 'Zebrafish launch checklist' });
  await mk('s2', { title: 'Zebrafish card leak', kind: 'incident', department: 'reliability', owner: 'rel.incident_coord', severity: 'P1', sensitivity: 'restricted' });
  await mk('s3', { title: 'Zebrafish payment outage', kind: 'incident', department: 'reliability', owner: 'rel.incident_coord', severity: 'P2' });
  await sql`INSERT INTO document_register (ref, title, owner, access_class, created_by) VALUES ('zeb-pub', 'Zebrafish public notice', 'lc.lead', 'public', 't'), ('zeb-legal', 'Zebrafish legal memo', 'lc.lead', 'legal_only', 't'), ('zeb-founder', 'Zebrafish founder memo', 'lc.lead', 'founder_only', 't')`;
  await sql`INSERT INTO chat_messages (department, author, body) VALUES ('engineering', 'founder', 'Zebrafish status please')`;
});
after(async () => { await sql.end(); });

test('sydney date maths: yesterday, this week, last week, around the UTC date boundary', () => {
  assert.equal(sydneyDay(0, NOW), '2026-11-18');
  assert.deepEqual(sydneyRange('what did we spend yesterday', NOW), { from: '2026-11-17', to: '2026-11-17', label: 'yesterday' });
  assert.equal(sydneyRange('spend this week', NOW).from, '2026-11-16');
  assert.deepEqual([sydneyRange('spend last week', NOW).from, sydneyRange('spend last week', NOW).to], ['2026-11-09', '2026-11-15']);
  const lateUtc = new Date('2026-11-17T23:30:00Z'); // already 18 Nov in Sydney
  assert.equal(sydneyRange('spend today', lateUtc).from, '2026-11-18');
  assert.equal(sydneyRange('spend', NOW).from, '2026-11-12');
});

test('intent rules map plain phrases to the pages they say they open', () => {
  const href = (p: string) => searchIntents(p, NOW).map((i) => i.href);
  assert.ok(href('Why is the app launch delayed?').includes('/departments/engineering?tab=roadmap'));
  assert.ok(href('Why is the app launch delayed?').includes('/departments/executive?tab=objectives'));
  assert.ok(href('Show what the engineering agents are working on').includes('/departments/engineering?tab=advisor'));
  assert.ok(href('Show what the engineering agents are working on').includes('/workforce?tab=live-activity'));
  assert.deepEqual(href('What did we spend yesterday?'), ['/records/chart?series=spend&from=2026-11-17&to=2026-11-17']);
  assert.ok(href('engineering spend today')[0]!.endsWith('&dept=engineering'));
  for (const [p, h] of [['any blocked work', '/attention'], ['incident', '/incidents'], ['approve this', '/attention?tab=decisions'], ['complaint', '/departments/complaints?tab=active-cases'], ['customer refund', '/departments/support?tab=tickets'], ['cash runway', '/departments/finance?tab=cash-flow'], ['next release', '/releases'], ['security', '/departments/security?tab=findings'], ['policy', '/departments/compliance?tab=policies']] as const)
    assert.ok(href(p).includes(h), `${p} -> ${h}`);
  assert.ok(searchIntents('What did we spend yesterday?', NOW).every((i) => i.hint.startsWith('Opens ')));
  assert.deepEqual(searchIntents('zebrafish', NOW), []);
});

test('founder gets Suggested first, then labelled groups of at most 5', async () => {
  const g = await searchGrouped(sql, as('founder'), 'Why is the zebrafish launch delayed?', NOW);
  assert.equal(g[0]!.label, 'Suggested');
  const labels = g.map((x) => x.label);
  for (const l of ['Work', 'Issues', 'Documents', 'Conversations']) assert.ok(labels.includes(l), l);
  assert.ok(g.every((x) => x.items.length <= 5 && x.items.every((i) => i.label && i.href.startsWith('/') && i.hint)));
  assert.ok(g.find((x) => x.label === 'Work')!.items.some((i) => i.label === 'Zebrafish launch checklist'));
  assert.ok(g.find((x) => x.label === 'Issues')!.items.some((i) => i.label === 'Zebrafish card leak'), 'founder sees restricted cases');
  assert.ok((await searchAll(sql, as('founder'), 'zebrafish')).every((h) => h.group && h.href));
  assert.ok(flat(await searchGrouped(sql, as('founder'), 'engineering agents', NOW)).some((i) => i.href === '/agents/eng.cto'));
});

test('other roles never see restricted titles, conversations or documents above their class', async () => {
  for (const role of ['accountant', 'legal', 'viewer'] as const) {
    const g = await searchGrouped(sql, as(role), 'zebrafish', NOW);
    const text = JSON.stringify(g);
    assert.doesNotMatch(text, /card leak/, role);
    assert.doesNotMatch(text, /founder memo/, role);
    assert.ok(!g.some((x) => x.label === 'Conversations' || x.label === 'Work' || x.label === 'Issues'), role);
    for (const i of flat(g)) assert.ok(canOpen(role, i.href.split(/[?#]/)[0]!), `${role} ${i.href}`);
  }
  assert.match(JSON.stringify(await searchGrouped(sql, as('legal'), 'zebrafish', NOW)), /legal memo/);
  assert.doesNotMatch(JSON.stringify(await searchGrouped(sql, as('legal'), 'zebrafish', NOW)), /founder memo/);
  assert.doesNotMatch(JSON.stringify(await searchGrouped(sql, as('accountant'), 'zebrafish', NOW)), /memo|public notice/, 'accountant has no documents page');
  // Intent links are filtered by the role's pages too.
  for (const role of ['accountant', 'legal', 'viewer'] as const)
    for (const i of flat(await searchGrouped(sql, as(role), 'what did we spend yesterday on cash and policy', NOW))) assert.ok(canOpen(role, i.href.split(/[?#]/)[0]!), `${role} ${i.href}`);
  assert.ok(flat(await searchGrouped(sql, as('accountant'), 'cash runway', NOW)).some((i) => i.href === '/finance'));
});

test('hostile input is bound, not built into SQL', async () => {
  for (const q of ["'; DROP TABLE cases; --", '%', '_', '\\']) await searchGrouped(sql, as('founder'), q, NOW);
  const [{ n }] = await sql<{ n: number }[]>`SELECT count(*)::int n FROM cases`;
  assert.ok(n >= 3);
});
