# Screens: the 12 department Overviews

Written from the code on branch `redesign-03` (`src/depts/*.ts`, `public/dept-*.css`, `src/dashboard.ts`, `src/server.ts`). Nothing here was verified at runtime by this document; "built" means the renderer exists in code. Status vocabulary: `live` (real data, no known gap that changes the screen's purpose), `partial` (real data plus at least one panel that says "Awaiting backend"), `awaiting backend` (nothing real to show).

## Shell shared by every Overview (as built)

- Route `/departments/:id` (default tab `overview`). Hosted in `.workspace`: content column plus the sticky department advisor panel (`.ws-chat`, 340-400px) on the right. At 1100px or narrower (`app.css` `.workspace`, per-dept `@media`) the advisor panel and each Overview's right rail stack under the main column. So an Overview's own split (below) is the split of the left content column, not of the whole window.
- Page header: department name, state pill (`departmentStates`), founder-only Pause/Resume department button (POST `/departments/:id/pause|resume`, confirm dialog, audited).
- Segmented tab bar from `src/nav.ts` `DEPT_TABS`. Unknown `?tab=` returns 404.
- Pattern: KPI strip (`stats(kpi(...))`) on top, dominant panel plus rail below. Every figure is measured or labelled; a missing source renders `<span class="pill t-muted">Awaiting backend</span>` plus a sentence, never a zero or a fixture.
- Permissions: department routes are founder-only (`ACCESS` in `src/auth.ts`: accountant, legal and viewer cannot open `/departments/*`; the rail removes what a role cannot open). Modules still mask restricted case titles for non-founders defensively.
- Common state handling (as built): loading = none (server-rendered; live refresh uses `X-Partial: 1` and keeps busy regions); empty = `emptyState(title, hint)`; error = no panel-level error state, a failed query fails the whole page (gap, see GAP-REGISTER G-STATE-1); stale = only the HQ floor and the top-bar live indicator; restricted = masked titles ("Restricted ... case") and founder-only evidence; awaiting backend = pill. Overview-specific variations are listed per department.
- Drill-down convention: record links use `inspectLink(...)` (`a[data-inspect]`) which opens the right-hand drawer with the record; `?inspect=<url>` makes the drawer deep-linkable. Cases open in the five-tab drawer (see DRAWER-AND-CONVERSATION.md). Decision links go to `/decisions#<id>` (a page anchor, not a drawer).
- Demo: only the Engineering delivery timeline uses the demo adapter (`OPS_DEMO_UI=1`); all other Overviews read production tables only.

---

## 1. Executive (`executive`) — status: partial

- User goal: see which company objectives are in play and which one decision needs me first.
- Primary information: objectives by owning department and status; the decision expiring soonest; objective completion; recent outcomes.
- Layout (`dept-executive.css` `.xr-grid`): KPI strip (4), then `2.6fr : 1fr` (about 72/28): left = Company roadmap panel (swimlane table, owner rows by status columns proposed/approved/done/dropped; cards link nowhere beyond the title tooltip) then a two-column row of Milestones and Cross-department dependencies; right rail = Highest-impact decision, Objective progress, Recent outcomes.
- Dominant visualisation: swimlane matrix (`table.xr`, scrolls sideways, `tabindex=0` region). No chart; text alternative is the table itself.
- KPIs: Objectives in play, Awaiting approval, Decisions waiting, Completed `n of m`.
- Filters: none. Actions: "Review and decide" link to `/decisions#id`. Drill-downs: decision links; objectives are not clickable (no objective record page).
- States: empty roadmap `emptyState('No company objectives recorded.')`; no pending decision empty state; Milestones and Dependencies are permanently `Awaiting backend` (no milestone, date, dependency or percent-complete records). "Highest impact" is honestly defined as soonest-expiring because impact is not scored.
- Built: yes. Gaps: GAP-EXEC-1 (objective dates, milestones, dependencies, progress), GAP-EXEC-2 (stored briefings).

## 2. Engineering (`engineering`) — status: partial

- User goal: what is being built, what is blocked, what is waiting for my review, when does the next release go.
- Primary information: open work orders, running now, blocked, release smoke failures; delivery timeline; planner order; AI activity; agent roster; blocked list; reviews awaiting; latest release.
- Layout (`dept-engineering.css` `.eng-split`): KPI strip (4) then `1fr : 28%` (about 72/28): left = delivery timeline (Gantt) then Planner order, Current AI activity, Engineering agents; right rail = Blocked work (top 5, with reason), Awaiting review (merge/production_release decisions), Next release.
- Dominant visualisation: Gantt (`src/gantt.ts`, `public/gantt.js`, contract `src/contracts/gantt.ts`), keyboard-movable, dependency violations refused with an explanation. With `OPS_DEMO_UI=1` it shows a "Demonstration data" badge and moves are simulated in memory; otherwise `source:'live', state:'awaiting_backend'` and moves return 409 `demo_disabled`.
- Filters: none on the Overview. Actions: Gantt keyboard/drag move (demo only), "Reviews" link, "Ask the advisor" link. Drill-downs: cases open the drawer; review decisions link to `/decisions/:id`; agents link to `/agents/:id`.
- States: empty states per panel ("Nothing is blocked", "Nothing eligible right now", "No engineering agent is working right now"); Next release shows the latest recorded release and says a scheduled next release is not recorded.
- Gaps: GAP-ENG-1 (dated plans/milestones/move command), GAP-ENG-2 (diffs, PRs, build and test results), GAP-ENG-3 (release schedule).

## 3. Reliability (`reliability`) — status: partial

- User goal: is everything up, what is affected, when did we last prove we can restore.
- Primary information: monitored coverage, open incidents, degraded/down services, last restore drill; service dependency map; recent service events; agents.
- Layout (`.rel-split`, `1fr : 30%`): KPI strip (5) then left = Service health map (4 columns by group Customer-facing / Platform / Providers and integrations / Studio Ops, buttons with state glyph + text), Recent service events, Reliability agents, Scheduled maintenance; right rail = Active incidents (top 5), Affected services.
- Dominant visualisation: service map (`serviceMap`, `public/dept-reliability.js`): select a node to read source, state, dependencies in an `aria-live` status line; collapsible list view table is the text alternative. State is never colour alone (glyph + word).
- Honesty rule: a service with no probe is "Not monitored" (`unknown`), never healthy. Signals come from `heartbeats`, `provider_health`, `integrations`; product services (customer-facing) have no probe.
- KPIs: Monitored services `n of N`; Open incidents; Degraded or down; Last restore drill (badge); Uptime, latency, errors = Awaiting backend.
- Filters: none. Actions/drill: incident cards open the case drawer; Ask the advisor. Maintenance windows: Awaiting backend.
- Gaps: GAP-REL-1 (service metrics, probes), GAP-REL-2 (maintenance windows), GAP-REL-3 (backup inventory), GAP-REL-4 (runbook entity).

## 4. Security (`security`) — status: partial

- User goal: what is the highest unresolved risk, where is it, and what do I fix first.
- Primary information: unresolved findings, critical/high, scanners connected (none), risk heat map by area and severity, 14-day findings timeline, agent activity, posture by system, remediation queue, affected systems.
- Layout (`.sec-split`, `1fr : 340px`): KPI strip then left = Risk by area and severity, Threat timeline, Agent activity, Posture by system; right rail = Remediation queue (priority score = severity weight x 1000 + days open, top 8), Affected systems.
- Dominant visualisation: heat map table. Cells are `button[aria-pressed]` filtering the finding list below (`dept-security.js`); status text announces the filter. "How severity is scored, and what is uncertain" is disclosed in a details block.
- Honesty rule: zero findings is shown as "not proof of safety: no scanner or monitor feeds this workspace". Findings are `cases` where `department='security' OR kind='security'` and `NOT demo`; area comes from `data.area`, otherwise "Unclassified".
- Filters: heat cell. Actions: none beyond links. Drill: finding links open the drawer. Restricted security cases are founder-only data.
- Gaps: GAP-SEC-1 (scanner/threat records), GAP-SEC-2 (dependency/vulnerability table), GAP-SEC-3 (access-review records), GAP-SEC-4 (area/system column on cases).

## 5. Customer Experience (`support`) — status: live (partial on CSAT)

- User goal: answer customers on time and see which conversations are slipping.
- Primary information: open, overdue, median first response, median resolution, satisfaction (awaiting); help desk; 14-day volume; triage categories.
- Layout: KPI strip (5), then Help desk panel (three columns `25fr : 45fr : 30fr` = conversation list, thread, context; stacks to 1/2 at 1100px and 1 column at 720px), then a `3fr : 2fr` pair: Volume and first replies chart, Categories.
- Dominant visualisation: the help desk itself (list/thread/context) and an SVG column chart (`volumeChart`, `role=img`, labelled with totals).
- Filters: conversation selection `?c=<case id>`. Actions: reading; reply sending is not here (replies are agent work orders; "Replies waiting to send" lives under Inbox); "Open a case by hand" intake form is on the Inbox tab. Drill: `/work/:id` drawer.
- Permissions: customer text printed only to the founder (`s.role === 'founder'`); other roles see masked titles.
- States: no conversations -> empty state in the list column; no selected case -> "No conversation selected"; Satisfaction pill awaiting backend.
- Gaps: GAP-CX-1 (CSAT, per-priority ticket SLA, reopen events).

## 6. Complaints (`complaints`) — status: partial

- User goal: see every complaint by resolution stage, which are overdue and which need my decision.
- Primary information: open, overdue, need a decision, resolved; five-stage pipeline; decisions; SLA performance; trends and remedy mix.
- Layout (`.co-main`, `7fr : 3fr`): KPI strip (4) then left = Resolution pipeline (five columns Received / Acknowledged / Investigating / Resolution proposed / Resolved, each stage a card list, max 8 per stage, horizontally scrollable `repeat(5, minmax(150px,1fr))`); right rail = Needs a decision (resolution proposed or decision pending, with links), SLA performance; full-width Trends below (opened/resolved chart + requested remedy).
- Stage is derived from the free-form `cases.status` (see `stageOf`); the Acknowledged column shows a "Not recorded" pill because no acknowledged state exists.
- Filters: none. Actions: links to `/decisions#id`. Drill: complaint cards open the drawer. Restricted complaint titles masked for non-founders (`titleOf`).
- States: empty, SLA panel Awaiting backend when no complaint has a deadline.
- Gaps: GAP-CMP-1 (acknowledged state, category, dispute sync).

## 7. Finance (`finance`) — status: partial

- User goal: how much cash do we have, how long does it last, and which reconciliation exceptions need me.
- Primary information: actual cash (awaiting), platform revenue (forecast, placeholder), operating spend (actual), runway, net bank movement; cash chart; exceptions; alerts; upcoming expenses; forecast and assumptions; recent transactions; AI spend by department; money by type.
- Layout (`.fo-grid`, `3fr : 1fr`, about 75/25): KPI strip (5) then left = cash analytics chart panel (series Actual/Forecast, period 7d/30d/90d/12m segmented radios, keyboard arrows move points, readout `aria-live`, per-series data tables), supporting cols, Forecast and assumptions, Recent transactions; right rail = Reconciliation exceptions (open count and total), Alerts, Upcoming expenses (assumption lines marked estimate), Materiality form.
- Dominant visualisation: the cash line chart (`public/dept-finance.js`), with a tabular alternative. Estimates carry an "Estimate" pill and actuals an "Actual" pill; closing cash is a forecast on placeholder assumptions, never a bank balance. Money in minor units, formatted by `money()`/`dollars()`.
- Filters: series and period. Actions: Open reconciliation, materiality form (POST `/finance/materiality`, founder, audited). Drill: exceptions open the case drawer.
- Permissions: the department route is founder-only; accountants use the legacy `/finance` (same renderers).
- States: no forecast -> alert "No 13-week forecast yet"; no bank rows -> alert and Awaiting backend on Net movement; demo snapshots badged.
- Gaps: GAP-FIN-1 (bank balance), GAP-FIN-2 (actual platform revenue), GAP-FIN-3 (scheduled expenses).

## 8. Legal & Compliance (`compliance`) — status: live

- User goal: which obligations are due, which need a professional decision, how complete is the evidence.
- Primary information: obligations tracked, applicability undecided, dated items overdue; calendar; coverage; decisions waiting; deadlines.
- Layout (`.cmp-split`, `1fr : 340px`): KPI strip then left = Obligations calendar (three-month horizontal calendar, scrollable region), Coverage (per-group stacked bar Verified / Incomplete / Unassessed, with an explanatory disclosure), Decisions waiting; right rail = Upcoming deadlines (ordered, overdue/soon styling) and the disclaimer "Nothing here is legal advice".
- Dominant visualisation: calendar plus coverage bars (`public/dept-compliance.js`); text alternatives are the deadline list and the obligations table.
- Filters: none. Actions: links to `#ob-<id>` anchors and `/decisions`. Drill: obligations anchor; no drawer.
- Permissions: legal role can use the legacy `/compliance` screen; department route is founder-only.
- States: no obligations -> empty text; undetermined obligations shown as `Unassessed`.
- Gaps: GAP-CMP-OBL-1 (obligation to policy to implementation evidence link model, CONTRACTS.md).

## 9. Marketing (`growth`) — status: partial

- User goal: what is scheduled, what awaits my approval, what failed.
- Primary information: campaigns live, awaiting approval, published, plus a content calendar; approval queue; campaign progress; needs-attention list.
- Layout (`.mk-layout`, `7fr : 3fr`): KPI strip then left = Content calendar (week view default, compact controls off), right rail = Approval queue (pending decisions + pending posts), Campaign progress (meters), Needs attention next.
- Dominant visualisation: 7-column calendar grid (`.mk-cal`, collapses to one column on narrow screens) with a list-view alternative in a details block.
- Filters (on the Calendar tab): week/month, range prev/today/next, campaign. Actions: links to decisions. Drill: posts and campaigns.
- Gaps: GAP-MKT-1 (creative assets, channel analytics, attribution, audience definition).

## 10. Sales & Partnerships (`sales`) — status: partial

- User goal: where each salon is in the pipeline and what to follow up today.
- Primary information: open salons, live salons, follow-ups due, plus funnel; next opportunities by fit; follow-ups; approvals.
- Layout (`.sl-layout`, `7fr : 3fr`): KPI strip then left = Pipeline funnel (each stage a link to `?tab=pipeline#stage-<stage>`, bar width relative to the largest stage, "Value: not recorded"); right rail = Next opportunities (sorted by fit, top 5), Follow-ups, Approvals awaiting.
- Dominant visualisation: horizontal funnel with a list-view table alternative. Counts are current stage only; the panel states that conversion rates cannot be computed because stage history is not stored.
- Filters: none. Actions: stage links, decision links. Drill: salon names (no drawer record).
- Gaps: GAP-SAL-1 (deal value, stage history, onboarding checklist, interaction log).

## 11. Product & Design (`product`) — status: partial

- User goal: which customer topics matter most and whether engineering has picked them up.
- Primary information: opportunities (topics with feedback or bugs in the last `DAYS` days), report volume, linked-to-engineering `n of m`, decisions awaiting; opportunity map; roadmap themes.
- Layout (`.prod-split`): KPI strip then left = Opportunity map (ranked topics with basis statement), right rail = Decision and review rail (pending decisions, drawer links), Design reviews (Awaiting backend); full-width Roadmap themes table (proposed/approved objectives).
- Dominant visualisation: opportunity map (`oppMap`, height 280px on narrow). 
- Gaps: GAP-PRD-1 (experiment, design-asset and design-review tables); effort and revenue impact per opportunity are Awaiting backend.

## 12. Knowledge & Quality (`knowledge`) — status: live

- User goal: is our knowledge current and is the routing quality holding.
- Primary information: current knowledge, stale, routing accuracy, failed evaluations; coverage matrix of departments by knowledge kind; failed evaluations and stale items; evaluation performance; recent updates.
- Layout (`.know-split`): KPI strip then left = Quality and freshness coverage matrix, right rail = Needs attention (failed evals up to 5, stale up to 5); below a two-column row Evaluation performance (routing accuracy, false escalation...) and Recently updated knowledge.
- Dominant visualisation: coverage matrix (`matrix(current)`), table form with state words.
- Notes: evaluation runs on request from `test/eval/cases.json` (`ev ? ... : 'Evaluation set unavailable'`); no stored history.
- Gaps: GAP-KNO-1 (department tags on knowledge, stored evaluation history).

---

## Responsive behaviour (as built)

Wide: content + rail as listed, advisor panel on the right. At <=1100px: rails and advisor stack below (Reliability, Engineering, Executive, Finance, Compliance, Security, Marketing, Sales). Product and Knowledge switch at 900px; Customer Experience help desk becomes two columns at 1100px and one at 720px; Complaints pipeline becomes one column at 720px. Tables sit in `.tablewrap` (scroll sideways). Reduced motion: tokens zero the transitions (`prefers-reduced-motion`).

## Open spec items (not built)

Per-panel loading/error/stale/restricted states; panel-level freshness stamps; filter persistence in the URL beyond the few chip filters; saved layouts. Tracked as G-STATE-1.
