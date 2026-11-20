/**
 * Timezone-aware schedules (spec §15). Business schedules are Australia/Sydney
 * wall clock; stored instants are UTC. Each firing has a business-period key
 * and (schedule_id, period_key) is unique, so a DST transition or a restart
 * mid-period can never produce a second run for the same period.
 */
import type { Sql } from './db.ts';
import { enqueue } from './queue.ts';
import { KIND_ROLE } from './org.ts';

interface Parts { y: number; m: number; d: number; hh: number; mm: number; isoDay: number }

export function zonedParts(at: Date, tz: string): Parts {
  const f = new Intl.DateTimeFormat('en-GB', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', weekday: 'short', hourCycle: 'h23' });
  const p = Object.fromEntries(f.formatToParts(at).map((x) => [x.type, x.value]));
  const days: Record<string, number> = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 };
  return { y: +p.year!, m: +p.month!, d: +p.day!, hh: +p.hour!, mm: +p.minute!, isoDay: days[p.weekday!]! };
}

/** The UTC instant for a local wall-clock time. Iterates because the offset depends on the instant. */
export function zonedToUtc(y: number, m: number, d: number, hh: number, mm: number, tz: string): Date {
  const want = Date.UTC(y, m - 1, d, hh, mm);
  let t = want;
  for (let i = 0; i < 3; i++) {
    const p = zonedParts(new Date(t), tz);
    const got = Date.UTC(p.y, p.m - 1, p.d, p.hh, p.mm);
    if (got === want) break;
    t += want - got;
  }
  return new Date(t);
}

const pad = (n: number) => String(n).padStart(2, '0');
const addDays = (y: number, m: number, d: number, n: number) => {
  const x = new Date(Date.UTC(y, m - 1, d + n));
  return { y: x.getUTCFullYear(), m: x.getUTCMonth() + 1, d: x.getUTCDate() };
};

/** The current period for a cadence: its key and the instant it becomes due. */
export function currentPeriod(cadence: string, now: Date, tz: string): { key: string; dueAt: Date; nextAt: Date } {
  const [kind, ...rest] = cadence.split(':');
  if (kind === 'every') {
    const sec = Number(rest[0]);
    const n = Math.floor(now.getTime() / 1000 / sec);
    return { key: `E${sec}:${n}`, dueAt: new Date(n * sec * 1000), nextAt: new Date((n + 1) * sec * 1000) };
  }
  const p = zonedParts(now, tz);
  const [hh, mm] = rest.slice(-2).map(Number) as [number, number];
  if (kind === 'daily') {
    const n = addDays(p.y, p.m, p.d, 1);
    return { key: `${p.y}-${pad(p.m)}-${pad(p.d)}`, dueAt: zonedToUtc(p.y, p.m, p.d, hh, mm, tz), nextAt: zonedToUtc(n.y, n.m, n.d, hh, mm, tz) };
  }
  if (kind === 'weekly') {
    const day = Number(rest[0]);
    const s = addDays(p.y, p.m, p.d, day - p.isoDay); // this week's target day (ISO week, Monday first)
    const n = addDays(s.y, s.m, s.d, 7);
    return { key: `W${s.y}-${pad(s.m)}-${pad(s.d)}`, dueAt: zonedToUtc(s.y, s.m, s.d, hh, mm, tz), nextAt: zonedToUtc(n.y, n.m, n.d, hh, mm, tz) };
  }
  if (kind === 'monthly' || kind === 'quarterly') {
    const day = Number(rest[0]);
    const quarterly = kind === 'quarterly';
    const startM = quarterly ? Math.floor((p.m - 1) / 3) * 3 + 1 : p.m;
    const nm = startM + (quarterly ? 3 : 1);
    const [ny, nmm] = nm > 12 ? [p.y + 1, nm - 12] : [p.y, nm];
    return {
      key: quarterly ? `${p.y}-Q${(startM + 2) / 3}` : `${p.y}-${pad(p.m)}`,
      dueAt: zonedToUtc(p.y, startM, day, hh, mm, tz),
      nextAt: zonedToUtc(ny, nmm, day, hh, mm, tz),
    };
  }
  throw new Error(`unknown cadence ${cadence}`);
}

/**
 * Enqueues every due schedule once per business period. Paused departments are
 * skipped (their schedule is not consumed, so it fires when unpaused). With
 * overlap 'skip', a period is skipped while the previous run is still active.
 */
export async function runDueSchedules(sql: Sql, now = new Date()): Promise<string[]> {
  const fired: string[] = [];
  const rows = await sql<{ id: string; department: string; workflow: string; cadence: string; timezone: string; overlap: string; paused: boolean; budget_mode: string | null }[]>`
    SELECT s.id, s.department, s.workflow, COALESCE(s.cadence_override, s.cadence) AS cadence, s.timezone, s.overlap, d.paused
      FROM schedules s JOIN departments d ON d.id = s.department WHERE s.enabled AND NOT s.paused`; // founder pause/disable: not consumed, fires after resume
  for (const s of rows) {
    const per = currentPeriod(s.cadence, now, s.timezone);
    await sql`UPDATE schedules SET next_run_at = ${now >= per.dueAt ? per.nextAt : per.dueAt} WHERE id = ${s.id}`;
    if (now < per.dueAt || s.paused) continue;
    const done = await sql.begin(async (tx) => {
      const [claimed] = await tx`INSERT INTO schedule_runs (schedule_id, period_key) VALUES (${s.id}, ${per.key}) ON CONFLICT DO NOTHING RETURNING 1`;
      if (!claimed) return false;
      if (s.overlap === 'skip') {
        const [active] = await tx`SELECT 1 FROM work_orders WHERE kind = ${s.workflow} AND status IN ('queued','leased') LIMIT 1`;
        if (active) {
          await tx`UPDATE schedules SET last_run_at = now(), last_period = ${per.key}, last_result = 'skipped: previous run still active' WHERE id = ${s.id}`;
          return false;
        }
      }
      const wo = await enqueue(tx, {
        idemKey: `schedule:${s.id}:${per.key}`, department: s.department, kind: s.workflow,
        role: KIND_ROLE[s.workflow] ?? 'exec.reporting', input: { schedule: s.id, period: per.key },
        priority: 60,
      });
      await tx`UPDATE schedule_runs SET work_order_id = ${wo.id} WHERE schedule_id = ${s.id} AND period_key = ${per.key}`;
      await tx`UPDATE schedules SET last_run_at = now(), last_period = ${per.key}, last_result = 'enqueued' WHERE id = ${s.id}`;
      return true;
    });
    if (done) fired.push(s.id);
  }
  return fired;
}
