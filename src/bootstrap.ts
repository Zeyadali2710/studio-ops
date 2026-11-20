import type { Sql, Tx } from './db.ts';
import { migrate, setSetting, getSetting } from './db.ts';
import { seedOrg } from './org.ts';
import { seedPolicies } from './policy.ts';
import { seedReference } from './seed.ts';

/** Idempotent: migrations, org, standing policies, reference data, worker grants. Safe on every start. */
export async function bootstrap(sql: Sql): Promise<void> {
  await migrate(sql);
  await sql.begin(async (tx) => {
    await seedOrg(tx);
    await seedPolicies(tx);
    if (!(await getSetting(tx, 'coding_concurrency', null))) await setSetting(tx, 'coding_concurrency', 1, 'bootstrap');
    await seedReference(tx);
    await grantWorker(tx);
  });
}

/**
 * OPS-INFRA-02. The coding worker runs model sessions, so its database login
 * is treated as reachable by a model with a shell. Role `opsworker` (created
 * by infra/cloud/setup.sh; absent on a dev machine) gets an allow-list: what
 * eng.implement / eng.review write, nothing else. It cannot touch settings,
 * policies, integrations, budgets, users or sessions; it can only append to
 * audit; and it can file a decision but never set its status (column grants,
 * so `status` stays at its 'pending' default). Re-applied on every start.
 */
export const WORKER_ROLE = 'opsworker';
const WORKER_WRITES: Record<string, string> = {
  work_orders: 'INSERT, UPDATE', runs: 'INSERT, UPDATE', workers: 'INSERT, UPDATE', cases: 'UPDATE', case_events: 'INSERT',
  outbox: 'INSERT', audit: 'INSERT', artifacts: 'INSERT', reservations: 'INSERT, UPDATE', actions: 'INSERT, UPDATE',
  file_reservations: 'INSERT, DELETE', provider_health: 'INSERT, UPDATE', heartbeats: 'INSERT, UPDATE',
  roles: 'UPDATE (last_heartbeat)',
};
// Founder-only text (privacy log, security notes, access-review notes, customer CSAT comments, review notes, restricted document registers): no worker reads these.
const WORKER_NO_READ = ['users', 'sessions', 'privacy_case_log', 'security_findings', 'access_reviews', 'csat_responses', 'compliance_review_decisions', 'document_register', 'document_versions', 'bank_statement_lines'];
const DECISION_INSERT_COLUMNS = 'kind, title, proposed_action, action_digest, impact, evidence, case_id, work_order_id, requested_by, expires_at';

export async function grantWorker(tx: Tx): Promise<boolean> {
  const [role] = await tx`SELECT 1 FROM pg_roles WHERE rolname = ${WORKER_ROLE}`;
  if (!role) return false;
  const r = WORKER_ROLE;
  await tx.unsafe(`REVOKE ALL ON ALL TABLES IN SCHEMA public FROM ${r}`);
  await tx.unsafe(`GRANT USAGE ON SCHEMA public TO ${r}`);
  await tx.unsafe(`GRANT SELECT ON ALL TABLES IN SCHEMA public TO ${r}`);
  await tx.unsafe(`REVOKE SELECT ON ${WORKER_NO_READ.join(', ')} FROM ${r}`);
  for (const [table, privs] of Object.entries(WORKER_WRITES)) await tx.unsafe(`GRANT ${privs} ON ${table} TO ${r}`);
  await tx.unsafe(`GRANT INSERT (${DECISION_INSERT_COLUMNS}) ON decisions TO ${r}`);
  await tx.unsafe(`GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO ${r}`);
  return true;
}
