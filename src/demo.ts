/**
 * Labelled demo fixtures (spec §14: "Demo fixtures are visibly labelled and
 * isolated from production"). Everything here has demo=true or lives in the
 * synthetic `fixture` repo. Idempotent.
 */
import { cpSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { execSync } from 'node:child_process';
import type { Sql } from './db.ts';
import { getSetting, setSetting, sha256 } from './db.ts';
import { varDir } from './engineering.ts';

export async function loadDemo(sql: Sql): Promise<void> {
  // A synthetic repo with two seeded defects for the engineering loop.
  const repo = join(varDir(), 'fixture-repo');
  if (!existsSync(join(repo, '.git'))) {
    mkdirSync(repo, { recursive: true });
    cpSync(join(import.meta.dirname, '..', 'tests', 'fixtures', 'sample-app'), repo, { recursive: true });
    execSync('git init -q -b main && git add -A && git -c user.email=ops@studio.local -c user.name="Studio Ops" commit -qm "fixture: seeded defects"', { cwd: repo });
  }
  const repos = await getSetting<Record<string, unknown>>(sql, 'repos', {});
  await setSetting(sql, 'repos', { ...repos, fixture: { path: repo, env: 'synthetic', base: 'main', checks: ['node --test'], smoke: 'node scripts/smoke.mjs', discover: [{ id: 'tests', cmd: 'node --test' }], deploy: 'local' } }, 'demo');

  // Finance: a ledger/Stripe/bank set with one missing settlement.
  const csv = readFileSync(join(import.meta.dirname, '..', 'tests', 'fixtures', 'finance-demo.csv'), 'utf8');
  const [imp] = await sql<{ id: string }[]>`INSERT INTO fin_imports (source, period, checksum, rows, demo) VALUES ('demo', '2026-11', ${sha256(csv)}, ${csv.trim().split('\n').length - 1}, true)
    ON CONFLICT (source, checksum) DO NOTHING RETURNING id`;
  if (imp) for (const line of csv.trim().split('\n').slice(1)) {
    const [source, ref, kind, amount, on] = line.split(',');
    await sql`INSERT INTO fin_lines (import_id, source, ref, kind, amount_cents, occurred_on) VALUES (${imp.id}, ${source!}, ${ref!}, ${kind!}, ${Number(amount)}, ${on!}) ON CONFLICT DO NOTHING`;
  }
  const [{ n }] = await sql<{ n: number }[]>`SELECT count(*)::int n FROM expenses WHERE demo`;
  if (!n) for (const [vendor, cat, cents, on] of [['Homelab power', 'hosting', 1800, '2026-11-01'], ['Domain renewal', 'hosting', 2200, '2026-11-03'], ['Claude subscription', 'ai', 30000, '2026-11-01']] as const)
    await sql`INSERT INTO expenses (vendor, category, amount_cents, incurred_on, source, demo) VALUES (${vendor}, ${cat}, ${cents}, ${on}, 'demo', true)`;

  // Growth/sales: leads with consent states, one suppressed; an approved demo campaign.
  for (const [name, email, consent, suppressed, stage] of [['Fade Bros (demo)', 'fade@example.test', 'express', false, 'qualified'], ['Shear Joy (demo)', 'joy@example.test', 'inferred', false, 'contacted'], ['No Thanks Salon (demo)', 'unsub@example.test', 'express', true, 'lost']] as const)
    await sql`INSERT INTO contacts (name, email, consent_basis, suppressed, stage, source, demo) VALUES (${name}, ${email}, ${consent}, ${suppressed}, ${stage}, 'demo', true) ON CONFLICT DO NOTHING`;
  const [camp] = await sql<{ id: string }[]>`SELECT id FROM campaigns WHERE name = 'Salon onboarding (demo)'`;
  if (!camp) {
    const [c] = await sql<{ id: string }[]>`INSERT INTO campaigns (name, channel, status, weekly_post_cap, goal, demo) VALUES ('Salon onboarding (demo)', 'email', 'approved', 3, 'Book two onboarding calls', true) RETURNING id`;
    const contacts = await sql<{ id: string }[]>`SELECT id FROM contacts WHERE demo`;
    for (const ct of contacts) await sql`INSERT INTO campaign_items (campaign_id, contact_id, scheduled_for, content, claims_checked) VALUES (${c!.id}, ${ct.id}, now(), 'Studio brings new clients to your chair; you pay only on introductions.', true)`;
  }
}
