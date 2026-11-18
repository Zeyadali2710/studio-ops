import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { Sql } from '../src/db.ts';
import { freshDb } from './helpers.ts';
import { buildServer } from '../src/server.ts';
import { createUser, totp } from '../src/auth.ts';

let sql: Sql; let app: ReturnType<typeof buildServer>; let cookie = '';
before(async () => {
  sql = await freshDb(); app = buildServer(sql, {});
  const { secret } = await createUser(sql, 'founder', 'founder', 'pw-founder');
  const r = await app.inject({ method: 'POST', url: '/login', payload: `id=founder&password=pw-founder&code=${totp(secret)}`, headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  cookie = String(r.headers['set-cookie']).split(';')[0]!;
  // The complaint state loader skips its query when there are no complaints, so give the Complaints overview one to read.
  await sql`INSERT INTO cases (kind, source, source_external_id, department, owner, title, sensitivity) VALUES ('complaint', 't', 'iso-1', 'complaints', 'o', 'Late refund', 'internal')`;
});
after(async () => { await app.close(); await sql.end(); });

/** The `<section class="panel">` chunks of a page, keyed by the text of their heading. A chunk ends where the next panel starts. */
const panels = (body: string) => new Map(body.split('<section class="panel').slice(1).map((c) => [/<h2[^>]*>([^<]+)<\/h2>/.exec(c)?.[1] ?? '', c] as const));

/**
 * Each case makes ONE table unreadable (rename, restore in finally) and names the panel that reads it, plus a sibling panel that must
 * still render. `partial` is a sibling that reads the same table only for part of its content and must say so instead of failing.
 * Tables are chosen so the shell (nav, department state, attention) does not read them.
 */
const CASES: { dept: string; table: string; failing: string; sibling: string; partial?: string }[] = [
  { dept: 'reliability', table: 'maintenance_windows', failing: 'Scheduled maintenance', sibling: 'Recent service events' },
  { dept: 'executive', table: 'objective_milestones', failing: 'Milestones', sibling: 'Company roadmap' },
  { dept: 'engineering', table: 'delivery_plan_items', failing: 'Delivery plan', sibling: 'Planner order' },
  { dept: 'security', table: 'security_findings', failing: 'Key figures', sibling: 'Risk by area and severity' },
  { dept: 'support', table: 'csat_responses', failing: 'Key figures', sibling: 'Categories' },
  { dept: 'complaints', table: 'complaint_state', failing: 'Resolution pipeline', sibling: 'SLA performance' },
  { dept: 'finance', table: 'scheduled_expenses', failing: 'Upcoming expenses', sibling: 'Recent transactions' },
  { dept: 'compliance', table: 'source_snapshots', failing: 'Key figures', sibling: 'Coverage' },
  { dept: 'growth', table: 'campaign_items', failing: 'Campaign progress', sibling: 'Approval queue', partial: 'Approval queue' },
  { dept: 'sales', table: 'contacts', failing: 'Pipeline funnel', sibling: 'Approvals awaiting' },
  { dept: 'product', table: 'design_reviews', failing: 'Design reviews', sibling: 'Opportunity map' },
  { dept: 'knowledge', table: 'knowledge_department_tags', failing: 'Quality and freshness coverage', sibling: 'Recently updated knowledge' },
];

for (const c of CASES) {
  test(`${c.dept} overview: one unreadable table (${c.table}) degrades only the panels that read it`, async () => {
    const url = `/departments/${c.dept}`;
    const ok = await app.inject({ method: 'GET', url, headers: { cookie } });
    assert.equal(ok.statusCode, 200);
    assert.doesNotMatch(ok.body, /data-state="error"/, 'healthy page has no error panel');
    await sql.unsafe(`ALTER TABLE ${c.table} RENAME TO ${c.table}_x`);
    const orig = console.error; console.error = () => {};
    try {
      const r = await app.inject({ method: 'GET', url, headers: { cookie } });
      assert.equal(r.statusCode, 200);
      assert.match(r.body, /Could not load this panel/);
      assert.doesNotMatch(r.body, new RegExp(`${c.table}|relation "|SELECT `), 'no internals leak');
      const ps = panels(r.body);
      const errors = [...ps].filter(([, chunk]) => /data-state="error"/.test(chunk)).map(([t]) => t);
      assert.ok(errors.includes(c.failing), `"${c.failing}" is a labelled error panel (errors: ${errors.join(', ')})`);
      assert.ok(errors.length >= 1 && errors.length < ps.size, 'some panels still render');
      assert.ok(ps.has(c.sibling), `${c.sibling} panel is present`);
      if (c.partial) assert.match(ps.get(c.partial)!, /data-state="partial"/, `${c.partial} reports partial data`);
      else assert.ok(!errors.includes(c.sibling), `${c.sibling} is not affected`);
      assert.match(r.body, /<nav|<aside|class="rail"/, 'inside the shell');
    } finally { console.error = orig; await sql.unsafe(`ALTER TABLE ${c.table}_x RENAME TO ${c.table}`); }
  });
}

test('not_connected names the integration or the missing environment variable', async () => {
  const keep = process.env.STRIPE_RESTRICTED_KEY; delete process.env.STRIPE_RESTRICTED_KEY;
  try {
    const r = await app.inject({ method: 'GET', url: '/departments/complaints?tab=disputes', headers: { cookie } });
    assert.equal(r.statusCode, 200);
    assert.match(r.body, /data-state="not_connected"/);
    assert.match(r.body, /STRIPE_RESTRICTED_KEY/);
  } finally { if (keep !== undefined) process.env.STRIPE_RESTRICTED_KEY = keep; }
});
