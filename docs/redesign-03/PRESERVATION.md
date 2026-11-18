# Existing-feature preservation matrix

Checked against `src/server.ts` routes on branch `redesign-03`. Legacy URLs are unchanged and still render the real screens; "Destination" is where the new sidebar leads to the same capability. Role access is `ACCESS` in `src/auth.ts` (founder: everything; accountant: `/overview /finance /audit /me`; legal: `/overview /compliance /knowledge /me`; viewer: `/overview /me`).

## Pages

| Existing route / feature | New destination | Equivalent today |
|---|---|---|
| `/` redirect, `/overview` HQ, office, activity | Headquarters (views Office, Organisation, Live handoffs, Departments, Agents) | yes |
| `/decisions` approve/reject, policy activate/simulate (`/policies/:id/simulate`, `POST /policies/:id/activate`) | Needs Your Attention > Approvals (same component), Executive > Decisions | yes |
| `/decisions/:id` | drawer/page record (new, drawer agent) | new, verify |
| `/incidents` | Needs Your Attention > Incidents; Reliability > Incidents | yes |
| `/work`, `/work/:id` (assign, reject, approve, retry, link, close, erase) | Engineering > Work Board; Needs Your Attention > Blocked Work; every record link opens the drawer | yes |
| `/engineering` plan, approve-all-dependency | Engineering tabs (Roadmap, Reviews) link to it | yes |
| `/releases` | Engineering > Releases (full release page link) | yes |
| `/support`, `POST /support/intake` | Customer Experience > Inbox (help desk and intake form), Tickets | yes |
| `/finance` (materiality, assumptions, bank import, Stripe sync) | Finance tabs embed the same renderers (`?embedded`) | yes |
| `/growth` | Marketing and Sales & Partnerships tabs | yes (legacy page intact) |
| `/compliance`, `/knowledge` | Legal & Compliance, Knowledge & Quality tabs | yes (legacy pages intact; role legal keeps them) |
| `/agents`, `/agents/:id` (role pause/resume), worker and model health | AI Workforce > Employees, Capacity | yes |
| `/conversations`, department chat, command confirm (`POST /departments/:id/chat`, `POST /chat/:id/confirm`) | Department advisor panel on every tab; `/conversations` | yes (same panel) |
| `/departments`, `/departments/:id` (pause/resume, queue, team, setup) | Department destination; legacy tabs `queue`, `team`, `setup`, `chat` still routable, hidden from the bar | yes |
| `/settings` (budget, concurrency, integrations, routing, policies, schedules, people, emergency pause) | Settings; AI Workforce > Models & Permissions (read) | yes |
| `/audit`, `/audit.csv` | Audit History | yes |
| `/attention`, `/workforce` | new Command Centre pages composed from the live screens | new |
| `/records/department/:id`, `/records/policy/:id`, `/records/chart`, `/attention.json` | new record and feed routes (drawer agent) | new, verify |
| `/artifacts/:id` | evidence links in the case drawer | yes |
| `/login`, `POST /login`, `POST /logout`, `/health`, `/ready` | unchanged | yes |
| `/assets/*` | static; Windows path-separator bug fixed in this branch | yes |

## APIs, streams, hooks

| Route | Purpose | Status |
|---|---|---|
| `/search.json` | command menu search, same role gate as `/work`; now lists every department tab | yes |
| `/events/stream` | SSE, redacted audit events, `Last-Event-ID` resumable, carries live worker count | yes |
| `GET /api/v1/engineering/gantt`, `POST .../gantt/move` | typed timeline; founder only; 409 without `OPS_DEMO_UI` | new |
| `POST /api/v1/reliability/runbooks/:id/request`, `POST /api/v1/security/findings/:id/status`, `POST /api/v1/security/access-reviews` | backend chunks 011 and 012 commands | new, in progress |
| `POST /hooks/inbound-email`, `/hooks/erasure`, `/hooks/sentry` | inbound integrations, own auth | yes (unchanged) |
| Mutations (`/roles/:id/:op`, `/integrations/:id/:op`, `/work-orders/:id/retry|cancel`, `/cases/:id/*`, `/settings/*`, `/finance/*`, `/pause/global/:state`, `/engineering/plan`) | founder, CSRF, audited | yes (unchanged) |

## Behaviours preserved

SSE live regions and flash toasts; theme toggle (default theme is now dark); role masking (accountant, legal, viewer: rail items they cannot open are removed; Finance, Legal & Compliance and Knowledge & Quality send those roles to their existing screens); CSRF on every POST; output escaping through the `html` tag; audit rows for every mutation; background execution through work orders; drafts in `localStorage` (`ops-draft:<dept>`).

## Known deviations

- Reliability > Backups & Recovery does not render its module (slug mismatch, G-BUG-1); the generic awaiting panel shows.
- Several department tabs link decisions as `/decisions#id` (page anchor) rather than the new drawer record.
- Not verified at runtime by the document author; the DB-backed suite and live app need Postgres (G-ENV-1).
