/**
 * Server-rendered HTML helpers and the application shell. Every interpolation
 * is escaped unless wrapped in raw(). Styling lives in public/app.css and
 * behaviour in public/app.js (progressive enhancement: every link and form
 * works without JavaScript).
 */
import type { Session } from './auth.ts';
import { canOpen } from './auth.ts';
import { ICONS } from './icons.ts';
import { DEPARTMENTS, ROLES } from './org.ts';
import { NAV, tabsOf, isActive, type NavItem } from './nav.ts';
import { demoEnabled } from './demo-adapter/index.ts';

export class Raw { s: string; constructor(s: string) { this.s = s; } toString() { return this.s; } }
export const raw = (s: string) => new Raw(s);
const esc = (v: unknown) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const render = (v: unknown): string => v instanceof Raw ? v.s : Array.isArray(v) ? v.map(render).join('') : v == null || v === false ? '' : esc(v);
export function html(strings: TemplateStringsArray, ...vals: unknown[]): Raw {
  return raw(strings.reduce((acc, s, i) => acc + s + (i < vals.length ? render(vals[i]) : ''), ''));
}

/** Bump when public/ assets change so browsers refetch them. */
export const ASSET_VERSION = '20261120c';

export const money = (cents: number | null | undefined) => cents == null ? '—' : `A$${(Number(cents) / 100).toLocaleString('en-AU', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
export function ago(d: Date | string | null | undefined): string {
  if (!d) return '—';
  const s = Math.round((Date.now() - new Date(d).getTime()) / 1000);
  const a = Math.abs(s);
  const v = a < 60 ? `${a}s` : a < 3600 ? `${Math.round(a / 60)}m` : a < 86400 ? `${Math.round(a / 3600)}h` : `${Math.round(a / 86400)}d`;
  return s < 0 ? `in ${v}` : `${v} ago`;
}
export const sydney = (d: Date | string) => new Date(d).toLocaleString('en-AU', { timeZone: 'Australia/Sydney', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
export const time = (d: Date | string | null | undefined) => d ? html`<time datetime="${new Date(d).toISOString()}" title="${sydney(d)} Sydney">${ago(d)}</time>` : html`<span class="dim">—</span>`;
export const short = (id: string | null | undefined) => id ? id.slice(0, 8) : '—';
export const plural = (n: number, word: string, many = `${word}s`) => `${n} ${n === 1 ? word : many}`;

export const icon = (name: keyof typeof ICONS | string, cls = '') =>
  raw(`<svg class="i ${cls}" viewBox="0 0 24 24" aria-hidden="true" focusable="false">${ICONS[name] ?? ''}</svg>`);

// ---------------------------------------------------------------- status vocabulary

/** Tone per raw status. Tones are colour plus a shape (see .pill in app.css), never colour alone. */
const TONE: Record<string, string> = {
  ok: 'good', succeeded: 'good', done: 'good', resolved: 'good', approved: 'good', active: 'good', smoke_passed: 'good', confirmed: 'good', matched: 'good', released: 'good', pass: 'good', unchanged: 'muted',
  working: 'work', leased: 'work', running: 'work', scheduled: 'info', in_review: 'info', verified: 'info', planning: 'info', triaged: 'info', investigating: 'info', pr_open: 'info', ready_to_merge: 'info', deployed: 'info',
  queued: 'queue', idle: 'idle', open: 'warn', proposed: 'warn', pending: 'warn', waiting: 'warn', waiting_files: 'warn', monitoring: 'warn', warn: 'warn', escalated: 'warn', awaiting_customer_confirmation: 'warn', assessment_open: 'warn', awaiting_founder: 'warn', changed: 'warn',
  limited: 'warn', held: 'warn', 'needs your approval': 'warn', exceptions: 'warn', reduce: 'warn', overdue: 'bad', stale: 'warn',
  failed: 'bad', blocked: 'bad', denied: 'bad', smoke_failed: 'bad', failing: 'bad', fail: 'bad', down: 'bad', no_worker: 'bad', P0: 'bad', P1: 'bad', P2: 'warn', P3: 'muted',
  paused: 'paused', unavailable: 'off', not_configured: 'off', rejected: 'muted', cancelled: 'muted', expired: 'muted', superseded: 'muted', closed: 'muted', restricted: 'muted', rules: 'muted',
};
const LABEL: Record<string, string> = {
  waiting_files: 'Waiting on files', pr_open: 'PR open', leased: 'Running', succeeded: 'Done', smoke_passed: 'Smoke passed', smoke_failed: 'Smoke failed',
  awaiting_customer_confirmation: 'Awaiting customer', awaiting_founder: 'Awaiting you', not_configured: 'Not set up', policy_exception: 'Policy exception', policy_activation: 'Policy approval',
  in_review: 'In review', ready_to_merge: 'Ready to merge', assessment_open: 'Assessment open', no_worker: 'No worker', production_release: 'Production release', finance_exception: 'Finance exception',
  eng_proposal: 'Proposal', P0: 'P0 · critical', P1: 'P1 · urgent', P2: 'P2 · high', P3: 'P3 · routine',
};
export const humanize = (s: string | null | undefined) => s == null ? '—' : LABEL[s] ?? (s.charAt(0).toUpperCase() + s.slice(1)).replace(/[_.]/g, ' ');
export const toneOf = (s: string | null | undefined) => TONE[String(s)] ?? 'muted';
export const badge = (s: string | null | undefined) => html`<span class="pill t-${toneOf(s)}">${humanize(s)}</span>`;
export const demo = (d: boolean) => d ? html`<span class="chip chip-demo" title="Synthetic fixture data, isolated from production">Demo</span>` : '';

/** Agent and department states. Each carries a glyph so state never relies on colour. */
export type AgentState = 'working' | 'queued' | 'waiting' | 'blocked' | 'paused' | 'unavailable' | 'idle';
const STATE_ICON: Record<AgentState, string> = { working: 'activity', queued: 'list', waiting: 'hourglass', blocked: 'alert', paused: 'pause', unavailable: 'ban', idle: '' };
export const STATE_LABEL: Record<AgentState, string> = { working: 'Working', queued: 'Queued', waiting: 'Waiting', blocked: 'Blocked', paused: 'Paused', unavailable: 'Unavailable', idle: 'Idle' };
/** `compact` drops the visible "(last known)" suffix where the surrounding panel already says so; the hatch and the accessible text stay. */
export const statePill = (st: AgentState, stale = false, compact = false) => html`<span class="pill s-${st}${stale ? ' is-stale' : ''}">${STATE_ICON[st] ? icon(STATE_ICON[st]) : raw('<span class="dot" aria-hidden="true"></span>')}${STATE_LABEL[st]}${stale ? (compact ? raw('<span class="sr-only"> (last known)</span>') : ' (last known)') : ''}</span>`;

// ---------------------------------------------------------------- avatars

/** Department identity colours: avatar clothing, room dots and chart series. Never used as a fill behind text. */
export const DEPT_HUE: Record<string, string> = {
  executive: '#3b5b8c', engineering: '#2456d6', reliability: '#b7791f', security: '#b4423a', support: '#0e8a9a', complaints: '#c2603f',
  finance: '#2f855a', compliance: '#5b6478', growth: '#d9772b', sales: '#a3841c', product: '#7a5ac8', knowledge: '#8a6a4a',
};
const SKIN = ['#f6d7bd', '#eec09c', '#d9a179', '#bb7f58', '#93603f', '#6f452e'];
const HAIR = ['#26201c', '#4a3527', '#7b5433', '#b88b52', '#d8c08e', '#8d8b88', '#5c2f24', '#1f2933'];
const fnv = (s: string) => { let h = 2166136261; for (const c of s) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); } return h >>> 0; };
const HAIR_SHAPE = [
  'M12 15.5c0-6 4-9.5 8-9.5s8 3.5 8 9.5c-2-3-5-4.2-8-4.2s-6 1.2-8 4.2z',
  'M11.8 16.5c-1-7.5 4-10.5 8.2-10.5 5 0 9.2 3 8.2 10.5-1-4-4-5.5-7.2-5.5-4 0-7.2 1.5-9.2 5.5z',
  'M11 25v-9.5c0-6 4-9.5 9-9.5s9 3.5 9 9.5V25h-2.8v-9.2c-2-3-4-4.3-6.2-4.3s-4.2 1.3-6.2 4.3V25z',
  'M12 15.5c0-6 4-9.5 8-9.5s8 3.5 8 9.5c-2-3-5-4.2-8-4.2s-6 1.2-8 4.2zM20 1.5a3.2 3.2 0 1 1 0 6.4 3.2 3.2 0 0 1 0-6.4z',
  'M13.5 6.5a4 4 0 0 1 6.5-1.2 4 4 0 0 1 6.5 1.2 4 4 0 0 1 1.7 6.8c-1.6-1.7-4.6-2.5-8.2-2.5s-6.6.8-8.2 2.5a4 4 0 0 1 1.7-6.8z',
  '',
];

/** Stable portrait from the role id: same agent, same face, everywhere; clothing carries the department colour. Pure SVG, so it passes the CSP. */
export function avatar(roleId: string, size = 32, label?: string): Raw {
  const h = fnv(roleId);
  const dept = ROLES.find((r) => r.id === roleId)?.dept ?? roleId.split('.')[0]!;
  const hue = DEPT_HUE[dept] ?? '#667085';
  const skin = SKIN[h % SKIN.length]!; const hair = HAIR[(h >>> 3) % HAIR.length]!;
  const style = (h >>> 6) % 6; const glasses = ((h >>> 9) % 10) < 3; const headset = dept === 'support' || dept === 'complaints';
  const face = glasses
    ? '<g fill="none" stroke="#1f2933" stroke-width="1.1"><circle cx="16.6" cy="16.8" r="2.5"/><circle cx="23.4" cy="16.8" r="2.5"/><path d="M19.1 16.8h1.8"/></g>'
    : '<circle cx="16.8" cy="16.8" r="1" fill="#1f2933"/><circle cx="23.2" cy="16.8" r="1" fill="#1f2933"/>';
  return raw(`<svg class="avatar" width="${size}" height="${size}" viewBox="0 0 40 40" ${label ? `role="img" aria-label="${esc(label)}"` : 'aria-hidden="true"'}><rect width="40" height="40" rx="10" fill="${hue}" fill-opacity=".16"/>`
    + `<path d="M5 40c0-8.5 6.5-12.5 15-12.5S35 31.5 35 40z" fill="${hue}"/><path d="M16.8 23h6.4v5.5a3.2 3.2 0 0 1-6.4 0z" fill="${skin}"/><circle cx="20" cy="16" r="8" fill="${skin}"/>`
    + (style === 5 ? `<path d="M11.7 13.5C12 8.5 15.5 6 20 6s8 2.5 8.3 7.5z" fill="${hue}"/>` : `<path d="${HAIR_SHAPE[style]}" fill="${hair}"/>`) + face
    + (headset ? '<path d="M11.3 17.5v-2a8.7 8.7 0 0 1 17.4 0v2" fill="none" stroke="#374151" stroke-width="1.5"/><rect x="9.8" y="15.5" width="3" height="5.2" rx="1.5" fill="#374151"/>' : '')
    + '</svg>');
}
export const roleTitle = (id: string) => ROLES.find((r) => r.id === id)?.title ?? id;
export const deptName = (id: string) => DEPARTMENTS.find((d) => d.id === id)?.name ?? id;
/** A department's colour dot: the same hue as its avatars and chart series. */
export const deptDot = (id: string) => raw(`<span class="dept-dot" style="--hue:${DEPT_HUE[id] ?? '#667085'}" aria-hidden="true"></span>`);

// ---------------------------------------------------------------- building blocks

export function table<T>(rows: T[], cols: [string, (r: T) => unknown][], empty = 'Nothing here yet.', cls = ''): Raw {
  if (!rows.length) return emptyState(empty);
  return html`<div class="tablewrap"><table class="${cls}"><thead><tr>${cols.map(([h]) => html`<th scope="col">${h}</th>`)}</tr></thead><tbody>${rows.map((r) => html`<tr>${cols.map(([h, f]) => html`<td data-label="${h}">${f(r)}</td>`)}</tr>`)}</tbody></table></div>`;
}
export const emptyState = (text: string, hint?: unknown) => html`<div class="empty"><p>${text}</p>${hint ? html`<p class="hint">${hint}</p>` : ''}</div>`;
/** A labelled figure in a stat strip. The meta line names the window and source in plain words. */
export const kpi = (label: string, value: unknown, meta: unknown, tone = '', extra?: unknown, delta?: { text: string; dir: 'up' | 'down' | 'flat' }) => html`<div class="tile ${tone ? `t-${tone}` : ''}"><dt>${label}</dt><dd class="tile-value">${value}</dd>${delta ? html`<dd class="tile-meta"><span class="tile-delta ${delta.dir}">${delta.text}</span>${meta}</dd>` : meta ? html`<dd class="tile-meta">${meta}</dd>` : ''}${extra ? html`<dd class="tile-extra">${extra}</dd>` : ''}</div>`;
export const stats = (...items: unknown[]) => html`<dl class="tiles">${items}</dl>`;
/** Whole dollars for headline figures; exact cents stay in tables and drill-downs. */
export const dollars = (cents: number | null | undefined) => cents == null ? '—' : `A$${Math.round(Number(cents) / 100).toLocaleString('en-AU')}`;
/** Views of one page. Links, so they work without JavaScript and in browser history; other query parameters are dropped on purpose (a tab is a fresh view). */
export const tabs = (base: string, current: string, items: [string, string, number?][], label = 'Views') => html`<nav class="tabs" aria-label="${label}">${items.map(([id, l, n]) => html`<a href="${base}${base.includes('?') ? '&' : '?'}tab=${id}" class="tab tab-${id}" ${current === id ? raw('aria-current="page"') : ''}>${l}${n ? html`<span class="n">${n}</span>` : ''}</a>`)}</nav>`;
export const meter = (ratio: number, label: string) => html`<span class="meter ${ratio >= 1 ? 't-bad' : ratio >= 0.85 ? 't-warn' : ''}" role="meter" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(ratio * 100)}" aria-label="${label}"><span style="width:${Math.min(100, Math.round(ratio * 100))}%"></span></span>`;
/**
 * Small bar series for a figure that moves over time. Zero baseline, one series, native tooltips per bar and a text summary for assistive tech.
 * Renders nothing unless at least two periods have data, so a flat line of zeros never poses as a trend.
 */
