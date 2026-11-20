/** HTTP prober: GETs every enabled http probe whose interval has elapsed and records a real sample. */
import type { Sql } from '../db.ts';
import { recordProbeSample } from './reliability.ts';

const base = () => `http://127.0.0.1:${process.env.OPS_PORT ?? 4600}`;

/** Studio Ops' own dashboard, declared under the supervisor heartbeat service so it shows on the service map. Integration probes already run in integrations.ts. */
export async function seedDefaultProbes(sql: Sql): Promise<void> {
  for (const [name, path] of [['dashboard /health', '/health'], ['dashboard /ready', '/ready']] as const) {
    await sql`INSERT INTO service_probes (service_id, name, kind, target, interval_s) VALUES ('hb-supervisor', ${name}, 'http', ${base() + path}, 60) ON CONFLICT DO NOTHING`;
  }
}

export async function probeOnce(target: string, timeoutMs = 5000): Promise<{ up: boolean; latencyMs: number | null; statusCode: number | null; error: string | null }> {
  const t0 = performance.now();
  try {
    const res = await fetch(target, { signal: AbortSignal.timeout(timeoutMs), redirect: 'manual' });
    await res.arrayBuffer();
    return { up: res.status >= 200 && res.status < 400, latencyMs: Math.round(performance.now() - t0), statusCode: res.status, error: res.status >= 400 ? `HTTP ${res.status}` : null };
  } catch (e) {
    return { up: false, latencyMs: null, statusCode: null, error: String((e as Error).name === 'TimeoutError' ? 'timeout' : (e as Error).message).slice(0, 300) };
  }
}

/** Returns the number of probes run. */
export async function runProbes(sql: Sql): Promise<number> {
  await seedDefaultProbes(sql);
  const due = await sql<{ id: string; target: string }[]>`
    SELECT p.id, p.target FROM service_probes p
     WHERE p.enabled AND p.kind = 'http'
       AND NOT EXISTS (SELECT 1 FROM service_metrics m WHERE m.probe_id = p.id AND m.at > now() - make_interval(secs => p.interval_s))`;
  await Promise.all(due.map(async (p) => recordProbeSample(sql, p.id, await probeOnce(p.target))));
  return due.length;
}
