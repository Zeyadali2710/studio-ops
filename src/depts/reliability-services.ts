import type { Sql } from '../db.ts';
import { html, raw, section, humanize, time, icon, type Raw } from '../ui.ts';
import { probeSummaries } from '../svc/reliability.ts';

/** Service health model. A service with no monitoring signal is `unknown`, never healthy. */
export type SvcState = 'healthy' | 'degraded' | 'unavailable' | 'unknown';
export interface Svc { id: string; name: string; group: 'Customer-facing' | 'Platform' | 'Providers and integrations' | 'Studio Ops'; state: SvcState; source: string; detail: string; at: Date | null; dependsOn: string[]; target?: string }

export const STATE_TXT: Record<SvcState, [string, string, string]> = { healthy: ['Operational', '✓', 'good'], degraded: ['Degraded', '▲', 'warn'], unavailable: ['Unavailable', '✕', 'bad'], unknown: ['Not monitored', '?', 'muted'] };
export const statePill = (st: SvcState) => html`<span class="pill t-${STATE_TXT[st][2]}"><span aria-hidden="true">${STATE_TXT[st][1]}</span>${STATE_TXT[st][0]}</span>`;
const STALE_MS = 15 * 60_000;
const ageOk = (d: Date) => Date.now() - new Date(d).getTime() < STALE_MS;

/** Declared topology of the launched product. Declared, not discovered: no probe exists for these yet, so they stay unknown. */
const PRODUCT: Omit<Svc, 'state' | 'source' | 'detail' | 'at'>[] = [
  { id: 'customer-app', name: 'Customer app', group: 'Customer-facing', dependsOn: ['api'], target: 'customer-app' },
  { id: 'business-app', name: 'Business app', group: 'Customer-facing', dependsOn: ['api'], target: 'business-app' },
  { id: 'api', name: 'API', group: 'Platform', dependsOn: ['database', 'auth', 'payments'], target: 'api' },
  { id: 'database', name: 'Database', group: 'Platform', dependsOn: [] },
  { id: 'auth', name: 'Authentication', group: 'Platform', dependsOn: ['database'] },
];

export async function loadServices(sql: Sql): Promise<Svc[]> {
  const [probes, hbs, prov, ints] = await Promise.all([
    probeSummaries(sql),
    sql<{ component: string; at: Date; status: string }[]>`SELECT component, at, status FROM heartbeats ORDER BY component`,
    sql<{ provider: string; status: string; last_error: string | null; updated_at: Date }[]>`SELECT provider, status, last_error, updated_at FROM provider_health ORDER BY provider`,
    sql<{ id: string; provider: string; status: string; paused: boolean; last_error: string | null; last_success_at: Date | null }[]>`SELECT id, provider, status, paused, last_error, last_success_at FROM integrations ORDER BY id`,
  ]);
  const out: Svc[] = PRODUCT.map((p) => ({ ...p, state: 'unknown', source: 'No health probe is connected', detail: 'Nothing reports on this service yet, so it is not shown as healthy.', at: null }));
  const payInt = ints.find((i) => /stripe|payment/i.test(i.provider));
  out.push({ id: 'payments', name: 'Payments', group: 'Platform', dependsOn: [], ...(payInt ? intState(payInt) : { state: 'unknown' as SvcState, source: 'Integration not connected', detail: 'No payments integration is registered.', at: null }) });
  for (const i of ints.filter((x) => x !== payInt)) out.push({ id: `int-${i.id}`, name: humanize(i.provider), group: 'Providers and integrations', dependsOn: [], ...intState(i) });
  for (const p of prov) out.push({ id: `prov-${p.provider}`, name: `AI provider: ${p.provider}`, group: 'Providers and integrations', dependsOn: [], state: p.status === 'ok' ? 'healthy' : p.status === 'limited' ? 'degraded' : p.status === 'down' ? 'unavailable' : 'unknown', source: 'Provider health record', detail: p.last_error ?? (p.status === 'ok' ? 'No errors recorded.' : humanize(p.status)), at: p.updated_at });
  for (const h of hbs) out.push({ id: `hb-${h.component}`, name: humanize(h.component.replace(/[:.]/g, ' ')), group: 'Studio Ops', dependsOn: [], state: !ageOk(h.at) ? 'unavailable' : h.status === 'ok' ? 'healthy' : 'degraded', source: 'Heartbeat', detail: ageOk(h.at) ? `Status ${h.status}` : 'No heartbeat in the last 15 minutes.', at: h.at });
  // Real probe samples override a declared service's state. A probe that stopped reporting (3 missed intervals) is unknown, never healthy.
  for (const v of out) {
    const ps = probes.filter((p) => p.serviceId === v.id && p.enabled && p.lastAt);
    if (!ps.length) continue;
    const fresh = ps.filter((p) => Date.now() - new Date(p.lastAt!).getTime() < 3 * p.intervalS * 1000);
    v.at = new Date(Math.max(...ps.map((p) => +new Date(p.lastAt!))));
    v.source = 'Probe samples';
    if (!fresh.length) { v.state = 'unknown'; v.detail = 'The probe has not reported recently, so the state is not known.'; continue; }
    const down = fresh.filter((p) => !p.lastUp);
    v.state = down.length === fresh.length ? 'unavailable' : down.length ? 'degraded' : 'healthy';
    v.detail = down.length ? `${down.map((p) => p.name).join(', ')} failed its latest probe.` : 'Latest probe passed.';
  }
  return out;
}
function intState(i: { status: string; paused: boolean; last_error: string | null; last_success_at: Date | null }): Pick<Svc, 'state' | 'source' | 'detail' | 'at'> {
  const state: SvcState = i.paused ? 'degraded' : i.status === 'ok' ? 'healthy' : i.status === 'failing' ? 'unavailable' : 'unknown';
  return { state, source: i.status === 'not_configured' ? 'Integration not connected' : 'Integration status', detail: i.paused ? 'Paused by an operator.' : i.last_error ?? (state === 'healthy' ? 'No errors recorded.' : 'Not configured.'), at: i.last_success_at };
}

