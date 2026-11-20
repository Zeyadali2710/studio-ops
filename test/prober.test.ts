import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { freshDb } from './helpers.ts';
import type { Sql } from '../src/db.ts';
import { runProbes, seedDefaultProbes } from '../src/svc/prober.ts';

let sql: Sql; let srv: Server; let port: number;
before(async () => {
  sql = await freshDb();
  srv = createServer((req, res) => { res.statusCode = req.url === '/bad' ? 500 : 200; res.end('x'); });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  port = (srv.address() as AddressInfo).port;
});
after(async () => { srv.close(); await sql.end(); });

test('runProbes records real up and down samples, respects the interval, and seeding is idempotent', async () => {
  await sql`INSERT INTO service_probes (service_id, name, kind, target, interval_s) VALUES ('api', 'good', 'http', ${`http://127.0.0.1:${port}/ok`}, 30), ('api', 'bad', 'http', ${`http://127.0.0.1:${port}/bad`}, 30), ('api', 'dead', 'http', 'http://127.0.0.1:1/', 30)`;
  await seedDefaultProbes(sql); await seedDefaultProbes(sql);
  const [{ n }] = await sql<{ n: number }[]>`SELECT count(*)::int n FROM service_probes WHERE service_id = 'hb-supervisor'`;
  assert.equal(n, 2);
  await sql`UPDATE service_probes SET enabled = false WHERE service_id = 'hb-supervisor'`;
  assert.equal(await runProbes(sql), 3);
  const rows = await sql<{ name: string; up: boolean; status_code: number | null }[]>`SELECT p.name, m.up, m.status_code FROM service_metrics m JOIN service_probes p ON p.id = m.probe_id ORDER BY p.name`;
  assert.deepEqual(rows.map((r) => [r.name, r.up, r.status_code]), [['bad', false, 500], ['dead', false, null], ['good', true, 200]]);
  assert.equal(await runProbes(sql), 0, 'interval has not elapsed');
});
