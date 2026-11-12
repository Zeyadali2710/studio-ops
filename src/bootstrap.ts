import type { Sql } from './db.ts';
import { migrate, setSetting, getSetting } from './db.ts';
import { seedOrg } from './org.ts';
import { seedPolicies } from './policy.ts';
import { seedReference } from './seed.ts';

/** Idempotent: migrations, org, standing policies, reference data. Safe on every start. */
export async function bootstrap(sql: Sql): Promise<void> {
  await migrate(sql);
  await sql.begin(async (tx) => {
    await seedOrg(tx);
    await seedPolicies(tx);
    if (!(await getSetting(tx, 'coding_concurrency', null))) await setSetting(tx, 'coding_concurrency', 1, 'bootstrap');
    await seedReference(tx);
  });
}