export function miniBars(points: { label: string; value: number }[], fmt: (v: number) => string, what: string): Raw | '' {
  if (points.filter((p) => p.value > 0).length < 2) return '';
  const max = Math.max(...points.map((p) => p.value)); const w = 100 / points.length;
  return raw(`<svg class="minibars" viewBox="0 0 100 28" preserveAspectRatio="none" role="img" aria-label="${esc(`${what}: ${points.map((p) => `${p.label} ${fmt(p.value)}`).join(', ')}`)}">${points.map((p, i) => { const h = p.value ? Math.max(1.5, p.value / max * 26) : 0.6; return `<rect class="${p.value ? '' : 'zero'}" x="${(i * w + w * 0.14).toFixed(2)}" y="${(28 - h).toFixed(2)}" width="${(w * 0.72).toFixed(2)}" height="${h.toFixed(2)}" rx="0.8"><title>${esc(`${p.label}: ${fmt(p.value)}`)}</title></rect>`; }).join('')}</svg>`);
}
export const section = (title: string, body: unknown, meta?: unknown, o: { id?: string; region?: string; actions?: unknown; cls?: string } = {}) =>
  html`<section class="panel ${o.cls ?? ''}" ${o.id ? raw(`id="${esc(o.id)}"`) : ''} ${o.region ? raw(`data-region="${esc(o.region)}"`) : ''} aria-labelledby="h-${esc(o.id ?? slug(title))}">
  <header class="panel-head"><h2 id="h-${o.id ?? slug(title)}">${title}</h2>${meta ? html`<span class="meta">${meta}</span>` : ''}${o.actions ? html`<div class="panel-actions">${o.actions}</div>` : ''}</header>${body}</section>`;
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

