// Written, not run (the lead runs the suite once). Pure checks first, then database-backed checks for the write paths.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { Sql } from '../src/db.ts';
import { freshDb } from './helpers.ts';
import { ROLES, KNOWN_TOOLS, effectiveTools, isReadOnlyTool } from '../src/org.ts';
import { runDueSchedules } from '../src/scheduler.ts';
import { authorize, decide, requestDecision, reserve, roleDaySpend } from '../src/policy.ts';
import { enqueue, claim } from '../src/queue.ts';
import { registerWorker } from '../src/supervisor.ts';
import { parseCadence, applySchedule, parseCap, parseGrant, parseAdditions, changeSchedule, schedDigest, setRestricted, setCap, setToolAdditions, additionsDigest, stopWork, setGrantMode, roleControls, additions } from '../src/centre/workforce-controls.ts';
import { revertChange, WfError } from '../src/centre/workforce-routes.ts';

// ---- pure
test('cadence form fields become scheduler cadences, and bad input is refused', () => {
  assert.deepEqual(parseCadence({ kind: 'every', minutes: '15' }), { ok: true, value: 'every:900' });
  assert.deepEqual(parseCadence({ kind: 'daily', time: '07:30' }), { ok: true, value: 'daily:07:30' });
  assert.deepEqual(parseCadence({ kind: 'weekly', day: '3', time: '09:00' }), { ok: true, value: 'weekly:3:09:00' });
  assert.deepEqual(parseCadence({ kind: 'monthly', dom: '28', time: '09:00' }), { ok: true, value: 'monthly:28:09:00' });
  for (const bad of [{ kind: 'every', minutes: '0' }, { kind: 'daily', time: '25:00' }, { kind: 'weekly', day: '8', time: '09:00' }, { kind: 'monthly', dom: '31', time: '09:00' }, { kind: 'hourly' }]) assert.equal(parseCadence(bad).ok, false);
});
test('schedule operations: each changes state, a repeat changes nothing', () => {
  const b = { paused: false, enabled: true, cadence: 'daily:07:00' };
  const p = applySchedule(b, 'pause'); assert.ok(p.ok && p.value.paused && p.value.enabled);
  assert.equal(applySchedule({ ...b, paused: true }, 'pause').ok, false);
  const d = applySchedule(b, 'disable'); assert.ok(d.ok && !d.value.enabled && !d.value.paused);
  const r = applySchedule(b, 'reschedule', 'daily:09:00'); assert.ok(r.ok && r.value.cadence === 'daily:09:00');
  assert.equal(applySchedule(b, 'reschedule', 'daily:07:00').ok, false);
  assert.notEqual(schedDigest(b), schedDigest({ ...b, paused: true }));
});
test('cap and grant parsing', () => {
  assert.deepEqual(parseCap('2.50'), { ok: true, value: 250 }); assert.deepEqual(parseCap(''), { ok: true, value: null }); assert.equal(parseCap('-1').ok, false); assert.equal(parseCap('abc').ok, false);
  assert.deepEqual(parseGrant('one_use'), { ok: true, value: { mode: 'one_use', hours: null } }); assert.deepEqual(parseGrant('t24'), { ok: true, value: { mode: 'timed', hours: 24 } });
  assert.equal(parseGrant('t0').ok, false); assert.equal(parseGrant('t999').ok, false); assert.equal(parseGrant('forever').ok, false);
});
test('effective tools: removals, known additions, restricted mode keeps read tools only', () => {
  const base = ['read.finance', 'report.write', 'case.create'];
  assert.deepEqual(effectiveTools(base, ['case.create'], [], false), ['read.finance', 'report.write']);
  assert.ok(effectiveTools(base, [], ['reply.send'], false).includes('reply.send'));
  assert.ok(!effectiveTools(base, [], ['not.a.tool'], false).includes('not.a.tool'), 'unknown tools are never added');
  assert.deepEqual(effectiveTools(base, [], ['reply.send'], true), ['read.finance']);
  assert.ok(isReadOnlyTool('read.repo') && !isReadOnlyTool('repo.write.owned'));
  const fin = ROLES.find((r) => r.id === 'fin.recon')!;
  const add = parseAdditions(fin.id, { 'add:reply.send': '1', 'add:read.finance': '1' });
  assert.ok(add.ok && add.value.join() === 'reply.send', 'a tool the role already has is not an addition');
  assert.ok(KNOWN_TOOLS.includes('reply.send'));
});

// ---- database
let sql: Sql;
before(async () => { sql = await freshDb(); });
after(async () => { await sql.end(); });
let k = 0; const idem = () => `test-${Date.now()}-${++k}-abcdef`;

