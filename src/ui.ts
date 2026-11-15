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

export class Raw { s: string; constructor(s: string) { this.s = s; } toString() { return this.s; } }
export const raw = (s: string) => new Raw(s);
const esc = (v: unknown) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const render = (v: unknown): string => v instanceof Raw ? v.s : Array.isArray(v) ? v.map(render).join('') : v == null || v === false ? '' : esc(v);
export function html(strings: TemplateStringsArray, ...vals: unknown[]): Raw {
  return raw(strings.reduce((acc, s, i) => acc + s + (i < vals.length ? render(vals[i]) : ''), ''));
}

/** Bump when public/ assets change so browsers refetch them. */
export const ASSET_VERSION = '20261115a';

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
export const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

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
export const statePill = (st: AgentState, stale = false) => html`<span class="pill s-${st}${stale ? ' is-stale' : ''}">${STATE_ICON[st] ? icon(STATE_ICON[st]) : raw('<span class="dot" aria-hidden="true"></span>')}${STATE_LABEL[st]}${stale ? ' (last known)' : ''}</span>`;

// ---------------------------------------------------------------- avatars

export const DEPT_HUE: Record<string, string> = {
  executive: '#34506a', engineering: '#1f6f5c', reliability: '#9a6421', security: '#8a3530', support: '#2d6f95', complaints: '#a4523d',
  finance: '#55702f', compliance: '#5d6170', growth: '#b8672b', sales: '#94701d', product: '#2b7f7c', knowledge: '#725e45',
};
const SKIN = ['#f3d2b3', '#e8b892', '#d29b72', '#b57a52', '#8d5a3b', '#6a412a'];
const HAIR = ['#2a211b', '#4b3426', '#7a5232', '#b98a4e', '#d9c08a', '#8c8a86', '#5a2d22', '#1f2a33'];
const fnv = (s: string) => { let h = 2166136261; for (const c of s) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); } return h >>> 0; };

/** Stable 12×12 pixel portrait from the role id: same agent, same face, everywhere. Pure SVG, so it passes the CSP. */
export function avatar(roleId: string, size = 32, label?: string): Raw {
  const h = fnv(roleId);
  const dept = ROLES.find((r) => r.id === roleId)?.dept ?? roleId.split('.')[0]!;
  const shirt = DEPT_HUE[dept] ?? DEPT_HUE[Object.keys(DEPT_HUE).find((k) => k.startsWith(dept.slice(0, 2))) ?? ''] ?? '#56605a';
  const skin = SKIN[h % SKIN.length]!; const hair = HAIR[(h >>> 3) % HAIR.length]!;
  const style = (h >>> 6) % 6; const glasses = ((h >>> 9) % 10) < 3; const headset = dept === 'support' || dept === 'complaints';
  const px: [number, number, string][] = [];
  const fill = (x0: number, x1: number, y: number, c: string) => { for (let x = x0; x <= x1; x++) px.push([x, y, c]); };
  for (let y = 3; y <= 7; y++) fill(4, 8, y, skin);            // head
  fill(6, 6, 8, skin);                                          // neck
  fill(2, 10, 9, shirt); fill(1, 11, 10, shirt); fill(1, 11, 11, shirt); // shoulders
  fill(5, 7, 9, '#f4f1ea'); fill(6, 6, 10, '#f4f1ea');           // collar
  if (style === 0) { fill(4, 8, 2, hair); fill(4, 4, 3, hair); fill(8, 8, 3, hair); }
  if (style === 1) { fill(4, 8, 2, hair); fill(4, 6, 3, hair); }
  if (style === 2) { fill(4, 8, 2, hair); fill(4, 8, 3, hair); for (let y = 3; y <= 8; y++) { px.push([3, y, hair]); px.push([9, y, hair]); } }
  if (style === 3) { fill(5, 7, 1, hair); fill(4, 8, 2, hair); fill(4, 4, 3, hair); fill(8, 8, 3, hair); }
  if (style === 4) { px.push([4, 1, hair], [6, 1, hair], [8, 1, hair]); fill(3, 9, 2, hair); px.push([3, 3, hair], [9, 3, hair]); }
  if (style === 5) { fill(4, 8, 1, shirt); fill(3, 9, 2, shirt); fill(4, 4, 3, hair); fill(8, 8, 3, hair); }
  const eye = '#1d1f1c';
  if (glasses) { fill(4, 8, 5, '#2b2b2b'); px.push([5, 5, '#cfe3ea'], [7, 5, '#cfe3ea']); } else px.push([5, 5, eye], [7, 5, eye]);
  px.push([6, 7, '#00000022']);
  if (headset) { for (let y = 4; y <= 6; y++) px.push([3, y, '#2b2b2b']); px.push([4, 7, '#2b2b2b'], [5, 7, '#2b2b2b']); }
  const rects = px.map(([x, y, c]) => `<rect x="${x}" y="${y}" width="1.02" height="1.02" fill="${c}"/>`).join('');
  return raw(`<svg class="avatar" width="${size}" height="${size}" viewBox="0 0 12 12" shape-rendering="crispEdges" ${label ? `role="img" aria-label="${esc(label)}"` : 'aria-hidden="true"'}><rect width="12" height="12" rx="2.6" fill="${shirt}1f"/>${rects}</svg>`);
}
export const roleTitle = (id: string) => ROLES.find((r) => r.id === id)?.title ?? id;
export const deptName = (id: string) => DEPARTMENTS.find((d) => d.id === id)?.name ?? id;

