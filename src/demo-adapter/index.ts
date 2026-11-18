/**
 * Demonstration adapter (docs/redesign-03/ARCHITECTURE.md). Mounted only when OPS_DEMO_UI=1; production sets nothing, so every
 * capability served from here reports `awaiting_backend` instead. State is in memory per session and never touches the database,
 * the audit log or any effect. Results are flagged `simulated: true` and the UI labels them.
 */
import type { GanttResponse, GanttTask, MoveResult } from '../contracts/gantt.ts';

export const demoEnabled = () => process.env.OPS_DEMO_UI === '1';

const day = (d: string) => Date.parse(d + 'T00:00:00Z');
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const addDays = (d: string, n: number) => iso(day(d) + n * 86400000);

const seed = (today: string): GanttTask[] => [
  { id: 'd1', title: 'Booking confirmation flow', group: 'Customer app', start: addDays(today, -9), end: addDays(today, 2), progress: 80, status: 'running', agent: 'eng.frontend', blockedReason: null, dependsOn: [] },
  { id: 'd2', title: 'Payment verification', group: 'Payments', start: addDays(today, -6), end: addDays(today, 4), progress: 55, status: 'blocked', agent: 'eng.backend', blockedReason: 'Two fix attempts failed the final tests; waiting on direction.', dependsOn: [] },
  { id: 'd3', title: 'Refund handling', group: 'Payments', start: addDays(today, 4), end: addDays(today, 11), progress: 0, status: 'planned', agent: 'eng.backend', blockedReason: null, dependsOn: ['d2'] },
  { id: 'd4', title: 'Salon schedule editor', group: 'Business app', start: addDays(today, -3), end: addDays(today, 8), progress: 30, status: 'running', agent: 'eng.frontend', blockedReason: null, dependsOn: [] },
  { id: 'd5', title: 'Release candidate review', group: 'Release', start: addDays(today, 11), end: addDays(today, 14), progress: 0, status: 'planned', agent: 'eng.release', blockedReason: null, dependsOn: ['d3', 'd4'] },
];
const stores = new Map<string, GanttTask[]>();
const todayStr = () => iso(Date.now());

export function demoGantt(session: string): GanttResponse {
  const today = todayStr();
  if (!stores.has(session)) stores.set(session, seed(today));
  return { source: 'demo', state: 'ready', asOf: new Date().toISOString(), today, tasks: structuredClone(stores.get(session)!), milestones: [{ id: 'm1', title: 'Launch candidate', date: addDays(today, 14) }] };
}

const processed = new Map<string, MoveResult>(); // idempotency: same key returns the same result

/** Validates like the real command will: dependencies must finish before a dependent starts, completed work is frozen. */
export function demoMove(session: string, req: { id: string; start: string; end: string; idempotencyKey: string }): MoveResult {
  const memo = processed.get(`${session}:${req.idempotencyKey}`); if (memo) return memo;
  demoGantt(session);
  const tasks = stores.get(session)!; const t = tasks.find((x) => x.id === req.id);
  const done = (r: MoveResult) => { processed.set(`${session}:${req.idempotencyKey}`, r); return r; };
  if (!t) return done({ ok: false, simulated: true, error: 'unknown_task' });
  if (t.status === 'completed') return done({ ok: false, simulated: true, error: 'task_completed' });
  if (!(day(req.end) >= day(req.start))) return done({ ok: false, simulated: true, error: 'invalid_range' });
  for (const dep of t.dependsOn) { const d = tasks.find((x) => x.id === dep)!; if (day(req.start) < day(d.end)) return done({ ok: false, simulated: true, error: 'dependency_violation', detail: `"${t.title}" cannot start before "${d.title}" ends (${d.end}).` }); }
  for (const dn of tasks.filter((x) => x.dependsOn.includes(t.id))) if (day(dn.start) < day(req.end)) return done({ ok: false, simulated: true, error: 'dependency_violation', detail: `"${dn.title}" starts ${dn.start}, before this task would end.` });
  t.start = req.start; t.end = req.end;
  return done({ ok: true, simulated: true, task: structuredClone(t) });
}
export const resetDemo = () => { stores.clear(); processed.clear(); };

/** What the real service returns until Pass B: an explicit state, never fixtures. */
export const unavailableGantt = (): GanttResponse => ({ source: 'live', state: 'awaiting_backend', asOf: new Date().toISOString(), today: todayStr(), tasks: [], milestones: [] });
