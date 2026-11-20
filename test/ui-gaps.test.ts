// UI gap closure: pure logic, no database. Written, not run by its author.
import test from 'node:test';
import assert from 'node:assert/strict';
import { wouldCycle, parentOf, defaultParent, reportingTree } from '../src/centre/org-tree.ts';
import { parseDate, datesOrdered } from '../src/ui-gaps-routes.ts';
import { organisationView } from '../src/office.ts';
import { renderRoadmap } from '../src/hq.ts';

const floor = (reportsTo: Record<string, string>) => ({ reportsTo, agents: [], depts: new Map(), stale: false, supervisorAt: null, workersLive: {} }) as any;
const founder = { userId: 'u1', role: 'founder', csrf: 'tok' } as any;

test('department fallback: worker to lead, lead to executive advisor, advisor to founder', () => {
  assert.equal(defaultParent('eng.senior_backend'), 'eng.cto');
  assert.equal(defaultParent('eng.cto'), 'exec.ceo_advisor');
  assert.equal(defaultParent('exec.ceo_advisor'), null);
  assert.deepEqual(parentOf('eng.qa', { 'eng.qa': 'eng.reviewer' }), { id: 'eng.reviewer', recorded: true });
});

test('cycles are refused, including through department fallbacks', () => {
  assert.equal(wouldCycle({}, 'eng.qa', 'eng.qa'), true);
  assert.equal(wouldCycle({ 'eng.qa': 'eng.reviewer' }, 'eng.reviewer', 'eng.qa'), true);
  assert.equal(wouldCycle({}, 'exec.ceo_advisor', 'eng.junior_backend'), true); // junior -> cto -> advisor
  assert.equal(wouldCycle({}, 'eng.qa', 'eng.reviewer'), false);
  assert.equal(wouldCycle({}, 'eng.qa', null), false);
});

test('objective dates: real calendar dates only, start not after target', () => {
  assert.equal(parseDate(undefined), undefined); assert.equal(parseDate(''), null);
  assert.equal(parseDate('2026-02-30'), 'bad'); assert.equal(parseDate('26-1-1'), 'bad'); assert.equal(parseDate('2026-11-20'), '2026-11-20');
  assert.equal(datesOrdered('2026-01-02', '2026-01-01'), false); assert.equal(datesOrdered(null, '2026-01-01'), true);
});

test('reporting tree and organisation view show a recorded line, and the form only for the founder', () => {
  const f = floor({ 'eng.qa': 'eng.reviewer' });
  const t = reportingTree(f, founder).s;
  assert.match(t, /Recorded/); assert.match(t, /action="\/org\/reports-to"/); assert.match(t, /name="csrf" value="tok"/);
  assert.doesNotMatch(reportingTree(f, { ...founder, role: 'viewer' }).s, /\/org\/reports-to/);
  assert.match(reportingTree(floor({}), founder).s, /No reporting lines are recorded yet/);
  assert.match(organisationView({ ...f, depts: { get: () => ({ state: 'idle', why: '' }) } } as any, founder).s, /data-room="engineering"/);
});

test('roadmap bar starts at the recorded start date, else the first milestone', () => {
  const o = (id: string, ms: string[]) => ({ id, title: id, status: 'approved', owner_dept: null, target_date: '2026-12-31', progress_pct: 50, progress_note: '', overdue: false, dependsOn: [], milestones: ms.map((d) => ({ title: 'm', due_on: d, status: 'open', overdue: false })) });
  const plan = { objectives: [o('a', ['2026-11-10']), o('b', ['2026-11-10'])] } as any;
  const out = renderRoadmap(plan, [], '2026-11-20', new Map([['a', '2026-10-01']])).s;
  assert.match(out, /start 2026-10-01 \(recorded\)/); assert.match(out, /start 2026-11-10 \(first milestone\)/);
});