// ---------------------------------------------------------------- building blocks

export function table<T>(rows: T[], cols: [string, (r: T) => unknown][], empty = 'Nothing here yet.', cls = ''): Raw {
  if (!rows.length) return emptyState(empty);
  return html`<div class="tablewrap"><table class="${cls}"><thead><tr>${cols.map(([h]) => html`<th scope="col">${h}</th>`)}</tr></thead><tbody>${rows.map((r) => html`<tr>${cols.map(([h, f]) => html`<td data-label="${h}">${f(r)}</td>`)}</tr>`)}</tbody></table></div>`;
}
export const emptyState = (text: string, hint?: unknown) => html`<div class="empty"><p>${text}</p>${hint ? html`<p class="hint">${hint}</p>` : ''}</div>`;
/** A labelled figure in a stat strip. The meta line names the window and source in plain words. */
export const kpi = (label: string, value: unknown, meta: unknown, tone = '') => html`<div class="stat ${tone ? `t-${tone}` : ''}"><dt>${label}</dt><dd class="stat-value">${value}</dd><dd class="stat-meta">${meta}</dd></div>`;
export const stats = (...items: unknown[]) => html`<dl class="stats">${items}</dl>`;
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

// ---------------------------------------------------------------- shell

interface NavItem { href: string; label: string; icon: string }
export const NAV: [string, NavItem[]][] = [
  ['Company', [
    { href: '/overview', label: 'Headquarters', icon: 'home' }, { href: '/decisions', label: 'Decisions', icon: 'decisions' }, { href: '/work', label: 'Work', icon: 'work' },
    { href: '/departments', label: 'Departments', icon: 'departments' }, { href: '/agents', label: 'Team', icon: 'team' }]],
  ['Operations', [
    { href: '/engineering', label: 'Engineering', icon: 'engineering' }, { href: '/releases', label: 'Releases', icon: 'releases' }, { href: '/incidents', label: 'Incidents', icon: 'incidents' },
    { href: '/support', label: 'Support', icon: 'support' }]],
  ['Business', [{ href: '/finance', label: 'Finance', icon: 'finance' }, { href: '/growth', label: 'Growth & sales', icon: 'growth' }, { href: '/compliance', label: 'Compliance', icon: 'compliance' }]],
  ['Records', [{ href: '/knowledge', label: 'Knowledge', icon: 'knowledge' }, { href: '/audit', label: 'Audit', icon: 'audit' }, { href: '/settings', label: 'Settings', icon: 'settings' }]],
];
const navFor = (s: Session) => NAV.map(([g, items]) => [g, items.filter((i) => canOpen(s.role, i.href))] as const).filter(([, items]) => items.length);

