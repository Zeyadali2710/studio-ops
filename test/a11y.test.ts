import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { Sql } from '../src/db.ts';
import { freshDb } from './helpers.ts';
import { buildServer } from '../src/server.ts';
import { createUser, totp } from '../src/auth.ts';
import { openCase } from '../src/cases.ts';
import { NAV, DEPT_TABS, slug } from '../src/nav.ts';
import { SETTINGS_TABS } from '../src/ui.ts';
import { ATTENTION_TABS } from '../src/centre/attention.ts';
import { WORKFORCE_TABS } from '../src/centre/workforce.ts';
import { audit, warnings } from './a11y-audit.ts';

let sql: Sql; let app: ReturnType<typeof buildServer>; let cookie = '';
before(async () => {
  sql = await freshDb(); app = buildServer(sql, {});
  const { secret } = await createUser(sql, 'founder', 'founder', 'pw-founder');
  const r = await app.inject({ method: 'POST', url: '/login', payload: `id=founder&password=pw-founder&code=${totp(secret)}`, headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  cookie = String(r.headers['set-cookie']).split(';')[0]!;
});
after(async () => { await app.close(); await sql.end(); });

test('the audit itself catches what it claims to', () => {
  const bad = '<html><head><title></title></head><body><main><h1>a</h1><h1>b</h1><button></button><input placeholder="x"><div id="a"></div><div id="a"></div><span class="pill"></span><div role="tab" aria-controls="nope">T</div></main></body></html>';
  const rules = new Set(audit(bad).map((f) => f.split(':')[0]));
  for (const r of ['document-lang', 'document-title', 'one-h1', 'accessible-name', 'form-label', 'duplicate-id', 'status-text', 'aria-reference', 'tab-parent']) assert.ok(rules.has(r), `rule ${r} not detected`);
});

/** Every screen a founder can reach: sidebar, each department tab, the Command Centre tabs, settings, audit, and one of each record kind. */
test('every route passes the static WCAG audit (names, labels, headings, ids, aria references, tabs, tables, landmarks, status text)', async () => {
  const [c] = await sql.begin((tx) => openCase(tx, { kind: 'incident', source: 't', sourceExternalId: 'a11y-1', department: 'reliability', owner: 'rel.incident_coord', title: 'Checkout latency', severity: 'P2', actor: 't' }).then((x) => [x.case]));
  const [dec] = await sql<{ id: string }[]>`INSERT INTO decisions (kind, title, proposed_action, action_digest, impact, requested_by, expires_at) VALUES ('spend', 'Raise the model budget', '{}', 'd', 'Adds A$10', 'eng.cto', now() + interval '1 day') RETURNING id`;
  const urls = new Set<string>(['/overview', '/attention', '/workforce', '/settings', '/audit', '/agents/eng.cto', `/work/${c!.id}`, `/decisions/${dec!.id}`, '/records/department/finance']);
  for (const g of NAV) for (const it of g.items) urls.add(it.href);
  for (const [d, tabs] of Object.entries(DEPT_TABS)) for (const t of tabs) urls.add(`/departments/${d}?tab=${slug(t)}`);
  for (const [id] of ATTENTION_TABS) urls.add(`/attention?tab=${id}`);
  for (const [id] of WORKFORCE_TABS) urls.add(`/workforce?tab=${id}`);
  for (const [id] of SETTINGS_TABS) urls.add(`/settings?tab=${id}`);

  const byPage: Record<string, string[]> = {}; const advisories: Record<string, string[]> = {}; let n = 0;
  for (const url of urls) {
    const r = await app.inject({ method: 'GET', url, headers: { cookie } });
    assert.equal(r.statusCode, 200, url); n++;
    const f = audit(r.body); if (f.length) byPage[url] = [...new Set(f)];
    const w = warnings(r.body); if (w.length) advisories[url] = [...new Set(w)];
  }
  const login = await app.inject({ method: 'GET', url: '/login' }); const lf = audit(login.body); if (lf.length) byPage['/login'] = lf;
  if (Object.keys(advisories).length) console.log(`a11y advisories (not failing): ${Object.entries(advisories).map(([u, w]) => `\n  ${u}\n    ${w.slice(0, 5).join('\n    ')}`).join('')}`);
  const report = Object.entries(byPage).map(([u, f]) => `\n  ${u}\n    ${f.join('\n    ')}`).join('');
  assert.deepEqual(byPage, {}, `${Object.keys(byPage).length} of ${n + 1} pages have accessibility failures:${report}`);
});