/**
 * A founder action. Keeps the server contract: POST, hidden csrf first (tests and the old dashboard read
 * `name="csrf" value="…"`). `confirm` opens a dialog naming the scope before submitting; without JS it posts directly.
 */
export const form = (s: Session, action: string, body: unknown, label: string, cls = '', o: { confirm?: string; icon?: string; danger?: boolean } = {}) =>
  html`<form method="post" action="${action}" class="inline" ${o.confirm ? raw(`data-confirm="${esc(o.confirm)}"`) : ''}><input type="hidden" name="csrf" value="${s.csrf}">${body}<button type="submit" class="btn ${cls.includes('primary') ? 'btn-primary' : o.danger ? 'btn-danger' : ''} ${cls.replace('primary', '')}">${o.icon ? icon(o.icon) : ''}${label}</button></form>`;
export const json = (v: unknown) => html`<pre class="code">${JSON.stringify(v, null, 2)}</pre>`;
export const sourceRecord = (v: unknown, label = 'Source record') => html`<details class="source"><summary>${icon('chevronRight')}${label}</summary>${json(v)}</details>`;
export const idChip = (id: string, label?: string) => html`<span class="idchip"><code>${label ?? short(id)}</code><button type="button" class="icon-btn" data-copy="${id}" aria-label="Copy id ${id}">${icon('copy')}</button></span>`;
export const callout = (body: unknown, tone: 'info' | 'warn' | 'bad' | 'good' = 'info', ic = 'info') => html`<div class="callout t-${tone}" role="${tone === 'bad' ? 'alert' : 'status'}">${icon(ic)}<div>${body}</div></div>`;
export const inspectLink = (href: string, label: unknown, cls = '') => html`<a href="${href}" data-inspect class="${cls}">${label}</a>`;

