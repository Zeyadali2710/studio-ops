import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { Sql } from '../src/db.ts';
import { freshDb } from './helpers.ts';
import { SvcError, type Actor } from '../src/svc/common.ts';
import * as G from '../src/svc/growth.ts';
import * as S from '../src/svc/sales.ts';
import * as P from '../src/svc/product.ts';
import * as K from '../src/svc/knowledge.ts';
import * as C from '../src/svc/compliance.ts';
import { ExperimentCreate } from '../src/contracts/product.ts';

let sql: Sql;
before(async () => { sql = await freshDb(); });
after(async () => { await sql.end(); });

const founder: Actor = { userId: 'founder1', role: 'founder' };
const legal: Actor = { userId: 'legal1', role: 'legal' };
const viewer: Actor = { userId: 'viewer1', role: 'viewer' };
const code = async (p: Promise<unknown>) => p.then(() => 'none', (e) => (e instanceof SvcError ? e.code : `db:${e?.code ?? e?.message}`));
const audits = async (action: string) => (await sql<{ n: number }[]>`SELECT count(*)::int n FROM audit WHERE action = ${action}`)[0]!.n;
const sha = (c: string) => c.repeat(64);
const salon = async (name: string, o: { consent?: string; suppressed?: boolean; email?: string } = {}) => (await sql<{ id: string }[]>`
  INSERT INTO contacts (name, kind, source, consent_basis, suppressed, email) VALUES (${name}, 'salon', 'test', ${o.consent ?? null}, ${o.suppressed ?? false}, ${o.email ?? null}) RETURNING id`)[0]!.id;
const campaign = async (name = 'c1') => (await sql<{ id: string }[]>`INSERT INTO campaigns (name, channel) VALUES (${name}, 'email') RETURNING id`)[0]!.id;

test('migrations 030-034 apply: tables exist, channels start not connected', async () => {
  const t = ['creative_assets', 'channel_connections', 'channel_metrics', 'campaign_attribution', 'audiences', 'deals', 'deal_stage_history', 'onboarding_checklists', 'onboarding_items', 'account_interactions',
    'experiments', 'experiment_variants', 'experiment_results', 'design_assets', 'design_reviews', 'knowledge_department_tags', 'evaluation_runs', 'compliance_reviews', 'compliance_review_decisions', 'privacy_case_log', 'document_register', 'document_versions'];
  const rows = await sql<{ table_name: string }[]>`SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_name = ANY(${t})`;
  assert.equal(rows.length, t.length);
  const ch = await G.channelOverview(sql);
  assert.deepEqual(ch.map((c) => [c.channel, c.state]).sort(), [['email', 'not_connected'], ['search', 'not_connected'], ['social', 'not_connected']]);
  assert.ok(ch.every((c) => c.metrics.length === 0 && c.requiredCredential.length > 10));
});

test('channel metrics: refused until connected, by the service and by the database', async () => {
  assert.equal(await code(G.recordChannelMetric(sql, founder, 'social', { metric: 'reach', periodStart: '2026-11-01', periodEnd: '2026-11-07', value: 10 })), 'not_connected');
  assert.equal(await code(G.markChannelConnected(sql, founder, 'social')), 'not_connected'); // integration is not_configured
  const [c] = await sql<{ id: string }[]>`SELECT id FROM channel_connections WHERE channel = 'social'`;
  const direct = await sql`INSERT INTO channel_metrics (connection_id, metric, period_start, period_end, value, fetched_at) VALUES (${c!.id}, 'reach', '2026-11-01', '2026-11-07', 5, now())`.then(() => 'inserted', (e) => e.message);
  assert.match(String(direct), /connected provider/);
  await sql`INSERT INTO channel_metrics (connection_id, metric, period_start, period_end) VALUES (${c!.id}, 'reach', '2026-11-01', '2026-11-07')`; // null value is allowed and stays null
  const [m] = await sql<{ value: string | null }[]>`SELECT value FROM channel_metrics WHERE connection_id = ${c!.id}`;
  assert.equal(m!.value, null);
  // once the integration is healthy a founder can connect it; then values store and replay is a no-op
  await sql`UPDATE integrations SET status = 'ok' WHERE id = 'social-channel'`;
  assert.equal((await G.markChannelConnected(sql, founder, 'social')).changed, true);
  assert.equal((await G.markChannelConnected(sql, founder, 'social')).changed, false);
  const rec = { metric: 'reach' as const, periodStart: '2026-11-01', periodEnd: '2026-11-07', value: 120 };
  assert.equal((await G.recordChannelMetric(sql, founder, 'social', rec)).changed, true);
  assert.equal((await G.recordChannelMetric(sql, founder, 'social', rec)).changed, false);
  const social = (await G.channelOverview(sql)).find((x) => x.channel === 'social')!;
  assert.equal(social.metrics[0]!.value, 120);
  assert.equal(await audits('growth.channel.metric'), 1);
});

