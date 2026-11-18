# Acceptance checklist (F1 to F16)

Each item has an id used by GAP-REGISTER.md (`F7`), manual steps with entry point and expected result, and the automated check that covers or should cover it. Automated checks run with `npm test` (`node --test`, needs Postgres, see G-ENV-1), `npm run acceptance` (`tests/acceptance/**`), `npm run typecheck`, `npm run lint`, `npm run build`. Setup for manual runs: `docker compose up -d`, `npm run migrate`, `npm run seed`, `npm run dev`, sign in as founder at `/login`. Run once with `OPS_DEMO_UI=1` (demonstration data) and once without (production behaviour). Nothing below has been run by the author of this document.

Status column legend: `ready` (can be checked now), `blocked` (needs backend or screen not built), `ext` (external dependency, see section 3).

## F1 All destinations reachable (ready)
- Manual: open `/overview`. In the sidebar click each of 3 + 12 + 2 items; on each department click every tab (75 tabs). Entry: sidebar. Expected: each loads with 200, a single `aria-current` item, and a tab bar identical to `src/nav.ts`; `?tab=bogus` returns 404.
- Also: `/attention` four tabs, `/workforce` five tabs, `/settings` six tabs, `/audit`.
- Automated: `test/nav.test.ts` (nav structure, no DB); `test/server.test.ts` loops departments and tabs. Regenerate and diff `SITEMAP.md` (`node docs/redesign-03/gen-sitemap.mjs`; the diff must be empty).
- Known failing: Reliability > Backups & Recovery renders the generic panel (G-BUG-1).

## F2 Every existing feature has a destination (ready)
- Manual: walk `PRESERVATION.md` row by row. For each legacy URL confirm it loads and the sidebar item named in the matrix is active. Perform one action per feature (assign a case, approve a decision, pause a role, change budget, import a bank CSV, open a support intake case, export audit CSV).
- Automated: `test/server.test.ts` route tests; `test/core.test.ts` for action semantics.

## F3 Overviews use visibly distinct workflows (ready for built screens)
- Manual: open the 12 Overviews in order. Expected: each leads with a different dominant visual per `SCREENS-OVERVIEWS.md` (swimlane, Gantt, service map, heat map, help desk, pipeline, cash chart, calendar, calendar, funnel, opportunity map, coverage matrix). Compare against the "awaiting backend" statuses in `SITEMAP.md`: any panel marked Awaiting must show the pill and sentence, never a number.
- Automated: assertions per department in `test/server.test.ts` (extend one per dept; finance test must match the new markup).

## F4 Every important record opens the drawer and an agent (partial)
- Manual: from Engineering Work Board, Security Findings, Complaints Active Cases, Reliability Incidents click a record. Entry: any `a[data-inspect]`. Expected: right-hand drawer, five tabs (Summary, Conversation, Activity, Evidence, Technical Details), arrow keys switch tabs, Back closes, reload with `?inspect=` reopens, full-page control opens the same record. Conversation tab points to (or hosts) the department advisor; sending a message creates an `advisor.answer` work order and a pending indicator.
- Blocked/partial: non-case record types and wide mode (G-DRW-1), per-record threads (G-CNV-1).
- Automated: `test/server.test.ts` (X-Partial responses contain five `data-pane`s).

## F5 Controls work in the declared environment (ready; demo vs live)
- Manual (demo, `OPS_DEMO_UI=1`): on Engineering Overview move a Gantt bar with the keyboard; moving past a dependency is refused with an explanation; result says "Simulated" and `/audit` has no new row. Manual (live): same control returns the awaiting-backend state and `POST .../gantt/move` answers 409 `demo_disabled`.
- Manual (live controls): pause and resume a department, toggle emergency pause, retry a failed work order, approve and reject a decision, change a budget, import a bank CSV, run the materiality form. Each must show a confirmation and a row in `/audit`.
- Automated: `test/demo-adapter.test.ts`, `test/server.test.ts`, `test/finance.test.ts`.

## F6 Demo versus operational unambiguous (ready)
- Manual: with and without `OPS_DEMO_UI`, scan every Overview. Expected: demo panels carry "Demonstration data"; without the flag no fixture appears anywhere; the top bar says `Live` only when workers heartbeat in the last 2 minutes, otherwise `Connected - no workers running`; stale supervisor shows "Last known". Zero appears only as a measured value (stop the worker and confirm roles show Unavailable, not Idle).
- Automated: `test/demo-adapter.test.ts` (no fixtures when off).