const byId = (all: Svc[], id: string) => all.find((s) => s.id === id)?.name ?? id;
const node = (v: Svc, all: Svc[]) => html`<li><button type="button" class="svc s-${v.state}" data-svc data-name="${v.name}" data-state="${STATE_TXT[v.state][0]}" data-source="${v.source}" data-detail="${v.detail}" data-deps="${v.dependsOn.map((d) => byId(all, d)).join(', ')}" aria-label="${v.name}: ${STATE_TXT[v.state][0]}. ${v.source}.">
  <span class="svc-name">${v.name}</span><span class="svc-state"><span aria-hidden="true">${STATE_TXT[v.state][1]}</span> ${STATE_TXT[v.state][0]}</span></button></li>`;

/** Dominant visual: grouped service columns in dependency order, each node a button that fills the detail line; the table below is the text alternative. */
export function serviceMap(all: Svc[]): Raw {
  const groups: Svc['group'][] = ['Customer-facing', 'Platform', 'Providers and integrations', 'Studio Ops'];
  const monitored = all.filter((s) => s.state !== 'unknown').length;
  const body = html`<div class="svcmap" data-svcmap><div class="svcmap-cols">${groups.map((g) => html`<div class="svcmap-col"><h3>${g}</h3><ul role="list">${all.filter((s) => s.group === g).map((s) => node(s, all))}</ul></div>`)}</div>
    <p class="svcmap-detail" data-svc-detail role="status" aria-live="polite">Select a service to see its source and dependencies. Arrows read left to right: customer-facing services depend on the platform, which depends on providers.</p>
    <details class="source"><summary>${icon('chevronRight')}List view</summary><div class="tablewrap"><table><thead><tr><th scope="col">Service</th><th scope="col">Group</th><th scope="col">State</th><th scope="col">Source</th><th scope="col">Depends on</th><th scope="col">Last signal</th></tr></thead><tbody>${all.map((v) => html`<tr><td>${v.name}</td><td>${v.group}</td><td>${statePill(v.state)}</td><td>${v.source}</td><td>${v.dependsOn.map((d) => byId(all, d)).join(', ') || '—'}</td><td>${time(v.at)}</td></tr>`)}</tbody></table></div></details>
    <script src="/assets/dept-reliability.js" defer></script></div>`;
  return section('Service health map', body, `${monitored} of ${all.length} services report a signal`, { region: 'service-map' });
}
export const RAW_ASSETS = raw('<link rel="stylesheet" href="/assets/dept-reliability.css">');
