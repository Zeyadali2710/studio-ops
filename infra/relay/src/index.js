// Cloudflare Worker: turns Sentry webhooks and Cloudflare Email Routing mail into the signed requests Ops verifies
// (HMAC-SHA256 over "<unix seconds>.<raw body>", headers x-ops-timestamp and x-ops-signature / sentry-hook-signature).
import PostalMime from 'postal-mime';

const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
async function hmac(secret, text) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(text)));
}
const safeEqual = (a, b) => a.length === b.length && [...a].reduce((n, c, i) => n | (c.charCodeAt(0) ^ b.charCodeAt(i)), 0) === 0;

async function forward(env, path, body, secret, sigHeader) {
  const ts = String(Math.floor(Date.now() / 1000));
  const res = await fetch(`${env.OPS_BASE}${path}`, { method: 'POST', body, headers: { 'content-type': 'application/json', 'x-ops-timestamp': ts, [sigHeader]: await hmac(secret, `${ts}.${body}`) } });
  if (!res.ok) throw new Error(`Ops returned HTTP ${res.status} for ${path}`);
  return res;
}

export default {
  // Sentry internal integration webhook. Sentry signs the raw body with the integration's client secret.
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method !== 'POST' || url.pathname !== '/sentry') return new Response('not found', { status: 404 });
    const body = await request.text();
    const got = request.headers.get('sentry-hook-signature') ?? '';
    if (!env.SENTRY_WEBHOOK_SECRET || !safeEqual(got, await hmac(env.SENTRY_WEBHOOK_SECRET, body))) return new Response('bad signature', { status: 401 });
    try { await forward(env, '/hooks/sentry', body, env.SENTRY_WEBHOOK_SECRET, 'sentry-hook-signature'); } catch (e) { return new Response(String(e.message), { status: 502 }); }
    return new Response('ok');
  },

  // Cloudflare Email Routing: support@ mail.
  async email(message, env) {
    const mail = await PostalMime.parse(message.raw);
    const payload = JSON.stringify({ messageId: mail.messageId ?? `${Date.now()}-${message.from}`, inReplyTo: mail.inReplyTo ?? undefined, from: message.from, subject: mail.subject ?? '', text: mail.text ?? '' });
    try { await forward(env, '/hooks/inbound-email', payload, env.INBOUND_WEBHOOK_SECRET, 'x-ops-signature'); }
    catch (e) { if (env.FALLBACK_TO) await message.forward(env.FALLBACK_TO); else throw e; }
  },
};