test('creative asset approval: state machine, claims check, idempotent, audited, DB constraint', async () => {
  const camp = await campaign();
  const a = await G.createAsset(sql, founder, { name: 'Hero image', kind: 'image', campaignId: camp, idempotencyKey: 'asset-key-1' });
  assert.equal((await G.createAsset(sql, founder, { name: 'Hero image', kind: 'image', campaignId: camp, idempotencyKey: 'asset-key-1' })).changed, false);
  assert.equal(await code(G.decideAsset(sql, founder, a.id, { decision: 'approved', note: 'ok', claimsChecked: true })), 'bad_state'); // not submitted
  assert.equal((await G.submitAsset(sql, founder, a.id)).changed, true);
  assert.equal((await G.submitAsset(sql, founder, a.id)).changed, false);
  assert.equal(await code(G.decideAsset(sql, founder, a.id, { decision: 'approved', note: 'ok' })), 'claims_unchecked');
  assert.equal((await G.decideAsset(sql, founder, a.id, { decision: 'approved', note: 'claims verified', claimsChecked: true })).changed, true);
  assert.equal((await G.decideAsset(sql, founder, a.id, { decision: 'approved', note: 'again', claimsChecked: true })).changed, false);
  assert.equal(await code(G.decideAsset(sql, founder, a.id, { decision: 'rejected', note: 'flip' })), 'bad_state');
  assert.equal(await audits('growth.asset.decided'), 1);
  const [{ n }] = await sql<{ n: number }[]>`SELECT count(*)::int n FROM campaign_items`; assert.equal(n, 0, 'approval never queues or publishes anything');
  const [d] = await sql<{ id: string }[]>`INSERT INTO creative_assets (name, kind, submitted_by) VALUES ('x', 'copy', 'u') RETURNING id`;
  assert.ok(await sql`UPDATE creative_assets SET approval_state = 'approved' WHERE id = ${d!.id}`.then(() => false, () => true), 'approved needs decider and checked claims');
});

test('attribution needs evidence; audience size honours consent and suppression', async () => {
  const camp = await campaign('c2');
  assert.ok(await sql`INSERT INTO campaign_attribution (campaign_id, outcome, method, evidence, occurred_at, recorded_by) VALUES (${camp}, 'lead', 'utm', '  ', now(), 'u')`.then(() => false, () => true));
  await G.recordAttribution(sql, founder, { campaignId: camp, outcome: 'lead', method: 'tracked_link', evidence: 'link click id 1', occurredAt: new Date().toISOString(), idempotencyKey: 'attr-key-1' });
  await G.recordAttribution(sql, founder, { campaignId: camp, outcome: 'lead', method: 'tracked_link', evidence: 'link click id 1', occurredAt: new Date().toISOString(), idempotencyKey: 'attr-key-1' });
  assert.equal((await G.attributionSummary(sql)).find((r) => r.campaign_id === camp)!.n, 1);
  await salon('ok express', { consent: 'express', email: 'a@x.test' });
  await salon('ok inferred', { consent: 'inferred', email: 'b@x.test' });
  await salon('opted out', { consent: 'express', suppressed: true, email: 'c@x.test' });
  await salon('no consent', { consent: 'none', email: 'd@x.test' });
  await salon('no email', { consent: 'express' });
  await G.createAudience(sql, founder, { name: 'All salons', description: '', channel: 'email', definition: {} });
  await G.createAudience(sql, founder, { name: 'Social followers', description: '', channel: 'social', definition: {} });
  const auds = await G.listAudiences(sql);
  const em = auds.find((x) => x.name === 'All salons')!; assert.equal(em.reachable, 2); assert.ok(em.matching! >= 5);
  assert.equal(auds.find((x) => x.name === 'Social followers')!.reachable, null, 'unknown, never zero');
  const [{ n }] = await sql<{ n: number }[]>`SELECT count(*)::int n FROM audiences WHERE name = 'All salons'`; assert.equal(n, 1);
});