// ---------------------------------------------------------------- state matrix (E21)
export type PanelStateKind = 'loading' | 'empty' | 'clear' | 'partial' | 'error' | 'stale' | 'disconnected' | 'restricted' | 'demo' | 'awaiting_backend' | 'not_connected';
/** Every state has its own label, icon and tone: never colour alone, and no two states share a label. */
export const PANEL_STATES: Record<PanelStateKind, { label: string; ic: string; tone: string; role: 'status' | 'alert' }> = {
  loading: { label: 'Loading', ic: 'hourglass', tone: 'info', role: 'status' },
  empty: { label: 'No activity recorded', ic: 'list', tone: 'muted', role: 'status' },
  clear: { label: 'Nothing needs you', ic: 'check', tone: 'good', role: 'status' },
  partial: { label: 'Partial data', ic: 'filter', tone: 'warn', role: 'status' },
  error: { label: 'Could not load this panel', ic: 'alert', tone: 'bad', role: 'alert' },
  stale: { label: 'Stale data', ic: 'clock', tone: 'warn', role: 'status' },
  disconnected: { label: 'Disconnected', ic: 'plug', tone: 'bad', role: 'alert' },
  restricted: { label: 'Restricted', ic: 'ban', tone: 'muted', role: 'status' },
  demo: { label: 'Demonstration data', ic: 'info', tone: 'info', role: 'status' },
  awaiting_backend: { label: 'Awaiting backend', ic: 'hourglass', tone: 'muted', role: 'status' },
  not_connected: { label: 'Not connected', ic: 'plug', tone: 'muted', role: 'status' },
};
/** Block state for a panel body. `detail` says what happened in plain words; `action` is an optional link or button. */
export const panelState = (kind: PanelStateKind, o: { title?: string; detail?: unknown; action?: unknown } = {}): Raw => {
  const st = PANEL_STATES[kind];
  return html`<div class="state state-${kind.replace(/_/g, '-')} t-${st.tone}" data-state="${kind}" role="${st.role}">${icon(st.ic)}<div class="state-text"><p class="state-title"><span class="state-label">${st.label}</span>${o.title ? html` <span class="state-sub">${o.title}</span>` : ''}</p>${o.detail ? html`<p class="state-detail">${o.detail}</p>` : ''}${o.action ? html`<p class="state-action">${o.action}</p>` : ''}</div></div>`;
};
/** The same state inline, for a tile value or table cell. Pill with icon and text, then the detail. */
export const inlineState = (kind: PanelStateKind, detail?: unknown): Raw => {
  const st = PANEL_STATES[kind];
  return html`<span class="pill t-${st.tone} state-pill" data-state="${kind}">${icon(st.ic)}${st.label}</span>${detail ? html` <span class="dim">${detail}</span>` : ''}`;
};
/** Plain, non-leaking reason for a failed load; the real error only goes to the server log. */
const reasonFor = (e: any): string => {
  const c = String(e?.code ?? '');
  if (/^(08|57|53)/.test(c) || /^(ECONN|ETIMEDOUT|EPIPE)/.test(c) || /timeout/i.test(String(e?.message))) return 'The data source did not respond in time.';
  return 'Something went wrong while reading this panel.';
};
/**
 * Runs one panel's async loader so a failure shows a labelled error inside the panel and the rest of the page still renders.
 * `loader` returns the finished panel (usually a section). On failure the panel keeps its title and id, logs `opts.id` and the error to the
 * server only, and offers a Retry link (an empty href reloads the same URL).
 */
