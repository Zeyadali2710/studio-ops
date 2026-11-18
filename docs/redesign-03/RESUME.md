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
