/** Server-rendered HTML helpers. Every interpolation is escaped unless wrapped in raw(). */
import type { Session } from './auth.ts';
import { canOpen } from './auth.ts';

export class Raw { s: string; constructor(s: string) { this.s = s; } toString() { return this.s; } }
export const raw = (s: string) => new Raw(s);
const esc = (v: unknown) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const render = (v: unknown): string => v instanceof Raw ? v.s : Array.isArray(v) ? v.map(render).join('') : v == null || v === false ? '' : esc(v);
export function html(strings: TemplateStringsArray, ...vals: unknown[]): Raw {
  return raw(strings.reduce((acc, s, i) => acc + s + (i < vals.length ? render(vals[i]) : ''), ''));
}

export const money = (cents: number | null | undefined) => cents == null ? '—' : `A$${(Number(cents) / 100).toLocaleString('en-AU', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
export function ago(d: Date | string | null | undefined): string {
  if (!d) return '—';
  const s = Math.round((Date.now() - new Date(d).getTime()) / 1000);
  const a = Math.abs(s); const f = s < 0 ? 'in ' : '';
  const v = a < 60 ? `${a}s` : a < 3600 ? `${Math.round(a / 60)}m` : a < 86400 ? `${Math.round(a / 3600)}h` : `${Math.round(a / 86400)}d`;
  return s < 0 ? `${f}${v}` : `${v} ago`;
}
export const time = (d: Date | string | null | undefined) => d ? html`<time datetime="${new Date(d).toISOString()}" title="${new Date(d).toLocaleString('en-AU', { timeZone: 'Australia/Sydney' })} Sydney">${ago(d)}</time>` : html`—`;
export const short = (id: string | null | undefined) => id ? id.slice(0, 8) : '—';

const TONE: Record<string, string> = {
  ok: 'good', succeeded: 'good', done: 'good', resolved: 'good', approved: 'good', active: 'good', smoke_passed: 'good', confirmed: 'good', matched: 'good', released: 'good', working: 'info', idle: 'muted',
  leased: 'info', running: 'info', scheduled: 'info', in_review: 'info', verified: 'info', planning: 'info', triaged: 'info', investigating: 'info',
  queued: 'muted', open: 'warn', proposed: 'warn', pending: 'warn', waiting: 'warn', waiting_files: 'warn', monitoring: 'warn', warn: 'warn', not_configured: 'muted', escalated: 'warn', awaiting_customer_confirmation: 'warn', assessment_open: 'warn',
  failed: 'bad', blocked: 'bad', denied: 'bad', smoke_failed: 'bad', failing: 'bad', P0: 'bad', P1: 'bad', P2: 'warn', P3: 'muted', paused: 'bad', unavailable: 'bad', no_worker: 'bad', limited: 'warn', down: 'bad', held: 'warn', rejected: 'muted', cancelled: 'muted', 'needs your approval': 'warn', ready_to_merge: 'info', exceptions: 'warn', reduce: 'warn',
};
export const badge = (s: string | null | undefined) => html`<span class="badge ${TONE[String(s)] ?? 'muted'}">${String(s ?? '—').replace(/_/g, ' ')}</span>`;
export const demo = (d: boolean) => d ? html`<span class="badge demo" title="Synthetic fixture data, isolated from production">demo fixture</span>` : '';

export function table<T>(rows: T[], cols: [string, (r: T) => unknown][], empty = 'Nothing here yet.'): Raw {
  if (!rows.length) return html`<p class="empty">${empty}</p>`;
  return html`<div class="tablewrap"><table><thead><tr>${cols.map(([h]) => html`<th>${h}</th>`)}</tr></thead><tbody>${rows.map((r) => html`<tr>${cols.map(([h, f]) => html`<td data-label="${h}">${f(r)}</td>`)}</tr>`)}</tbody></table></div>`;
}
export const kpi = (label: string, value: unknown, meta: string) => html`<div class="kpi"><div class="kpi-label">${label}</div><div class="kpi-value">${value}</div><div class="kpi-meta">${meta}</div></div>`;
export const section = (title: string, body: unknown, meta?: unknown) => html`<section><header class="sh"><h2>${title}</h2>${meta ? html`<span class="meta">${meta}</span>` : ''}</header>${body}</section>`;
export const form = (s: Session, action: string, body: unknown, label: string, cls = '') => html`<form method="post" action="${action}" class="inline ${cls}"><input type="hidden" name="csrf" value="${s.csrf}">${body}<button type="submit">${label}</button></form>`;
export const json = (v: unknown) => html`<pre class="json">${JSON.stringify(v, null, 2)}</pre>`;

const NAV: [string, string][] = [
  ['/overview', 'Overview'], ['/decisions', 'Decisions'], ['/departments', 'Departments'], ['/work', 'Work'], ['/agents', 'Employees'],
  ['/engineering', 'Engineering'], ['/releases', 'Releases'], ['/incidents', 'Incidents'], ['/support', 'Support'], ['/finance', 'Finance'],
  ['/compliance', 'Compliance'], ['/growth', 'Growth & sales'], ['/knowledge', 'Knowledge'], ['/audit', 'Audit'], ['/settings', 'Settings'],
];

export function layout(title: string, s: Session | null, path: string, body: unknown, o: { live?: boolean; badges?: Record<string, number> } = {}): string {
  const nav = s ? NAV.filter(([href]) => canOpen(s.role, href)) : [];
  return '<!doctype html>' + html`<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} · Studio Ops</title><style>${raw(CSS)}</style></head>