## F7 Ticket -> engineering -> review -> release -> customer outcome (partial)
- Manual: create a support case (Customer Experience > Inbox > "Open a case by hand"), hand it off (or seed a handoff), open Tickets. Entry: `/departments/support?tab=tickets`. Expected: the Engineering, release, outcome column shows the handoff, the child case, the latest release and the outcome text (founder only); the case drawer "Linked work" shows came-from, this, handed-to and releases; non-founder sees "Restricted case" for restricted children.
- Blocked: explicit review entity (G-LNK-1), build and test results (GAP-ENG-2).
- Automated: add a server test seeding case, handoff, child case, release and asserting the trail.

## F8 Finance exception investigated with evidence and assigned (blocked on backend chunk 020)
- Manual: import a bank CSV with a non-matching line (Finance > Reconciliation), open the exception (drawer), attach evidence, assign an owner, record a note. Entry: `/departments/finance?tab=reconciliation`. Expected: exception lists amount, state and linked records; evidence and assignment persist, appear in Activity and `/audit`, and survive reload.
- Today: exceptions list and open as cases; evidence and assignment are Awaiting backend (GAP-FIN-5). Actual balance, scenarios, valuation history, exports: GAP-FIN-1 to 7.
- Automated: `test/finance.test.ts` (extend for `exception_evidence`, `exception_assignments` once wired).

## F9 Approval shows proposal -> authorisation -> execution (partial)
- Manual: trigger a decision (a merge or spend request), open `/attention` (Approvals). Expected: card shows impact and exact action; Approve asks for confirmation restating the action; after approval the parked work order moves queued then leased then succeeded and the card (spec) shows each stage and the audit evidence; reject cancels the work and says so; a decision past expiry cannot be approved ("expired; re-request"); double click does not approve twice.
- Blocked: execution stage display (G-APR-1), one-time vs standing labelling and revoke (G-APR-2).
- Automated: `test/core.test.ts` (decide, expiry, binding), `test/advisor.test.ts` (digest binding: a changed command is refused, a replay does nothing).

## F10 Workforce status reflects real availability (ready)
- Manual: with no worker running, open `/workforce?tab=employees` and `?tab=capacity`; roles with queued work say Unavailable with last heartbeat. Start the worker (`npm run worker`); within 2 minutes roles become Queued then Working while a work order is leased. Pause a role: Paused with reason. Pause global: all Paused.
- Blocked: editing routing and permissions (G-WF-1).
- Automated: add a test over `floor()` states (precedence in WORKFORCE-FLOWS.md).

## F11 Live updates preserve drafts, focus, filters, selection (ready)
- Manual: type a half-message in the advisor composer, wait through a refresh (about 4s cycles) while a work order changes state: text, caret and scroll stay; reload restores the draft. Scroll up in a thread: new messages show "New messages" without jumping. Open a `<details>`, select text, apply a chip filter: the region is not replaced. Open the drawer: refresh is deferred.
- Blocked: chart selection carry-over to the drawer (G-DRW-1).
- Automated: browser-driven test in `tests/acceptance` (not present).

## F12 Permissions hold across pages, drawers, search, live (ready)
- Manual: sign in as accountant, legal, viewer in turn. Expected: `/departments/*`, `/settings`, `/workforce`, `/attention`, `/decisions`, `/work` return 404; rail shows only allowed items; `/search.json` returns no restricted case titles; `/events/stream` events are redacted; restricted case drawers (`/work/:id`) show "Restricted ... case" and no customer text; privacy case titles are generic; founder-only mutations return 404 for other roles and 403 without CSRF.
- Automated: `test/server.test.ts` role cases, `test/security.test.ts`, `test/retention.test.ts` (erasure). Add the traversal-masking rules from CONTRACTS.md section 4.

## F13 Refresh and deep links restore location (ready)
- Manual: on `/departments/knowledge?tab=knowledge-library&slug=...`, `/departments/growth?tab=calendar&view=month&o=1`, `/departments/engineering?tab=work-board&agent=...`, `/attention?tab=incidents`, refresh and open in a new tab. Expected: same view, filter and selection. Open a record drawer, refresh: `?inspect=` reopens it. Back button closes the drawer, not the page.
- Blocked: notification link to the exact record (G-NAV-1).
- Automated: `test/server.test.ts` URL cases.