test('deals: stage moves are idempotent, audited, history is append-only, closed deals stay closed', async () => {
  const sid = await salon('Deal salon', { consent: 'express', email: 'e@x.test' });
  assert.equal(await code(S.createDeal(sql, founder, { contactId: crypto.randomUUID(), title: 't', stage: 'lead' })), 'not_found');
  const d = await S.createDeal(sql, founder, { contactId: sid, title: 'Pilot', stage: 'lead', idempotencyKey: 'deal-key-1' });
  assert.equal((await S.createDeal(sql, founder, { contactId: sid, title: 'Pilot', stage: 'lead', idempotencyKey: 'deal-key-1' })).changed, false);
  let ps = (await S.pipelineSummary(sql)).find((x) => x.stage === 'lead')!;
  assert.equal(ps.deals, 1); assert.equal(ps.unquoted, 1); assert.equal(ps.quotedValueCents, null, 'unquoted is null, not zero');
  const mv = await S.moveDealStage(sql, founder, d.id, { stage: 'qualified', idempotencyKey: 'move-key-1' });
  assert.equal(mv.changed, true);
  assert.equal((await S.moveDealStage(sql, founder, d.id, { stage: 'qualified', idempotencyKey: 'move-key-1' })).changed, false);
  assert.equal((await S.moveDealStage(sql, founder, d.id, { stage: 'qualified' })).changed, false);
  assert.equal(await audits('sales.deal.stage_moved'), 1);
  await S.updateDealQuote(sql, founder, d.id, { valueCents: 120000, expectedClose: '2026-12-31' });
  assert.equal((await S.updateDealQuote(sql, founder, d.id, { valueCents: 120000 })).changed, false);
  ps = (await S.pipelineSummary(sql)).find((x) => x.stage === 'qualified')!; assert.equal(ps.quotedValueCents, 120000);
  assert.equal(await code(S.moveDealStage(sql, founder, d.id, { stage: 'lost' })), 'lost_reason_required');
  await S.moveDealStage(sql, founder, d.id, { stage: 'won' });
  assert.equal(await code(S.moveDealStage(sql, founder, d.id, { stage: 'negotiation' })), 'deal_closed');
  assert.equal((await S.dealHistory(sql, d.id)).map((h) => h.to_stage).join('>'), 'lead>qualified>won');
  assert.ok(await sql`UPDATE deal_stage_history SET actor = 'x'`.then(() => false, () => true));
  assert.ok(await sql`DELETE FROM deal_stage_history`.then(() => false, () => true));
  assert.ok(await sql`UPDATE deals SET stage = 'lost', closed_at = now(), lost_reason = '' WHERE id = ${d.id}`.then(() => false, () => true), 'lost needs a reason at the database too');
  const [{ n }] = await sql<{ n: number }[]>`SELECT count(*)::int n FROM campaign_items`; assert.equal(n, 0, 'no outbound message was created');
});

