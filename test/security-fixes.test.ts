import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { Sql } from '../src/db.ts';
import { freshDb, workerDb } from './helpers.ts';
import { buildServer } from '../src/server.ts';
import { createUser, totp } from '../src/auth.ts';
import { exportReport, exceptionDetail, assignException } from '../src/svc/finance.ts';
import { registerDocument, documentVersions, appendPrivacyLog } from '../src/svc/compliance.ts';
import { auditVisible, FOUNDER_ONLY_AUDIT } from '../src/dashboard.ts';
import { audit } from '../src/db.ts';

let sql: Sql;
let app: ReturnType<typeof buildServer>;
const secrets: Record<string, string> = {};
const sessions = new Map<string, { cookie: string; csrf: string | undefined }>();
async function signIn(id: string) {
  if (sessions.has(id)) return sessions.get(id)!;
  const r = await app.inject({ method: 'POST', url: '/login', payload: `id=${id}&password=pw-${id}&code=${totp(secrets[id]!)}`, headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  assert.equal(r.statusCode, 303, `login ${id}`);
  const cookie = String(r.headers['set-cookie']).split(';')[0]!;
  const page = await app.inject({ method: 'GET', url: '/overview', headers: { cookie } });
  sessions.set(id, { cookie, csrf: page.body.match(/name="csrf" value="([^"]+)"/)?.[1] });
  return sessions.get(id)!;
}
const F = { userId: 'founder', role: 'founder' } as const;
const ACC = { userId: 'acct', role: 'accountant' } as const;
const LEG = { userId: 'legal', role: 'legal' } as const;
const SECRET = 'Jane Citizen refund dispute 4242';
let restrictedFin = '', privCase = '';

before(async () => {
  sql = await freshDb(); app = buildServer(sql);
  for (const [id, role] of [['founder', 'founder'], ['acct', 'accountant'], ['legal', 'legal'], ['view', 'viewer']] as const) {
    process.env.OPS_NEW_PASSWORD = `pw-${id}`;
    secrets[id] = (await createUser(sql, id, role, `pw-${id}`)).secret;
  }
  const mk = (ext: string, kind: string, dept: string, title: string, sens: string) => sql<{ id: string }[]>`INSERT INTO cases (kind, source, source_external_id, department, owner, title, sensitivity) VALUES (${kind}, 't', ${ext}, ${dept}, 'o', ${title}, ${sens}) RETURNING id`;
  restrictedFin = (await mk('sf-1', 'finance_exception', 'finance', SECRET, 'restricted'))[0]!.id;
  await mk('sf-2', 'finance_exception', 'finance', 'Ordinary gap', 'internal');
  privCase = (await mk('sf-3', 'compliance', 'compliance', 'Erasure request', 'restricted'))[0]!.id;
});
after(async () => { await app.close(); await sql.end(); });

const exportedFile = async (idemKey: string) => {
  const [a] = await sql<{ id: string; location: string; classification: string }[]>`SELECT a.id, a.location, a.classification FROM report_exports e JOIN artifacts a ON a.id = e.artifact_id WHERE e.idem_key = ${idemKey}`;
  return { id: a!.id, classification: a!.classification, body: readFileSync(a!.location, 'utf8') };
};

test('1. finance export hides restricted exception titles from accountants; a founder export is classified restricted', async () => {
  await exportReport(sql, ACC, { report: 'reconciliation_exceptions', idempotencyKey: 'acct-export-1' });
  const acc = await exportedFile('acct-export-1');
  assert.ok(!acc.body.includes(SECRET) && acc.body.includes('Ordinary gap'));
  assert.equal(acc.classification, 'internal');
  await exportReport(sql, F, { report: 'reconciliation_exceptions', idempotencyKey: 'founder-export-1' });
  const fnd = await exportedFile('founder-export-1');
  assert.ok(fnd.body.includes(SECRET));
  assert.equal(fnd.classification, 'restricted');
  const { cookie } = await signIn('acct');
  assert.equal((await app.inject({ url: `/artifacts/${fnd.id}`, headers: { cookie } })).statusCode, 404);
});

test('1b. exception detail, assignment and the finance page are closed for restricted cases to accountants', async () => {
  assert.deepEqual(await exceptionDetail(sql, ACC, restrictedFin), { assignment: null, history: [], evidence: [] });
  await assert.rejects(assignException(sql, ACC, { caseId: restrictedFin, assignee: 'x', note: '', idempotencyKey: 'assign-restricted-1' }));
  const { cookie } = await signIn('acct');
  const page = await app.inject({ url: '/departments/finance', headers: { cookie } });
  assert.ok(!page.body.includes(SECRET));
});

test('2. support reports are founder only (404 for others)', async () => {
  for (const u of ['acct', 'legal', 'view']) {
    const { cookie } = await signIn(u);
    for (const p of ['sla', 'csat', 'article-stats']) assert.equal((await app.inject({ url: `/api/v1/support/${p}`, headers: { cookie } })).statusCode, 404, `${u} ${p}`);
  }
  const { cookie } = await signIn('founder');
  for (const p of ['sla', 'csat', 'article-stats']) assert.equal((await app.inject({ url: `/api/v1/support/${p}`, headers: { cookie } })).statusCode, 200, p);
});

test('3. privacy audit rows stay out of the audit page, CSV and stream query for non-founders', async () => {
  const r = await appendPrivacyLog(sql, F, { caseId: privCase, kind: 'note', note: 'verified identity by phone' });
  assert.equal(r.ok, true);
  assert.ok(FOUNDER_ONLY_AUDIT.some((p) => 'compliance.privacy_log.appended'.startsWith(p)));
  await audit(sql, { actor: 'founder', action: 'security.finding.status', result: 'ok' });
  const acct = await signIn('acct'), fnd = await signIn('founder');
  const page = (c: string) => app.inject({ url: '/audit?action=privacy', headers: { cookie: c } });
  assert.ok(!(await page(acct.cookie)).body.includes('compliance.privacy_log.appended'));
  assert.ok((await page(fnd.cookie)).body.includes('compliance.privacy_log.appended'));
  const csv = (c: string) => app.inject({ url: '/audit.csv', headers: { cookie: c } }).then((x) => x.body);
  const ac = await csv(acct.cookie), fc = await csv(fnd.cookie);
  assert.ok(!ac.includes('privacy_log') && !ac.includes('security.finding'));
  assert.ok(fc.includes('privacy_log') && fc.includes('security.finding'));
  // the SSE query uses the same fragment
  const hidden = await sql`SELECT 1 FROM audit WHERE action LIKE 'compliance.privacy_log.%' AND ${auditVisible(sql, 'accountant')}`;
  const shown = await sql`SELECT 1 FROM audit WHERE action LIKE 'compliance.privacy_log.%' AND ${auditVisible(sql, 'founder')}`;
  assert.equal(hidden.length, 0); assert.ok(shown.length > 0);
});

test('4. the restricted worker role cannot read founder-only text tables', async () => {
  const w = await workerDb(sql);
  try {
    for (const t of ['privacy_case_log', 'security_findings', 'access_reviews', 'csat_responses', 'compliance_review_decisions', 'document_register', 'document_versions'])
      await assert.rejects(w.unsafe(`SELECT * FROM ${t}`), /permission denied/, t);
    await w.unsafe('SELECT count(*) FROM cases'); // genuine worker reads still work
  } finally { await w.end(); }
});

test('5. registering a ref held by a hidden document looks like a fresh registration and reveals nothing', async () => {
  const hidden = await registerDocument(sql, F, { ref: 'acquisition-terms', title: 'Confidential terms', owner: 'founder', accessClass: 'founder_only' });
  const probe = await registerDocument(sql, LEG, { ref: 'acquisition-terms', title: 'probe', owner: 'legal', accessClass: 'internal' });
  const fresh = await registerDocument(sql, LEG, { ref: 'brand-new-doc', title: 'new', owner: 'legal', accessClass: 'internal' });
  assert.equal(probe.changed, true); assert.equal(fresh.changed, true);
  assert.notEqual(probe.id, hidden.id);
  assert.equal(await documentVersions(sql, LEG, probe.id), null);
  const [row] = await sql<{ title: string }[]>`SELECT title FROM document_register WHERE ref = 'acquisition-terms'`;
  assert.equal(row!.title, 'Confidential terms'); // nothing overwritten
  const [aud] = await sql`SELECT 1 FROM audit WHERE action = 'security.document_ref_collision'`;
  assert.ok(aud);
});
