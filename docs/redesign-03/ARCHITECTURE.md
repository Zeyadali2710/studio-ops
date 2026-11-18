# Architecture decision (redesign-03)

## Frontend: stay server-rendered, add typed island modules
PRODUCT.md fixes Fastify-rendered HTML, no build step, CSP `script-src 'self'`, SSE live regions, CSRF POSTs and role masking in the data layer. A bundled SPA would put a second auth and permission surface in front of those guarantees and change the build and deploy path on the LXC. The interactive workspaces (Gantt, service map, org chart, calendar, drawer) need client behaviour, not a framework: small ES modules in `public/` hydrate server-rendered markup and read typed JSON from same-origin endpoints (`/api/v1/...`, session and role checked like pages). Revisit if island count makes shared state unmanageable.

Consequences: sessions, URLs, CSRF, escaping and role checks are unchanged; every screen works without JS as links and forms; islands add pan/zoom/drag with keyboard alternatives.

## Single source of truth: `src/nav.ts`
Groups, the 12 departments, their exact tabs, and the legacy-route map. The rail, tab bars, command menu, `SITEMAP.md` and nav tests read it.

## Routes
`/overview` (HQ) · `/attention` · `/workforce` · `/departments/:id?tab=<slug>` · `/settings` · `/audit`. Legacy URLs (`/work`, `/engineering`, `/finance`, `/support`, `/incidents`, `/releases`, `/decisions`, `/growth`, `/compliance`, `/knowledge`, `/agents`, `/conversations`) keep working unchanged, because they are the real data screens today. Each is linked from its department until a tab absorbs it. Redirects only when the new screen is feature-equal.

## Demonstration adapter (Pass A)
- `src/demo-adapter/`: typed fixtures and in-memory reducers, mounted only when `OPS_DEMO_UI=1`. Default off; production sets nothing. When off, demo-only capabilities render the "awaiting backend" state, never fixtures.
- Demo-backed panels carry a persistent "Demonstration data" badge, and the top bar environment slot says so. Demo mutations hit the in-memory store per session; they never run `act()` effects or write production audit rows, and result toasts say "Simulated".
- Contracts first (`src/contracts/*.ts`, zod): request/response, ids, permissions, filter/sort/pagination, states, mutation results, job progress, freshness, idempotency keys. Demo and real services implement one interface, so Pass B swaps the implementation, not the UI.

## State vocabulary
`ready | loading | empty | clear | partial | stale | disconnected | restricted | not_connected | error | awaiting_backend | demo`. Zero is only ever a measured value.

## Environment findings
- Postgres is required to run the app or the DB-backed tests. This machine has no Docker daemon or Postgres, so rendered verification needs `docker compose up -d` (G-ENV-1). Typecheck passes at baseline.
- Node here is v24 against `engines >=22.18 <23`.
- Impeccable and Taste skills are not installed here (G-ENV-2).