test('onboarding checklist and interaction log', async () => {
  const sid = await salon('Onboard salon', { consent: 'express', email: 'f@x.test' });
  const c = await S.createChecklist(sql, founder, { contactId: sid });
  assert.equal((await S.createChecklist(sql, founder, { contactId: sid })).changed, false);
  const items = await sql<{ id: string }[]>`SELECT id FROM onboarding_items WHERE checklist_id = ${c.id} ORDER BY position`;
  assert.ok(items.length >= 5);
  assert.equal((await S.updateChecklistItem(sql, founder, items[0]!.id, { done: true })).changed, true);
  assert.equal((await S.updateChecklistItem(sql, founder, items[0]!.id, { done: true })).changed, false);
  assert.equal(await code(S.updateChecklistItem(sql, founder, items[0]!.id, { blockedReason: 'waiting on owner' })), 'done_and_blocked');
  assert.equal((await S.updateChecklistItem(sql, founder, items[1]!.id, { blockedReason: 'waiting on owner' })).changed, true);
  const [r] = await sql<{ done_by: string; done_at: Date | null }[]>`SELECT done_by, done_at FROM onboarding_items WHERE id = ${items[0]!.id}`; assert.equal(r!.done_by, 'founder1'); assert.ok(r!.done_at);
  const i1 = await S.logInteraction(sql, founder, { contactId: sid, kind: 'call', direction: 'outbound', summary: 'Intro call', idempotencyKey: 'inter-key-1' });
  assert.equal((await S.logInteraction(sql, founder, { contactId: sid, kind: 'call', direction: 'outbound', summary: 'Intro call', idempotencyKey: 'inter-key-1' })).id, i1.id);
  assert.equal((await S.listInteractions(sql, sid)).length, 1);
});

test('experiments: never conclusive without sufficient sample and threshold; DB backs it up', async () => {
  const spec = ExperimentCreate.parse({ key: 'new-onboarding', title: 'New onboarding', hypothesis: 'Shorter flow lifts activation', primaryMetric: 'activation', minEffect: 0.05, plannedSamplePerVariant: 100,
    variants: [{ key: 'control', name: 'Control', isControl: true }, { key: 'short', name: 'Short flow' }] });
  assert.equal(ExperimentCreate.safeParse({ ...spec, variants: spec.variants.map((v) => ({ ...v, isControl: false })) }).success, false);
  const x = await P.createExperiment(sql, founder, spec);
  assert.equal((await P.createExperiment(sql, founder, spec)).changed, false);
  assert.equal(await code(P.recordExperimentResult(sql, founder, x.id, { variantKey: 'control', sampleSize: 10, conversions: 1, source: 'analytics' })), 'not_running');
  await P.startExperiment(sql, founder, x.id); assert.equal((await P.startExperiment(sql, founder, x.id)).changed, false);
  assert.equal((await P.assessExperiment(sql, x.id)).verdict, 'no_data');
  await P.recordExperimentResult(sql, founder, x.id, { variantKey: 'control', sampleSize: 40, conversions: 4, source: 'analytics', idempotencyKey: 'res-key-001' });
  await P.recordExperimentResult(sql, founder, x.id, { variantKey: 'short', sampleSize: 40, conversions: 12, source: 'analytics' });
  const early = await P.assessExperiment(sql, x.id);
  assert.equal(early.sufficient, false); assert.equal(early.verdict, 'insufficient_sample'); assert.equal(early.variants[1]!.liftVsControl! > 0.05, true, 'a big early lift is still not enough');
  assert.equal(await code(P.concludeExperiment(sql, founder, x.id, { conclusion: 'conclusive_win', note: 'looks great' })), 'insufficient_sample');
  assert.ok(await sql`UPDATE experiments SET status = 'concluded', conclusion = 'conclusive_win', concluded_by = 'u', concluded_at = now() WHERE id = ${x.id}`.then(() => false, () => true), 'DB refuses conclusive without the sufficiency flag');
  // sufficient but lift below threshold
  await P.recordExperimentResult(sql, founder, x.id, { variantKey: 'control', sampleSize: 100, conversions: 20, source: 'analytics' });
  await P.recordExperimentResult(sql, founder, x.id, { variantKey: 'short', sampleSize: 100, conversions: 22, source: 'analytics' });
  const mid = await P.assessExperiment(sql, x.id); assert.equal(mid.sufficient, true); assert.equal(mid.verdict, 'sufficient_below_threshold');
  assert.equal(await code(P.concludeExperiment(sql, founder, x.id, { conclusion: 'conclusive_win', note: 'n' })), 'effect_below_threshold');
  await P.recordExperimentResult(sql, founder, x.id, { variantKey: 'short', sampleSize: 120, conversions: 40, source: 'analytics' });
  assert.equal((await P.assessExperiment(sql, x.id)).verdict, 'sufficient_win');
  assert.equal((await P.concludeExperiment(sql, founder, x.id, { conclusion: 'conclusive_win', note: 'Beats control by more than 5 points on the planned sample' })).changed, true);
  assert.equal((await P.concludeExperiment(sql, founder, x.id, { conclusion: 'conclusive_win', note: 'repeat' })).changed, false);
  assert.equal(await code(P.concludeExperiment(sql, founder, x.id, { conclusion: 'inconclusive', note: 'flip' })), 'already_concluded');
  const [row] = await sql<{ sufficiency_met: boolean }[]>`SELECT sufficiency_met FROM experiments WHERE id = ${x.id}`; assert.equal(row!.sufficiency_met, true);
  assert.equal(await audits('product.experiment.concluded'), 1);
  // inconclusive is always allowed, even with no sufficiency
  const y = await P.createExperiment(sql, founder, { ...spec, key: 'second-test' }); await P.startExperiment(sql, founder, y.id);
  assert.equal((await P.concludeExperiment(sql, founder, y.id, { conclusion: 'inconclusive', note: 'Stopped early, not enough traffic' })).changed, true);
  assert.equal((await P.listExperiments(sql)).find((e) => e.key === 'second-test')!.sufficiency_met, false);
  assert.ok(await sql`INSERT INTO experiment_results (variant_id, sample_size, conversions, source, recorded_by) SELECT id, 5, 6, 's', 'u' FROM experiment_variants LIMIT 1`.then(() => false, () => true), 'conversions cannot exceed sample');
});