export async function safePanel(title: string, loader: () => Promise<unknown> | unknown, opts: { id?: string; meta?: unknown; region?: string } = {}): Promise<Raw> {
  try { const v = await loader(); return v instanceof Raw ? v : html`${v}`; }
  catch (e: any) {
    console.error(`[panel] ${opts.id ?? slug(title)} failed:`, e?.code ?? '', e?.message);
    return section(title, panelState('error', { detail: reasonFor(e), action: raw('<a class="btn btn-sm" href="" data-retry>Retry</a>') }), opts.meta, { id: opts.id, region: opts.region });
  }
}
/**
 * One memoised load shared by several panels. Each panel awaits it inside its own safePanel, so if the query fails only the panels
 * that need it show an error; panels that do not call it are unaffected.
 */
export function shared<T>(fn: () => Promise<T> | T): () => Promise<T> {
  let p: Promise<T> | undefined;
  return () => { if (!p) { p = Promise.resolve().then(fn); p.catch(() => {}); } return p; };
}
/** Empty string while data is inside its freshness window; otherwise a stale state to place above the panel body. */
export function staleNote(asOf: Date | string | null | undefined, maxAgeMinutes: number): Raw | '' {
  if (!asOf) return '';
  const age = (Date.now() - new Date(asOf).getTime()) / 60000;
  if (!(age > maxAgeMinutes)) return '';
  return panelState('stale', { detail: html`Data from ${time(asOf)}. Expected to refresh within ${maxAgeMinutes >= 120 ? `${Math.round(maxAgeMinutes / 60)} hours` : `${maxAgeMinutes} minutes`}.` });
}

