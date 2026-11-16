# OPS-UI-02 — product-design pass (plan)

Status: inspection done, nothing implemented yet. References: `docs/design-references/`
(`image.png` colourful analytics, `image(1)` Meridian, `image(2)` workflow canvas, `image(3)` Novera,
`image(4)` dark task board, `image(5)` EstateHub). Direction is pinned by the founder's brief, so the Impeccable
concept roll does not run (`seed: none (brief-pinned)`). Taste skill is marketing-scoped; only its system rules
apply (one component family, equal edges, hover/press feedback, no violet, no scroll reveals).

## Current usability problems (from code inspection)
- Rail lists 15 destinations in 4 groups. Engineering, Releases, Incidents and Support are siblings of Work, so related work is split across pages.
- Every page is a stack of `section()` panels, each holding a full `table()`. Finance renders 9 panels including two wide forecast tables. Engineering renders 8.
- Raw identifiers sit in primary views: worker ids, `code` tool names, sha256 values, policy limit keys, schedule ids, `secret_ref`.
- Subtitles repeat the as-of time and the policy prose. Panels carry decorative meta text.
- Advisor chat lives only inside each department page. There is no place that shows every conversation together.
- Settings is one long page with 7 sections.
- Work filters use a manual Apply form, and filter state is not remembered between visits.

## Navigation map (6 primary destinations + attention)
| Primary | Contextual tabs, all existing URLs kept |
|---|---|
| Headquarters `/overview` | — (office, attention, activity) |
| Work `/work` | Cases `/work` · Engineering `/engineering` · Releases `/releases` · Incidents `/incidents` · Support `/support` · Decisions `/decisions` |
| Team `/departments` | Departments `/departments` · Agents `/agents` · each department `/departments/:id` (tabs: overview, chat, queue, team, setup) |
| Conversations `/departments/:id?tab=chat` | A thread list of the 12 advisors plus a support inbox link. Founder-only composer is unchanged. |
| Insights `/finance` | Finance · Growth `/growth` · Compliance `/compliance` · Knowledge `/knowledge` |
| Settings `/settings` | Settings sections as anchors/tabs · Audit `/audit` |

- An attention button in the top bar shows the count of decisions, incidents and blocked agents, and opens the HQ attention list.
- The rail filters by role using `canOpen` (no change). The accountant sees HQ, Insights→Finance and Settings→Audit only.
- The active tab is worked out from the path through a `SECTIONS` map in `ui.ts`. Breadcrumbs become Primary / Tab / Record.
- Optional collapsed rail, remembered in localStorage.

## Tokens (replace the warm forest/teal set)
- Light: canvas `#f5f6f8`, surface `#ffffff`, sunken `#eef0f3`, border `#e4e7ec` / strong `#d0d5dd`, ink `#111827`, ink-2 `#475467`, ink-3 `#667085`, accent blue `#2563eb` (hover `#1d4ed8`, wash `#eaf1fe`, text `#1d4ed8`).
- Dark: canvas `#0f1115`, surface `#16181d`, raised `#1c1f25`, border `#272a31`, ink `#e6e8ec`, ink-2 `#a3a9b5`, accent `#6b9cff`.
- Semantic colours stay, desaturated: good `#15803d`, warn `#b45309`, bad `#b91c1c`, info = accent.
- Department hues are kept for avatars, room edges and chart series only.
- Geist stays, with tabular numerals. Novera hierarchy: page title 22/600, section 15/600, value 28/600 tabular, label 12/500.

## Page compositions
- **HQ:** one sentence of status, then a strip of 4 figures. Below that, office (Meridian rooms) on the left and an attention + activity column on the right. Agent inspector shows state, assignment and an "Ask advisor" link.
- **Work/Engineering:** a summary line ("N need you, N running"), then List or Board by status with owner, priority, stage and wait reason. Pipeline strip with the real stages: request → approval → coding → review → release.
- **Finance:** 3 figures (opening cash, runway week vs reserve, AI spend), the cash chart, and an exceptions panel. Tabs: Forecast tables · Reconciliation · Expenses & imports · Assumptions · Valuation. The page must mark actuals vs placeholder forecasts.
- **Settings:** category tabs: Controls (emergency, budgets) · Integrations · Models · Policies · Schedules · People · Audit.
- IDs and hashes move into the `sourceRecord`/`idChip` drill-downs.

## Feature-preservation checklist (must stay reachable)
Decisions approve/reject + policy activate/simulate · global pause · department pause/resume · role pause/resume ·
integration pause/resume · work-order retry/cancel · case assign/reject/approve/link · approve-all-dependency ·
run planner · budget / concurrency / materiality · support intake · bank CSV import · audit filters + CSV ·
chat send + command confirm + advisor retry · command menu + search.json · inspector drawer + full page ·
SSE live regions · flash toasts · theme toggle · role masking of restricted data.

## Order of work
1. Tokens + shell (rail, tabs, attention entry) in `ui.ts` / `app.css`.
2. HQ, Engineering, Finance → browser review at 1440/1024/390 → Codex review.
3. Extend to remaining pages, then Conversations hub.
4. Tests for section tabs/nav mapping, `pnpm test`, Impeccable detect + finish review, DESIGN.md refresh.
