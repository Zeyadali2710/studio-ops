import { connect, type Sql } from '../src/db.ts';
import { bootstrap, grantWorker, WORKER_ROLE } from '../src/bootstrap.ts';
import { clearProviders } from '../src/agents.ts';

export const TEST_URL = process.env.OPS_TEST_DATABASE_URL ?? 'postgres://ops:ops_local_only@127.0.0.1:54330/studio_ops_test';

/** A clean, migrated, seeded test database. Tests run serially (--test-concurrency=1). */
export async function freshDb(): Promise<Sql> {
  const admin = connect(TEST_URL, 1);
  await admin.unsafe('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await admin.end();
  const sql = connect(TEST_URL, 10);
  clearProviders();
  await bootstrap(sql);
  return sql;
}

/** A connection as the restricted coding-worker role (OPS-INFRA-02). Creates the role on first use. */
export async function workerDb(sql: Sql): Promise<Sql> {
  const pw = 'opsworker_local_only';
  await sql.unsafe(`DO $$ BEGIN IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = '${WORKER_ROLE}') THEN CREATE ROLE ${WORKER_ROLE} LOGIN PASSWORD '${pw}'; END IF; END $$`);
  await sql.unsafe(`GRANT CONNECT ON DATABASE ${new URL(TEST_URL).pathname.slice(1)} TO ${WORKER_ROLE}`);
  await grantWorker(sql);
  const u = new URL(TEST_URL); u.username = WORKER_ROLE; u.password = pw;
  return connect(u.toString(), 4);
}