// ---------------------------------------------------------------- navigation

/** Roles other than the founder reach a department's data through its existing screen; the rail links there instead of a 404. */
const ROLE_FALLBACK: Record<string, string> = { finance: '/finance', compliance: '/compliance', knowledge: '/knowledge' };
type RailItem = NavItem & { fallback?: string };
/** The sidebar groups this role may open. Items it cannot open are removed, so no rail entry leads to a 404. */
export function navFor(s: Session): { id: string; label: string; items: RailItem[] }[] {
  return NAV.map((g) => ({ id: g.id, label: g.label, items: g.items.flatMap((it): RailItem[] => {
    if (canOpen(s.role, it.href)) return [it];
    const fb = ROLE_FALLBACK[it.id];
    return fb && canOpen(s.role, fb) ? [{ ...it, href: fb, fallback: fb }] : [];
  }) })).filter((g) => g.items.length);
}

/** Command menu entries this role may open. Actions only navigate to the scoped control; nothing executes from the menu. */
function commands(s: Session) {
  const out: { label: string; href: string; group: string; hint?: string }[] = [];
  for (const g of navFor(s)) for (const it of g.items) out.push({ label: it.label, href: it.href, group: g.id === 'departments' ? 'Departments' : 'Go to' });
  if (canOpen(s.role, '/departments/x')) for (const d of DEPARTMENTS) {
    for (const t of tabsOf(d.id).slice(1)) out.push({ label: `${d.name}: ${t.label}`, href: `/departments/${d.id}?tab=${t.slug}`, group: 'Department views' });
    out.push({ label: `Talk to the ${d.name} advisor`, href: `/departments/${d.id}?tab=advisor#composer`, group: 'Talk to' });
  }
  if (canOpen(s.role, '/agents/x')) for (const r of ROLES) out.push({ label: r.title, href: `/agents/${r.id}`, group: 'Agents', hint: deptName(r.dept) });
  if (canOpen(s.role, '/settings')) for (const [id, label] of SETTINGS_TABS) out.push({ label: `Settings: ${label}`, href: `/settings?tab=${id}`, group: 'Settings' });
  if (s.role === 'founder') out.push({ label: 'Pause or resume everything', href: '/settings?tab=emergency', group: 'Controls' }, { label: 'Review decisions', href: '/attention?tab=decisions', group: 'Controls' }, { label: 'Run the engineering planner', href: '/engineering#planner', group: 'Controls' });
  return out;
}
export const SETTINGS_TABS: [string, string][] = [['general', 'General'], ['permissions', 'Permissions'], ['ai-models', 'AI Models'], ['integrations', 'Integrations'], ['budgets', 'Budgets & Limits'], ['policies', 'Policies'], ['schedules', 'Schedules'], ['emergency', 'Emergency Controls']];

