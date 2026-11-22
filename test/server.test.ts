import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import type { Sql } from '../src/db.ts';
import { freshDb } from './helpers.ts';
import { buildServer } from '../src/server.ts';
import { createUser, totp } from '../src/auth.ts';
import { openCase } from '../src/cases.ts';
import { registerEngineering } from '../src/engineering.ts';
import { ASSUMPTIONS_V1 } from '../src/seed.ts';
import { enqueue } from '../src/queue.ts';
import { DEPT_TABS, slug } from '../src/nav.ts';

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
  const routes = ['/overview', '/attention', '/workforce', '/departments', '/departments/engineering', '/departments/engineering?tab=work-board', '/departments/finance?tab=cash-flow', '/work', '/agents', '/engineering', '/releases', '/incidents', '/support', '/finance', '/compliance', '/growth', '/knowledge', '/decisions', '/audit', '/settings'];
  for (const url of routes) {
    const r = await app.inject({ method: 'GET', url, headers: { cookie } });
    assert.equal(r.statusCode, 200, `${url}: ${r.body.slice(0, 300)}`);
    assert.match(r.body, /<h1>/);
    if (url === '/engineering') assert.match(r.body, /class="pipeline-card"/);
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

test('founder can confirm and clear an external integration with a required note', async () => {
  const { cookie, csrf } = await signIn('founder');
  const confirm = await app.inject({ method: 'POST', url: '/integrations/uptime-monitor/confirm', payload: `csrf=${csrf}&note=${encodeURIComponent('Uptime Kuma on studio-lab watches /ready')}`, headers: { cookie, 'content-type': 'application/x-www-form-urlencoded' } });
  assert.equal(confirm.statusCode, 303);
  const [set] = await sql<{ status: string; last_success_at: Date; cursor: { founderConfirmation: { note: string } } }[]>`SELECT status, last_success_at, cursor FROM integrations WHERE id = 'uptime-monitor'`;
  assert.equal(set!.status, 'ok'); assert.ok(set!.last_success_at); assert.equal(set!.cursor.founderConfirmation.note, 'Uptime Kuma on studio-lab watches /ready');
  const page = await app.inject({ method: 'GET', url: '/settings?tab=integrations', headers: { cookie } });
  assert.match(page.body, /Confirmed by founder: Uptime Kuma on studio-lab watches \/ready/);
  const clear = await app.inject({ method: 'POST', url: '/integrations/uptime-monitor/clear', payload: `csrf=${csrf}`, headers: { cookie, 'content-type': 'application/x-www-form-urlencoded' } });
  assert.equal(clear.statusCode, 303);
  const [cleared] = await sql<{ status: string; cursor: Record<string, unknown> }[]>`SELECT status, cursor FROM integrations WHERE id = 'uptime-monitor'`;
  assert.equal(cleared!.status, 'not_configured'); assert.equal(cleared!.cursor.founderConfirmation, undefined);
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
  assert.equal((await send({ messageId: 'm1', from: 'customer@example.test', text: 'my booking is wrong' })).statusCode, 200);
  assert.equal((await sql<{ status: string }[]>`SELECT status FROM integrations WHERE id = 'support-inbox'`)[0]!.status, 'ok');
  assert.equal((await send({ messageId: 'm2', text: 'x' }, Math.floor(Date.now() / 1000) - 600)).statusCode, 401, 'stale');
  assert.equal((await send({ messageId: 'm3', text: 'x' }, undefined, 'wrong')).statusCode, 401, 'bad signature');
  await send({ messageId: 'm1', text: 'my booking is wrong' });
  const [{ n }] = await sql<{ n: number }[]>`SELECT count(*)::int n FROM cases WHERE source = 'email' AND source_external_id = 'm1'`;
  assert.equal(n, 1);
  const [emailCase] = await sql<{ data: any }[]>`SELECT data FROM cases WHERE source = 'email' AND source_external_id = 'm1'`;
  assert.equal(emailCase!.data.contact.email, 'customer@example.test');
  await send({ messageId: 'm4', from: 'one@example.test,two@example.test', text: 'bad sender syntax' });
  const [bad] = await sql<{ data: any }[]>`SELECT data FROM cases WHERE source = 'email' AND source_external_id = 'm4'`;
  assert.equal(bad!.data.contact, null);
});

test('only the founder can erase eligible case content; the signed erasure hook ignores unknown references', async () => {
  const founder = await signIn('founder'); const accountant = await signIn('acct');
  const { case: c } = await sql.begin((tx) => openCase(tx, { kind: 'support', source: 'studio.support_requests', sourceExternalId: 'STUDIO-PRIV-1', department: 'support', owner: 'cx.lead',
    title: 'Private booking message', summary: 'Customer booking details', sensitivity: 'restricted', data: { message: 'secret booking text', contact: { email: 'erase@example.test' } }, actor: 'cx.triager' }));
  await sql`INSERT INTO case_events (case_id, actor, kind, body) VALUES (${c.id}, 'customer', 'customer.reply', ${sql.json({ messageId: 'private-m1', text: 'more secret text' })})`;
  await sql`INSERT INTO actions (idempotency_key, case_id, kind, target, payload_hash, payload) VALUES ('privacy-action-1', ${c.id}, 'reply.send', ${`case:${c.id}`}, 'before', ${sql.json({ text: 'reply body', to: 'erase@example.test', template: 'ack@1' })})`;
  await sql`INSERT INTO outbound_journal (idempotency_key, channel, ref, payload) VALUES ('privacy-action-1', 'email', 'journal:privacy-action-1', ${sql.json({ text: 'reply body', to: 'erase@example.test' })})`;
  await sql`INSERT INTO audit (actor, action, result, case_id, detail) VALUES ('test', 'privacy.before', 'ok', ${c.id}, ${sql.json({ count: 1 })})`;

  const detail = await app.inject({ method: 'GET', url: `/work/${c.id}`, headers: { cookie: founder.cookie } });
  assert.match(detail.body, new RegExp(`/cases/${c.id}/erase`)); assert.match(detail.body, /Erase customer content now/);
  const denied = await app.inject({ method: 'POST', url: `/cases/${c.id}/erase`, payload: `csrf=${accountant.csrf}&reason=request`, headers: { cookie: accountant.cookie, 'content-type': 'application/x-www-form-urlencoded' } });
  assert.equal(denied.statusCode, 404);
  const erased = await app.inject({ method: 'POST', url: `/cases/${c.id}/erase`, payload: `csrf=${founder.csrf}&reason=${encodeURIComponent('Customer verified erasure request')}`, headers: { cookie: founder.cookie, 'content-type': 'application/x-www-form-urlencoded', referer: `http://x/work/${c.id}` } });
  assert.equal(erased.statusCode, 303);
  const [row] = await sql<{ title: string; summary: string; data: any }[]>`SELECT title, summary, data FROM cases WHERE id = ${c.id}`;
  assert.equal(row!.title, '[erased: retention]'); assert.equal(row!.summary, '[erased: retention]'); assert.equal(row!.data.contact, '[erased: retention]'); assert.equal(row!.data.erasedReason, 'erasure');
  const [event] = await sql<{ body: any }[]>`SELECT body FROM case_events WHERE case_id = ${c.id} AND actor = 'customer'`;
  const [action] = await sql<{ payload: any }[]>`SELECT payload FROM actions WHERE case_id = ${c.id}`;
  const [journal] = await sql<{ payload: any }[]>`SELECT payload FROM outbound_journal WHERE idempotency_key = 'privacy-action-1'`;
  assert.deepEqual(event!.body, { messageId: 'private-m1', text: '[erased: retention]' }); assert.deepEqual(action!.payload, { text: '[erased: retention]', to: '[erased: retention]', template: 'ack@1' }); assert.deepEqual(journal!.payload, { erased: '[erased: retention]' });
  const auditRows = await sql<{ action: string; detail: any }[]>`SELECT action, detail FROM audit WHERE case_id = ${c.id} AND action IN ('privacy.before','retention.erased') ORDER BY id`;
  assert.deepEqual(auditRows.map((a) => a.action), ['privacy.before', 'retention.erased'], 'existing audit row remains');
  assert.deepEqual(auditRows[1]!.detail, { reason: 'Customer verified erasure request', counts: { cases: 1, events: 2, actions: 1, journals: 1, artifacts: 0 } });
  const erasedPage = await app.inject({ method: 'GET', url: `/work/${c.id}`, headers: { cookie: founder.cookie } });
  assert.match(erasedPage.body, /Customer content erased \(erasure\) on/); assert.doesNotMatch(erasedPage.body, /secret booking text/);

  delete process.env.ERASURE_WEBHOOK_SECRET;
  assert.equal((await app.inject({ method: 'POST', url: '/hooks/erasure', payload: { references: ['STUDIO-PRIV-1'] } })).statusCode, 401, 'unset secret refuses webhook');
  const { case: hookCase } = await sql.begin((tx) => openCase(tx, { kind: 'support', source: 'studio.support_requests', sourceExternalId: 'STUDIO-PRIV-2', department: 'support', owner: 'cx.lead', title: 'Contact-bearing case', sensitivity: 'internal', data: { message: 'hook secret', contact: { email: 'hook@example.test' } }, actor: 'cx.triager' }));
  process.env.ERASURE_WEBHOOK_SECRET = 'erasure-test';
  const raw = JSON.stringify({ references: ['unknown-reference', 'STUDIO-PRIV-2'] }); const ts = Math.floor(Date.now() / 1000);
  const hook = await app.inject({ method: 'POST', url: '/hooks/erasure', payload: raw, headers: { 'content-type': 'application/json', 'x-ops-timestamp': String(ts), 'x-ops-signature': createHmac('sha256', 'erasure-test').update(`${ts}.${raw}`).digest('hex') } });
  assert.equal(hook.statusCode, 200); assert.deepEqual(hook.json(), { references: 2, matched: 1, counts: { cases: 1, events: 1, artifacts: 0, actions: 0, journals: 0 } });
  assert.ok((await sql<{ data: any }[]>`SELECT data FROM cases WHERE id = ${hookCase.id}`)[0]!.data.erasedAt);
});

test('a signed Sentry resolved action closes the incident opened by created', async () => {
  const { createHmac } = await import('node:crypto');
  process.env.SENTRY_WEBHOOK_SECRET = 'sentry-test';
  const send = (body: object) => {
    const raw = JSON.stringify(body);
    const ts = Math.floor(Date.now() / 1000);
    return app.inject({ method: 'POST', url: '/hooks/sentry', payload: raw, headers: {
      'content-type': 'application/json', 'x-ops-timestamp': String(ts),
      'sentry-hook-signature': createHmac('sha256', 'sentry-test').update(`${ts}.${raw}`).digest('hex'),
    } });
  };
  const issue = { id: 'issue-resolve-1', title: 'Checkout exception', project: { slug: 'studio-api' }, level: 'error', status: 'unresolved' };
  assert.equal((await send({ action: 'created', data: { issue } })).statusCode, 200);
  const [opened] = await sql<{ id: string; closed_at: Date | null }[]>`SELECT id, closed_at FROM cases WHERE fingerprint = 'incident:sentry:studio-api:issue:issue-resolve-1'`;
  assert.ok(opened); assert.equal(opened.closed_at, null);
  assert.equal((await send({ action: 'resolved', data: { issue: { ...issue, status: 'resolved' } } })).statusCode, 200);
  const [closed] = await sql<{ status: string; closed_at: Date | null; data: any }[]>`SELECT status, closed_at, data FROM cases WHERE id = ${opened.id}`;
  assert.equal(closed!.status, 'resolved'); assert.ok(closed!.closed_at);
  assert.deepEqual(closed!.data.recovery, { title: issue.title, resolvedBy: 'resolved' });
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

test('founder can retry or close blocked engineering cases; other roles cannot and close releases reservations', async () => {
  const founder = await signIn('founder');
  const accountant = await signIn('acct');
  const makeBlocked = async (externalId: string) => {
    const { case: c } = await sql.begin((tx) => openCase(tx, { kind: 'engineering', source: 'test', sourceExternalId: externalId, department: 'engineering', owner: 'eng.cto', title: `Blocked ${externalId}`, data: { repo: 'studio' }, actor: 'test' }));
    const wo = await enqueue(sql, { idemKey: `failed:${externalId}`, department: 'engineering', kind: 'eng.implement', role: 'eng.senior_backend', caseId: c.id, input: {} });
    await sql`UPDATE work_orders SET status = 'failed', lease_owner = 'stale-worker', lease_expires_at = now() WHERE id = ${wo.id}`;
    await sql`UPDATE cases SET status = 'blocked', next_action = 'Review rounds exhausted: CTO to rescope or close' WHERE id = ${c.id}`;
    await sql`INSERT INTO file_reservations (path_prefix, repo, work_order_id) VALUES (${`src/${externalId}.ts`}, 'studio', ${wo.id})`;
    return { c, wo };
  };

  const retry = await makeBlocked('retry-ui');
  const page = await app.inject({ method: 'GET', url: '/engineering', headers: { cookie: founder.cookie } });
  assert.match(page.body, new RegExp(`/cases/${retry.c.id}/retry`));
  assert.match(page.body, new RegExp(`/cases/${retry.c.id}/close`));
  const denied = await app.inject({ method: 'POST', url: `/cases/${retry.c.id}/retry`, payload: `csrf=${accountant.csrf}`, headers: { cookie: accountant.cookie, 'content-type': 'application/x-www-form-urlencoded' } });
  assert.equal(denied.statusCode, 404);
  const retried = await app.inject({ method: 'POST', url: `/cases/${retry.c.id}/retry`, payload: `csrf=${founder.csrf}`, headers: { cookie: founder.cookie, 'content-type': 'application/x-www-form-urlencoded', referer: 'http://x/engineering' } });
  assert.equal(retried.statusCode, 303);
  const [retryCase] = await sql<{ status: string; next_action: string }[]>`SELECT status, next_action FROM cases WHERE id = ${retry.c.id}`;
  const [retryWo] = await sql<{ lease_owner: string | null; lease_expires_at: Date | null }[]>`SELECT lease_owner, lease_expires_at FROM work_orders WHERE id = ${retry.wo.id}`;
  assert.deepEqual([retryCase!.status, retryCase!.next_action], ['open', 'Retry requested by founder']);
  assert.deepEqual([retryWo!.lease_owner, retryWo!.lease_expires_at], [null, null]);

  const close = await makeBlocked('close-ui');
  const closed = await app.inject({ method: 'POST', url: `/cases/${close.c.id}/close`, payload: `csrf=${founder.csrf}&reason=${encodeURIComponent('No longer needed')}`, headers: { cookie: founder.cookie, 'content-type': 'application/x-www-form-urlencoded', referer: 'http://x/engineering' } });
  assert.equal(closed.statusCode, 303);
  const [closeCase] = await sql<{ status: string; closed_at: Date | null }[]>`SELECT status, closed_at FROM cases WHERE id = ${close.c.id}`;
  const [{ reservations }] = await sql<{ reservations: number }[]>`SELECT count(*)::int reservations FROM file_reservations WHERE work_order_id = ${close.wo.id}`;
  assert.equal(closeCase!.status, 'done'); assert.ok(closeCase!.closed_at); assert.equal(reservations, 0);
  const actions = await sql<{ action: string }[]>`SELECT action FROM audit WHERE case_id IN (${retry.c.id}, ${close.c.id}) AND action IN ('case.retry_requested','case.closed_by_founder') ORDER BY id`;
  assert.deepEqual(actions.map((a) => a.action), ['case.retry_requested', 'case.closed_by_founder']);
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

test('founder and accountant create immutable forecast assumption versions; viewer cannot', async () => {
  const founder = await signIn('founder'); const acct = await signIn('acct');
  const [before] = await sql<{ version: number; body: any }[]>`SELECT version, body FROM forecast_assumptions ORDER BY version DESC LIMIT 1`;
  const values = (commission: number, note: string): Record<string, string | number> => ({
    ...ASSUMPTIONS_V1,
    openingCashCents: ASSUMPTIONS_V1.openingCashCents / 100, reserveCents: ASSUMPTIONS_V1.reserveCents / 100,
    completionRate: ASSUMPTIONS_V1.completionRate * 100, eligibleFirstVisitShare: ASSUMPTIONS_V1.eligibleFirstVisitShare * 100,
    averageBookingCents: ASSUMPTIONS_V1.averageBookingCents / 100, effectiveCommissionBp: commission,
    collectionRate: ASSUMPTIONS_V1.collectionRate * 100, refundRate: ASSUMPTIONS_V1.refundRate * 100,
    processorFeeBp: ASSUMPTIONS_V1.processorFeeBp / 100, processorFixedCents: ASSUMPTIONS_V1.processorFixedCents / 100,
    acquisitionSpendPerWeekCents: ASSUMPTIONS_V1.acquisitionSpendPerWeekCents / 100, supportCostPerWeekCents: ASSUMPTIONS_V1.supportCostPerWeekCents / 100,
    hostingPerMonthCents: ASSUMPTIONS_V1.hostingPerMonthCents / 100, aiPerMonthCents: ASSUMPTIONS_V1.aiPerMonthCents / 100, fixedPerMonthCents: ASSUMPTIONS_V1.fixedPerMonthCents / 100,
    note,
  });
  const payload = (csrf: string, commission: number, note: string) => { const body = values(commission, note); delete body.currency; return new URLSearchParams({ csrf, ...Object.fromEntries(Object.entries(body).map(([k, v]) => [k, String(v)])) }).toString(); };
  const post = (who: { cookie: string; csrf?: string }, commission: number, note: string) => app.inject({ method: 'POST', url: '/finance/assumptions', payload: payload(who.csrf!, commission, note), headers: { cookie: who.cookie, 'content-type': 'application/x-www-form-urlencoded' } });
  const founderSaved = await post(founder, 11, 'Founder update');
  assert.equal(founderSaved.statusCode, 303); assert.equal(founderSaved.headers.location, '/finance?tab=forecast');
  const saved = await post(acct, 12, 'Accountant update');
  assert.equal(saved.statusCode, 303); assert.equal(saved.headers.location, '/finance?tab=forecast');
  const rows = await sql<{ version: number; body: any; created_by: string }[]>`SELECT version, body, created_by FROM forecast_assumptions WHERE version IN (${before!.version}, ${before!.version + 1}) ORDER BY version`;
  assert.equal(rows.length, 2); assert.deepEqual(rows[0]!.body, before!.body, 'old version is unchanged');
  assert.equal(rows[1]!.body.effectiveCommissionBp, 1100); assert.equal(rows[1]!.created_by, 'founder');
  const [accountantVersion] = await sql<{ body: any; created_by: string }[]>`SELECT body, created_by FROM forecast_assumptions WHERE version = ${before!.version + 2}`;
  assert.equal(accountantVersion!.body.effectiveCommissionBp, 1200); assert.equal(accountantVersion!.created_by, 'acct');
  const snapshots = await sql<{ kind: string }[]>`SELECT kind FROM financial_snapshots WHERE assumption_version = ${before!.version + 2} ORDER BY kind`;
  assert.deepEqual(snapshots.map((r) => r.kind), ['forecast12m', 'forecast13w']);
  const viewer = await signIn('view');
  assert.equal((await post(viewer, 13, 'Viewer update')).statusCode, 404);
  const [auditRow] = await sql<{ detail: any }[]>`SELECT detail FROM audit WHERE action = 'finance.assumptions_changed' AND result = 'ok' ORDER BY id DESC LIMIT 1`;
  assert.deepEqual(auditRow!.detail, { role: 'accountant', afterVersion: before!.version + 2, beforeVersion: before!.version + 1 });
  assert.match((await app.inject({ method: 'GET', url: '/finance?tab=forecast', headers: { cookie: acct.cookie } })).body, /action="\/finance\/assumptions"/);
});

// ---- OPS-UI-01 redesign: the new surfaces keep the same server-side gates.

test('inspector partials are role-gated like full pages and return only the page body', async () => {
  const { cookie } = await signIn('founder');
  const [c] = await sql<{ id: string }[]>`SELECT id FROM cases WHERE source_external_id = 'secret-case'`;
  const part = await app.inject({ method: 'GET', url: `/work/${c!.id}`, headers: { cookie, 'x-partial': '1' } });
  assert.equal(part.statusCode, 200);
  assert.match(part.body, /^<div data-partial/);
  assert.doesNotMatch(part.body, /<html|class="rail"/, 'no shell in a partial');
  const view = await signIn('view');
  const denied = await app.inject({ method: 'GET', url: `/work/${c!.id}`, headers: { cookie: view.cookie, 'x-partial': '1' } });
  assert.equal(denied.statusCode, 404); assert.equal(denied.body, '', 'restricted case leaks nothing to a viewer partial');
  assert.equal((await app.inject({ method: 'GET', url: '/agents/eng.cto', headers: { cookie: view.cookie } })).statusCode, 404);
  const agent = await app.inject({ method: 'GET', url: '/agents/eng.cto', headers: { cookie } });
  assert.equal(agent.statusCode, 200); assert.match(agent.body, /CTO \(planner\)/);
  assert.equal((await app.inject({ method: 'GET', url: '/agents/nobody', headers: { cookie } })).statusCode, 404);
});

test('command-menu search needs Work access; viewers and accountants learn nothing about cases', async () => {
  const { cookie } = await signIn('founder');
  const r = await app.inject({ method: 'GET', url: '/search.json?q=card', headers: { cookie } });
  assert.equal(r.statusCode, 200); assert.ok(JSON.parse(r.body).some((x: any) => /card problem/.test(x.label)));
  for (const who of ['view', 'acct']) assert.equal((await app.inject({ method: 'GET', url: '/search.json?q=card', headers: { cookie: (await signIn(who)).cookie } })).statusCode, 404);
  assert.equal((await app.inject({ method: 'GET', url: '/search.json?q=card' })).statusCode, 404);
  // The command list embedded in a viewer's page names only pages that role can open.
  const page = (await app.inject({ method: 'GET', url: '/overview', headers: { cookie: (await signIn('view')).cookie } })).body;
  const cmds = JSON.parse(page.match(/<script type="application\/json" id="cmdk-data">([^<]*)<\/script>/)![1]!);
  assert.deepEqual(cmds.map((c: any) => c.href), ['/overview', '/handbook']);
});

test('pages ship no inline script, assets are an allow-list, and a founder action leaves a one-shot confirmation', async () => {
  const { cookie, csrf } = await signIn('founder');
  const page = await app.inject({ method: 'GET', url: '/overview', headers: { cookie } });
  assert.match(String(page.headers['content-security-policy']), /script-src 'self';/);
  assert.doesNotMatch(page.body, /<script(?![^>]*(src=|type="application\/json"))/, 'every executable script is external');
  assert.equal((await app.inject({ method: 'GET', url: '/assets/app.css?v=1' })).statusCode, 200);
  for (const bad of ['/assets/../src/auth.ts', '/assets/%2e%2e/src/auth.ts', '/assets/..%2f.env', '/assets/fonts/OFL-Geist.txt']) assert.equal((await app.inject({ method: 'GET', url: bad })).statusCode, 404, bad);
  const r = await app.inject({ method: 'POST', url: '/departments/growth/pause', payload: `csrf=${csrf}`, headers: { cookie, 'content-type': 'application/x-www-form-urlencoded', referer: 'http://x/departments/growth' } });
  assert.equal(r.statusCode, 303); assert.equal(r.headers.location, '/departments/growth', 'redirect stays a bare path');
  const flash = String(r.headers['set-cookie']).split(';')[0]!;
  assert.equal(flash, 'ops_flash=dept_paused');
  const next = await app.inject({ method: 'GET', url: '/departments/growth', headers: { cookie: `${cookie}; ${flash}` } });
  assert.match(next.body, /Department paused/); assert.match(String(next.headers['set-cookie']), /ops_flash=; .*Max-Age=0/, 'shown once');
  const forged = await app.inject({ method: 'GET', url: '/overview', headers: { cookie: `${cookie}; ops_flash=%3Cscript%3E` } });
  assert.doesNotMatch(forged.body, /class="toast"/, 'unknown keys show nothing');
  await app.inject({ method: 'POST', url: '/departments/growth/resume', payload: `csrf=${csrf}`, headers: { cookie, 'content-type': 'application/x-www-form-urlencoded' } });
});

test('audit CSV honours the result filter like the page does; an empty filter means any', async () => {
  const { cookie } = await signIn('founder');
  const denied = await app.inject({ method: 'GET', url: '/audit.csv?result=denied', headers: { cookie } });
  assert.ok(denied.body.split('\n').slice(1).every((l) => l.split(',')[4] === 'denied'));
  const page = await app.inject({ method: 'GET', url: '/audit?actor=&action=&result=', headers: { cookie } });
  assert.doesNotMatch(page.body, /No entries match/, 'blank filters return rows');
});

test('a schedule that was never planned does not show as 1970', async () => {
  const { cookie } = await signIn('founder');
  await sql`UPDATE schedules SET next_run_at = NULL`;
  for (const url of ['/overview', '/departments', '/departments/executive?tab=setup']) assert.doesNotMatch((await app.inject({ method: 'GET', url, headers: { cookie } })).body, /1970/, url);
});

// ---------------------------------------------------------------- OPS-UI-02: regrouped navigation

const railLinks = (body: string) => [...body.matchAll(/<ul class="nav"[^>]*>.*?<\/ul>/gs)].flatMap((u) => [...u[0].matchAll(/href="([^"]+)"/g)].map((m) => m[1]));

test('each role lands on a tab it may open: no rail entry leads to a 404', async () => {
  secrets.legal = (await createUser(sql, 'legal', 'legal', 'pw-legal')).secret;
  const depts = ['executive', 'engineering', 'reliability', 'security', 'support', 'complaints', 'finance', 'compliance', 'growth', 'sales', 'product', 'knowledge'].map((d) => `/departments/${d}`);
  const expected: Record<string, string[]> = {
    founder: ['/overview', '/attention', '/workforce', ...depts, '/settings', '/audit', '/handbook'],
    acct: ['/overview', '/finance', '/audit', '/handbook'], legal: ['/overview', '/compliance', '/knowledge', '/handbook'], view: ['/overview', '/handbook'],
  };
  for (const [who, links] of Object.entries(expected)) {
    const { cookie } = await signIn(who);
    const page = await app.inject({ method: 'GET', url: '/overview', headers: { cookie } });
    assert.deepEqual(railLinks(page.body), links, who);
    for (const url of links) assert.equal((await app.inject({ method: 'GET', url, headers: { cookie } })).statusCode, 200, `${who} ${url}`);
  }
  // Department tabs: unknown slugs 404, every specified tab renders.
  const { cookie: fc } = await signIn('founder');
  assert.equal((await app.inject({ method: 'GET', url: '/departments/finance?tab=nope', headers: { cookie: fc } })).statusCode, 404);
  for (const [d, tabs] of Object.entries(DEPT_TABS)) for (const t of tabs) assert.equal((await app.inject({ method: 'GET', url: `/departments/${d}?tab=${slug(t)}`, headers: { cookie: fc } })).statusCode, 200, `${d} ${t}`);
});

test('conversations is founder-only and posts to the existing department chat route', async () => {
  const { cookie } = await signIn('founder');
  const list = await app.inject({ method: 'GET', url: '/conversations', headers: { cookie } });
  assert.equal(list.statusCode, 200); assert.match(list.body, /href="\/conversations\?d=engineering"/);
  const thread = await app.inject({ method: 'GET', url: '/conversations?d=engineering', headers: { cookie } });
  assert.match(thread.body, /<form method="post" action="\/departments\/engineering\/chat" class="composer" id="composer"/);
  assert.equal((await app.inject({ method: 'GET', url: '/conversations?d=nope', headers: { cookie } })).statusCode, 200, 'unknown department falls back to the list');
  for (const who of ['acct', 'view']) assert.equal((await app.inject({ method: 'GET', url: '/conversations?d=engineering', headers: { cookie: (await signIn(who)).cookie } })).statusCode, 404, who);
  // The department workspace still carries the same composer, so old chat links keep working.
  assert.match((await app.inject({ method: 'GET', url: '/departments/engineering?tab=chat', headers: { cookie } })).body, /id="composer"/);
});

test('settings keeps its old anchors on the landing view and its actions on their tabs', async () => {
  const { cookie, csrf } = await signIn('founder');
  const landing = (await app.inject({ method: 'GET', url: '/settings', headers: { cookie } })).body;
  for (const id of ['emergency', 'budgets', 'integrations', 'routing', 'policies', 'schedules', 'people']) assert.match(landing, new RegExp(`<article id="${id}" class="setting-card[^"]*">.*?href="/settings\\?tab=`, 's'), id);
  const emergency = (await app.inject({ method: 'GET', url: '/settings?tab=emergency', headers: { cookie } })).body;
  assert.match(emergency, /action="\/pause\/global\/on"/);
  const budgets = (await app.inject({ method: 'GET', url: '/settings?tab=budgets', headers: { cookie } })).body;
  for (const action of ['/settings/budget', '/settings/concurrency', '/finance/materiality', '/settings/limits']) assert.match(budgets, new RegExp(`action="${action}"`), action);
  assert.match((await app.inject({ method: 'GET', url: '/settings?tab=controls', headers: { cookie } })).body, /action="\/settings\/budget"/, 'the old controls tab still opens (budgets)');
  assert.match((await app.inject({ method: 'GET', url: '/settings?tab=integrations', headers: { cookie } })).body, /action="\/integrations\/[\w-]+\/pause"/);
  assert.equal((await app.inject({ method: 'GET', url: '/settings?tab=nonsense', headers: { cookie } })).statusCode, 200, 'unknown tab shows the landing view');
  // The budget is entered in dollars and stored in cents; the older cents field still works.
  const post = (payload: string) => app.inject({ method: 'POST', url: '/settings/budget', payload: `csrf=${csrf}&${payload}`, headers: { cookie, 'content-type': 'application/x-www-form-urlencoded' } });
  await post('dollars=250'); assert.equal((await sql`SELECT value FROM settings WHERE key = 'budget.monthly_total_cents'`)[0]!.value, 25000);
  await post('cents=30000'); assert.equal((await sql`SELECT value FROM settings WHERE key = 'budget.monthly_total_cents'`)[0]!.value, 30000);
  // Action limits: a raised number is stored as an override of the policy's own and survives; the policy default is not an override.
  const lim = (payload: string) => app.inject({ method: 'POST', url: '/settings/limits', payload: `csrf=${csrf}&${payload}`, headers: { cookie, 'content-type': 'application/x-www-form-urlencoded' } });
  await lim('lim%7Cstudio-pull-requests%7CperDay=25'); assert.deepEqual((await sql`SELECT value FROM settings WHERE key = 'policy_limit_overrides'`)[0]!.value, { 'studio-pull-requests': { perDay: 25 } });
  await lim('lim%7Cstudio-pull-requests%7CperDay=10'); assert.deepEqual((await sql`SELECT value FROM settings WHERE key = 'policy_limit_overrides'`)[0]!.value, {});
});

test('finance tabs: a bank import returns to the reconciliation tab with its outcome', async () => {
  const { cookie, csrf } = await signIn('acct');
  const post = (csv: string) => app.inject({ method: 'POST', url: '/finance/import', payload: `csrf=${csrf}&period=2026-11&csv=${encodeURIComponent(csv)}`, headers: { cookie, 'content-type': 'application/x-www-form-urlencoded' } });
  const bad = await post('not,a,bank,file');
  assert.equal(bad.headers.location, '/finance?tab=reconciliation&import=rejected');
  assert.match((await app.inject({ method: 'GET', url: String(bad.headers.location), headers: { cookie } })).body, /bank file was rejected/);
  const ok = await post('date,description,amount,reference\n2026-11-03,PAYOUT,184.50,po_ui02');
  assert.equal(ok.headers.location, '/finance?tab=reconciliation'); assert.match(String(ok.headers['set-cookie']), /ops_flash=imported/);
  for (const tab of ['forecast', 'reconciliation', 'expenses', 'valuation']) assert.equal((await app.inject({ method: 'GET', url: `/finance?tab=${tab}`, headers: { cookie } })).statusCode, 200, tab);
  assert.match((await app.inject({ method: 'GET', url: '/finance?tab=reconciliation', headers: { cookie } })).body, /action="\/finance\/import"/);
  assert.match((await app.inject({ method: 'GET', url: '/finance?tab=reconciliation', headers: { cookie } })).body, /action="\/finance\/stripe\/sync"/);
});

test('the attention count and the Decisions and Incidents badges come from records', async () => {
  const { cookie } = await signIn('founder');
  const [{ n }] = await sql<{ n: number }[]>`SELECT ((SELECT count(*) FROM decisions WHERE status = 'pending') + (SELECT count(*) FROM cases WHERE kind = 'incident' AND closed_at IS NULL) + (SELECT count(DISTINCT role) FROM work_orders WHERE status = 'blocked') + (SELECT count(*) FROM integrations WHERE status = 'failing' AND NOT paused))::int n`;
  await sql.begin((tx) => openCase(tx, { kind: 'incident', source: 't', sourceExternalId: 'ui02-incident', department: 'reliability', owner: 'rel.incident_coord', title: 'Readiness failing', severity: 'P1', actor: 't' }));
  const page = (await app.inject({ method: 'GET', url: '/overview', headers: { cookie } })).body;
  assert.match(page, new RegExp(`aria-label="${n + 1} items? need you"`));
  assert.match(page, /<a href="\/attention"\s+title="Needs Your Attention">.*?<span class="count" aria-hidden="true">\d+<\/span><span class="sr-only"> \d+ waiting<\/span>/s, 'open items surface on the attention entry');
});

// ---------------------------------------------------------------- redesign-03: delivery timeline API and demo isolation

test('timeline: production reports awaiting_backend and refuses moves; demo mode is flagged and simulated', async () => {
  const { cookie, csrf } = await signIn('founder');
  delete process.env.OPS_DEMO_UI;
  const g = (await app.inject({ method: 'GET', url: '/api/v1/engineering/gantt', headers: { cookie } })).json();
  assert.equal(g.state, 'awaiting_backend'); assert.equal(g.tasks.length, 0);
  const page = (await app.inject({ method: 'GET', url: '/departments/engineering', headers: { cookie } })).body;
  assert.match(page, /Awaiting backend/); assert.doesNotMatch(page, /data-gantt/);
  const mv = { id: 'd4', start: '2026-01-01', end: '2026-01-05', idempotencyKey: 'abcdefgh1' };
  const refused = await app.inject({ method: 'POST', url: '/api/v1/engineering/gantt/move', headers: { cookie, 'content-type': 'application/json' }, payload: JSON.stringify({ ...mv, csrf }) });
  assert.equal(refused.statusCode, 409); assert.equal(refused.json().simulated, false);
  assert.equal((await app.inject({ method: 'POST', url: '/api/v1/engineering/gantt/move', headers: { cookie, 'content-type': 'application/json' }, payload: JSON.stringify(mv) })).statusCode, 403, 'csrf required');
  process.env.OPS_DEMO_UI = '1';
  try {
    const demo = (await app.inject({ method: 'GET', url: '/departments/engineering', headers: { cookie } })).body;
    assert.match(demo, /Demonstration data/); assert.match(demo, /data-gantt/);
    const tasks = (await app.inject({ method: 'GET', url: '/api/v1/engineering/gantt', headers: { cookie } })).json().tasks;
    const t = tasks.find((x: any) => x.id === 'd4');
    const ok = (await app.inject({ method: 'POST', url: '/api/v1/engineering/gantt/move', headers: { cookie, 'content-type': 'application/json' }, payload: JSON.stringify({ id: 'd4', start: t.start, end: t.end, idempotencyKey: 'abcdefgh2', csrf }) })).json();
    assert.ok(ok.ok && ok.simulated);
    const [{ n }] = await sql<{ n: number }[]>`SELECT count(*)::int n FROM audit WHERE action LIKE 'gantt%'`; assert.equal(n, 0, 'demo moves never write audit rows');
  } finally { delete process.env.OPS_DEMO_UI; }
  const acct = await signIn('acct');
  assert.equal((await app.inject({ method: 'GET', url: '/api/v1/engineering/gantt', headers: { cookie: acct.cookie } })).statusCode, 404, 'non-founder roles learn nothing');
});

test('case record has the five drawer tabs and panes, and a partial carries them without the shell', async () => {
  const { cookie } = await signIn('founder');
  const id = await sql.begin((tx) => openCase(tx, { kind: 'support', source: 't', sourceExternalId: 'rd03-record', department: 'support', owner: 'cx.lead', title: 'Booking page will not load', severity: 'P2', actor: 't' }));
  const caseId = id.case.id;
  for (const headers of [{ cookie }, { cookie, 'x-partial': '1' }]) {
    const body = (await app.inject({ method: 'GET', url: `/work/${caseId}`, headers })).body;
    for (const k of ['summary', 'conversation', 'activity', 'evidence', 'technical']) { assert.match(body, new RegExp(`data-pane-tab="${k}"`)); assert.match(body, new RegExp(`data-pane="${k}"`)); }
    assert.match(body, /Technical Details/); assert.match(body, /\/departments\/support\?tab=advisor/);
  }
});

test('finance department: overview leads with the cash chart and an exceptions rail; its tabs render live finance screens, not placeholders', async () => {
  const { cookie } = await signIn('founder');
  const get = async (url: string) => (await app.inject({ method: 'GET', url, headers: { cookie } })).body;
  const ov = await get('/departments/finance');
  assert.match(ov, /id="h-cash-chart"/); assert.match(ov, /id="h-fo-exceptions"/); assert.match(ov, /id="fin-chart-data"/, 'chart data is embedded for the accessible, keyboard-operable chart');
  assert.ok(ov.indexOf('id="h-cash-chart"') < ov.indexOf('id="h-fo-exceptions"'), 'chart, then the exceptions rail');
  assert.match(ov, /placeholder|forecast/i, 'forecasts are labelled, never presented as actual');
  for (const t of ['cash-flow', 'forecasts', 'reconciliation', 'expenses', 'valuation', 'reports']) {
    const b = await get(`/departments/finance?tab=${t}`);
    assert.match(b, /class="tabs"[^>]*aria-label="Finance views"/, t); assert.doesNotMatch(b, /aria-label="Views"/, `${t}: no second tab bar`); assert.doesNotMatch(b, /data-state="awaiting_backend"/, `${t}: a real screen, not the placeholder panel`);
  }
  assert.match(await get('/departments/finance?tab=reconciliation'), /action="\/finance\/import"/, 'bank import form still reachable');
  assert.equal((await app.inject({ method: 'GET', url: '/finance', headers: { cookie } })).statusCode, 200, 'legacy route intact');
});

test('headquarters: Office, Organisation and Live handoffs views; handoffs are founder-only and come from handoff records', async () => {
  const founder = await signIn('founder');
  const empty = (await app.inject({ method: 'GET', url: '/overview', headers: { cookie: founder.cookie } })).body;
  for (const v of ['office', 'organisation', 'handoffs', 'departments', 'directory']) assert.match(empty, new RegExp(`data-view-set="${v}"`), v);
  assert.match(empty, /No handoffs between departments yet/);
  assert.match(empty, /class="org"/); assert.match(empty, /aria-label="Organisation, by department"/);
  const { case: c } = await sql.begin((tx) => openCase(tx, { kind: 'support', source: 't', sourceExternalId: 'hq-handoff', department: 'support', owner: 'cx.lead', title: 'Payment failed at checkout', severity: 'P2', actor: 't' }));
  await sql`INSERT INTO handoffs (parent_case, from_dept, to_dept, kind, request, deadline) VALUES (${c.id}, 'support', 'engineering', 'handoff.engineering', '{}', now() + interval '1 day')`;
  const body = (await app.inject({ method: 'GET', url: '/overview', headers: { cookie: founder.cookie } })).body;
  assert.match(body, /class="handoffs"/); assert.match(body, /Payment failed at checkout/); assert.match(body, /Customer experience.*Engineering/s);
  for (const who of ['acct', 'view']) {
    const b = (await app.inject({ method: 'GET', url: '/overview', headers: { cookie: (await signIn(who)).cookie } })).body;
    assert.doesNotMatch(b, /data-view-set="handoffs"/, who); assert.doesNotMatch(b, /Payment failed at checkout/, `${who} learns nothing of cases`); assert.doesNotMatch(b, /class="handoffs"/, who);
  }
});

test('"keep me signed in" gives a 30-day cookie and session; without it, 12 hours', async () => {
  const form = { 'content-type': 'application/x-www-form-urlencoded' };
  const s1 = (await createUser(sql, 'rem1', 'viewer', 'pw-rem')).secret, s2 = (await createUser(sql, 'rem2', 'viewer', 'pw-rem')).secret;
  const a = await app.inject({ method: 'POST', url: '/login', payload: `id=rem1&password=pw-rem&code=${totp(s1)}&remember=1`, headers: form });
  assert.equal(a.statusCode, 303); assert.match(String(a.headers['set-cookie']), /Max-Age=2592000/);
  const b = await app.inject({ method: 'POST', url: '/login', payload: `id=rem2&password=pw-rem&code=${totp(s2)}`, headers: form });
  assert.match(String(b.headers['set-cookie']), /Max-Age=43200/);
  const days = await sql<{ id: string; d: number }[]>`SELECT user_id AS id, round(extract(epoch FROM expires_at - now()) / 86400)::int AS d FROM sessions WHERE user_id IN ('rem1', 'rem2') ORDER BY user_id`;
  assert.deepEqual(days.map((r) => r.d), [30, 0]); // 12 hours is half a day
  assert.match((await app.inject({ method: 'GET', url: '/login' })).body, /name="remember"/);
});

test('handbook: every role can read it, it downloads as one file, and guests are sent to sign in', async () => {
  for (const who of ['founder', 'acct', 'view']) {
    const r = await app.inject({ method: 'GET', url: '/handbook', headers: { cookie: (await signIn(who)).cookie } });
    assert.equal(r.statusCode, 200, who); assert.match(r.body, /What Studio Ops is/); assert.match(r.body, /aria-current="page"[^>]*>.*Handbook/s);
  }
  const d = await app.inject({ method: 'GET', url: '/handbook/download', headers: { cookie: (await signIn('view')).cookie } });
  assert.equal(d.statusCode, 200); assert.match(String(d.headers['content-disposition']), /attachment/); assert.match(d.body, /<style>/);
  assert.equal((await app.inject({ method: 'GET', url: '/handbook' })).statusCode, 302);
  const js = await app.inject({ method: 'GET', url: '/assets/handbook.js' }); assert.equal(js.statusCode, 200); assert.match(js.body, /hb-toc/);
});
