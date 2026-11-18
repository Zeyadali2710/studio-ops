import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { Sql } from '../src/db.ts';
import { getSetting } from '../src/db.ts';
import { freshDb } from './helpers.ts';
import { buildServer } from '../src/server.ts';
import { createUser, totp } from '../src/auth.ts';
import { ROLES } from '../src/org.ts';
import { DEFAULT_ROUTING } from '../src/agents.ts';
import { authorize } from '../src/policy.ts';
import { enqueue } from '../src/queue.ts';
import { openCase } from '../src/cases.ts';
import { parseRouting, parseTools, reassignTargets, routingDigest, toolsDigest, setToolRestriction, reassignCase, reassignWorkOrder, revertChange, WfError } from '../src/centre/workforce-routes.ts';

// ---- pure validation
test('routing parse: known providers only, no duplicates, at least one model', () => {
  assert.deepEqual(parseRouting('strong', { p1: 'claude-cli', m1: 'sonnet', p2: 'anthropic-api', m2: 'sonnet' }), { ok: true, value: [{ provider: 'claude-cli', model: 'sonnet' }, { provider: 'anthropic-api', model: 'sonnet' }] });
  assert.equal(parseRouting('strong', { p1: 'evil-api', m1: 'x' }).ok, false);
  assert.equal(parseRouting('strong', { p1: 'ollama', m1: 'bad model!' }).ok, false);
  assert.equal(parseRouting('strong', { p1: 'ollama', m1: 'a', p2: 'ollama', m2: 'a' }).ok, false);
  assert.equal(parseRouting('strong', {}).ok, false);
  assert.equal(parseRouting('rules', { p1: 'ollama', m1: 'a' }).ok, false, 'rules runs no model');
});

test('tool parse can only remove what org.ts gives the role', () => {
  const r = ROLES.find((x) => x.tools.length > 1)!;
  const keep = r.tools[0]!;
  const p = parseTools(r.id, { [`tool:${keep}`]: '1', 'tool:made.up': '1' });
  assert.ok(p.ok); assert.deepEqual(p.value, r.tools.filter((t) => t !== keep).sort());
  assert.equal(parseTools('no.such_role', {}).ok, false);
  assert.equal(toolsDigest(['b', 'a']), toolsDigest(['a', 'b']));
});

test('reassign targets stay in the department and worker kind', () => {
  for (const r of ROLES) for (const t of reassignTargets(r.id)) { assert.equal(ROLES.find((x) => x.id === t.id)!.dept, r.dept); assert.notEqual(t.id, r.id); }
});

// ---- database and HTTP
let sql: Sql; let app: ReturnType<typeof buildServer>; let cookie = ''; let csrf = '';
const dept = (() => { for (const d of new Set(ROLES.map((r) => r.dept))) { const rs = ROLES.filter((r) => r.dept === d); for (const a of rs) { const t = reassignTargets(a.id); if (t.length) return { a: a.id, b: t[0]!.id, d }; } } throw new Error('no pair'); })();