// ---------------------------------------------------------------- shell

export interface LayoutOpts { title?: string; live?: boolean; attention?: number; badges?: Record<string, number>; crumbs?: [string, string?][]; actions?: unknown; subtitle?: unknown; flash?: string | null; wide?: boolean }

/** Page header: where you are (for records), the title, one line on the current situation, and the primary action. Also what an inspector shows. */
export const pageHead = (title: string, o: LayoutOpts = {}) =>
  html`<header class="page-head">${o.crumbs?.length ? html`<nav class="crumbs" aria-label="Breadcrumb"><ol>${o.crumbs.map(([l, h]) => html`<li>${h ? html`<a href="${h}">${l}</a>` : html`<span>${l}</span>`}</li>`)}</ol></nav>` : ''}<div class="page-title-row"><h1>${title}</h1>${o.actions ? html`<div class="page-actions">${o.actions}</div>` : ''}</div>${o.subtitle ? html`<p class="page-sub">${o.subtitle}</p>` : ''}</header>`;

export function layout(title: string, s: Session | null, path: string, body: unknown, o: LayoutOpts = {}): string {
  const head = html`<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="light dark">
<title>${title} · Studio Ops</title><link rel="preload" href="/assets/fonts/Geist-Variable.woff2?v=${ASSET_VERSION}" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="/assets/app.css?v=${ASSET_VERSION}"><script src="/assets/theme.js?v=${ASSET_VERSION}"></script>
<link rel="icon" href="/assets/favicon.svg?v=${ASSET_VERSION}" type="image/svg+xml">`;
  if (!s) return '<!doctype html>' + html`<html lang="en"><head>${head}</head><body class="bare"><main id="main" class="bare-main">${body}</main></body></html>`.s;
  const groups = navFor(s);
  const active = groups.flatMap((g) => g.items).find((i) => isActive(i, path) || (i.fallback && path.startsWith(i.fallback)));
  return '<!doctype html>' + html`<html lang="en"><head>${head}</head>
<body${o.live ? raw(' data-live="1"') : ''}>
<a class="skip" href="#main">Skip to content</a>
<div class="shell">
<nav class="rail" id="rail" aria-label="Main">
  <div class="rail-top"><a class="brand" href="/overview"><span class="brand-mark" aria-hidden="true"></span><span class="rail-text">Studio Ops</span></a>
    <button type="button" class="icon-btn rail-toggle" data-rail-toggle aria-pressed="false" aria-label="Collapse navigation" title="Collapse navigation">${icon('panelLeft')}</button></div>
  <button type="button" class="cmdk-btn" data-cmdk aria-haspopup="dialog" aria-label="Search or jump to">${icon('search')}<span class="rail-text">Search</span><kbd class="rail-text">⌘K</kbd></button>
  ${groups.map((g) => html`<div class="nav-group"><h2 class="nav-label rail-text" id="nav-${g.id}">${g.label}</h2><ul class="nav" aria-labelledby="nav-${g.id}">${g.items.map((it) => html`<li><a href="${it.href}" ${active?.id === it.id ? raw('aria-current="page"') : ''} title="${it.label}">${icon(it.icon)}<span class="rail-text">${it.label}</span>${it.id === 'attention' && o.attention ? html`<span class="count" aria-hidden="true">${o.attention}</span><span class="sr-only"> ${o.attention} waiting</span>` : ''}</a></li>`)}</ul></div>`)}
  <div class="who">${avatar('founder:' + s.userId, 28)}<div class="rail-text"><div class="who-name">${s.userId}</div><div class="who-role">${humanize(s.role)}</div></div>
    <form method="post" action="/logout" class="rail-text"><input type="hidden" name="csrf" value="${s.csrf}"><button class="icon-btn" aria-label="Sign out" title="Sign out">${icon('logout')}</button></form></div>
</nav>
<div class="main-col">
<header class="topbar">
  <button type="button" class="icon-btn menu-btn" data-menu aria-controls="rail" aria-expanded="false" aria-label="Open navigation">${icon('menu')}</button>
  ${active ? html`<span class="section-name">${active.label}</span>` : ''}
  <div class="topbar-actions">
    ${demoEnabled() ? html`<span id="env-slot" class="env-badge" title="Synthetic fixture data. Nothing on this screen is real company data.">Demonstration data</span>` : ''}
    <span id="live" class="live" data-state="connecting" role="status" aria-live="polite"><span class="dot" aria-hidden="true"></span><span class="live-text">Connecting</span></span>
    <span class="notify-wrap"><a class="icon-btn attention-btn${o.attention ? ' has' : ''}" href="/attention" ${canOpen(s.role, '/attention') ? raw('data-notify aria-haspopup="true" aria-expanded="false" aria-controls="notify"') : ''} aria-label="${o.attention ? `${plural(o.attention, 'item')} need you` : 'Nothing needs you'}" title="${o.attention ? `${plural(o.attention, 'item')} need you` : 'Nothing needs you'}">${icon('bell')}${o.attention ? html`<span class="count" aria-hidden="true">${o.attention}</span>` : ''}</a>
      ${canOpen(s.role, '/attention') ? html`<div id="notify" class="popover" role="region" aria-label="Needs your attention" hidden><p class="popover-empty" data-notify-body>Loading…</p><a class="popover-all" href="/attention">Open everything that needs you</a></div>`: ''}</span>
    <button type="button" class="icon-btn search-btn" data-cmdk aria-haspopup="dialog" aria-label="Search or jump to">${icon('search')}</button>
    <button type="button" class="icon-btn" data-theme-toggle aria-label="Theme: system">${icon('monitor', 'th-system')}${icon('sun', 'th-light')}${icon('moon', 'th-dark')}</button>
  </div>
</header>
<main id="main" class="${o.wide ? 'wide' : ''}" tabindex="-1">${pageHead(title, o)}${body}</main>
</div></div>
<aside id="inspector" class="drawer" role="dialog" aria-modal="true" aria-labelledby="drawer-title" hidden><div class="drawer-head"><span id="drawer-title" class="drawer-title">Details</span><button type="button" class="icon-btn drawer-wide-btn" data-drawer-wide aria-pressed="false" aria-label="Expand to reading width" title="Expand to reading width"><svg class="i" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7"/></svg></button><a class="btn btn-ghost btn-sm" data-drawer-full href="#">${icon('external')}Open full page</a><button type="button" class="icon-btn" data-drawer-close aria-label="Close details">${icon('x')}</button></div><div class="drawer-body" tabindex="-1"></div></aside>
<dialog id="confirm" class="dialog" aria-labelledby="confirm-title"><form method="dialog"><h2 id="confirm-title">Confirm</h2><p id="confirm-text"></p><div class="dialog-actions"><button value="cancel" class="btn">Cancel</button><button value="ok" class="btn btn-primary" id="confirm-ok">Confirm</button></div></form></dialog>
<dialog id="cmdk" class="dialog cmdk" aria-label="Command menu"><div class="cmdk-input">${icon('search')}<input type="text" role="combobox" aria-expanded="true" aria-controls="cmdk-list" aria-autocomplete="list" aria-label="Search pages, agents, cases and decisions" placeholder="Search pages, agents, cases, decisions" autocomplete="off" spellcheck="false"><kbd>esc</kbd></div><ul id="cmdk-list" role="listbox"></ul><p class="cmdk-foot"><kbd>↑</kbd><kbd>↓</kbd> to move · <kbd>↵</kbd> to open · menu actions only navigate</p></dialog>
<div id="toasts" class="toasts" role="status" aria-live="polite">${o.flash ? html`<div class="toast">${icon('check')}<span>${o.flash}</span></div>` : ''}</div>
<script type="application/json" id="cmdk-data">${raw(JSON.stringify(commands(s)).replace(/</g, '\\u003c'))}</script>
<script type="application/json" id="session-data">${raw(JSON.stringify({ role: s.role, search: canOpen(s.role, '/work') }))}</script>
<script src="/assets/app.js?v=${ASSET_VERSION}" defer></script>
</body></html>`.s;
}