/** Command menu entries this role may open. Actions only navigate to the scoped control; nothing executes from the menu. */
function commands(s: Session) {
  const out: { label: string; href: string; group: string; hint?: string }[] = [];
  for (const [, items] of navFor(s)) for (const i of items) out.push({ label: i.label, href: i.href, group: 'Go to' });
  if (canOpen(s.role, '/departments/x')) for (const d of DEPARTMENTS) {
    out.push({ label: d.name, href: `/departments/${d.id}`, group: 'Departments' });
    out.push({ label: `Talk to the ${d.name} advisor`, href: `/departments/${d.id}?tab=chat#composer`, group: 'Talk to' });
  }
  if (canOpen(s.role, '/agents/x')) for (const r of ROLES) out.push({ label: r.title, href: `/agents/${r.id}`, group: 'Team', hint: deptName(r.dept) });
  if (s.role === 'founder') out.push({ label: 'Pause or resume everything', href: '/settings#emergency', group: 'Controls' }, { label: 'Review decisions', href: '/decisions', group: 'Controls' }, { label: 'Run the engineering planner', href: '/engineering#planner', group: 'Controls' });
  return out;
}

export interface LayoutOpts { title?: string; live?: boolean; badges?: Record<string, number>; crumbs?: [string, string?][]; actions?: unknown; subtitle?: unknown; flash?: string | null; wide?: boolean }

/** Page header (title, subtitle, actions). Also what an inspector drawer shows. */
export const pageHead = (title: string, o: LayoutOpts = {}) =>
  html`<header class="page-head"><div class="page-titles"><h1>${title}</h1>${o.subtitle ? html`<p class="page-sub">${o.subtitle}</p>` : ''}</div>${o.actions ? html`<div class="page-actions">${o.actions}</div>` : ''}</header>`;