before(async () => {
  sql = await freshDb(); app = buildServer(sql);
  const { secret } = await createUser(sql, 'founder', 'founder', 'pw-founder');
  const r = await app.inject({ method: 'POST', url: '/login', payload: `id=founder&password=pw-founder&code=${totp(secret)}`, headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  cookie = String(r.headers['set-cookie']).split(';')[0]!;
  csrf = (await app.inject({ method: 'GET', url: '/overview', headers: { cookie } })).body.match(/name="csrf" value="([^"]+)"/)![1]!;
});
after(async () => { await app.close(); await sql.end(); });

const form = (o: Record<string, string>) => new URLSearchParams(o).toString();
const post = (url: string, o: Record<string, string>, withCsrf = true) => app.inject({ method: 'POST', url, headers: { cookie, 'content-type': 'application/x-www-form-urlencoded' }, payload: form(withCsrf ? { csrf, ...o } : o) });

test('routing change: CSRF, preview page, idempotent apply, stale refusal, revert', async () => {
  const cur = DEFAULT_ROUTING.strong!;
  const body = { tier: 'strong', base: routingDigest(cur), idem: 'route-0001-abcd', p1: 'anthropic-api', m1: 'sonnet', p2: 'claude-cli', m2: 'sonnet' };
  assert.equal((await post('/workforce/routing', body, false)).statusCode, 403);
  const pv = await app.inject({ method: 'GET', url: '/workforce?tab=models-and-permissions&edit=tier:strong&preview=1&p1=anthropic-api&m1=sonnet&p2=claude-cli&m2=sonnet', headers: { cookie } });
  assert.match(pv.body, /Before:/); assert.match(pv.body, /After:/); assert.match(pv.body, /action="\/workforce\/routing"/);
  const r1 = await post('/workforce/routing', body); assert.equal(r1.statusCode, 303); assert.match(String(r1.headers.location), /wf=done/);
  assert.equal((await getSetting<Record<string, any[]>>(sql, 'routing', DEFAULT_ROUTING)).strong![0].provider, 'anthropic-api');
  assert.match(String((await post('/workforce/routing', body)).headers.location), /wf=unchanged/, 'same key is a no-op');
  assert.match(String((await post('/workforce/routing', { ...body, idem: 'route-0002-abcd' })).headers.location), /wf=stale/, 'old base is refused');
  assert.match(String((await post('/workforce/routing', { ...body, idem: 'route-0003-abcd', base: 'x', p1: 'nope' })).headers.location), /wf=invalid/);
  const [ch] = await sql<{ id: string }[]>`SELECT id FROM workforce_changes WHERE kind = 'routing' ORDER BY id LIMIT 1`;
  assert.match(String((await post('/workforce/revert', { id: ch!.id })).headers.location), /wf=done/);
  assert.equal((await getSetting<Record<string, any[]>>(sql, 'routing', DEFAULT_ROUTING)).strong![0].provider, 'claude-cli');
  assert.match(String((await post('/workforce/revert', { id: ch!.id })).headers.location), /wf=unchanged/);
  const [a] = await sql<{ n: number }[]>`SELECT count(*)::int n FROM audit WHERE action IN ('workforce.routing','workforce.revert.routing')`; assert.equal(a!.n, 2);
});

test('tool restriction removes at the gateway, never adds, and reverts', async () => {
  const role = ROLES.find((r) => r.tools.some((t) => !t.startsWith('read.')))!; const tool = role.tools.find((t) => !t.startsWith('read.'))!;
  const base = toolsDigest([]);
  await assert.rejects(() => setToolRestriction(sql, 'founder', { role: role.id, removed: ['not.a.tool'], base, idem: 'tools-0001-abcd' }), WfError);
  assert.equal((await setToolRestriction(sql, 'founder', { role: role.id, removed: [tool], base, idem: 'tools-0002-abcd' })).changed, true);
  const r = await authorize(sql, { role: role.id, department: role.dept, tool, env: 'staging' });
  assert.equal(r.ok, false); assert.match((r as { reason: string }).reason, /does not hold tool/);
  const [c] = await sql<{ id: string }[]>`SELECT id FROM workforce_changes WHERE kind = 'tools' ORDER BY id DESC LIMIT 1`;
  await revertChange(sql, 'founder', c!.id);
  const after = await authorize(sql, { role: role.id, department: role.dept, tool, env: 'staging' });
  assert.doesNotMatch(JSON.stringify(after), /does not hold tool/);
});

test('reassign: same department only, queued work only, stale refused, reverts', async () => {
  const { case: c } = await sql.begin((tx) => openCase(tx, { kind: 'support', source: 'test', sourceExternalId: 'wf-1', department: dept.d, owner: dept.a, title: 'Reassign me', severity: 'P3', actor: 't' }));
  const outsider = ROLES.find((r) => r.dept !== dept.d)!.id;
  await assert.rejects(() => reassignCase(sql, 'founder', { caseId: c.id, to: outsider, base: dept.a, idem: 'case-0001-abcd' }), /department/);
  assert.equal((await reassignCase(sql, 'founder', { caseId: c.id, to: dept.b, base: dept.a, idem: 'case-0002-abcd' })).changed, true);
  assert.equal((await reassignCase(sql, 'founder', { caseId: c.id, to: dept.b, base: dept.a, idem: 'case-0002-abcd' })).changed, false);
  await assert.rejects(() => reassignCase(sql, 'founder', { caseId: c.id, to: dept.a, base: dept.a, idem: 'case-0003-abcd' }), /changed/);
  const wo = await enqueue(sql, { idemKey: 'wf-wo-1', department: dept.d, kind: 'test.work', role: dept.a, priority: 5, input: {} } as never);
  assert.equal((await reassignWorkOrder(sql, 'founder', { id: wo.id, to: dept.b, base: dept.a, idem: 'wo-00001-abcd' })).changed, true);
  const [w] = await sql<{ role: string }[]>`SELECT role FROM work_orders WHERE id = ${wo.id}`; assert.equal(w!.role, dept.b);
  await sql`UPDATE work_orders SET status = 'leased' WHERE id = ${wo.id}`;
  await assert.rejects(() => reassignWorkOrder(sql, 'founder', { id: wo.id, to: dept.a, base: dept.b, idem: 'wo-00002-abcd' }), /queued or waiting/);
  const ids = await sql<{ id: string; kind: string }[]>`SELECT id, kind FROM workforce_changes WHERE kind IN ('reassign_case','reassign_wo')`;
  const caseChange = ids.find((x) => x.kind === 'reassign_case')!;
  await revertChange(sql, 'founder', caseChange.id);
  const [k] = await sql<{ owner: string }[]>`SELECT owner FROM cases WHERE id = ${c.id}`; assert.equal(k!.owner, dept.a);
  await assert.rejects(() => revertChange(sql, 'founder', ids.find((x) => x.kind === 'reassign_wo')!.id), /changed again/, 'leased work is not moved back');
});

test('tabs render for the founder with editors and the zoom controls', async () => {
  const org = await app.inject({ method: 'GET', url: '/workforce?tab=organisation', headers: { cookie } });
  assert.match(org.body, /data-ctr-viewport/); assert.match(org.body, /data-ctr-act="list"/); assert.match(org.body, /data-ctr-list hidden/);
  const emp = await app.inject({ method: 'GET', url: '/workforce?tab=employees', headers: { cookie } });
  assert.match(emp.body, /Reassign work/);
  const mp = await app.inject({ method: 'GET', url: '/workforce?tab=models-and-permissions&edit=role:' + dept.a, headers: { cookie } });
  assert.match(mp.body, /Change tools/); assert.doesNotMatch(mp.body, /no founder route changes/i);
});
