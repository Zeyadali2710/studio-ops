/**
 * Engineering, reliability, security and work-queue demo data, plus founder decisions and cross-department handoffs.
 * Safety against live workers: queued and leased demo work orders are parked ten years ahead (not_before / lease expiry), decisions carry no
 * work_order_id (approving one cannot wake a work order), and no outbox events are written (nothing is dispatched).
 */
import { type Ctx, SRC, P, key, MIN, HOUR, DAY, day, ago, ahead, json, id, digestOf, lcg, mkCase } from './tag.ts';

const REPO = 'demo-seed/studio';
const PARKED = 3650 * DAY;

// ------------------------------------------------------------------ engineering
export async function seedEngineering(c: Ctx): Promise<void> {
  const tx = c.tx;
  await mkCase(c, { k: 'eng-blocked', kind: 'engineering', dept: 'engineering', owner: 'eng.senior_backend', title: 'Payout webhook retries need sandbox credentials', severity: 'P1', status: 'blocked', createdAgo: 72 * HOUR, next: 'Founder to supply the payment sandbox webhook secret', data: { repo: REPO, risk: 'medium', scope: ['api/payouts'] }, events: [[48 * HOUR, 'eng.senior_backend', 'blocked', { reason: 'Waiting on sandbox credentials' }]] });
  await mkCase(c, { k: 'eng-active', kind: 'engineering', dept: 'engineering', owner: 'eng.senior_backend', title: 'Add salon availability cache', severity: 'P2', status: 'in_progress', createdAgo: 30 * HOUR, next: 'Fix two failing tests', data: { repo: REPO, risk: 'low', scope: ['api/availability'] } });
  await mkCase(c, { k: 'eng-review', kind: 'engineering', dept: 'engineering', owner: 'eng.reviewer', title: 'Tighten booking confirmation copy', severity: 'P2', status: 'in_review', createdAgo: 12 * HOUR, next: 'Independent review', data: { repo: REPO, risk: 'low', pr: 41 } });
  await mkCase(c, { k: 'eng-proposal', kind: 'eng_proposal', dept: 'engineering', owner: 'eng.cto', title: 'Proposal: consolidate notification templates', severity: 'P3', status: 'proposed', createdAgo: 6 * HOUR, next: 'Founder approval to plan', data: { repo: REPO, benefit: 'Fewer templates to maintain' } });
  await mkCase(c, { k: 'eng-done', kind: 'engineering', dept: 'engineering', owner: 'eng.junior_frontend', title: 'Larger map pins', severity: 'P3', status: 'done', createdAgo: 120 * HOUR, closedAgo: 48 * HOUR, data: { repo: REPO, pr: 38 } });

  // Releases with build/test evidence (repo marks them demo).
  const rel = async (k: string, sha: string, env: string, target: string, status: string, caseKey: string | null, agoMs: number) => {
    const [have] = await tx<{ id: string }[]>`SELECT id FROM releases WHERE repo = ${REPO} AND commit_sha = ${sha}`;
    const [r] = have ? [] : await tx<{ id: string }[]>`INSERT INTO releases (case_id, repo, commit_sha, environment, target, build_number, runtime_version, artifact_digest, status, compat, smoke, created_at)
      VALUES (${caseKey ? id(c, `case:${caseKey}`) : null}, ${REPO}, ${sha}, ${env}, ${target}, ${`demo-${k}`}, 'node-22', ${digestOf({ sha })}, ${status}, ${json(c, { demoSeed: true })}, ${json(c, { checks: status === 'smoke_failed' ? 1 : 0, demoSeed: true })}, ${ago(c, agoMs)}) RETURNING id`;
    c.ids.set(`release:${k}`, (r ?? have)!.id);
    if (r) {
      const t = status === 'smoke_failed' ? { total: 120, passed: 117, failed: 3 } : { total: 120, passed: 120, failed: 0 };
      for (const [kind, st, tot, ms] of [['build', 'passed', null, 41_000], ['typecheck', 'passed', null, 12_000], ['test', t.failed ? 'failed' : 'passed', t, 63_000], ['smoke', status === 'smoke_failed' ? 'failed' : 'passed', null, 8_000]] as const)
        await tx`INSERT INTO build_runs (release_id, case_id, repo, commit_sha, kind, status, tests_total, tests_passed, tests_failed, duration_ms, source, detail, started_at)
          VALUES (${r.id}, ${caseKey ? id(c, `case:${caseKey}`) : null}, ${REPO}, ${sha}, ${kind}, ${st}, ${tot ? tot.total : null}, ${tot ? tot.passed : null}, ${tot ? tot.failed : null}, ${ms}, 'demo-seed', ${json(c, { demoSeed: true })}, ${ago(c, agoMs + 10 * MIN)})`;
    }
  };
  await rel('r1', 'demo0001', 'staging', 'api', 'smoke_passed', 'eng-done', 4 * DAY);
  await rel('r2', 'demo0002', 'production', 'api', 'deployed', 'eng-done', 2 * DAY);
  await rel('r3', 'demo0003', 'staging', 'customer-app', 'smoke_failed', 'eng-review', 10 * HOUR);
  for (const [pr, title, status, caseKey, relK, add, del, files] of [[38, 'Larger map pins', 'merged', 'eng-done', 'r2', 64, 12, 3], [39, 'Availability cache (draft)', 'open', 'eng-active', null, 210, 18, 7], [40, 'Retry config experiment', 'closed', 'eng-blocked', null, 40, 40, 2], [41, 'Booking confirmation copy', 'open', 'eng-review', 'r3', 22, 9, 2]] as const)
    await tx`INSERT INTO code_changes (case_id, release_id, repo, branch, pr_number, pr_url, title, status, files_changed, additions, deletions, diff_digest, created_at)
      VALUES (${id(c, `case:${caseKey}`)}, ${relK ? id(c, `release:${relK}`) : null}, ${REPO}, ${`demo/pr-${pr}`}, ${pr}, ${`demo-seed://pull/${pr}`}, ${P + title}, ${status}, ${files}, ${add}, ${del}, ${digestOf({ pr })}, ${ago(c, (50 - pr) * HOUR)}) ON CONFLICT DO NOTHING`;

  // Delivery plan: acyclic dependencies, each dependent starts after its dependency ends, no negative durations.
  type Item = [string, string, string, string, number, number, number, string | null, string | null, string | null];
  const items: Item[] = [
    ['p1', 'Payout webhook handler', 'Payments', 'blocked', -14, 7, 40, 'eng.senior_backend', 'Waiting on sandbox credentials', 'eng-blocked'],
    ['p2', 'Payout reconciliation report', 'Payments', 'planned', 8, 20, 0, 'eng.senior_backend', null, null],
    ['p3', 'Availability cache', 'Booking', 'running', -6, 6, 55, 'eng.senior_backend', null, 'eng-active'],
    ['p4', 'Booking confirmation copy', 'Booking', 'in_review', -4, 0, 90, 'eng.senior_frontend', null, 'eng-review'],
    ['p5', 'Notification templates cleanup', 'Platform', 'planned', 1, 12, 0, 'eng.junior_backend', null, 'eng-proposal'],
    ['p6', 'Staging smoke suite', 'Quality', 'completed', -20, -12, 100, 'eng.qa', null, null],
    ['p7', 'Release pipeline hardening', 'Quality', 'running', -10, 4, 60, 'eng.release', null, null],
    ['p8', 'Salon dashboard v1', 'Salon app', 'planned', 10, 30, 0, 'eng.senior_frontend', null, null],
    ['p9', 'Customer app map pins', 'Customer app', 'completed', -30, -18, 100, 'eng.junior_frontend', null, 'eng-done'],
    ['p10', 'Restore drill automation', 'Quality', 'planned', 14, 24, 0, 'eng.release', null, null],
  ];
  const deps: [string, string][] = [['p2', 'p1'], ['p5', 'p4'], ['p7', 'p6'], ['p8', 'p3'], ['p10', 'p7']];
  const span = new Map(items.map((i) => [i[0], [i[4], i[5]] as const]));
  for (const [k, , , , s, e] of items) if (e < s) throw new Error(`seed: plan item ${k} has a negative duration`);
  for (const [item, dep] of deps) if (span.get(item)![0] <= span.get(dep)![1]) throw new Error(`seed: plan item ${item} starts before ${dep} ends`);
  const [havePlan] = await tx<{ n: number }[]>`SELECT count(*)::int n FROM delivery_plan_items WHERE title LIKE ${P + '%'}`;
  if (!havePlan!.n) {
    for (const [k, title, grp, status, s, e, progress, agent, blocked, caseKey] of items) {
      const [row] = await tx<{ id: string }[]>`INSERT INTO delivery_plan_items (title, grp, start_date, end_date, status, progress, agent, blocked_reason, case_id)
        VALUES (${P + title}, ${grp}, ${day(c, s)}, ${day(c, e)}, ${status}, ${progress}, ${agent}, ${blocked}, ${caseKey ? id(c, `case:${caseKey}`) : null}) RETURNING id`;
      c.ids.set(`plan:${k}`, row!.id);
    }
    for (const [item, dep] of deps) await tx`INSERT INTO plan_dependencies (item_id, depends_on_id) VALUES (${id(c, `plan:${item}`)}, ${id(c, `plan:${dep}`)})`;
    for (const [title, due, relK] of [['Payouts in staging', 7, 'r1'], ['Public launch candidate', 45, null], ['Pilot cohort live', 25, 'r2']] as const)
      await tx`INSERT INTO plan_milestones (title, due_date, release_id) VALUES (${P + title}, ${day(c, due)}, ${relK ? id(c, `release:${relK}`) : null})`;
  }
}