test('a paused or disabled schedule does not fire; resume fires it; the override outlives seeding', async () => {
  const id = 'reliability.heartbeat'; // every:300, always due
  const [s0] = await sql<{ paused: boolean; enabled: boolean; cadence: string }[]>`SELECT paused, enabled, cadence FROM schedules WHERE id = ${id}`;
  const base = schedDigest({ paused: s0!.paused, enabled: s0!.enabled, cadence: s0!.cadence });
  assert.deepEqual(await changeSchedule(sql, 'founder', { id, op: 'pause', base, idem: 'pause-key-0001' }), { changed: true });
  assert.deepEqual(await changeSchedule(sql, 'founder', { id, op: 'pause', base, idem: 'pause-key-0001' }), { changed: false }, 'replayed key is a no-op');
  const noon = new Date();
  assert.ok(!(await runDueSchedules(sql, noon)).includes(id));
  const paused = schedDigest({ paused: true, enabled: true, cadence: s0!.cadence });
  await changeSchedule(sql, 'founder', { id, op: 'resume', base: paused, idem: idem() });
  assert.ok((await runDueSchedules(sql, noon)).includes(id));
  await assert.rejects(() => changeSchedule(sql, 'founder', { id, op: 'disable', base: 'stale', idem: idem() }), (e) => e instanceof WfError && e.code === 'stale');
  const cur = schedDigest({ paused: false, enabled: true, cadence: s0!.cadence });
  await changeSchedule(sql, 'founder', { id, op: 'reschedule', cadence: 'every:600', base: cur, idem: idem() });
  const [o] = await sql<{ cadence: string; cadence_override: string }[]>`SELECT cadence, cadence_override FROM schedules WHERE id = ${id}`;
  assert.equal(o!.cadence, s0!.cadence); assert.equal(o!.cadence_override, 'every:600');
  const [ch] = await sql<{ id: string }[]>`SELECT id FROM workforce_changes WHERE kind = 'schedule' ORDER BY id DESC LIMIT 1`;
  assert.deepEqual(await revertChange(sql, 'founder', ch!.id), { changed: true });
  assert.equal((await sql`SELECT 1 FROM schedules WHERE id = ${id} AND cadence_override IS NULL`).length, 1);
  assert.ok((await sql`SELECT 1 FROM audit WHERE action LIKE 'workforce.schedule.%'`).length >= 3);
});

test('restricted mode: the tool gate keeps read tools only and says why; it is revertible', async () => {
  const q = { role: 'fin.fpa', department: 'finance', env: 'production' };
  assert.ok((await authorize(sql, { ...q, tool: 'report.write' })).ok !== undefined);
  await setRestricted(sql, 'founder', { role: 'fin.fpa', restricted: true, base: 'false', idem: idem() });
  const w = await authorize(sql, { ...q, tool: 'report.write' });
  assert.ok(!w.ok && w.hard && /restricted mode/.test(w.reason));
  assert.ok((await authorize(sql, { ...q, tool: 'read.finance' })).ok !== undefined && !('hard' in (await authorize(sql, { ...q, tool: 'read.finance' }))));
  const [ch] = await sql<{ id: string }[]>`SELECT id FROM workforce_changes WHERE kind = 'restricted' ORDER BY id DESC LIMIT 1`;
  await revertChange(sql, 'founder', ch!.id);
  const again = await authorize(sql, { ...q, tool: 'report.write' });
  assert.ok(again.ok || !('hard' in again && again.hard));
});

test('adding a tool: only known tools, and the gate then reaches policy (never grants by itself)', async () => {
  await assert.rejects(() => setToolAdditions(sql, 'founder', { role: 'fin.fpa', added: ['made.up'], base: additionsDigest([]), idem: idem() }), (e) => e instanceof WfError && e.code === 'invalid');
  const before = await authorize(sql, { role: 'fin.fpa', department: 'finance', tool: 'campaign.schedule', env: 'production' });
  assert.ok(!before.ok && before.hard);
  await setToolAdditions(sql, 'founder', { role: 'fin.fpa', added: ['campaign.schedule'], base: additionsDigest([]), idem: idem() });
  assert.deepEqual((await additions(sql))['fin.fpa'], ['campaign.schedule']);
  const after = await authorize(sql, { role: 'fin.fpa', department: 'finance', tool: 'campaign.schedule', env: 'production' });
  assert.ok(after.ok || !after.hard, 'past the role check; policy decides');
});

