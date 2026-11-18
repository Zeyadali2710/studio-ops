import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { freshDb } from './helpers.ts';
import type { Sql } from '../src/db.ts';
import { createPlanItem, movePlanItem, getPlan, listMilestones, listBuildRuns, hasPlan } from '../src/svc/engineering.ts';
import { requestRunbookExecution, recordProbeSample, probeSummaries } from '../src/svc/reliability.ts';
import { setFindingStatus, listFindings, recordAccessReview, listAccessReviews } from '../src/svc/security.ts';
import { Forbidden } from '../src/svc/idem.ts';

let sql: Sql;
before(async () => { sql = await freshDb(); });
after(async () => { await sql.end(); });

const auditCount = async (action: string, result?: string) => (await sql<{ n: number }[]>`SELECT count(*)::int n FROM audit WHERE action = ${action} AND (${result ?? null}::text IS NULL OR result = ${result ?? null})`)[0]!.n;

test('migrations 010-012 create the Backend A tables, empty (no fake seed rows)', async () => {
  for (const t of ['svc_commands', 'delivery_plan_items', 'plan_dependencies', 'plan_milestones', 'code_changes', 'build_runs', 'service_probes', 'service_metrics', 'maintenance_windows', 'backups', 'restore_exercises', 'runbooks', 'runbook_executions', 'security_findings', 'vulnerabilities', 'access_reviews']) {
    const [r] = await sql.unsafe(`SELECT count(*)::int n FROM ${t}`);
    assert.equal(r!.n, 0, `${t} must start empty`);
  }
  assert.equal(await hasPlan(sql), false);
  const plan = await getPlan(sql, 'founder');
  assert.deepEqual([plan.source, plan.state, plan.tasks.length], ['live', 'ready', 0]);
  await assert.rejects(sql`INSERT INTO delivery_plan_items (title, start_date, end_date) VALUES ('x', '2026-02-02', '2026-02-01')`, 'end before start is rejected by the database');
});

test('build_runs backfill derives only from real release smoke results', async () => {
  // The migration already ran on an empty releases table; re-running its SELECT shape against a real row proves the mapping and the unique index.
  const [rel] = await sql<{ id: string }[]>`INSERT INTO releases (repo, commit_sha, environment, target, status, smoke) VALUES ('studio', 'abc1234567', 'staging', 'api', 'smoke_failed', '{"code":1}') RETURNING id`;
  await sql`INSERT INTO build_runs (release_id, repo, commit_sha, kind, status, source, detail) SELECT id, repo, commit_sha, 'smoke', 'failed', 'release.smoke', smoke FROM releases WHERE id = ${rel!.id}`;
  await assert.rejects(sql`INSERT INTO build_runs (release_id, repo, commit_sha, kind, status) VALUES (${rel!.id}, 'studio', 'abc1234567', 'smoke', 'passed')`, 'one smoke row per release');
  const runs = await listBuildRuns(sql);
  assert.equal(runs.length, 1); assert.equal(runs[0]!.status, 'failed'); assert.equal(runs[0]!.kind, 'smoke');
});