test('design assets and reviews', async () => {
  const d1 = await P.createDesignAsset(sql, founder, { name: 'Booking flow', kind: 'design', sha256: sha('a'), classification: 'internal' });
  assert.equal(d1.version, 1);
  assert.equal((await P.createDesignAsset(sql, founder, { name: 'Booking flow', kind: 'design', sha256: sha('a'), classification: 'internal' })).changed, false);
  const d2 = await P.createDesignAsset(sql, founder, { name: 'Booking flow', kind: 'design', sha256: sha('b'), classification: 'internal' }); assert.equal(d2.version, 2);
  const r = await P.requestDesignReview(sql, founder, { designAssetId: d2.id, reviewer: 'founder' });
  assert.equal((await P.requestDesignReview(sql, founder, { designAssetId: d2.id, reviewer: 'founder' })).id, r.id, 'one open review per design');
  assert.equal((await P.decideDesignReview(sql, founder, r.id, { state: 'changes_requested', note: 'tighten spacing' })).changed, true);
  assert.equal((await P.decideDesignReview(sql, founder, r.id, { state: 'changes_requested', note: 'tighten spacing' })).changed, false);
  assert.equal(await code(P.decideDesignReview(sql, founder, r.id, { state: 'approved', note: 'changed my mind' })), 'bad_state');
  const r2 = await P.requestDesignReview(sql, founder, { designAssetId: d2.id, reviewer: 'founder' }); assert.notEqual(r2.id, r.id);
  await P.decideDesignReview(sql, founder, r2.id, { state: 'approved', note: 'good' });
  const a = (await P.listDesignAssets(sql)).find((x) => x.id === d2.id)!; assert.equal(a.status, 'approved'); assert.equal(a.approved_by, 'founder1');
  assert.equal(await code(P.requestDesignReview(sql, founder, { designAssetId: d2.id, reviewer: 'founder' })), 'bad_state');
});

