/**
 * Static accessibility audit of server-rendered HTML (WCAG 2.1 AA, the checks that need no layout engine).
 * A tiny tolerant HTML reader, then rules. `audit(html)` returns failures; `warnings(html)` returns advisories that do not fail the build.
 * Used by test/a11y.test.ts; has no database or server dependency so it can be exercised on a string.
 */
interface El { tag: string; attrs: Record<string, string>; kids: (El | string)[]; parent: El | null }
const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);
const RAW = new Set(['script', 'style']);
const TOKEN = /<!--[\s\S]*?-->|<!doctype[^>]*>|<\/([a-z0-9-]+)\s*>|<([a-z][a-z0-9:-]*)((?:\s+[^\s=>/]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?)*)\s*(\/?)>|([^<]+|<)/gi;
const ATTR = /([^\s=>/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;
const decode = (s: string) => s.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

function parse(html: string): El {
  const root: El = { tag: '#root', attrs: {}, kids: [], parent: null }; let cur = root; let m: RegExpExecArray | null;
  TOKEN.lastIndex = 0;
  while ((m = TOKEN.exec(html))) {
    if (m[5] !== undefined) { cur.kids.push(decode(m[5])); continue; }
    if (m[1]) { const t = m[1].toLowerCase(); let n: El | null = cur; while (n && n.tag !== t) n = n.parent; if (n?.parent) cur = n.parent; continue; }
    if (!m[2]) continue;
    const tag = m[2].toLowerCase(); const attrs: Record<string, string> = {};
    for (const a of (m[3] ?? '').matchAll(ATTR)) attrs[a[1]!.toLowerCase()] = decode(a[2] ?? a[3] ?? a[4] ?? '');
    const el: El = { tag, attrs, kids: [], parent: cur }; cur.kids.push(el);
    if (RAW.has(tag) && !m[4]) { const end = html.toLowerCase().indexOf(`</${tag}`, TOKEN.lastIndex); if (end > 0) { el.kids.push(html.slice(TOKEN.lastIndex, end)); TOKEN.lastIndex = end; } continue; }
    if (!VOID.has(tag) && !m[4]) cur = el;
  }
  return root;
}
const all = (e: El): El[] => e.kids.flatMap((k) => typeof k === 'string' ? [] : [k, ...all(k)]);
const hiddenFromAT = (e: El) => { for (let n: El | null = e; n; n = n.parent) if (n.attrs['aria-hidden'] === 'true' || 'hidden' in n.attrs) return true; return false; };
const desc = (e: El) => `<${e.tag}${e.attrs.id ? `#${e.attrs.id}` : ''}${e.attrs.class ? `.${e.attrs.class.split(/\s+/)[0]}` : ''}${e.attrs.href ? ` href="${e.attrs.href.slice(0, 60)}"` : ''}${e.attrs.name ? ` name="${e.attrs.name}"` : ''}>`;

/** Text a screen reader would read from this element (aria-hidden subtrees skipped; images and labelled svg contribute their name). */
function text(e: El): string {
  if (e.attrs['aria-hidden'] === 'true' || 'hidden' in e.attrs) return '';
  if (e.tag === 'img') return e.attrs.alt ?? '';
  if (e.tag === 'svg') { if (e.attrs['aria-label']) return e.attrs['aria-label']; const t = e.kids.find((k) => typeof k !== 'string' && k.tag === 'title') as El | undefined; return t ? t.kids.filter((k) => typeof k === 'string').join('') : ''; }
  return e.kids.map((k) => typeof k === 'string' ? k : text(k)).join(' ');
}
const trim = (s: string) => s.replace(/\s+/g, ' ').trim();

export function audit(html: string): string[] { return run(html).fails; }
export function warnings(html: string): string[] { return run(html).warns; }

function run(html: string) {
  const fails: string[] = []; const warns: string[] = [];
  const dom = parse(html); const els = all(dom); const byId = new Map<string, El[]>();
  for (const e of els) if (e.attrs.id) byId.set(e.attrs.id, [...(byId.get(e.attrs.id) ?? []), e]);
  const fail = (rule: string, e: El | null, msg = '') => fails.push(`${rule}: ${e ? desc(e) : ''} ${msg}`.trim());
  const warn = (rule: string, e: El | null, msg = '') => warns.push(`${rule}: ${e ? desc(e) : ''} ${msg}`.trim());
  const labelsFor = (id: string) => els.filter((e) => e.tag === 'label' && e.attrs.for === id);
  const nameOf = (e: El): string => {
    if (e.attrs['aria-label']?.trim()) return e.attrs['aria-label'].trim();
    if (e.attrs['aria-labelledby']) { const t = e.attrs['aria-labelledby'].split(/\s+/).map((id) => byId.get(id)?.[0]).filter(Boolean).map((x) => trim(text(x!))).join(' ').trim(); if (t) return t; }
    if (['input', 'select', 'textarea'].includes(e.tag)) {
      if (e.attrs.id) { const l = labelsFor(e.attrs.id).map((x) => trim(text(x))).join(' ').trim(); if (l) return l; }
      for (let n = e.parent; n; n = n.parent) if (n.tag === 'label') { const l = trim(text(n)); if (l) return l; }
      return e.attrs.title?.trim() ?? ''; // placeholder is not a name
    }
    return trim(text(e)) || e.attrs.title?.trim() || '';
  };

  // document: language, title, one h1, one main, skip link, nav landmark
  const htmlEl = els.find((e) => e.tag === 'html'); if (!htmlEl?.attrs.lang) fail('document-lang', htmlEl ?? null, 'missing lang');
  if (!trim(text(els.find((e) => e.tag === 'title') ?? { tag: 't', attrs: {}, kids: [], parent: null }))) fail('document-title', null, 'empty <title>');
  const h1s = els.filter((e) => e.tag === 'h1' && !hiddenFromAT(e)); if (h1s.length !== 1) fail('one-h1', null, `found ${h1s.length} h1`);
  const mains = els.filter((e) => e.tag === 'main' || e.attrs.role === 'main'); if (mains.length !== 1) fail('landmark-main', null, `found ${mains.length} main`);
  const bare = !els.some((e) => e.tag === 'nav' || e.attrs.role === 'navigation') && !els.some((e) => e.attrs.class?.split(/\s+/).includes('rail'));
  if (!bare) {
    const skip = els.find((e) => e.tag === 'a' && e.attrs.class?.split(/\s+/).includes('skip')); if (!skip) fail('skip-link', null, 'no .skip link'); else if (!byId.has(skip.attrs.href?.slice(1) ?? '')) fail('skip-link', skip, 'target missing');
    if (!els.some((e) => e.tag === 'nav')) fail('landmark-nav', null, 'no <nav>');
    const navs = els.filter((e) => e.tag === 'nav' && !e.attrs['aria-label'] && !e.attrs['aria-labelledby']); const unlabelled = navs.length; if (els.filter((e) => e.tag === 'nav').length > 1 && unlabelled) fail('landmark-unique', navs[0]!, 'multiple <nav>, each needs a label');
  }

  // ids
  for (const [id, list] of byId) if (list.length > 1) fail('duplicate-id', list[1]!, `id "${id}" used ${list.length} times`);

  // names
  for (const e of els) {
    const role = e.attrs.role;
    const isLink = e.tag === 'a' && 'href' in e.attrs; const isBtn = e.tag === 'button' || role === 'button' || role === 'tab' || role === 'option' || role === 'menuitem' || role === 'switch' || role === 'checkbox' || role === 'link';
    if ((isLink || isBtn || e.tag === 'summary') && !hiddenFromAT(e) && !nameOf(e)) fail('accessible-name', e, 'link/button has no accessible name');
    if (['input', 'select', 'textarea'].includes(e.tag) && !['hidden', 'submit', 'button', 'reset', 'image'].includes(e.attrs.type ?? '') && !hiddenFromAT(e) && !nameOf(e)) fail('form-label', e, 'form control has no label');
    if (e.tag === 'img' && e.attrs.alt === undefined && e.attrs.role !== 'presentation' && e.attrs['aria-hidden'] !== 'true') fail('img-alt', e, 'img without alt');
    if (e.tag === 'svg' && !hiddenFromAT(e)) {
      const named = !!(e.attrs['aria-label'] || e.attrs['aria-labelledby'] || e.kids.some((k) => typeof k !== 'string' && k.tag === 'title'));
      if (e.attrs.role === 'img') { if (!named) fail('svg-name', e, 'role=img svg has no name'); } else if (!inGraphic(e)) fail('svg-decorative', e, 'svg is neither aria-hidden nor role=img with a name');
    }
    if (role === 'img' && e.tag !== 'svg' && e.tag !== 'img' && !nameOf(e)) fail('role-img-name', e, 'role=img without a name');
    if (e.attrs.tabindex && Number(e.attrs.tabindex) > 0) fail('tabindex-positive', e, `tabindex=${e.attrs.tabindex}`);
    if (e.attrs['aria-hidden'] === 'true' && e.tag !== 'svg') for (const f of all(e)) if ((f.tag === 'a' && 'href' in f.attrs) || f.tag === 'button' || f.tag === 'input') fail('aria-hidden-focusable', f, 'focusable inside aria-hidden');
    if (e.attrs['aria-current'] && !['page', 'step', 'location', 'date', 'time', 'true', 'false'].includes(e.attrs['aria-current'])) fail('aria-current', e, `invalid value ${e.attrs['aria-current']}`);
    // references
    for (const a of ['aria-controls', 'aria-labelledby', 'aria-describedby', 'aria-owns'] as const) if (e.attrs[a]) for (const id of e.attrs[a]!.split(/\s+/)) if (!byId.has(id)) fail('aria-reference', e, `${a}="${id}" has no target`);
    if (e.tag === 'label' && e.attrs.for && !byId.has(e.attrs.for)) fail('label-for', e, `for="${e.attrs.for}" has no target`);
  }

  // tabs: tablist owns tabs, tabs reach their panel, panels are named by a tab
  for (const tl of els.filter((e) => e.attrs.role === 'tablist')) {
    const tabs = all(tl).filter((e) => e.attrs.role === 'tab'); if (!tabs.length) fail('tablist', tl, 'tablist without tab children');
    if (!nameOf(tl)) fail('tablist', tl, 'tablist has no label');
  }
  for (const t of els.filter((e) => e.attrs.role === 'tab')) { let n = t.parent; while (n && n.attrs.role !== 'tablist') n = n.parent; if (!n) fail('tab-parent', t, 'role=tab outside a tablist'); if (t.attrs['aria-selected'] === undefined) warn('tab-selected', t, 'aria-selected is added by app.js (links without JS)'); }
  const tabTargets = new Set(els.filter((e) => e.attrs.role === 'tab').flatMap((t) => [t.attrs['aria-controls'], t.attrs.href?.startsWith('#') ? t.attrs.href.slice(1) : undefined].filter(Boolean) as string[]));
  for (const p of els.filter((e) => e.attrs.role === 'tabpanel')) if (!tabTargets.has(p.attrs.id ?? '\0') && !p.attrs['aria-labelledby'] && !p.attrs['aria-label']) fail('tabpanel', p, 'panel is not reachable from any tab and has no name');

  // tables
  for (const t of els.filter((e) => e.tag === 'table')) {
    const ths = all(t).filter((e) => e.tag === 'th'); if (!ths.length && !t.attrs.role) fail('table-headers', t, 'data table without <th>');
    for (const th of ths) if (!th.attrs.scope && !th.attrs.id) fail('th-scope', th, `"${trim(text(th))}" header lacks scope`);
  }

  // status never by colour alone: pills, chips, counts and state labels must carry text; bare dots and marks must be decorative
  for (const e of els) {
    const cls = (e.attrs.class ?? '').split(/\s+/);
    if (cls.some((c) => ['pill', 'chip', 'count', 'tile-delta'].includes(c)) && !hiddenFromAT(e) && !trim(text(e)) && !e.attrs['aria-label']) fail('status-text', e, 'status element has no text');
    if (cls.some((c) => ['dot', 'seat-mark', 'dept-dot', 'tl-dot'].includes(c)) && !hiddenFromAT(e) && !trim(text(e)) && !e.attrs['aria-label']) fail('status-decorative', e, 'status mark is not aria-hidden');
    if (cls.includes('seat') && !hiddenFromAT(e) && !nameOf(e)) fail('status-text', e, 'seat has no accessible state text');
    if (cls.includes('meter') && e.attrs.role === 'meter' && !nameOf(e)) fail('meter-name', e, 'meter has no name');
  }

  // advisory: heading order (never skip a level going down)
  let last = 0; for (const h of els.filter((e) => /^h[1-6]$/.test(e.tag) && !hiddenFromAT(e))) { const n = Number(h.tag[1]); if (last && n > last + 1) warn('heading-order', h, `jumps h${last} to h${n}`); last = n; }
  return { fails, warns };
}
/** Chart svgs may be labelled by an ancestor figure; those are a graphic as a whole. */
function inGraphic(e: El): boolean { for (let n = e.parent; n; n = n.parent) if (n.tag === 'figure' && (n.attrs['aria-label'] || n.attrs['aria-labelledby'] || n.kids.some((k) => typeof k !== 'string' && k.tag === 'figcaption')) || n.attrs.role === 'img' || n.attrs.role === 'application' && !!n.attrs['aria-label']) return true; return false; }
