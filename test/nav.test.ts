import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NAV, DEPT_TABS, DEPT_NAV, resolveTab, tabsOf, slug, activeItem } from '../src/nav.ts';
import { DEPARTMENTS } from '../src/org.ts';

test('sidebar has the three labelled groups with the specified entries', () => {
  assert.deepEqual(NAV.map((g) => g.label), ['Command Centre', 'Departments', 'System']);
  assert.deepEqual(NAV[0]!.items.map((i) => i.label), ['Headquarters', 'Needs Your Attention', 'AI Workforce']);
  assert.deepEqual(NAV[2]!.items.map((i) => i.label), ['Settings', 'Audit History', 'Handbook']);
  assert.equal(NAV[1]!.items.length, 12);
});

test('every org department has a nav entry, tabs, an Overview first and an Advisor last', () => {
  assert.deepEqual(DEPT_NAV.map((d) => d.id).sort(), DEPARTMENTS.map((d) => d.id).sort());
  const expected: Record<string, number> = { executive: 6, engineering: 7, reliability: 7, security: 7, support: 6, complaints: 6, finance: 8, compliance: 7, growth: 7, sales: 7, product: 7, knowledge: 7 };
  for (const [d, n] of Object.entries(expected)) {
    assert.equal(DEPT_TABS[d]!.length, n, d);
    assert.equal(DEPT_TABS[d]![0], 'Overview'); assert.equal(DEPT_TABS[d]!.at(-1), 'Advisor');
    assert.equal(new Set(tabsOf(d).map((t) => t.slug)).size, n, `${d} slugs unique`);
  }
});

test('resolveTab defaults to overview, accepts legacy tabs, rejects unknown', () => {
  assert.equal(resolveTab('finance', undefined), 'overview');
  assert.equal(resolveTab('finance', 'cash-flow'), 'cash-flow');
  assert.equal(resolveTab('engineering', 'queue'), 'queue');
  assert.equal(resolveTab('finance', 'nope'), null);
  assert.equal(slug('Backups & Recovery'), 'backups-and-recovery');
});

test('legacy routes keep an active indicator on the owning destination', () => {
  assert.equal(activeItem('/finance')?.id, 'finance'); assert.equal(activeItem('/work/abc')?.id, 'engineering');
  assert.equal(activeItem('/decisions')?.id, 'attention'); assert.equal(activeItem('/agents/eng.cto')?.id, 'workforce');
  assert.equal(activeItem('/departments/security')?.id, 'security');
});
