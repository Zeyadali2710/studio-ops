import { connect, type Sql } from '../src/db.ts';
import { bootstrap } from '../src/bootstrap.ts';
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
