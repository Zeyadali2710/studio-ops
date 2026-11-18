import { randomUUID } from 'node:crypto';
import type { Session } from '../auth.ts';
import { html, callout, type Raw } from '../ui.ts';

/** Small rendering helpers shared by the Backend B department panels. */
const NOTICE: Record<string, [string, 'good' | 'warn' | 'bad']> = {
  done: ['Saved.', 'good'], unchanged: ['Nothing changed: that was already recorded.', 'warn'],
  invalid: ['That was rejected: a value is missing or out of range.', 'bad'], conflict: ['That conflicts with an existing record.', 'bad'],
  not_found: ['The record it refers to does not exist.', 'bad'], forbidden: ['Your role cannot do that.', 'bad'], not_connected: ['The integration is not connected, so nothing was synced.', 'warn'],
};
/** One-shot result of a form post (?b=<fixed word>). Only known words render; nothing from the request is echoed. */
export const notice = (q: Record<string, string | undefined> | undefined): Raw | '' => { const n = q?.b ? NOTICE[q.b] : undefined; return n ? callout(html`<p>${n[0]}</p>`, n[1], n[1] === 'good' ? 'check' : 'info') : ''; };

/** A POST form to /api/v1/<action> with CSRF and a fresh idempotency key (a double submit of the same render is a no-op). */
export const bform = (s: Session, action: string, body: unknown, label: string, o: { key?: boolean; cls?: string } = {}): Raw =>
  html`<form method="post" action="/api/v1/${action}" class="stack ${o.cls ?? 'form-narrow'}"><input type="hidden" name="csrf" value="${s.csrf}">${o.key === false ? '' : html`<input type="hidden" name="idempotencyKey" value="${randomUUID()}">`}${body}<div><button class="btn btn-sm">${label}</button></div></form>`;

export const field = (label: string, input: unknown): Raw => html`<label class="field"><span>${label}</span>${input}</label>`;
export const hidden = (name: string, value: string): Raw => html`<input type="hidden" name="${name}" value="${value}">`;
export const sel = (name: string, opts: [string, string][]): Raw => html`<select name="${name}">${opts.map(([v, l]) => html`<option value="${v}">${l}</option>`)}</select>`;
