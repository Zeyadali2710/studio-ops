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

## Blocked on you
1. G-ENV-1: start Docker Desktop and run `docker compose up -d` (or give `OPS_TEST_DATABASE_URL`) so I can run the app and `test/server.test.ts`. I edited that test (rail links per role, department tabs, attention badge) without being able to run it.
2. G-ENV-2: Impeccable and Taste skills are not installed here; say whether to install them or accept the `design-skills:*` substitution.
3. Package manager: `pnpm` is not on PATH; I used `npx pnpm`.

## Next
Tokens + DESIGN-SYSTEM.md, then Headquarters, Engineering and Finance high-fidelity overviews with the demo adapter and typed contracts, then Codex review.