test('knowledge: department tags and evaluation run history', async () => {
  await sql`INSERT INTO knowledge (slug, version, title, body, source) VALUES ('refund-guide', 1, 'Refund guide', 'body', 'test')`;
  assert.equal(await code(K.tagKnowledge(sql, founder, { slug: 'nope', departmentId: 'support' })), 'not_found');
  assert.equal((await K.tagKnowledge(sql, founder, { slug: 'refund-guide', departmentId: 'support' })).changed, true);
  assert.equal((await K.tagKnowledge(sql, founder, { slug: 'refund-guide', departmentId: 'support' })).changed, false);
  assert.equal(await audits('knowledge.tagged'), 1);
  assert.deepEqual((await K.knowledgeTags(sql)).get('refund-guide'), ['support']);
  assert.equal((await K.untagKnowledge(sql, founder, { slug: 'refund-guide', departmentId: 'support' })).changed, true);
  const run = await K.runAndRecordEvaluation(sql, founder, { trigger: 'manual', idempotencyKey: 'eval-key-0001' });
  assert.equal(run.changed, true);
  assert.equal((await K.runAndRecordEvaluation(sql, founder, { trigger: 'manual', idempotencyKey: 'eval-key-0001' })).changed, false);
  const h = await K.evaluationHistory(sql); assert.equal(h.length, 1); assert.ok(h[0]!.total > 0); assert.ok(h[0]!.routingAccuracy >= 0 && h[0]!.routingAccuracy <= 1);
  assert.ok(await sql`UPDATE evaluation_runs SET total = 0`.then(() => false, () => true), 'history is append-only');
});

test('compliance reviews: only a signed-in founder or legal decides; AI-prepared stays labelled', async () => {
  assert.equal(await code(C.createReview(sql, viewer, { subjectKind: 'obligation', subjectRef: 'x', title: 't', summary: '', preparedBy: 'legal.analyst', preparedByAi: true })), 'forbidden');
  const r = await C.createReview(sql, legal, { subjectKind: 'obligation', subjectRef: 'privacy-act', title: 'Does the APPs threshold apply?', summary: 'prepared', preparedBy: 'legal.analyst', preparedByAi: true, idempotencyKey: 'rev-key-0001' });
  assert.equal((await C.createReview(sql, legal, { subjectKind: 'obligation', subjectRef: 'privacy-act', title: 'Does the APPs threshold apply?', summary: 'prepared', preparedBy: 'legal.analyst', preparedByAi: true, idempotencyKey: 'rev-key-0001' })).changed, false);
  let row = (await C.listReviews(sql)).find((x) => x.id === r.id)!; assert.equal(row.decision, null); assert.equal(row.prepared_by_ai, true);
  assert.equal(await code(C.decideReview(sql, { userId: 'agent', role: 'viewer' }, r.id, { decision: 'confirmed', note: 'x' })), 'forbidden');
  assert.equal((await C.decideReview(sql, legal, r.id, { decision: 'confirmed', note: 'Reviewed with counsel' })).changed, true);
  assert.equal((await C.decideReview(sql, legal, r.id, { decision: 'confirmed', note: 'Reviewed with counsel' })).changed, false);
  assert.equal((await C.decideReview(sql, founder, r.id, { decision: 'needs_more', note: 'Need the turnover figure' })).changed, true, 'a later decision supersedes; history kept');
  row = (await C.listReviews(sql)).find((x) => x.id === r.id)!; assert.equal(row.decision, 'needs_more'); assert.equal(row.decided_role, 'founder');
  assert.equal((await sql`SELECT 1 FROM compliance_review_decisions WHERE review_id = ${r.id}`).length, 2);
  assert.equal(await audits('compliance.review.decided'), 2);
  assert.ok(await sql`UPDATE compliance_review_decisions SET note = 'edited'`.then(() => false, () => true));
  assert.ok(await sql`INSERT INTO compliance_review_decisions (review_id, decision, decided_by, decided_role, note) VALUES (${r.id}, 'confirmed', 'x', 'viewer', 'n')`.then(() => false, () => true), 'DB: decider role must be founder or legal');
});

