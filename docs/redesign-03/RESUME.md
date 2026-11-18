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
