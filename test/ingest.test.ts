import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Sql } from '../src/db.ts';
import { freshDb } from './helpers.ts';
import { openCase } from '../src/cases.ts';
import { SvcError, type Actor } from '../src/svc/shared-b.ts';
import { runGsc, pickSite } from '../src/svc/gsc.ts';
import { syncApplicationFees, importBankStatement, parseStatement, statementHashes } from '../src/svc/finance.ts';
import { queueSurveys, recordSurveyRating, surveyToken, verifySurveyToken } from '../src/svc/support.ts';
import { runIngestion } from '../src/svc/ingest.ts';

let sql: Sql;
const founder: Actor = { userId: 'founder-1', role: 'founder' };
const viewer: Actor = { userId: 'view-1', role: 'viewer' };
before(async () => { process.env.OPS_VAR_DIR = mkdtempSync(join(tmpdir(), 'ops-ingest-')); sql = await freshDb(); });
after(async () => { await sql.end(); });

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

// ---------------------------------------------------------------- Search Console
test('GSC: a working key marks search connected and stores measured clicks and impressions once', async () => {
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const env = { GSC_SERVICE_ACCOUNT: JSON.stringify({ client_email: 'ops@example.iam.gserviceaccount.com', private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }) }) } as NodeJS.ProcessEnv;
  await sql`UPDATE integrations SET status = 'not_configured' WHERE id = 'search-console'`;
  const calls: string[] = [];
  const fetcher = async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url); calls.push(u);
    if (u.includes('oauth2')) { assert.match(String(init?.body), /assertion=[\w.-]+/); return json({ access_token: 't' }); }
    if (u.endsWith('/sites')) return json({ siteEntry: [{ siteUrl: 'sc-domain:join-studios.com', permissionLevel: 'siteOwner' }] });
    return json({ rows: [{ keys: ['2026-11-10'], clicks: 4, impressions: 120 }, { keys: ['2026-11-11'], clicks: 6, impressions: 150 }] });
  };
  const a = await runGsc(sql, { env, fetcher, now: new Date('2026-11-20T00:00:00Z') });
  assert.equal(a.status, 'ok'); assert.equal(a.written, 4);
  const [c] = await sql<{ state: string }[]>`SELECT state FROM channel_connections WHERE channel = 'search'`;
  assert.equal(c!.state, 'connected');
  const b = await runGsc(sql, { env, fetcher, now: new Date('2026-11-20T00:00:00Z') });
  assert.equal(b.written, 0, 'same values: nothing rewritten');
  assert.ok(!JSON.stringify(a).includes('PRIVATE KEY'));
});

test('GSC: no key, bad key or no property is unavailable and never connects the channel', async () => {
  assert.equal((await runGsc(sql, { env: {} as NodeJS.ProcessEnv })).status, 'unavailable');
  assert.equal((await runGsc(sql, { env: { GSC_SERVICE_ACCOUNT: '{"nope":1}' } as NodeJS.ProcessEnv })).status, 'failed');
  assert.equal(pickSite([{ siteUrl: 'https://x.test/', permissionLevel: 'siteUnverifiedUser' }]), null);
});

// ---------------------------------------------------------------- Stripe commission
test('Stripe commission: monthly application fees become actual revenue, idempotently; a refused key is unavailable', async () => {
  const txn = (id: string, amount: number, created: string, type = 'application_fee') => ({ id, amount, currency: 'aud', created: Math.floor(Date.parse(created) / 1000), type });
  const fetcher = async (url: string | URL | Request) => {
    const u = String(url);
    if (u.includes('type=application_fee_refund')) return json({ data: [txn('txn_r', -100, '2026-10-05T00:00:00Z', 'application_fee_refund')], has_more: false });
    return json({ data: [txn('txn_2', 500, '2026-10-20T00:00:00Z'), txn('txn_1', 700, '2026-10-02T00:00:00Z')], has_more: false });
  };
  const now = new Date('2026-11-20T00:00:00Z');
  const r1 = await syncApplicationFees(sql, { key: 'rk_test_x', fetcher, now });
  assert.equal(r1.status, 'ok'); assert.equal(r1.changed, 1);
  const [row] = await sql<{ platform_revenue_cents: string; basis: string }[]>`SELECT platform_revenue_cents::text, basis FROM revenue_recognition WHERE period = '2026-10' AND source = 'stripe_application_fee'`;
  assert.deepEqual([row!.platform_revenue_cents, row!.basis], ['1100', 'actual']);
  assert.equal((await syncApplicationFees(sql, { key: 'rk_test_x', fetcher, now })).changed, 0);
  const refused = await syncApplicationFees(sql, { key: 'rk_test_x', fetcher: async () => json({ error: { message: 'no' } }, 403), now });
  assert.equal(refused.status, 'unavailable');
  assert.equal((await syncApplicationFees(sql, { key: 'rk_test_x', fetcher: async () => { throw new Error('offline rk_test_x'); }, now })).status, 'failed');
});

// ---------------------------------------------------------------- bank statement import
const CSV = 'date,description,debit,credit,reference\n2026-11-03,"Stripe payout, Nov",,1200.50,po_abc\n03/11/2026,Coffee,4.50,,\n03/11/2026,Coffee,4.50,,\n';
test('statement parsing: CSV with quoted commas, debit/credit and repeated lines; OFX; bad rows reject the file', () => {
  const c = parseStatement(CSV);
  assert.deepEqual(c.errors, []); assert.equal(c.lines.length, 3);
  assert.equal(c.lines[0]!.amountCents, 120050); assert.equal(c.lines[1]!.amountCents, -450);
  assert.equal(new Set(statementHashes('a', c.lines)).size, 3, 'identical repeated lines are told apart by order');
  const o = parseStatement('<OFX><BANKTRANLIST><STMTTRN><TRNTYPE>CREDIT<DTPOSTED>20261103120000<TRNAMT>12.00<FITID>F1<NAME>Pay<MEMO>x</STMTTRN></BANKTRANLIST></OFX>');
  assert.equal(o.format, 'ofx'); assert.deepEqual(o.lines[0], { occurredOn: '2026-11-03', amountCents: 1200, description: 'Pay x', reference: 'F1' });
  assert.ok(parseStatement('date,amount\n2026-13-45,1').errors.length);
});

