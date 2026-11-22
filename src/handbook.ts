import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { raw, ASSET_VERSION } from './ui.ts';

/** The handbook is one HTML fragment (src/handbook.html) so the in-app page and the downloadable file never drift apart. */
const FRAGMENT = readFileSync(fileURLToPath(new URL('./handbook.html', import.meta.url)), 'utf8');
const JS = () => readFileSync(fileURLToPath(new URL('../public/handbook.js', import.meta.url)), 'utf8');
const CSS = () => readFileSync(fileURLToPath(new URL('../public/app.css', import.meta.url)), 'utf8');

export const handbookPage = () => ({
  title: 'Handbook',
  subtitle: 'How to use Studio Ops, from your first sign-in to running the server. Written for someone who has never seen it.',
  actions: raw('<a class="btn" href="/handbook/download" download>Download</a>'),
  body: raw(`${FRAGMENT}<script src="/assets/handbook.js?v=${ASSET_VERSION}" defer></script>`),
});

/** One self-contained file (app styles inlined, system fonts) for sharing outside the app. */
export const handbookStandalone = () => `<!doctype html><html lang="en" data-theme="light"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="light dark"><title>Studio Ops Handbook</title><style>${CSS().replace(/@font-face\s*\{[^}]*\}/g, '')}
body{margin:0;padding:var(--s5);background:var(--bg);color:var(--ink);font-family:system-ui,-apple-system,"Segoe UI",sans-serif}.hb-standalone{max-width:1240px;margin:0 auto}.hb-standalone h1{font-size:var(--fs-2xl);margin:0 0 var(--s5)}</style></head><body><div class="hb-standalone"><h1>Studio Ops Handbook</h1>${FRAGMENT}</div><script>${JS()}</script></body></html>`;