test('plan: dependency enforcement on create and move, completed items frozen', async () => {
  const a = await createPlanItem(sql, 'founder', 'founder', { title: 'API', start: '2026-03-01', end: '2026-03-10', idempotencyKey: 'plan-create-a' });
  assert.ok(a.ok); const aId = a.ok ? a.task.id : '';
  const early = await createPlanItem(sql, 'founder', 'founder', { title: 'UI', start: '2026-03-05', end: '2026-03-12', dependsOn: [aId], idempotencyKey: 'plan-create-bad' });
  assert.equal(early.ok, false); assert.equal(early.ok ? '' : early.error, 'dependency_violation');
  const b = await createPlanItem(sql, 'founder', 'founder', { title: 'UI', start: '2026-03-10', end: '2026-03-15', dependsOn: [aId], idempotencyKey: 'plan-create-b' });
  assert.ok(b.ok); const bId = b.ok ? b.task.id : '';
  assert.deepEqual((await getPlan(sql, 'founder')).tasks.find((t) => t.id === bId)!.dependsOn, [aId]);

  const tooEarly = await movePlanItem(sql, 'founder', 'founder', { id: bId, start: '2026-03-09', end: '2026-03-14', idempotencyKey: 'move-too-early' });
  assert.equal(tooEarly.error, 'dependency_violation');
  const pushesDependent = await movePlanItem(sql, 'founder', 'founder', { id: aId, start: '2026-03-01', end: '2026-03-11', idempotencyKey: 'move-push-dep' });
  assert.equal(pushesDependent.error, 'dependency_violation');
  assert.equal((await movePlanItem(sql, 'founder', 'founder', { id: aId, start: '2026-03-02', end: '2026-03-05', idempotencyKey: 'move-bad-range1' })).ok, true, 'shrinking the predecessor is allowed');
  assert.equal((await movePlanItem(sql, 'founder', 'founder', { id: aId, start: '2026-03-09', end: '2026-03-04', idempotencyKey: 'move-bad-range2' })).error, 'invalid_range');
  assert.equal((await movePlanItem(sql, 'founder', 'founder', { id: aId, start: '2026-02-30', end: '2026-03-04', idempotencyKey: 'move-bad-date01' })).error, 'invalid_range');
  assert.equal((await movePlanItem(sql, 'founder', 'founder', { id: 'nope', start: '2026-03-01', end: '2026-03-04', idempotencyKey: 'move-unknown01' })).error, 'unknown_task');

  await sql`UPDATE delivery_plan_items SET status = 'completed' WHERE id = ${aId}`;
  assert.equal((await movePlanItem(sql, 'founder', 'founder', { id: aId, start: '2026-03-02', end: '2026-03-06', idempotencyKey: 'move-completed1' })).error, 'task_completed');
  assert.ok(await auditCount('engineering.plan.move', 'denied') >= 5);
});

test('plan move is idempotent: same key replays the stored result, one audit row, one version bump', async () => {
  const c = await createPlanItem(sql, 'founder', 'founder', { title: 'Solo', start: '2026-04-01', end: '2026-04-05', idempotencyKey: 'plan-create-solo' });
  const id = c.ok ? c.task.id : '';
  const req = { id, start: '2026-04-02', end: '2026-04-06', idempotencyKey: 'move-idem-0001' };
  const before = await auditCount('engineering.plan.move', 'ok');
  const r1 = await movePlanItem(sql, 'founder', 'founder', req);
  const r2 = await movePlanItem(sql, 'founder', 'founder', req);
  assert.deepEqual(r1, r2); assert.equal(r1.ok, true); assert.equal(r1.simulated, false);
  assert.equal(await auditCount('engineering.plan.move', 'ok'), before + 1);
  const [row] = await sql<{ version: number; start: string }[]>`SELECT version, to_char(start_date, 'YYYY-MM-DD') start FROM delivery_plan_items WHERE id = ${id}`;
  assert.equal(row!.version, 2); assert.equal(row!.start, '2026-04-02');
  const again = await createPlanItem(sql, 'founder', 'founder', { title: 'Solo', start: '2026-04-01', end: '2026-04-05', idempotencyKey: 'plan-create-solo' });
  assert.equal(again.ok && again.task.id, id, 'create replays too');
  assert.equal((await sql`SELECT 1 FROM delivery_plan_items WHERE title = 'Solo'`).length, 1);
});

test('milestones read with their release status', async () => {
  const [rel] = await sql<{ id: string }[]>`SELECT id FROM releases LIMIT 1`;
  await sql`INSERT INTO plan_milestones (title, due_date, release_id) VALUES ('Launch', '2026-05-01', ${rel!.id})`;
  const m = await listMilestones(sql);
  assert.equal(m[0]!.title, 'Launch'); assert.equal(m[0]!.date, '2026-05-01'); assert.equal(m[0]!.releaseStatus, 'smoke_failed');
});

