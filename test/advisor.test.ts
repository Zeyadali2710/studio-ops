import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { Sql } from '../src/db.ts';
import { setSetting } from '../src/db.ts';
import { freshDb } from './helpers.ts';
import { advisorContext, groundedAnswer, parseCommand, runCommand, registerAdvisor } from '../src/advisor.ts';
import { openCase } from '../src/cases.ts';
import { enqueue } from '../src/queue.ts';
import { drain } from '../tests/acceptance/harness.ts';

let sql: Sql;
before(async () => { sql = await freshDb(); registerAdvisor(); await setSetting(sql, 'repos', { studio: null }, 't'); });
after(async () => { await sql.end(); });

test('founder questions are answered from records with citations', async () => {
  await sql.begin((tx) => openCase(tx, { kind: 'complaint', source: 't', sourceExternalId: 'c1', department: 'complaints', owner: 'co.lead', title: 'Charged after cancelling', actor: 't' }));
  const c = await advisorContext(sql, 'executive');
  assert.match(groundedAnswer('Show unresolved customer complaints', c)!, /Charged after cancelling — open; next: none \[case:[0-9a-f]{8}\]/);
  assert.match(groundedAnswer('What is blocking launch?', c)!, /\[obligation:OBL-SERR\]/);
  assert.match(groundedAnswer('Why did costs increase?', c)!, /last 7 days/);
  assert.match(groundedAnswer("Prepare next week's priorities", c)!, /\[case:/);
});

test('an action request becomes a preview and runs only when confirmed', async () => {
  assert.equal(parseCommand('pause growth')?.op, 'pause');
  assert.equal(parseCommand('please do something vague'), null);
  const [m] = await sql<{ id: string }[]>`INSERT INTO chat_messages (department, author, body) VALUES ('executive', 'founder', 'pause growth') RETURNING id`;
  await enqueue(sql, { idemKey: `advisor:${m!.id}`, department: 'executive', kind: 'advisor.answer', role: 'exec.ceo_advisor', input: { question: 'pause growth' } });
  await drain(sql);
  const [preview] = await sql<{ id: string; command: any }[]>`SELECT id, command FROM chat_messages WHERE command IS NOT NULL`;
  assert.equal(preview!.command.state, 'proposed');
  assert.equal((await sql<{ paused: boolean }[]>`SELECT paused FROM departments WHERE id = 'growth'`)[0]!.paused, false, 'nothing happens before confirmation');
  assert.equal(await runCommand(sql, preview!.id, 'founder'), 'executed');
  assert.equal((await sql<{ paused: boolean }[]>`SELECT paused FROM departments WHERE id = 'growth'`)[0]!.paused, true);
  assert.equal(await runCommand(sql, preview!.id, 'founder'), 'no pending command', 'a preview runs once');
});