## F14 Mobile, keyboard, reduced motion (ready)
- Manual: viewport 375 px: sidebar becomes the menu button with scrim, rails stack under the main column, tables scroll sideways inside `.tablewrap`, help desk and pipeline become one column, no horizontal page scroll. Keyboard only: Tab through sidebar, tab bar (current has `aria-current`), a chart (Finance arrow keys announce points; heat map cells are buttons with `aria-pressed`; service map nodes are buttons), the drawer (focus trap, Esc, focus returns), confirm dialog. Enable OS reduced motion: transitions and shimmer are off. Check contrast and that no state is colour-only.
- Automated: none yet (axe or Playwright accessibility pass recommended).

## F15 Failed integrations show actionable states (partial)
- Manual: with no Resend, Stripe, GitHub or Sentry credentials open Settings > Integrations, Reliability > Services, Marketing > Channels, HQ attention. Expected: each integration shows Not connected or Failing with the last error and the next action; outbound customer messages show "Recorded, not delivered (provider not connected)"; the Finance overview says no bank lines or no forecast; breaking a provider key marks that service Unavailable.
- Blocked: probe-based reliability metrics (GAP-REL-1).
- Automated: `test/integrations.test.ts`, `test/stripe.test.ts`.

## F16 Typecheck, lint, build, test, acceptance (ready, needs Postgres for tests)
- Run: `npm run typecheck && npm run lint && npm run build && npm test && npm run acceptance`. Expected: all pass. Baseline from RESUME.md: typecheck and nav tests pass; on Windows seven git and sandbox tests fail independently of this work (engineering-scope, release, docker sandbox). Do not weaken or skip tests to pass. Finance server test must be updated for the new markup (noted in RESUME.md; verify done).

## External dependencies still required (ext)

| Need | For | Where to set |
|---|---|---|
| Docker Desktop or a Postgres instance, `OPS_DATABASE_URL` and `OPS_TEST_DATABASE_URL` | running the app, F1 to F16, DB tests | `docker-compose.yml` (Postgres on 54330) |
| Node within `engines` (>= 22.18 < 23); local is v24 | CI parity | install a 22.x |
| Anthropic API key `OPS_ANTHROPIC_API_KEY` (and other model provider keys) | real advisor answers and agent runs; otherwise answers queue or fail with an explicit error | env |
| Resend API key (`RESEND_API_KEY`) and verified sending domain | real outbound customer email; otherwise "Recorded, not delivered" | Settings > Integrations / env |
| Stripe restricted key (`STRIPE_RESTRICTED_KEY`) | Finance sync, actual revenue source (GAP-FIN-2) | env |
| GitHub App id and private key (`GITHUB_APP_ID`, `GITHUB_APP_PRIVATE_KEY_PATH`), repo access | PRs, diffs, builds (GAP-ENG-2), release flow | env |
| Sentry (webhook `/hooks/sentry`) | incident intake | Sentry project settings |
| Inbound email webhook for support (`/hooks/inbound-email`) | real support intake | email provider |
| Bank access or a balance source | actual cash (GAP-FIN-1); today bank CSV movements only | decision: CSV balance entry or provider |
| Metrics or uptime source (probe targets, a metrics store) | Reliability performance (GAP-REL-1) | decision |
| Vulnerability and dependency scanner feed | Security dependencies (GAP-SEC-1, 2) | decision |
| Ad platform / social API credentials and analytics feeds | Marketing analytics and attribution (GAP-MKT-1) | per channel |
| Studio salon account link (read access to the product database or API) | Sales account history (GAP-SAL-1) | decision |
| Processor dispute feed (Stripe disputes) | Complaints > Disputes (GAP-CMP-1) | Stripe |
| Customer satisfaction collection (survey or rating link in replies) | CSAT (GAP-CX-1) | decision |
| A named legal professional for obligation decisions | Compliance reviews (human step, cannot be automated) | people |
| Impeccable and Taste skills | A3 | install (G-ENV-2) |
| `OPS_DEMO_UI=1` only for demo runs; never in production | F5, F6 | env |