<body${o.live ? raw(' data-live="1"') : ''}>
<div class="shell">
${s ? html`<nav class="side" aria-label="Main"><div class="brand">Studio Ops</div><ul>${nav.map(([href, label]) => html`<li><a href="${href}" ${path === href || path.startsWith(href + '/') ? raw('aria-current="page"') : ''}>${label}${o.badges?.[href] ? html` <span class="count">${o.badges[href]}</span>` : ''}</a></li>`)}</ul>
<div class="who">${s.userId} · ${s.role}<form method="post" action="/logout"><input type="hidden" name="csrf" value="${s.csrf}"><button class="link">Sign out</button></form></div></nav>` : ''}
<main><header class="top"><h1>${title}</h1>${s ? html`<span id="live" class="live" aria-live="polite">connecting…</span>` : ''}</header>${body}</main></div>
${s ? raw(LIVE_JS) : ''}</body></html>`.s;
}

const LIVE_JS = `<script>
(() => {
  const el = document.getElementById('live');
  let es, timer;
  const connect = () => {
    es = new EventSource('/events/stream');
    es.onopen = () => { el.textContent = 'live'; el.className = 'live on'; };
    es.onerror = () => { el.textContent = 'reconnecting…'; el.className = 'live'; };
    es.addEventListener('activity', (e) => {
      const a = JSON.parse(e.data);
      el.textContent = 'live · ' + a.actor + ' ' + a.action + ' (' + a.result + ')';
      if (document.body.dataset.live) { clearTimeout(timer); timer = setTimeout(() => { if (!document.querySelector('form:focus-within, textarea:focus')) location.reload(); }, 4000); }
    });
  };
  connect();
})();
</script>`;

const CSS = `
:root { --bg:#f6f6f4; --panel:#ffffff; --text:#1c1c1a; --muted:#6b6b66; --line:#e3e2dd; --accent:#2f5d50; --good:#2e6b3a; --good-bg:#e5f1e6; --warn:#8a5a00; --warn-bg:#fbf0d9; --bad:#a3271f; --bad-bg:#fbe4e1; --info:#24527a; --info-bg:#e3eef8; --muted-bg:#efefec; --demo:#6b3fa0; --demo-bg:#efe6f8; }
@media (prefers-color-scheme: dark) { :root:not([data-theme="light"]) { --bg:#141413; --panel:#1d1d1b; --text:#ecebe6; --muted:#a3a29b; --line:#33322e; --accent:#7fb8a6; --good:#8fd19a; --good-bg:#1f3323; --warn:#f0c46b; --warn-bg:#3a2e14; --bad:#f19a92; --bad-bg:#3d1d1a; --info:#9cc5ea; --info-bg:#1a2c3d; --muted-bg:#2a2a27; --demo:#c9a6f2; --demo-bg:#2f2240; } }
:root[data-theme="dark"] { --bg:#141413; --panel:#1d1d1b; --text:#ecebe6; --muted:#a3a29b; --line:#33322e; --accent:#7fb8a6; }
* { box-sizing:border-box; }
body { margin:0; background:var(--bg); color:var(--text); font:14px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", Inter, sans-serif; }
a { color:var(--accent); }
.shell { display:grid; grid-template-columns: 210px 1fr; min-height:100vh; }
.side { border-right:1px solid var(--line); padding:16px 12px; position:sticky; top:0; height:100vh; overflow:auto; background:var(--panel); }
.brand { font-weight:650; margin:0 8px 12px; }
.side ul { list-style:none; padding:0; margin:0; }
.side a { display:flex; justify-content:space-between; padding:6px 8px; border-radius:6px; text-decoration:none; color:var(--text); }
.side a[aria-current] { background:var(--muted-bg); font-weight:600; }
.side a:focus-visible, button:focus-visible, input:focus-visible, select:focus-visible, textarea:focus-visible { outline:2px solid var(--accent); outline-offset:2px; }
.count { background:var(--warn-bg); color:var(--warn); border-radius:999px; padding:0 7px; font-size:12px; }
.who { margin-top:16px; padding:8px; color:var(--muted); font-size:12px; }
main { padding:20px 28px 60px; min-width:0; }
.top { display:flex; align-items:baseline; justify-content:space-between; gap:12px; flex-wrap:wrap; }
h1 { font-size:22px; margin:0 0 12px; } h2 { font-size:15px; margin:0; } h3 { font-size:14px; margin:12px 0 6px; }
.live { color:var(--muted); font-size:12px; max-width:60ch; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; } .live.on::before { content:'● '; color:var(--good); }
section { background:var(--panel); border:1px solid var(--line); border-radius:10px; padding:14px 16px; margin:0 0 16px; }
.sh { display:flex; justify-content:space-between; align-items:baseline; gap:12px; margin-bottom:10px; flex-wrap:wrap; }
.meta, .kpi-meta, .empty, .hint { color:var(--muted); font-size:12px; }
.grid { display:grid; grid-template-columns: repeat(auto-fit, minmax(170px, 1fr)); gap:12px; margin-bottom:16px; }
.cols { display:grid; grid-template-columns: repeat(auto-fit, minmax(340px, 1fr)); gap:16px; }
.kpi { background:var(--panel); border:1px solid var(--line); border-radius:10px; padding:12px 14px; }
.kpi-label { color:var(--muted); font-size:12px; } .kpi-value { font-size:22px; font-weight:650; font-variant-numeric:tabular-nums; }
.tablewrap { overflow-x:auto; }
table { width:100%; border-collapse:collapse; font-variant-numeric:tabular-nums; }
th, td { text-align:left; padding:7px 8px; border-bottom:1px solid var(--line); vertical-align:top; }
th { color:var(--muted); font-weight:500; font-size:12px; }
.badge { display:inline-block; padding:1px 8px; border-radius:999px; font-size:12px; white-space:nowrap; }
.badge.good { background:var(--good-bg); color:var(--good); } .badge.warn { background:var(--warn-bg); color:var(--warn); } .badge.bad { background:var(--bad-bg); color:var(--bad); }
.badge.info { background:var(--info-bg); color:var(--info); } .badge.muted { background:var(--muted-bg); color:var(--muted); } .badge.demo { background:var(--demo-bg); color:var(--demo); }
form.inline { display:inline-flex; gap:6px; align-items:center; flex-wrap:wrap; margin:2px 4px 2px 0; }
button { font:inherit; padding:5px 12px; border-radius:6px; border:1px solid var(--line); background:var(--panel); color:var(--text); cursor:pointer; }
button:hover { border-color:var(--accent); } button.primary { background:var(--accent); color:var(--panel); border-color:var(--accent); } button.link { border:0; padding:0; color:var(--accent); background:none; }
input, select, textarea { font:inherit; padding:5px 8px; border:1px solid var(--line); border-radius:6px; background:var(--bg); color:var(--text); }
textarea { width:100%; min-height:80px; }
pre.json, pre.log { background:var(--muted-bg); padding:10px; border-radius:8px; overflow:auto; font-size:12px; max-height:360px; white-space:pre-wrap; }
.timeline { list-style:none; padding:0; margin:0; } .timeline li { padding:6px 0; border-bottom:1px solid var(--line); }
.chat { display:flex; flex-direction:column; gap:8px; } .msg { padding:8px 10px; border-radius:8px; background:var(--muted-bg); white-space:pre-wrap; } .msg.me { background:var(--info-bg); }
.filters { display:flex; gap:8px; flex-wrap:wrap; margin-bottom:12px; }
.explain { padding:8px 10px; border:1px solid var(--line); background:var(--muted-bg); border-radius:8px; }
@media (max-width: 760px) {
  .shell { grid-template-columns: 1fr; } .side { position:static; height:auto; border-right:0; border-bottom:1px solid var(--line); }
  .side ul { display:flex; flex-wrap:wrap; gap:4px; } main { padding:16px; }
  table, thead, tbody, tr, td { display:block; } thead { display:none; } tr { border-bottom:1px solid var(--line); padding:6px 0; }
  td { border:0; padding:2px 0; } td::before { content: attr(data-label) ': '; color:var(--muted); font-size:12px; }
}
`;