export function layout(title: string, s: Session | null, path: string, body: unknown, o: LayoutOpts = {}): string {
  const head = html`<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="light dark">
<title>${title} · Studio Ops</title><link rel="preload" href="/assets/fonts/Geist-Variable.woff2?v=${ASSET_VERSION}" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="/assets/app.css?v=${ASSET_VERSION}"><script src="/assets/theme.js?v=${ASSET_VERSION}"></script>
<link rel="icon" href="/assets/favicon.svg?v=${ASSET_VERSION}" type="image/svg+xml">`;
  if (!s) return '<!doctype html>' + html`<html lang="en"><head>${head}</head><body class="bare"><main id="main" class="bare-main">${body}</main></body></html>`.s;
  const group = NAV.find(([, items]) => items.some((i) => path === i.href || path.startsWith(i.href + '/')));
  const current = group?.[1].find((i) => path === i.href || path.startsWith(i.href + '/'));
  const crumbs = o.crumbs ?? (current && current.label !== title ? [[current.label, current.href], [title]] : [[title]]);
  return '<!doctype html>' + html`<html lang="en"><head>${head}</head>
<body${o.live ? raw(' data-live="1"') : ''}>
<a class="skip" href="#main">Skip to content</a>
<div class="shell">
<nav class="rail" id="rail" aria-label="Main">
  <div class="brand"><span class="brand-mark" aria-hidden="true"></span><span>Studio Ops</span></div>
  ${navFor(s).map(([g, items]) => html`<div class="nav-group"><h2 class="nav-label">${g}</h2><ul>${items.map((i) => html`<li><a href="${i.href}" ${current?.href === i.href ? raw('aria-current="page"') : ''}>${icon(i.icon)}<span>${i.label}</span>${o.badges?.[i.href] ? html`<span class="count" aria-label="${o.badges[i.href]} waiting">${o.badges[i.href]}</span>` : ''}</a></li>`)}</ul></div>`)}
  <div class="who">${avatar('founder:' + s.userId, 24)}<div><div class="who-name">${s.userId}</div><div class="who-role">${humanize(s.role)}</div></div>
    <form method="post" action="/logout"><input type="hidden" name="csrf" value="${s.csrf}"><button class="icon-btn" aria-label="Sign out" title="Sign out">${icon('logout')}</button></form></div>
</nav>
<div class="main-col">
<header class="topbar">
  <button type="button" class="icon-btn menu-btn" data-menu aria-controls="rail" aria-expanded="false" aria-label="Open navigation">${icon('menu')}</button>
  <nav class="crumbs" aria-label="Breadcrumb"><ol>${crumbs.map(([l, h], i) => html`<li>${h && i < crumbs.length - 1 ? html`<a href="${h}">${l}</a>` : html`<span ${i === crumbs.length - 1 ? raw('aria-current="page"') : ''}>${l}</span>`}</li>`)}</ol></nav>
  <div class="topbar-actions">
    <span id="live" class="live" data-state="connecting" role="status" aria-live="polite"><span class="dot" aria-hidden="true"></span><span class="live-text">Connecting</span></span>
    <button type="button" class="cmdk-btn" data-cmdk aria-haspopup="dialog">${icon('search')}<span>Search or jump to</span><kbd>⌘K</kbd></button>
    <button type="button" class="icon-btn" data-theme-toggle aria-label="Theme: system">${icon('monitor', 'th-system')}${icon('sun', 'th-light')}${icon('moon', 'th-dark')}</button>
  </div>
</header>
<main id="main" class="${o.wide ? 'wide' : ''}" tabindex="-1">${pageHead(title, o)}${body}</main>
</div></div>
<aside id="inspector" class="drawer" role="dialog" aria-modal="true" aria-labelledby="drawer-title" hidden><div class="drawer-head"><span id="drawer-title" class="drawer-title">Details</span><a class="btn btn-ghost btn-sm" data-drawer-full href="#">${icon('external')}Open full page</a><button type="button" class="icon-btn" data-drawer-close aria-label="Close details">${icon('x')}</button></div><div class="drawer-body" tabindex="-1"></div></aside>
<dialog id="confirm" class="dialog" aria-labelledby="confirm-title"><form method="dialog"><h2 id="confirm-title">Confirm</h2><p id="confirm-text"></p><div class="dialog-actions"><button value="cancel" class="btn">Cancel</button><button value="ok" class="btn btn-primary" id="confirm-ok">Confirm</button></div></form></dialog>
<dialog id="cmdk" class="dialog cmdk" aria-label="Command menu"><div class="cmdk-input">${icon('search')}<input type="text" role="combobox" aria-expanded="true" aria-controls="cmdk-list" aria-autocomplete="list" placeholder="Search pages, people, cases, decisions…" autocomplete="off" spellcheck="false"><kbd>esc</kbd></div><ul id="cmdk-list" role="listbox"></ul><p class="cmdk-foot"><kbd>↑</kbd><kbd>↓</kbd> to move · <kbd>↵</kbd> to open · menu actions only navigate</p></dialog>
<div id="toasts" class="toasts" role="status" aria-live="polite">${o.flash ? html`<div class="toast">${icon('check')}<span>${o.flash}</span></div>` : ''}</div>
<script type="application/json" id="cmdk-data">${raw(JSON.stringify(commands(s)).replace(/</g, '\\u003c'))}</script>
<script type="application/json" id="session-data">${raw(JSON.stringify({ role: s.role, search: canOpen(s.role, '/work') }))}</script>
<script src="/assets/app.js?v=${ASSET_VERSION}" defer></script>
</body></html>`.s;
}