test('bank import: founder or accountant only, idempotent by line hash, overlap-safe, audited', async () => {
  await assert.rejects(importBankStatement(sql, viewer, { text: CSV }), (e: unknown) => e instanceof SvcError && e.code === 'forbidden');
  const a = await importBankStatement(sql, founder, { text: CSV }) as { changed: boolean; counts: { inserted: number } };
  assert.equal(a.changed, true); assert.equal(a.counts.inserted, 3);
  const audits = async () => (await sql<{ n: number }[]>`SELECT count(*)::int n FROM audit WHERE action = 'finance.bank_statement_imported' AND result = 'ok'`)[0]!.n;
  const before = await audits();
  const again = await importBankStatement(sql, founder, { text: CSV }) as { changed: boolean };
  assert.equal(again.changed, false); assert.equal(await audits(), before, 'a replay writes no audit row');
  const overlap = await importBankStatement(sql, founder, { text: `${CSV}2026-11-04,Rent,2000.00,,
` }) as { counts: { inserted: number } };
  assert.equal(overlap.counts.inserted, 1, 'only the new line is added');
  const [n] = await sql<{ n: number }[]>`SELECT count(*)::int n FROM fin_lines WHERE source = 'bank'`;
  assert.equal(n!.n, 4);
  await assert.rejects(importBankStatement(sql, founder, { text: 'date,amount\nnot-a-date,5' }), (e: unknown) => e instanceof SvcError && e.code === 'invalid');
});

// ---------------------------------------------------------------- CSAT survey
test('survey tokens: signed, tamper-evident, bound to survey id and score', () => {
  const id = '11111111-2222-3333-4444-555555555555';
  const t = surveyToken('s3cret', id, 4);
  assert.deepEqual(verifySurveyToken('s3cret', t), { id, score: 4 });
  assert.equal(verifySurveyToken('other', t), null);
  assert.equal(verifySurveyToken('s3cret', t.replace('.4.', '.5.')), null);
  assert.equal(verifySurveyToken(undefined, t), null);
});

test('survey: requested through a support.reply work order, suppressed contacts skipped, rating recorded once', async () => {
  const env = { INBOUND_WEBHOOK_SECRET: 'whsec-test', OPS_PUBLIC_URL: 'https://ops.example.test', RESEND_API_KEY: 're_test' } as NodeJS.ProcessEnv;
  const mk = async (n: string, email: string) => { const { case: c } = await openCase(sql, { kind: 'support', source: 'test', sourceExternalId: `csat-${n}`, department: 'support', owner: 'cx.lead', title: `t ${n}`, data: { contact: { email } }, actor: 'test' }); await sql`UPDATE cases SET status = 'resolved', closed_at = now() - interval '3 hours' WHERE id = ${c.id}`; return c.id; };
  const ok = await mk('ok', 'happy@example.test'); const blocked = await mk('blocked', 'stop@example.test');
  await sql`INSERT INTO contacts (name, email, suppressed, source) VALUES ('Stop', 'stop@example.test', true, 'test')`;
  assert.equal((await queueSurveys(sql, { env })).status, 'unavailable', 'template is still a draft');
  await sql`UPDATE knowledge SET status = 'approved', approved_by = 'founder-1' WHERE slug = 'support-csat'`;
  const run = await queueSurveys(sql, { env });
  assert.deepEqual([run.requested, run.skipped], [1, 1]);
  assert.equal((await queueSurveys(sql, { env })).requested, 0, 'never requested twice');
  const [wo] = await sql<{ input: { vars: Record<string, string> } }[]>`SELECT input FROM work_orders WHERE case_id = ${ok} AND kind = 'support.reply'`;
  const link = wo!.input.vars.l4!; const token = link.split('/survey/')[1]!;
  assert.equal((await recordSurveyRating(sql, token, env)).state, 'recorded');
  assert.equal((await recordSurveyRating(sql, token, env)).state, 'already');
  assert.equal((await recordSurveyRating(sql, token.slice(0, -2) + 'xx', env)).state, 'invalid');
  const [r] = await sql<{ score: number; channel: string }[]>`SELECT score, channel FROM csat_responses WHERE case_id = ${ok}`;
  assert.deepEqual([r!.score, r!.channel], [4, 'email_link']);
  const [none] = await sql<{ n: number }[]>`SELECT count(*)::int n FROM work_orders WHERE case_id = ${blocked} AND kind = 'support.reply' AND input->>'template' = 'support-csat'`;
  assert.equal(none!.n, 0);
});

// ---------------------------------------------------------------- runner
test('runIngestion: without credentials every job is unavailable, nothing throws, and no gate is claimed for them', async () => {
  const out = await runIngestion(sql, { env: {} as NodeJS.ProcessEnv });
  assert.equal(out.gsc.status, 'unavailable'); assert.equal(out.commission.status, 'unavailable'); assert.equal(out.disputes.status, 'unavailable');
  assert.equal(out.surveys.status, 'unavailable');
  const again = await runIngestion(sql, { env: {} as NodeJS.ProcessEnv });
  assert.equal(again.surveys.status, 'skipped', 'the heartbeat gate holds the survey job for its interval');
});