test('role masking: restricted case items and non-founder commands', async () => {
  const [c] = await sql<{ id: string }[]>`INSERT INTO cases (kind, source, source_external_id, department, owner, title, sensitivity) VALUES ('engineering', 't', 'svc-a-1', 'engineering', 'eng.lead', 'Secret customer matter', 'restricted') RETURNING id`;
  await sql`INSERT INTO delivery_plan_items (title, start_date, end_date, case_id, blocked_reason, status) VALUES ('Secret customer matter', '2026-06-01', '2026-06-02', ${c!.id}, 'customer said private thing', 'blocked')`;
  const masked = (await getPlan(sql, 'viewer')).tasks.find((t) => t.start === '2026-06-01')!;
  assert.equal(masked.title, 'Restricted work item'); assert.equal(masked.blockedReason, null);
  assert.equal((await getPlan(sql, 'founder')).tasks.find((t) => t.start === '2026-06-01')!.title, 'Secret customer matter');
  await assert.rejects(movePlanItem(sql, 'acct', 'accountant', { id: masked.id, start: '2026-06-02', end: '2026-06-03', idempotencyKey: 'move-forbidden1' }), Forbidden);
});

test('runbook execution request: decision opened, nothing executed, idempotent, audited, founder only', async () => {
  const [rb] = await sql<{ id: string }[]>`INSERT INTO runbooks (slug, title, risk, steps) VALUES ('restart-api', 'Restart the API', 'high', '[{"title":"Drain"}]') RETURNING id`;
  const wosBefore = (await sql`SELECT 1 FROM work_orders`).length;
  const req = { runbookId: rb!.id, reason: 'API unresponsive', idempotencyKey: 'runbook-req-001' };
  const r1 = await requestRunbookExecution(sql, 'founder', 'founder', req);
  const r2 = await requestRunbookExecution(sql, 'founder', 'founder', req);
  assert.equal(r1.ok, true); assert.deepEqual(r1, r2);
  assert.equal((await sql`SELECT 1 FROM runbook_executions`).length, 1);
  const [d] = await sql<{ kind: string; status: string }[]>`SELECT kind, status FROM decisions WHERE id = ${r1.decisionId!}`;
  assert.deepEqual([d!.kind, d!.status], ['runbook_execution', 'pending']);
  assert.equal((await sql`SELECT 1 FROM work_orders`).length, wosBefore, 'no work order or external effect is created');
  assert.equal(await auditCount('reliability.runbook.request', 'ok'), 1);
  const unknown = await requestRunbookExecution(sql, 'founder', 'founder', { runbookId: '00000000-0000-0000-0000-000000000000', idempotencyKey: 'runbook-req-002' });
  assert.equal(unknown.error, 'unknown_runbook');
  await assert.rejects(requestRunbookExecution(sql, 'a', 'legal', { ...req, idempotencyKey: 'runbook-req-003' }), Forbidden);
});

test('probe samples summarise from real rows only', async () => {
  assert.deepEqual(await probeSummaries(sql), []);
  const [p] = await sql<{ id: string }[]>`INSERT INTO service_probes (service_id, name, kind, target) VALUES ('api', 'ready', 'http', 'https://example.test/ready') RETURNING id`;
  assert.equal((await probeSummaries(sql))[0]!.samples24h, 0);
  await recordProbeSample(sql, p!.id, { up: true, latencyMs: 100 });
  await recordProbeSample(sql, p!.id, { up: false, latencyMs: null, error: 'timeout' });
  const [s] = await probeSummaries(sql);
  assert.equal(s!.samples24h, 2); assert.equal(s!.uptimePct24h, 50); assert.equal(s!.avgLatencyMs24h, 100); assert.equal(s!.lastUp, false);
});