test('per-role daily cap refuses and audits new reservations; surfaced as over cap', async () => {
  await registerWorker(sql, 'w-cap', 'department');
  const wo = await enqueue(sql, { idemKey: 'cap-wo-1', department: 'finance', kind: 'test.cap', role: 'fin.fpa', priority: 0 });
  assert.ok(await reserve(sql, 'finance', wo.id, 5), 'no cap yet');
  await setCap(sql, 'founder', { role: 'fin.fpa', capCents: 10, base: 'none', idem: idem() });
  assert.ok(await reserve(sql, 'finance', wo.id, 5), 'within the cap (5 + 5 = 10)');
  assert.equal(await reserve(sql, 'finance', wo.id, 1), null, 'over the cap');
  assert.equal((await sql`SELECT 1 FROM audit WHERE action = 'budget.role_cap_refused'`).length, 1);
  assert.equal((await roleDaySpend(sql, 'fin.fpa')).get('fin.fpa'), 10);
  const rc = (await roleControls(sql)).get('fin.fpa')!; assert.ok(rc.over && rc.capCents === 10);
  await assert.rejects(() => setCap(sql, 'founder', { role: 'fin.fpa', capCents: null, base: 'stale', idem: idem() }), (e) => e instanceof WfError && e.code === 'stale');
});

test('stop work cancels leased work without pausing the role, is audited and is not revertible', async () => {
  await registerWorker(sql, 'w-stop', 'department');
  await enqueue(sql, { idemKey: 'stop-wo-1', department: 'finance', kind: 'test.stop', role: 'fin.recon', priority: 0 });
  const l = await claim(sql, 'w-stop', { kinds: ['test.stop'] }); assert.ok(l);
  const key = idem();
  assert.deepEqual(await stopWork(sql, 'founder', { role: 'fin.recon', idem: key }), { changed: true });
  assert.deepEqual(await stopWork(sql, 'founder', { role: 'fin.recon', idem: key }), { changed: false });
  const [w] = await sql<{ cancel_requested: boolean; status: string }[]>`SELECT cancel_requested, status FROM work_orders WHERE id = ${l.wo.id}`;
  assert.ok(w!.cancel_requested); assert.equal(w!.status, 'leased', 'the worker releases the lease at its next check');
  assert.equal((await sql<{ paused: boolean }[]>`SELECT paused FROM roles WHERE id = 'fin.recon'`)[0]!.paused, false);
  assert.ok((await sql`SELECT 1 FROM audit WHERE action = 'workforce.stop' AND work_order_id = ${l.wo.id}`).length === 1);
  await assert.rejects(() => stopWork(sql, 'founder', { role: 'fin.fpa', idem: idem() }), (e) => e instanceof WfError && e.code === 'invalid');
  const [ch] = await sql<{ id: string }[]>`SELECT id FROM workforce_changes WHERE kind = 'stop' ORDER BY id DESC LIMIT 1`;
  await assert.rejects(() => revertChange(sql, 'founder', ch!.id), (e) => e instanceof WfError && e.code === 'invalid');
});

test('time-boxed approval: chosen while pending, only for policy_exception, window follows the grant', async () => {
  const mk = (kind: string, n: number) => requestDecision(sql, { kind, title: `t${n}`, action: { tool: 'x', n }, impact: 'i', evidence: [], requestedBy: 'fin.fpa' });
  const ex = await mk('policy_exception', 1); const rel = await mk('production_release', 2);
  await assert.rejects(() => setGrantMode(sql, 'founder', rel, { mode: 'timed', hours: 24 }), (e) => e instanceof WfError && e.code === 'invalid');
  assert.deepEqual(await setGrantMode(sql, 'founder', ex, { mode: 'timed', hours: 3 }), { changed: true });
  assert.deepEqual(await setGrantMode(sql, 'founder', ex, { mode: 'timed', hours: 3 }), { changed: false });
  await decide(sql, ex, 'founder', true, 'ok');
  const [d] = await sql<{ mins: number; grant_mode: string }[]>`SELECT extract(epoch FROM (expires_at - now()))/60 AS mins, grant_mode FROM decisions WHERE id = ${ex}`;
  assert.equal(d!.grant_mode, 'timed'); assert.ok(d!.mins > 170 && d!.mins <= 180);
  await assert.rejects(() => setGrantMode(sql, 'founder', ex, { mode: 'one_use', hours: null }), (e) => e instanceof WfError && e.code === 'invalid', 'cannot change after deciding');
  await decide(sql, rel, 'founder', true, 'ok');
  const [r] = await sql<{ mins: number }[]>`SELECT extract(epoch FROM (expires_at - now()))/60 AS mins FROM decisions WHERE id = ${rel}`;
  assert.ok(r!.mins > 1400, 'one-use approvals keep the 24 hour window');
});
