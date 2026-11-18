import type { Sql } from '../db.ts';
import { html, raw, type Raw } from '../ui.ts';

/** Shared by the Customer Experience and Complaints workspaces. Everything here is derived from recorded cases, events and handoffs. */
export const awaiting = (what: string): Raw => html`<span class="pill t-muted">Awaiting backend</span> <span class="dim">${what}</span>`;
export const assets = (id: string, js = false): Raw => raw(`<link rel="stylesheet" href="/assets/dept-${id}.css">${js ? `<script src="/assets/dept-${id}.js" defer></script>` : ''}`);

export const median = (xs: number[]) => { if (!xs.length) return null; const a = [...xs].sort((x, y) => x - y); const m = a.length >> 1; return a.length % 2 ? a[m]! : (a[m - 1]! + a[m]!) / 2; };
export const dur = (ms: number | null) => ms == null ? '—' : ms < 60_000 ? `${Math.round(ms / 1000)}s` : ms < 3_600_000 ? `${Math.round(ms / 60_000)}m` : ms < 86_400_000 ? `${(ms / 3_600_000).toFixed(1)}h` : `${(ms / 86_400_000).toFixed(1)}d`;
export const isLate = (c: { deadline: Date | null; closed_at: Date | null }) => !!c.deadline && !c.closed_at && new Date(c.deadline) < new Date();

export interface CxCase { id: string; title: string; status: string; severity: string; sensitivity: string; owner: string; deadline: Date | null; data: any; summary: string; next_action: string | null; created_at: Date; closed_at: Date | null; demo: boolean; department: string }

export async function casesOfKind(sql: Sql, kind: string, limit = 150): Promise<CxCase[]> {
  return sql<CxCase[]>`SELECT id, title, status, severity, sensitivity, owner, deadline, data, summary, next_action, created_at, closed_at, demo, department FROM cases WHERE kind = ${kind} ORDER BY closed_at NULLS FIRST, deadline NULLS LAST, created_at DESC LIMIT ${limit}`;
}
/** First staff reply per case (event kind 'reply' is written when a customer reply is sent or journaled). */
export async function firstReplies(sql: Sql, ids: string[]): Promise<Map<string, Date>> {
  if (!ids.length) return new Map();
  const r = await sql<{ case_id: string; at: Date }[]>`SELECT case_id, min(at) AS at FROM case_events WHERE kind = 'reply' AND case_id = ANY(${ids}) GROUP BY case_id`;
  return new Map(r.map((x) => [x.case_id, x.at]));
}
/** Day buckets for the last n days, oldest first. */
export function days(n: number): { key: string; label: string }[] {
  return Array.from({ length: n }, (_, i) => { const d = new Date(Date.now() - (n - 1 - i) * 86400000); return { key: d.toISOString().slice(0, 10), label: d.toLocaleDateString('en-AU', { day: 'numeric', month: 'short', timeZone: 'UTC' }) }; });
}
export const dayKey = (d: Date) => new Date(d).toISOString().slice(0, 10);

/** Paired bar chart with a data table alternative. */
export function volumeChart(buckets: { label: string; a: number; b: number }[], aName: string, bName: string, what: string): Raw {
  const W = 560, H = 160, pad = 24; const max = Math.max(1, ...buckets.flatMap((x) => [x.a, x.b])); const step = (W - pad) / buckets.length;
  const bars = buckets.map((x, i) => { const h1 = x.a / max * (H - pad - 8), h2 = x.b / max * (H - pad - 8), x0 = pad + i * step;
    return `<g><title>${x.label}: ${x.a} ${aName}, ${x.b} ${bName}</title><rect class="bar-a" x="${(x0 + step * .12).toFixed(1)}" y="${(H - pad - h1).toFixed(1)}" width="${(step * .36).toFixed(1)}" height="${h1.toFixed(1)}" rx="2"/><rect class="bar-b" x="${(x0 + step * .52).toFixed(1)}" y="${(H - pad - h2).toFixed(1)}" width="${(step * .36).toFixed(1)}" height="${h2.toFixed(1)}" rx="2"/>${i % 2 === 0 ? `<text class="axis" x="${(x0 + step / 2).toFixed(1)}" y="${H - 6}" text-anchor="middle">${x.label}</text>` : ''}</g>`; }).join('');
  return html`<figure class="cx-chart"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${what}: ${buckets.reduce((n, x) => n + x.a, 0)} ${aName} and ${buckets.reduce((n, x) => n + x.b, 0)} ${bName} in ${buckets.length} days"><line class="grid" x1="${pad}" x2="${W}" y1="${H - pad}" y2="${H - pad}"/><text class="axis" x="0" y="12">${max}</text>${raw(bars)}</svg>
    <figcaption class="cx-legend"><span><i class="sw sw-a" aria-hidden="true"></i>${aName}</span><span><i class="sw sw-b" aria-hidden="true"></i>${bName}</span></figcaption>
    <details class="cx-alt"><summary>Show as table</summary><div class="tablewrap"><table><thead><tr><th scope="col">Day</th><th scope="col">${aName}</th><th scope="col">${bName}</th></tr></thead><tbody>${buckets.map((x) => html`<tr><td>${x.label}</td><td>${x.a}</td><td>${x.b}</td></tr>`)}</tbody></table></div></details></figure>`;
}