test('security: finding status change is idempotent, audited, sets resolved_at, and masks restricted findings', async () => {
  const [c] = await sql<{ id: string }[]>`INSERT INTO cases (kind, source, source_external_id, department, owner, title, sensitivity) VALUES ('security', 't', 'svc-a-2', 'security', 'sec.lead', 'Restricted incident', 'restricted') RETURNING id`;
  const [f] = await sql<{ id: string }[]>`INSERT INTO security_findings (source, external_id, title, severity, area, case_id, detail) VALUES ('manual', 'F-1', 'Leaked key in repo', 'P1', 'secrets', ${c!.id}, '{"path":"a.env"}') RETURNING id`;
  const cmd = { id: f!.id, status: 'resolved' as const, note: 'rotated', idempotencyKey: 'finding-st-0001' };
  const r1 = await setFindingStatus(sql, 'founder', 'founder', cmd);
  const r2 = await setFindingStatus(sql, 'founder', 'founder', cmd);
  assert.deepEqual(r1, r2); assert.equal(r1.ok, true);
  assert.equal(await auditCount('security.finding.status', 'ok'), 1);
  const [row] = await sql<{ status: string; resolved_at: Date | null; version: number }[]>`SELECT status, resolved_at, version FROM security_findings WHERE id = ${f!.id}`;
  assert.equal(row!.status, 'resolved'); assert.ok(row!.resolved_at); assert.equal(row!.version, 2);
  const reopened = await setFindingStatus(sql, 'founder', 'founder', { ...cmd, status: 'open', idempotencyKey: 'finding-st-0002' });
  assert.equal(reopened.ok, true);
  assert.equal((await sql<{ resolved_at: Date | null }[]>`SELECT resolved_at FROM security_findings WHERE id = ${f!.id}`)[0]!.resolved_at, null);
  assert.equal((await setFindingStatus(sql, 'founder', 'founder', { ...cmd, id: '00000000-0000-0000-0000-000000000000', idempotencyKey: 'finding-st-0003' })).error, 'unknown_finding');
  await assert.rejects(setFindingStatus(sql, 'a', 'accountant', { ...cmd, idempotencyKey: 'finding-st-0004' }), Forbidden);

  const asViewer = (await listFindings(sql, 'viewer'))[0]!; const asFounder = (await listFindings(sql, 'founder'))[0]!;
  assert.equal(asViewer.title, 'Restricted finding'); assert.equal(asViewer.detail, null); assert.equal(asViewer.caseId, null);
  assert.equal(asFounder.title, 'Leaked key in repo'); assert.deepEqual(asFounder.detail, { path: 'a.env' });
});

test('security: access reviews validate the subject, are idempotent, and notes are founder-only', async () => {
  await sql`INSERT INTO users (id, role, password_hash, totp_secret) VALUES ('amy', 'accountant', 'x', 'y')`;
  const cmd = { subjectKind: 'user' as const, subjectId: 'amy', outcome: 'approved' as const, notes: 'still needs ledger access', idempotencyKey: 'access-rev-0001' };
  const r1 = await recordAccessReview(sql, 'founder', 'founder', cmd);
  const r2 = await recordAccessReview(sql, 'founder', 'founder', cmd);
  assert.equal(r1.ok, true); assert.deepEqual(r1, r2);
  assert.equal((await sql`SELECT 1 FROM access_reviews`).length, 1);
  assert.equal((await recordAccessReview(sql, 'founder', 'founder', { ...cmd, subjectId: 'ghost', idempotencyKey: 'access-rev-0002' })).error, 'unknown_subject');
  assert.equal((await listAccessReviews(sql, 'founder'))[0]!.notes, 'still needs ledger access');
  assert.equal((await listAccessReviews(sql, 'accountant'))[0]!.notes, null);
  assert.equal(await auditCount('security.access.review', 'ok'), 1);
});
