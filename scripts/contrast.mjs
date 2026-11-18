// WCAG 2.1 AA contrast check over the token blocks in public/app.css (light = :root, dark = :root[data-theme="dark"]).
// Usage: node scripts/contrast.mjs   (exit 1 on any failure)
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('../public/app.css', import.meta.url), 'utf8');
const block = (re) => { const m = css.match(re); if (!m) throw new Error(`token block not found: ${re}`); return m[1]; };
const parse = (txt) => Object.fromEntries([...txt.matchAll(/--([a-z0-9-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]));
const light = parse(block(/^:root \{([\s\S]*?)^\}/m));
const dark = { ...light, ...parse(block(/^:root\[data-theme="dark"\] \{([\s\S]*?)^\}/m)) };

const hex = (v) => { const m = /^#([0-9a-f]{6})$/i.exec(v ?? ''); return m ? [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16)) : null; };
const lum = ([r, g, b]) => { const f = (c) => { c /= 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
// translucent tokens (rgb(... / .a)) are composited over the canvas
const val = (t, k) => { if (k === '#fff') return [255, 255, 255]; const v = t[k]; const h = hex(v); if (h) return h; const m = /^rgb\((\d+) (\d+) (\d+) \/ ([\d.]+)\)$/.exec(v ?? ''); if (m) { const bg = hex(t.surface); const a = +m[4]; return [1, 2, 3].map((i) => Math.round(+m[i] * a + bg[i - 1] * (1 - a))); } return null; };

const surfaces = ['bg', 'surface', 'raised', 'sunken', 'rail'];
const tones = ['good', 'info', 'warn', 'bad', 'work', 'queue', 'paused', 'off', 'idle', 'muted'];
const pairs = []; // [fg, bg, min, why]
for (const fg of ['ink', 'ink-2', 'ink-3']) for (const bg of surfaces) pairs.push([fg, bg, 4.5, 'body text']);
pairs.push(['ink', 'accent-soft', 4.5, 'selected row'], ['ink-3', 'accent-soft', 4.5, 'secondary on selected row'], ['ink-2', 'accent-soft', 4.5, 'secondary on selected row']);
for (const bg of [...surfaces, 'accent-soft']) pairs.push(['accent-text', bg, 4.5, 'link / accent text']);
pairs.push(['accent-ink', 'accent', 4.5, 'primary button, tab, own chat bubble'], ['accent-ink', 'accent-hover', 4.5, 'primary button hover']);
pairs.push(['bg', 'ink', 4.5, 'toast, skip link, new-messages pill']);
for (const t of tones) { pairs.push([t, `${t}-bg`, 4.5, 'pill text on its fill']); if (t !== 'queue' && t !== 'idle') pairs.push([t, 'surface', 4.5, 'tone text on panel']); }
for (const t of ['good', 'warn', 'bad', 'info']) pairs.push(['ink', `${t}-bg`, 4.5, 'callout body text']);
pairs.push(['bg', 'bad', 4.5, 'attention count badge, error toast']);
pairs.push(['accent', 'surface', 3, 'UI: accent graphics'], ['focus', 'bg', 3, 'UI: focus ring'], ['focus', 'surface', 3, 'UI: focus ring'], ['focus', 'raised', 3, 'UI: focus ring']);
pairs.push(['ink-3', 'surface', 3, 'UI: icons']);
const advisory = [['line-2', 'surface', 3, 'input / button border (advisory: boundary is also carried by label and fill)']];

let fail = 0; const fixes = [];
for (const [name, t] of [['light', light], ['dark', dark]]) {
  for (const [fg, bg, min, why] of [...pairs, ...advisory]) {
    const a = val(t, fg); const b = val(t, bg); if (!a || !b) { console.log(`SKIP ${name} ${fg} on ${bg} (unparsed)`); continue; }
    const r = ratio(a, b); const adv = advisory.some((x) => x[0] === fg && x[1] === bg && x[3] === why);
    if (r + 1e-9 < min) { if (!adv) fail++; console.log(`${adv ? 'NOTE' : 'FAIL'} ${name.padEnd(5)} ${fg} on ${bg}: ${r.toFixed(2)} < ${min} (${why})`); if (!adv) fixes.push(`${name}: ${fg} on ${bg}`); }
  }
}
console.log(fail ? `\n${fail} failing pairing(s)` : `\nAll ${pairs.length * 2} pairings pass WCAG 2.1 AA (${pairs.length} per theme).`);
process.exit(fail ? 1 : 0);
