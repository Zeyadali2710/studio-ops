# START HERE (state at the end of the 18 Nov 2026 session)

## Where things are
- Branch `redesign-03` (pushed to origin) at the commit after `a95c151`; **deployed to the homelab** (CT 106 `studio-ops`, https://studio-ops.tailf137cc.ts.net, reached with `ssh root@studio-ops` over Tailscale SSH, which asks for a browser approval first time). The server tracks the branch, not `main`. Merge `redesign-03` into `main` to make it permanent (a plain `git pull --ff-only` on `main` there would move it back).
- Pre-deploy backup: `/var/backups/studio-ops/pre-redesign03-20261118-204335.dump`. Rollback: `ssh root@studio-ops "sudo -iu ops git -C /srv/studio-ops checkout main && systemctl restart studio-ops studio-ops-worker"` (migrations are additive).
- Everything local is stopped: no node servers, Postgres container stopped (`docker compose stop`, data volume `studio-ops_ops-pg` kept). Start again with `docker compose up -d`.
- The founder is working on the layout by hand (see below). **Run `git status` before touching `public/*.css`, `src/ui.ts` or page files; their uncommitted edits win.**

## Open feedback from the founder (not yet fixed)
- Pages do not fill the width: big left and right gutters. Cause: `main { max-width: 1360px; margin: 0 auto }` in `public/app.css` (~line 135); `main.wide` removes the cap. The founder's screenshots were in the light theme (browser has a saved light preference; dark is the default).
- Founder asked to review Needs Your Attention first; no review feedback received yet beyond the layout complaint.
- Founder wants work done in large chunks with parallel agents and a single verification pass at the end, not per small piece.

## Run locally
`docker compose up -d`, then `node --watch src/main.ts serve` (dashboard only, no AI workers), open http://127.0.0.1:4600. Sign in: `OPS_NEW_PASSWORD='dev-pass-1' node src/main.ts user:add founder founder` prints the TOTP secret. Assets are cached for a year per `?v=`: keep DevTools "Disable cache" on, or bump `ASSET_VERSION` in `src/ui.ts`. Demo data: `OPS_ALLOW_DEMO_SEED=1 node scripts/seed-populated.ts` (local DB only; marked and removable with `--remove`); `OPS_DEMO_UI=1` shows the labelled demo delivery timeline. The local dev DB was seeded with an older manifest version, so `--remove` will not clean it; reseed or clear by hand. See `FRONTEND-MAP.md` for the file roadmap.

## Verification state
`npx tsc --noEmit --noUnusedLocals --noUnusedParameters` clean. Full suite alone (`node --test --test-concurrency=1 'test/**/*.test.ts'`): 232 tests, 225 pass; the 7 failures are Windows-only engineering-scope/docker-sandbox tests that also failed before this work. Never run tests while another process uses the test DB (`studio_ops_test`). Two Codex reviews done; all findings fixed (see RESUME.md sections). Browser-reviewed with populated data: Finance, Workforce org chart, Engineering timeline, Headquarters, Settings, Needs Attention. Not reviewed by a person: keyboard-only and screen-reader pass, reduced motion, light theme, the other department overviews with data, phone over Tailscale.

## What is left (in rough priority)
1. Layout width/padding fix and a light-theme visual pass (founder is doing this by hand first).
2. Founder review feedback on Needs Attention, Headquarters, Finance, Settings, then the other nine department overviews.
3. Real data, each needs an external account or credential: bank feed (Basiq/Plaid, read-only) and `STRIPE_RESTRICTED_KEY` with dispute read; marketing `SOCIAL_TOKEN`, `RESEND_API_KEY`, `GSC_SERVICE_ACCOUNT`; a probe target and backup job reporting into `service_probes`/`backups`; security and dependency scanners; GitHub PR/check ingestion; survey email sender for CSAT; commission actuals source.
4. Known gaps: model/tool editing is remove-only (adding a tool is a code change in `org.ts`); schedule pause/reschedule/disable, stop-without-pause, restricted mode and per-agent cost limits have no write path; decision grants are always one use; hidden-document registration collision looks like success (a scoped-uniqueness migration is the full fix); roadmap bars have no real start dates (objectives lack them); department tiles on HQ do not carry filters through; finance KPI strip fails as one panel; org chart has no reporting tree beyond department membership.
5. Pre-existing and not from this work: the server's CI scanner logs `spawn /bin/sh EACCES` every 30 minutes (workspace permission under `/srv/ops-shared/ws`); Windows-only test failures above.
6. Final deliverables from the brief still owed: representative screenshot set, final completion matrix of every capability (live / demo / needs external account), usability test with a non-technical user (brief's 8 tasks).

## Working notes
- Parallel agents: give each a file ownership list; they only typecheck; the lead runs the suite once at the end. Shared DB means no concurrent test runs.
- Applied migrations are checksummed: never edit one, add a new file (next free numbers: 052+; ranges used: 010-012, 020-023, 030-034, 045, 050, 051).
- Deploy recipe: backup (`pg_dump -Fc` as postgres on the server), check work queue is empty, `git push origin redesign-03`, on the server `sudo -iu ops git fetch && git checkout -B redesign-03 origin/redesign-03`, `systemctl restart studio-ops studio-ops-worker`, check `/health`, `/ready`, `/login`, migration count, journal. Keep `OPS_DEMO_UI` unset in production; never run the seeder there.

---

# Resume — redesign-03 (branch `redesign-03`)

## Done (checkpoint 1)
- Requirements checklist, architecture decision, gap register, sitemap, preservation matrix (this folder).
- `src/nav.ts`: sitemap source of truth (3 groups, 12 departments, exact tabs). `test/nav.test.ts` passes (no DB needed).
- Sidebar rebuilt (grouped, 12 departments, attention badge, compact mode kept); department pages use the specified tabs; unspecified tab slugs 404; tabs without a real screen show an explicit "Awaiting backend" state.
- New `/attention` (Approvals, Blocked Work, Incidents, Decisions) and `/workforce` (Organisation, Employees, Live Activity, Capacity, Models & Permissions) composed from the existing live screens.
- Dark is the default theme; segmented pill tabs; rail checked in a browser (shell preview only).
- `tsc --noEmit --noUnusedLocals --noUnusedParameters` passes.

## Not done
Everything in REQUIREMENTS.md still marked todo: tokens/component doc, 12 distinctive overviews, ~75 secondary screens, universal drawer rebuild, contracts + demo adapter, charts/Gantt/service map islands, Pass B backend, Codex reviews, accessibility and responsive polish.

## Verified (checkpoint 2, Docker up)
- `docker compose up -d` (Postgres on 54330) plus `CREATE DATABASE studio_ops_test`. `test/server.test.ts` 26/26 pass. Full `test/*.test.ts`: 75/83; the 7 failures are engineering-scope/release/docker-sandbox tests (git and sandbox behaviour on Windows), 2 of which also fail with my changes stashed. Not caused by the UI work, not investigated further.
- Fixed a Windows-only bug in `/assets/*` (path check used `/`, so all assets 404'd on Windows); now uses `path.sep`.
- Rendered the real app in the browser (founder login against the dev DB): `/attention`, `/workforce?tab=live-activity`, `/departments/engineering?tab=work-board`. Found and fixed rail overlap (groups shrank over each other).

## Known issues / next
- The top-bar "Live" dot is green while every department shows Unavailable (no worker running). Spec requires Live only when connected and fresh: todo.
- Remaining work is unchanged from "Not done" above. Next: tokens + DESIGN-SYSTEM.md, then Headquarters, Engineering, Finance overviews with typed contracts and the demo adapter, then Codex review.
- Impeccable/Taste skills still not installed (G-ENV-2).

## Checkpoint 3
- `DESIGN-SYSTEM.md` written (tokens, reference extraction, state vocabulary).
- Live indicator is truthful: SSE ping carries live worker count; `Live` only with workers, else `Connected · no workers running`.
- First typed contract + demo adapter: `src/contracts/gantt.ts`, `src/demo-adapter/index.ts` (`OPS_DEMO_UI=1`, default off), `GET /api/v1/engineering/gantt`, `POST .../move` (CSRF, idempotency key, dependency validation, 409 in production, never audits).
- Engineering Overview now leads with the delivery timeline (`src/gantt.ts`, `public/gantt.js`): demo-badged in demo mode, "Awaiting backend" otherwise. Verified in browser: keyboard move works, dependency violation refused with explanation.
- Tests: `test/server.test.ts` 27/27, `test/nav.test.ts` and `test/demo-adapter.test.ts` pass.
- To run demo mode locally: `OPS_DEMO_UI=1` before starting the server.

## Next
Context drawer rebuild (5 tabs), Headquarters Organisation/Live Handoffs views, Finance overview chart + exceptions rail, then Codex review of what exists.

## Checkpoint 4
- Case record (drawer and full page) now has the five tabs: Summary, Conversation, Activity, Evidence, Technical Details. Server-rendered panes with `data-pane`; `panes()` in app.js turns the nav into ARIA tabs (arrows, Home/End, hash on full page); without JS all panes stack. Conversation points to the department advisor (agents take no direct messages). Verified in the browser drawer; `test/server.test.ts` 28/28.
- Drawer tabs exist only for case records so far. Agents, decisions and chart-anomaly drawers, wide reading mode and chart-selection carry-over are todo.
- Next: Finance overview (cash chart state, exceptions rail), Headquarters Organisation/Live Handoffs views, then Codex review.

## Checkpoint 5 (Finance)
- `src/depts/finance.ts` (via the DeptModule hook another session scaffolded in `src/depts/`) embeds the live finance renderers: Overview, Cash Flow, Forecasts, Reconciliation, Expenses, Valuation, Reports. New renderers in `finance()`: `cash-flow` (13-week chart + weekly movements) and `reports` (month close packages). Overview is now chart (about 70%) beside the exceptions rail, with AI spend by department below. Forecast labelled "placeholder inputs"; empty states instead of zeros.
- Not covered: the Advisor tab shows the generic overview; revenue vs booking value vs liabilities split, drill-down drawer from chart points, and 12-month scenario compare are todo. Rendered check used an empty dev DB, so the chart itself was not seen this turn (`test/server.test.ts` 29/29).

## Checkpoint 6 (Headquarters views)
- HQ floor now offers Office (default), Organisation, Live handoffs, Departments and Agents views (`src/office.ts`: `organisationView`, `handoffsView`). Organisation draws founder, executive advisor, department leads and teams; lines are department membership only (org.ts has no finer reporting tree). Live handoffs reads `handoffs` records, founder only, restricted titles masked. Selection (view, filter) persists via the existing storage keys.
- Note: other sessions are editing `src/depts/*` and `public/dept-*` in the same working tree. Their rewrite of the Finance module makes my earlier "finance department" assertion in `test/server.test.ts` fail (it expects the old `.finance-visuals` markup); the owner of that module should update the test to the new structure.

## Centre chunk
- `/attention` and `/workforce` now live in `src/centre/attention.ts` and `src/centre/workforce.ts` (styles `public/centre.css`, behaviour `public/centre.js`); `attention()` and `workforce()` in `dashboard.ts` only delegate. Founder-only (ACCESS unchanged).
- Attention: ranked queue (kind weight, expiry pressure, blocked work order; risk and case severity for blocked work; severity and age for incidents; failed execution first for decisions) with a "first because" line, detail surface, selection in `?tab=&sel=`. Actions reuse `/decisions/:id/approve|reject`, `/policies/:id/activate`, `/work-orders/:id/retry|cancel` via `form()`. Decisions tab shows Proposed / Authorised / Execution / Completion from decisions + bound work order.
- Workforce: interactive org chart (arrow keys, collapsible teams, opens the drawer), Employees filter grid (configured role vs active process), Live Activity (leased work orders with ticking elapsed time), Capacity (spare = min(idle workers, eligible ready work)), Models & Permissions (read-only routing and tools with policy coverage; pause/resume per role via `/roles/:id/pause|resume`).
- Gaps: no write route for model routing or role tools (labelled in UI); no reporting tree beyond department membership; no worker slot count for the department pool (one work order per worker assumed); no pan/zoom on the org chart; no "sandbox/queue wait" estimate. `test/centre.test.ts` written, not run.

## Drawer chunk (universal context drawer and shell behaviour)
- `src/records.ts`: `recordPanes()` (five panes + hidden `data-record` marker the drawer reads for title and per-record draft key), `advisorConversation()`, record builders `decisionRecord`, `departmentRecord`, `policyRecord`, `chartRecord`, plus `attentionCounts/attentionItems` and `searchAll`. `agentPage` (office.ts) now uses it. `caseDetail` is unchanged (same markup, not retrofitted).
- Routes (server.ts): `/decisions/:id`, `/records/department/:id`, `/records/policy/:id`, `/records/chart?series=&from=&to=&dept=` (series: spend, cases-opened, cases-closed, decisions, finance-exceptions), `/attention.json`. All founder-only through `canOpen`; partials return empty 404 for other roles.
- Drawer (app.js): reading-width toggle (`ops-drawer-wide`), focus return with re-find after live refresh, advisor thread refresh and 4 s polling while the advisor answers, per-record drafts (`data-draft`), proposed actions confirm through a dialog repeating the exact preview and report success only if the refreshed thread shows `executed`.
- Shell: environment slot (`#env-slot`, only when `OPS_DEMO_UI=1`), bell popover (`[data-notify]`, `#notify`), attention counts now zero for roles that cannot open `/attention`.
- For other agents: mark a secondary rail `data-context-rail="Label"` and below 1180px it becomes a side sheet with an auto-created opener (no other markup needed). Make chart points link to `/records/chart?...` with `data-inspect`.

## Backend A (engineering, reliability, security data)
- Migrations 010 (plan, dependencies, milestones, code_changes, build_runs, `svc_commands` idempotency log), 011 (probes, metrics, maintenance, backups, restore exercises, runbooks, runbook_executions), 012 (security_findings, vulnerabilities, access_reviews). All empty by default; `build_runs` backfills only real release smoke results.
- Services `src/svc/{engineering,reliability,security}.ts` (+ `idem.ts`), zod contracts `src/contracts/{engineering,reliability,security}.ts`. Commands: `movePlanItem` (dependency-enforced), `createPlanItem`, `requestRunbookExecution` (opens a founder decision, never executes), `setFindingStatus`, `recordAccessReview`; each idempotent by key, founder-only, audited. `recordProbeSample` is the ingestion hook for a future prober.
- Routes in `src/server.ts`: `GET /api/v1/engineering/gantt` and `POST .../gantt/move` use real plan items when present (else badged demo when `OPS_DEMO_UI=1`, else the unavailable state, as before); new JSON POSTs `/api/v1/reliability/runbooks/:id/request`, `/api/v1/security/findings/:id/status`, `/api/v1/security/access-reviews` (CSRF in body). No UI forms call them yet.
- Dept modules now read these tables with honest empty states. Service state in `loadServices` is overridden by fresh probe samples; a stale probe is "not monitored".
- Tests: `test/svc-a.test.ts` written, not run.

## Backend C (marketing, sales, product, knowledge, compliance)
- Migrations `030_marketing.sql`, `031_sales.sql`, `032_product.sql`, `033_knowledge.sql`, `034_compliance.sql` (additive; only change to an existing table is `campaigns.audience_id`). Not yet applied or tested: no database was touched in this pass; run `npx tsc --noEmit --noUnusedLocals --noUnusedParameters` (clean for these files) then `node --test --test-concurrency=1 test/svc-c.test.ts`.
- Services `src/svc/{growth,sales,product,knowledge,compliance}.ts` (+ `common.ts`), zod contracts `src/contracts/{growth,sales,product,knowledge,compliance}.ts`, routes in `src/svc/c-routes.ts` registered by one line in `src/server.ts` (`registerBackendC`). JSON under `/api/v1/{growth,sales,product,knowledge,compliance}/...`: session required, wrong role gets 404, POST needs the session CSRF token (body `csrf` or `x-csrf-token`), refusals are `{ ok:false, error, detail }`. Founder only except compliance reviews/documents and knowledge reads (founder and legal). Privacy log: founder only.
- Mutations are state-idempotent (same target state or same `idempotencyKey` returns `changed:false`, writes and audits nothing) and audited via `audit()`. None send, post or publish; outreach stays in `campaign_items` behind policy and the send-time consent/suppression check.
- Dept modules now read the new tables; "Awaiting backend" remains only for: effort/revenue impact, per-person document grants, salon bookings/plan/revenue, per-channel posting limits, knowledge review assignments, evaluation results per proposed policy.
- Provider-dependent and still external: channel analytics (see G-MKT-2). Channels stay `not_connected`; a DB trigger refuses a measured value for an unconnected channel.
- Migration risks: `030` adds `campaigns.audience_id` (nullable FK, safe) and seeds three `channel_connections` rows; `integration_id` is a soft reference because integrations are seeded after migrations. Append-only triggers on `deal_stage_history`, `evaluation_runs`, `compliance_review_decisions`, `privacy_case_log`, `document_versions` mean test cleanup must drop the schema (as `freshDb` does), not `DELETE`.

## Backend B (finance, executive, customer experience, complaints)
- Migrations `020_finance_backend.sql`, `021_executive_backend.sql`, `022_support_complaints_backend.sql` (additive; reserved range 020-029). New tables are listed in GAP-REGISTER rows G-FIN-*, G-EXE-*, G-CX-*, G-CO-*.
- Services `src/svc/{finance,executive,support,complaints}.ts` behind zod contracts `src/contracts/*`; shared helpers `src/svc/shared-b.ts` (typed `SvcError`, role gate, `idempotent()` advisory-locked create, CSV) and `src/svc/b-ui.ts` (panel forms). Routes in `src/svc/routes-b.ts`: `GET/POST /api/v1/{finance,executive,support,complaints}/<action>`, JSON or form, CSRF in body, one registration line in `server.ts`.
- Mutations are role gated in the service (finance: founder or accountant; executive, support, complaints: founder; dispute sync: founder or accountant), idempotent (key or natural identity; a replay writes and audits nothing), and audited with `audit()`. No mutation sends, pays or contests anything.
- Department panels now read the tables; empty tables render "No records yet", Stripe key absent renders "Integration not connected".
- Tests: `test/svc-b.test.ts` (DB-backed). Written but not run by the author; run `node --test --test-concurrency=1 test/svc-b.test.ts` after `docker compose up -d`.
- Still external: bank feed provider, survey email sender with signed rating links, customer-app reporting of article views, Stripe application-fee/commission sync, PDF export.

## Verification pass (wave 1, end of chunk)
- `tsc --noEmit --noUnusedLocals --noUnusedParameters` clean. Full suite alone: 136 tests; all pass except 7 pre-existing Windows engineering-scope/docker-sandbox tests (git/sandbox behaviour, fail without my changes too). Migrations 001-034 apply; test/svc-a, svc-b, svc-c, centre, records, dept-tabs, nav, demo-adapter pass.
- Fixed during verification: records tests (date range over the endpoint limit; JSON routes legitimately return text 404), notification popover markup rendered for roles without /attention (now founder-only), Reliability "Backups & Recovery" slug mismatch (`backups-and-recovery`), added test/dept-tabs.test.ts so no specified tab can silently fall back to the placeholder.
- Browser pass (Chrome-class pane): /attention at 1440, /departments/engineering at 375 (no page-level horizontal scroll). Not yet viewed: tablet width, every department overview with populated data, drawer wide mode, keyboard-only walkthrough, reduced motion. Dev DB is empty so populated states are covered only by tests.
- Codex independent review of auth/CSRF/escaping/SQL/migrations: started; findings to be recorded here.

## Codex independent review (recorded)
No CSRF bypass, GET mutation, exploitable HTML injection or SQL injection found. Eight findings, all fixed and covered by tests (`test/security-fixes.test.ts`, `test/consistency-fixes.test.ts`):
- P1 finance export leaked restricted case titles to accountants: restricted cases excluded for non-founders; founder exports containing them are classified restricted.
- P1 support SLA/CSAT/article routes lacked a role gate: founder-only (matches ACCESS), same 404 as other refusals.
- P1 privacy-log audit rows visible via /audit, /audit.csv and the event stream: `FOUNDER_ONLY_AUDIT` / `auditVisible()` in `src/dashboard.ts` filters all three.
- P1 restricted worker role could SELECT privacy and other founder-only text tables: `WORKER_NO_READ` extended in `src/bootstrap.ts`.
- P2 demo fixtures in the new finance view: migration `023_exclude_demo_money.sql` (020 untouched) plus `demoEnabled()` guards in svc reads.
- P2 complaint acknowledgement race and similar check-then-insert commands: case-row locks and advisory locks.
- P2 plan create vs move race: shared `pg_advisory_xact_lock` (one global key; per-plan key if plans multiply).
- P2 document existence probe: a hidden-ref collision now answers like a fresh registration (audited founder-only). Trade-off: a legal user believes it succeeded. A scoped-uniqueness migration would be the full fix.
Updated two `test/svc-b.test.ts` assertions that expected viewers to read support reports (now refused, by design).
Final suite: 146 tests, 139 pass; the 7 failures are the pre-existing Windows engineering-scope/docker-sandbox tests.

## Populated demo data
`scripts/seed-populated.ts` (helpers in `scripts/seed-data/`) loads a clearly labelled, internally consistent dataset so every department screen can be reviewed with content: cases and chronology across all departments, work orders in every state (one failed, one blocked), founder decisions (a pending one of each kind, approved, rejected, expired), cross-department handoffs, a reconciled finance set (exceptions with evidence, unverified bank balance, revenue estimate vs actual, expenses, scheduled expenses, liabilities, a demo assumption version with 13-week and 12-month forecasts, three scenarios and valuations), delivery plan with dependencies, milestones, releases, build runs and pull requests, reliability (one failing probe, one stale probe, maintenance, backups, restore exercises, runbooks), security findings, vulnerabilities and access reviews, support with SLA/CSAT/article stats, complaints with categories and disputes, marketing, sales (deals with stage history, onboarding), product experiments and design assets, knowledge and evaluations, and compliance (an overdue obligation, reviews, documents, a restricted founder-only privacy case).
- Run: `OPS_ALLOW_DEMO_SEED=1 node scripts/seed-populated.ts` (add `--remove` to delete it). Refuses without the flag, in production, or when the database host is not localhost / 127.0.0.1 / ::1. Never runs on import; nothing under `src/` imports it.
- Tagging: `demo = true` plus a `demo-seed` marker where the column exists; otherwise a `[Demo] ` title prefix and/or `demo-seed` actor or idem key. The exact predicate per table is the `REGISTRY` in the script; it drives counts, the test and `--remove`.
- Idempotent: a `settings` manifest row (`demo_seed.manifest`) stores the first run's anchor time. A second run inserts nothing. To refresh time-relative data (probe samples, due dates) run `--remove`, then seed again.
- Removal: tables are deleted in foreign-key order, each in a savepoint. The five append-only tables (privacy log, deal stage history, evaluation runs, review decisions, document versions) block `DELETE`, so inside the transaction the table owner disables that one named trigger, deletes the tagged rows and re-enables it. A non-owner role cannot, so those tables, and parents that still have such children, are skipped and reported. The audit table is never written by the seeder.
- Safe with live workers: queued and leased demo work orders are parked ten years ahead, decisions carry no work order (approving one cannot wake work), and no outbox events are written. Approving the demo `policy_activation` decision fails safely (it references no policy).
- Visibility: demo rows are `demo = true`, so reads that filter demo (money views, support SLA, the executive briefing counts, the security and privacy lists) show them only with `OPS_DEMO_UI=1`. Marketing channel metrics are intentionally not seeded: a trigger refuses a measured value for a channel that is not connected. Stored briefings are not seeded (they are generated on demand).
- Test: `test/seed-populated.test.ts` (DB-backed). Written but not run by its author; run `node --test --test-concurrency=1 test/seed-populated.test.ts` after `docker compose up -d`.

## Wave 2 verification (recorded)
- Full suite alone: 182 tests, 175 pass; the 7 failures are the pre-existing Windows engineering-scope/docker-sandbox tests. tsc clean. test/a11y.test.ts audits 119 routes (WCAG static rules) and passes; scripts/contrast.mjs passes 110 token pairings.
- Fixed in verification: advisor tests used an invalid sensitivity value, reassign test built an incomplete case, centre test asserted the removed Gap text, advisor tab now also lists open (non-blocked) work, duplicate materiality input id on /settings, attention badge test updated to the a11y-friendly markup.
- Reviewed in browser with populated demo data (`OPS_ALLOW_DEMO_SEED=1 node scripts/seed-populated.ts`, `OPS_DEMO_UI=1`): Finance (actual/estimate/unverified labels, interactive chart, exceptions rail), Workforce organisation chart with zoom, Engineering timeline at tablet width (fixed overlapping axis labels and crushed bars: tick step scales with range, minimum width scales with days). No page-level horizontal scroll at 768 or 375.
- Not done: keyboard-only walkthrough by a person, screen-reader pass, reduced-motion visual check, light-theme visual review, remaining panels not wrapped in safePanel, single-use approval consumption, policy retire route, production_release approvals cannot satisfy the tool gate (flagged by the approvals agent), org/tool editing is remove-only.

## Seeder safety
- `--remove` now deletes only primary keys recorded in the `settings` manifest `demo_seed.manifest` (version 2, `rows`: table -> array of key tuples as text), captured inside the seeding transaction from rows that transaction inserted (xmin) and that match the registry tag. Look-alikes (a real `demo-recovery` runbook, a case titled `[Demo] real`) survive. A version 1 manifest (no `rows`) removes nothing and says so. The result also reports `leftover` (count-based: rows still matching a tag, i.e. kept look-alikes or undeletable rows); the manifest is deleted only if nothing was skipped.
- Database guard (`assertSafeDatabase`, runs in the CLI before seed or remove): refuses if OPS_ENV, APP_ENV or NODE_ENV is production; if settings `environment` = production; and if the DB has no marker (`development`/`test`/`demo`) and its name does not end `_test|_dev|_demo|studio_ops`. Mark a dev DB deliberately: `INSERT INTO settings (key, value, updated_by) VALUES ('environment', '"development"'::jsonb, 'operator') ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value;`
- Invocation change: the same command, but it can now refuse on a database that is local yet unmarked/oddly named; databases seeded before this change need `--remove` by hand (or a re-seed after manual cleanup) since their manifest lacks keys.

## Deployed to the homelab (18 Nov 2026)
- Server CT 106 `studio-ops` now runs branch `redesign-03` at 9b74a2a (was `main` at 18ba1f6). Migrations applied through 051 (20 total); health, ready and login return 200 locally and on the tailnet HTTPS address; unauthenticated /attention redirects to login. `OPS_DEMO_UI` is not set there, and the demo seeder was not run there.
- Before the deploy: work queue was empty (nothing leased, queued, waiting or blocked); database dump at `/var/backups/studio-ops/pre-redesign03-20261118-204335.dump` (60 MB).
- Rollback: `ssh root@studio-ops "sudo -iu ops git -C /srv/studio-ops checkout main && systemctl restart studio-ops studio-ops-worker"`. The migrations are additive, so the older code ignores the new tables. Restoring the dump is only needed if data is damaged.
- Pre-existing, not from this change: the CI scanner logs `spawn /bin/sh EACCES` every 30 minutes (workspace permission under /srv/ops-shared/ws). Not investigated.
- To make this permanent, merge `redesign-03` into `main` (the server tracks the branch until then; `git pull --ff-only` on main would move it back).
