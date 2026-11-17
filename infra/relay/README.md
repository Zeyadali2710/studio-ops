# Studio Ops relay (Cloudflare)

Ops lives on a tailnet, so Sentry and inbound email cannot reach it. This Worker receives them, checks Sentry's signature,
and re-sends each one to Ops signed the way `/hooks/*` expects. Ops only exposes `/hooks` (port 8443) through Tailscale Funnel.

## One-time setup
1. **Tailscale admin console** (login.tailscale.com): Access controls, add `"nodeAttrs": [{"target": ["autogroup:member"], "attr": ["funnel"]}]` (or use the "Enable Funnel" prompt), save.
2. **CT 106**: `tailscale funnel --bg --https=8443 --set-path=/hooks http://127.0.0.1:4600/hooks`
   Check: `tailscale funnel status` must show ONLY `:8443/hooks` as public. The dashboard on 443 stays tailnet only.
3. **Cloudflare**: `cd infra/relay && npm install && npx wrangler login && npx wrangler deploy`
   `npx wrangler secret put INBOUND_WEBHOOK_SECRET` and `npx wrangler secret put SENTRY_WEBHOOK_SECRET`
   (the same values as in `/srv/studio-ops/.env` on CT 106; for Sentry it is the integration's Client Secret).
4. **Email**: Cloudflare dashboard, join-studios.com, Email, Email Routing, Routing rules: `support@join-studios.com` to Send to a Worker, `studio-ops-relay`.
5. **Sentry**: the integration's webhook URL is `https://studio-ops-relay.<your-subdomain>.workers.dev/sentry`.