// ------------------------------------------------------------------ reliability
export async function seedReliability(c: Ctx): Promise<void> {
  const tx = c.tx;
  await mkCase(c, { k: 'inc-open', kind: 'incident', dept: 'reliability', owner: 'rel.incident_coord', title: 'Customer app health probe failing', severity: 'P1', status: 'open', createdAgo: 3 * HOUR, next: 'Check the last deploy and the CDN', data: { service: 'customer-app', impact: 'Customer app unreachable from the probe', timeline: [{ at: ago(c, 3 * HOUR).toISOString(), event: 'Probe failed three times' }] }, events: [[2 * HOUR, 'rel.incident_coord', 'update', { note: 'Investigating the last deploy' }]] });
  await mkCase(c, { k: 'inc-closed', kind: 'incident', dept: 'reliability', owner: 'rel.incident_coord', title: 'Database failover slower than target', severity: 'P2', status: 'resolved', createdAgo: 200 * HOUR, closedAgo: 190 * HOUR, data: { service: 'database', recovery: 'Failover completed in 11 minutes against a 5 minute target', outcome: 'resolved' } });

  // [service, name, kind, target, interval, lastSampleAgo, failingSince (ms ago, null = healthy), blips]
  const probes: [string, string, string, string, number, number, number | null, number][] = [
    ['api', 'API health', 'http', 'http://localhost/demo/api/health', 300, 1 * MIN, null, 0],
    ['database', 'Database port', 'tcp', 'localhost:5432', 300, 2 * MIN, null, 0],
    ['customer-app', 'Customer app home', 'http', 'http://localhost/demo/customer', 300, 2 * MIN, 45 * MIN, 0], // failing probe
    ['auth', 'Auth heartbeat', 'heartbeat', 'demo.auth', 300, 3 * HOUR, null, 0], // stale probe: last sample is more than 3 intervals old
    ['business-app', 'Business app home', 'http', 'http://localhost/demo/business', 300, 3 * MIN, null, 3],
  ];
  const rnd = lcg(42);
  for (const [service, name, kind, target, interval, lastAgo, failSince, blips] of probes) {
    const [p] = await tx<{ id: string }[]>`INSERT INTO service_probes (service_id, name, kind, target, interval_s) VALUES (${service}, ${P + name}, ${kind}, ${target}, ${interval}) ON CONFLICT DO NOTHING RETURNING id`;
    if (!p) continue;
    const rows: { probe_id: string; at: Date; up: boolean; latency_ms: number | null; status_code: number | null; error: string | null }[] = [];
    const step = interval * 1000;
    const total = Math.floor((24 * HOUR) / step);
    let blipLeft = blips;
    for (let i = total; i >= 0; i--) {
      const msAgo = lastAgo + i * step;
      const down = failSince != null && msAgo <= failSince;
      const blip = !down && blipLeft > 0 && i % 61 === 7 && (blipLeft--, true);
      const bad = down || blip;
      rows.push({ probe_id: p.id, at: ago(c, msAgo), up: !bad, latency_ms: bad ? null : 35 + Math.floor(rnd() * 60), status_code: kind === 'http' ? (bad ? 503 : 200) : null, error: bad ? (kind === 'http' ? 'HTTP 503' : 'no response') : null });
    }
    await tx`INSERT INTO service_metrics ${tx(rows, 'probe_id', 'at', 'up', 'latency_ms', 'status_code', 'error')}`;
  }

  for (const [title, service, startsIn, lenH, status, notes] of [['Database minor upgrade', 'database', 3 * DAY, 2, 'scheduled', 'Read-only for about 10 minutes'], ['Certificate rotation', 'api', -30 * MIN, 1, 'in_progress', 'No downtime expected'], ['Queue worker restart', null, -5 * DAY, 1, 'completed', 'Done']] as const)
    await tx`INSERT INTO maintenance_windows (service_id, title, starts_at, ends_at, status, notes, created_by) SELECT ${service}::text, ${P + title}::text, ${ahead(c, startsIn)}::timestamptz, ${ahead(c, startsIn + lenH * HOUR)}::timestamptz, ${status}::text, ${notes}::text, ${SRC}::text
      WHERE NOT EXISTS (SELECT 1 FROM maintenance_windows WHERE title = ${P + title})`;

  // Backups per system (system names are demo-prefixed so they never shadow a real system's latest backup).
  const bk = async (system: string, agoMs: number, status: string, bytes: number, k: string) => {
    const [b] = await tx<{ id: string }[]>`INSERT INTO backups (system, taken_at, size_bytes, location, retain_until, digest, status, rto_minutes, rpo_minutes)
      SELECT ${system}::text, ${ago(c, agoMs)}::timestamptz, ${bytes}::bigint, ${`demo-seed://backups/${system}/${k}`}::text, ${ahead(c, 30 * DAY - agoMs)}::timestamptz, ${digestOf({ k })}::text, ${status}::text, 60, 1440
       WHERE NOT EXISTS (SELECT 1 FROM backups WHERE location = ${`demo-seed://backups/${system}/${k}`}) RETURNING id`;
    if (b) c.ids.set(`backup:${k}`, b.id);
    else c.ids.set(`backup:${k}`, (await tx<{ id: string }[]>`SELECT id FROM backups WHERE location = ${`demo-seed://backups/${system}/${k}`}`)[0]!.id);
  };
  await bk('demo-database', 6 * HOUR, 'ok', 412_000_000, 'db-1');
  await bk('demo-database', 30 * HOUR, 'ok', 409_000_000, 'db-0');
  await bk('demo-database', 45 * DAY, 'expired', 380_000_000, 'db-old');
  await bk('demo-object-storage', 26 * HOUR, 'failed', 0, 'obj-1');
  const [haveRe] = await tx<{ n: number }[]>`SELECT count(*)::int n FROM restore_exercises WHERE notes LIKE ${P + '%'}`;
  if (!haveRe!.n) {
    await tx`INSERT INTO restore_exercises (backup_id, started_at, finished_at, status, rto_actual_ms, notes) VALUES (${id(c, 'backup:db-0')}, ${ago(c, 20 * DAY)}, ${ago(c, 20 * DAY - 38 * MIN)}, 'succeeded', ${38 * MIN}, ${P + 'Quarterly restore drill; recovered in 38 minutes against a 60 minute target'})`;
    await tx`INSERT INTO restore_exercises (backup_id, started_at, finished_at, status, rto_actual_ms, notes) VALUES (${id(c, 'backup:db-old')}, ${ago(c, 110 * DAY)}, ${ago(c, 110 * DAY - 95 * MIN)}, 'failed', ${95 * MIN}, ${P + 'Restore missed the target; fixed the restore script'})`;
  }
  for (const [slug, title, service, risk, steps] of [
    ['demo-failover-database', 'Fail over the database', 'database', 'high', ['Confirm the primary is unreachable', 'Promote the replica', 'Point the API at the new primary', 'Verify with the health probe']],
    ['demo-restart-api', 'Restart the API', 'api', 'medium', ['Drain connections', 'Restart the service', 'Check the health probe']],
    ['demo-rotate-certs', 'Rotate certificates', null, 'low', ['Issue the new certificate', 'Deploy it', 'Confirm expiry dates']],
  ] as const)
    await tx`INSERT INTO runbooks (slug, title, service_id, steps, risk, reviewed_at) VALUES (${'' + slug}, ${P + title}, ${service}, ${json(c, steps.map((s) => ({ title: s, detail: 'Demonstration step' })))}, ${risk}, ${ago(c, 40 * DAY)}) ON CONFLICT DO NOTHING`;
}

// ------------------------------------------------------------------ security
export async function seedSecurity(c: Ctx): Promise<void> {
  const tx = c.tx;
  await mkCase(c, { k: 'sec-advisory', kind: 'security', dept: 'security', owner: 'sec.lead', title: 'Review dependency advisory for a web framework', severity: 'P2', status: 'open', createdAgo: 2 * DAY, next: 'Plan the upgrade', data: { area: 'dependencies', system: 'api' } });
  for (const [k, title, sev, area, system, status, caseKey] of [
    ['f1', 'Session cookie missing a stricter scope', 'P2', 'auth', 'api', 'triaged', null], ['f2', 'Verbose error leaks a file path', 'P3', 'api', 'api', 'open', null],
    ['f3', 'Admin route lacks rate limit', 'P1', 'auth', 'api', 'in_progress', 'sec-advisory'], ['f4', 'Old test credential in a fixture', 'P3', 'secrets', 'repo', 'resolved', null], ['f5', 'Scanner flagged a false positive', 'P3', 'dependencies', 'repo', 'false_positive', null],
  ] as const)
    await tx`INSERT INTO security_findings (source, external_id, title, severity, area, system, status, case_id, detail, detected_at, resolved_at)
      VALUES (${SRC}, ${k}, ${P + title}, ${sev}, ${area}, ${system}, ${status}, ${caseKey ? id(c, `case:${caseKey}`) : null}, ${json(c, { demoSeed: true })}, ${ago(c, (Number(k.slice(1)) * 3) * DAY)}, ${status === 'resolved' ? ago(c, DAY) : null}) ON CONFLICT DO NOTHING`;
  for (const [pkg, installed, fixed, advisory, sev, status] of [['demo-web-framework', '5.0.1', '5.0.4', 'DEMO-GHSA-0001', 'P2', 'upgrade_planned'], ['demo-parser', '2.1.0', '2.1.3', 'DEMO-GHSA-0002', 'P1', 'open'], ['demo-logger', '1.4.0', '1.4.0', 'DEMO-CVE-0003', 'P3', 'not_affected'], ['demo-crypto', '3.2.1', '3.2.2', 'DEMO-CVE-0004', 'P2', 'fixed']] as const)
    await tx`INSERT INTO vulnerabilities (ecosystem, package, installed, fixed_in, advisory, severity, repo, status, first_seen_at) VALUES ('npm', ${pkg}, ${installed}, ${fixed}, ${advisory}, ${sev}, ${REPO}, ${status}, ${ago(c, 9 * DAY)}) ON CONFLICT DO NOTHING`;
  for (const [kind, subject, outcome, notes, agoMs] of [['user', 'demo-viewer', 'approved', 'Read-only access confirmed', 20 * DAY], ['user', 'demo-accountant', 'changes_required', 'Remove export access to restricted cases', 12 * DAY], ['agent_role', 'eng.release', 'approved', 'Deploy tools scoped to staging', 8 * DAY], ['agent_role', 'sec.triager', 'revoked', 'Unused tool removed', 3 * DAY]] as const)
    await tx`INSERT INTO access_reviews (subject_kind, subject_id, reviewer, outcome, notes, reviewed_at)
      SELECT ${kind}::text, ${subject}::text, ${SRC}::text, ${outcome}::text, ${P + notes}::text, ${ago(c, agoMs)}::timestamptz WHERE NOT EXISTS (SELECT 1 FROM access_reviews WHERE reviewer = ${SRC} AND subject_id = ${subject})`;
}

// ------------------------------------------------------------------ work queue, decisions, handoffs
export async function seedWork(c: Ctx): Promise<void> {
  const tx = c.tx;
  // [key, dept, kind, role, tier, status, caseKey, mission, attempts, lastError]
  type Wo = [string, string, string, string, string, string, string | null, string, number, string | null];
  const orders: Wo[] = [
    ['w1', 'support', 'support.triage', 'cx.triager', 'rules', 'succeeded', 's1', 'Triage a reschedule request', 1, null],
    ['w2', 'engineering', 'eng.implement', 'eng.senior_backend', 'strong', 'failed', 'eng-active', 'Implement the availability cache', 3, 'checks failed: 2 tests failing in api/availability'],
    ['w3', 'engineering', 'eng.review', 'eng.reviewer', 'critical', 'queued', 'eng-review', 'Review the confirmation copy change', 0, null],
    ['w4', 'engineering', 'eng.plan', 'eng.cto', 'strong', 'leased', null, 'Plan the next delivery slice', 1, null],
    ['w5', 'finance', 'finance.route_exception', 'fin.lead', 'strong', 'waiting', 'fin-exc-missing_settlement-po_demo_3', 'Route the missing settlement exception', 1, null],
    ['w6', 'engineering', 'eng.implement', 'eng.senior_backend', 'strong', 'blocked', 'eng-blocked', 'Implement payout webhook retries', 1, null],
    ['w7', 'growth', 'growth.publish', 'gr.lead', 'fast', 'cancelled', null, 'Publish the weekly post', 0, null],
    ['w8', 'reliability', 'reliability.coordinate', 'rel.incident_coord', 'fast', 'succeeded', 'inc-closed', 'Coordinate the failover incident', 1, null],
  ];
  for (const [k, dept, kind, role, tier, status, caseKey, mission, attempts, lastError] of orders) {
    const parked = status === 'queued' || status === 'leased';
    const finished = ['succeeded', 'failed', 'cancelled'].includes(status);
    const [wo] = await tx<{ id: string }[]>`INSERT INTO work_orders (idem_key, case_id, department, kind, role, tier, risk, mission, priority, status, wait_reason, attempts, max_attempts, not_before, lease_owner, lease_expires_at, fencing_token, last_error, created_at, updated_at, finished_at)
      VALUES (${key('wo', k)}, ${caseKey ? id(c, `case:${caseKey}`) : null}, ${dept}, ${kind}, ${role}, ${tier}, ${status === 'failed' ? 'medium' : 'low'}, ${P + mission}, ${40 + attempts}, ${status}, ${status === 'waiting' ? 'Waiting for a founder decision' : status === 'blocked' ? 'Waiting on sandbox credentials' : null},
        ${attempts}, 3, ${parked ? ahead(c, PARKED) : ago(c, 6 * HOUR)}, ${status === 'leased' ? 'demo-seed-worker' : null}, ${status === 'leased' ? ahead(c, PARKED) : null}, ${status === 'leased' ? 1 : 0}, ${lastError}, ${ago(c, 8 * HOUR)}, ${ago(c, 2 * HOUR)}, ${finished ? ago(c, 2 * HOUR) : null})
      ON CONFLICT DO NOTHING RETURNING id`;
    if (!wo) continue;
    c.ids.set(`wo:${k}`, wo.id);
    const runs: [number, string | null][] = status === 'failed' ? [[1, 'failed'], [2, 'failed'], [3, 'failed']] : status === 'succeeded' ? [[1, 'succeeded']] : status === 'leased' ? [[1, null]] : [];
    for (const [attempt, outcome] of runs)
      await tx`INSERT INTO runs (work_order_id, worker_id, fencing_token, attempt, provider, model, started_at, ended_at, outcome, tokens_in, tokens_out, cost_cents, evidence, error)
        VALUES (${wo.id}, 'demo-seed-worker', ${attempt}, ${attempt}, 'demo', 'demo-model', ${ago(c, (9 - attempt) * HOUR)}, ${outcome ? ago(c, (9 - attempt) * HOUR - 20 * MIN) : null}, ${outcome}, ${1800 * attempt}, ${600 * attempt}, ${12 * attempt}, ${json(c, [{ demoSeed: true }])}, ${outcome === 'failed' ? lastError : null})`;
  }
}

export async function seedDecisions(c: Ctx): Promise<void> {
  const tx = c.tx;
  // [key, kind, title, action, impact, status, caseKey, expiresInMs (negative = already past), decidedNote]
  type Dec = [string, string, string, Record<string, unknown>, string, string, string | null, number, string | null];
  const decs: Dec[] = [
    ['d1', 'policy_activation', 'Activate demo policy: weekly campaign cap', { note: 'Demonstration only; no policy is referenced' }, 'Would change the weekly post cap for campaigns.', 'pending', null, 40 * HOUR, null],
    ['d2', 'production_release', 'Release the API to production', { repo: REPO, commit: 'demo0002', env: 'production' }, 'Customer-facing API release.', 'pending', 'eng-review', 26 * HOUR, null],
    ['d3', 'refund', 'Refund A$55 for a duplicate charge', { paymentRef: 'ch_demo_002', amountCents: 5500 }, 'Returns A$55.00 to the customer.', 'pending', 'k1', 50 * HOUR, null],
    ['d4', 'legal', 'Confirm marketing consent wording', { obligation: 'DEMO-OBL-AWAITING' }, 'Confirms wording for the salon campaign.', 'pending', null, 60 * HOUR, null],
    ['d5', 'spend', 'Approve A$250 of social spend', { channel: 'social', amountCents: 25_000 }, 'Spends up to A$250.00 this week.', 'pending', 'campaign-approval', 2 * HOUR, null],
    ['d6', 'merge', 'Merge pull request 41', { repo: REPO, pr: 41 }, 'Merges the booking copy change.', 'pending', 'eng-review', 30 * HOUR, null],
    ['d7', 'runbook_execution', 'Run runbook: fail over the database', { runbook: 'demo-failover-database' }, 'Request to execute a high risk runbook; no step runs automatically.', 'pending', 'inc-open', 12 * HOUR, null],
    ['d8', 'policy_exception', 'Engineering: deploy.staging on the demo repo', { tool: 'deploy.staging', repo: REPO }, 'Exception to the staging deploy policy.', 'pending', 'eng-active', 20 * HOUR, null],
    ['d9', 'spend', 'Approve A$90 for design review', { amountCents: 9000 }, 'Contract designer review.', 'approved', null, -2 * DAY, 'Approved for this sprint'],
    ['d10', 'refund', 'Refund A$30 goodwill credit', { amountCents: 3000 }, 'Goodwill refund.', 'rejected', 'k2', -4 * DAY, 'Not within the refund policy'],
    ['d11', 'production_release', 'Release the customer app to production', { repo: REPO, commit: 'demo0003', env: 'production' }, 'Not decided in time; must be re-requested.', 'expired', 'eng-review', -3 * DAY, null],
  ];
  for (const [k, kind, title, action, impact, status, caseKey, expiresIn, note] of decs) {
    const full = { demoSeed: k, ...action };
    const decided = status === 'approved' || status === 'rejected';
    const [d] = await tx<{ id: string }[]>`INSERT INTO decisions (kind, title, proposed_action, action_digest, impact, evidence, case_id, requested_by, status, expires_at, decided_by, decided_at, note, created_at)
      VALUES (${kind}, ${P + title}, ${json(c, full)}, ${digestOf(full)}, ${impact}, ${json(c, [{ demoSeed: true }])}, ${caseKey ? id(c, `case:${caseKey}`) : null}, ${SRC}, ${status}, ${ahead(c, expiresIn)},
        ${decided ? SRC : null}, ${decided ? ago(c, DAY) : null}, ${note}, ${ago(c, 3 * DAY + (expiresIn < 0 ? -expiresIn : 0))}) ON CONFLICT DO NOTHING RETURNING id`;
    if (d) c.ids.set(`decision:${k}`, d.id);
  }
  const d7 = c.ids.get('decision:d7');
  const [rb] = await tx<{ id: string }[]>`SELECT id FROM runbooks WHERE slug = 'demo-failover-database'`;
  if (d7 && rb) await tx`INSERT INTO runbook_executions (runbook_id, case_id, decision_id, requested_by, reason) VALUES (${rb.id}, ${id(c, 'case:inc-open')}, ${d7}, ${SRC}, ${P + 'Customer app probe failing; database failover considered'})`;
}

export async function seedHandoffs(c: Ctx): Promise<void> {
  const tx = c.tx;
  // [from, to, kind, parent, child, status, reason, deadlineIn, escalatedAgo, createdAgo]
  type H = [string, string, string, string, string | null, string, string | null, number, number | null, number];
  const hs: H[] = [
    ['support', 'engineering', 'defect', 's4', 'eng-active', 'accepted', null, 1 * DAY, null, 40 * MIN],
    ['support', 'complaints', 'complaint_review', 's6', null, 'proposed', null, 20 * HOUR, null, 5 * HOUR],
    ['complaints', 'finance', 'refund_check', 'k1', null, 'completed', null, 2 * DAY, null, 50 * HOUR],
    ['finance', 'compliance', 'review', 'fin-exc-missing_settlement-po_demo_3', null, 'rejected', 'Out of scope for compliance', 1 * DAY, null, 30 * HOUR],
    ['complaints', 'compliance', 'safety_review', 'k3', null, 'proposed', null, -1 * DAY, 2 * HOUR, 8 * DAY],
    ['product', 'engineering', 'investigation', 'product-theme', 'eng-proposal', 'accepted', null, 3 * DAY, null, 2 * DAY],
  ];
  for (const [from, to, kind, parent, child, status, reason, deadlineIn, escAgo, createdAgo] of hs) {
    const [have] = await tx`SELECT 1 FROM handoffs WHERE parent_case = ${id(c, `case:${parent}`)} AND to_dept = ${to} AND kind = ${kind}`;
    if (have) continue;
    await tx`INSERT INTO handoffs (parent_case, child_case, from_dept, to_dept, kind, status, reason, request, result, deadline, escalated_at, created_at, decided_at)
      VALUES (${id(c, `case:${parent}`)}, ${child ? id(c, `case:${child}`) : null}, ${from}, ${to}, ${kind}, ${status}, ${reason}, ${json(c, { demoSeed: true, ask: P + 'Please take this on' })}, ${status === 'completed' ? json(c, { ok: true, demoSeed: true }) : null},
        ${ahead(c, deadlineIn)}, ${escAgo != null ? ago(c, escAgo) : null}, ${ago(c, createdAgo)}, ${status === 'proposed' ? null : ago(c, Math.max(createdAgo - HOUR, MIN))})`;
  }
}