test('privacy case log is founder only and never leaks into audit', async () => {
  const [c] = await sql<{ id: string }[]>`INSERT INTO cases (kind, source, source_external_id, department, owner, sensitivity, title) VALUES ('compliance', 't', 'priv-1', 'compliance', 'legal.lead', 'restricted', 'x') RETURNING id`;
  const secret = 'Customer Jane Citizen asked for her records';
  assert.equal(await code(C.appendPrivacyLog(sql, legal, { caseId: c!.id, kind: 'note', note: secret })), 'forbidden');
  assert.equal(await code(C.appendPrivacyLog(sql, viewer, { caseId: c!.id, kind: 'note', note: secret })), 'forbidden');
  assert.equal(await code(C.appendPrivacyLog(sql, founder, { caseId: crypto.randomUUID(), kind: 'note', note: 'x' })), 'not_found');
  const e = await C.appendPrivacyLog(sql, founder, { caseId: c!.id, kind: 'note', note: secret, idempotencyKey: 'priv-key-001' });
  assert.equal((await C.appendPrivacyLog(sql, founder, { caseId: c!.id, kind: 'note', note: secret, idempotencyKey: 'priv-key-001' })).id, e.id);
  assert.equal((await C.privacyLog(sql, founder, c!.id))!.length, 1);
  assert.equal(await C.privacyLog(sql, legal, c!.id), null); assert.equal(await C.privacyLog(sql, viewer, c!.id), null);
  assert.equal(await C.privacyLogCount(sql, founder), 1); assert.equal(await C.privacyLogCount(sql, legal), null, 'no count for other roles');
  const leaked = await sql`SELECT 1 FROM audit WHERE detail::text ILIKE '%Jane%' OR resource ILIKE '%Jane%'`; assert.equal(leaked.length, 0);
  assert.ok(await sql`DELETE FROM privacy_case_log`.then(() => false, () => true), 'append-only');
});

test('document register: access classes hide rows, counts and search; versions are immutable and idempotent', async () => {
  await C.registerDocument(sql, founder, { ref: 'privacy-policy', title: 'Privacy policy', owner: 'legal', accessClass: 'public' });
  const secret = await C.registerDocument(sql, founder, { ref: 'acquisition-terms', title: 'Confidential acquisition terms', owner: 'founder', accessClass: 'founder_only' });
  const counsel = await C.registerDocument(sql, founder, { ref: 'counsel-advice', title: 'Counsel advice memo', owner: 'legal', accessClass: 'legal_only' });
  assert.equal((await C.registerDocument(sql, founder, { ref: 'privacy-policy', title: 'dup', owner: 'x', accessClass: 'public' })).changed, false);
  assert.equal(await code(C.registerDocument(sql, legal, { ref: 'x-secret', title: 't', owner: 'o', accessClass: 'founder_only' })), 'forbidden');
  const v1 = await C.addDocumentVersion(sql, founder, secret.id, { location: 'artifact:1', sha256: sha('1'), changeNote: 'first' }); assert.equal(v1.version, 1);
  assert.equal((await C.addDocumentVersion(sql, founder, secret.id, { location: 'artifact:1', sha256: sha('1'), changeNote: 'again' })).changed, false);
  assert.equal((await C.addDocumentVersion(sql, founder, secret.id, { location: 'artifact:2', sha256: sha('2'), changeNote: 'second' })).version, 2);
  assert.equal(await code(C.addDocumentVersion(sql, legal, secret.id, { location: 'a', sha256: sha('3') , changeNote: '' })), 'not_found', 'legal cannot even see the founder-only document');
  assert.equal(await C.documentVersions(sql, legal, secret.id), null);
  assert.equal((await C.documentVersions(sql, founder, secret.id))!.length, 2);
  assert.equal((await C.documentVersions(sql, legal, counsel.id))!.length, 0);
  const refs = async (a: Actor, term = '') => (await C.listDocuments(sql, a, term)).map((d) => d.ref).sort();
  assert.deepEqual(await refs(founder), ['acquisition-terms', 'counsel-advice', 'privacy-policy']);
  assert.deepEqual(await refs(legal), ['counsel-advice', 'privacy-policy']);
  assert.deepEqual(await refs(viewer), ['privacy-policy']);
  assert.deepEqual(await refs(legal, 'acquisition'), [], 'search finds nothing hidden');
  assert.deepEqual(await refs(founder, 'acquisition'), ['acquisition-terms']);
  const leaked = await sql`SELECT 1 FROM audit WHERE detail::text ILIKE '%acquisition%' OR resource ILIKE '%acquisition%'`; assert.equal(leaked.length, 0, 'audit uses ids, not titles or refs');
  assert.ok(await sql`UPDATE document_versions SET sha256 = 'x'`.then(() => false, () => true), 'versions are immutable');
});
