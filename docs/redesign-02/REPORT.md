# OPS-UI-02: product-design pass

Branch `ops-ui-02`. Plan: `docs/REDESIGN-02-PLAN.md`. References: `docs/design-references/`.
Screenshots: `before/` (OPS-UI-01 as shipped) and `after/`, named `<page>-<width>[-dark].png`.
Both sets use the same local fixture database, so differences are design, not data.

## What changed

- **Navigation:** 15 sidebar links in 4 groups became 6 destinations with tabs. A "Needs you" group (Decisions, Incidents) appears in the rail only while something is open. The top bar has an attention button with a count taken from records. The rail collapses to icons and remembers the choice.
- **Look:** warm stone and forest teal replaced by white panels on a cool grey canvas, charcoal text and one cobalt accent, in light and dark. Pixel portraits replaced by vector portraits. `DESIGN.md` is rewritten for the new system.
- **Pages:** each opens with one sentence generated from records, then the work to act on, then records behind tabs and disclosures.
- **New page:** `/conversations`, founder only: every department advisor in one inbox with the thread and that department's current work.
- **Server:** presentation-only changes. Attention and badge counts per page, the `/conversations` route, query strings passed to tabbed pages, finance import redirects to the Reconciliation tab, and the budget form accepts dollars (cents still accepted).

## Navigation map and feature preservation

Every URL that existed before still resolves. Section entries link to the first tab the role may open.

| Destination | Tabs (URL) | Capabilities kept here |
|---|---|---|
| Headquarters | `/overview` | Figures, office (rooms, seats, Everyone / Needs attention / Working filter, Office / List view), attention list with actions, recent activity, live refresh |
| Work | Cases `/work` | Six filters (department, priority, status, owner, source, open/closed), now applied on change and remembered; List and Board views |
| | Case `/work/:id` | Next action or outcome, pending decisions, linked work chain, timeline, steps, evidence (case record, artifacts with download, model runs, permission checks, decisions, handoffs, releases, outbound messages), Assign, Link, Reject proposal, pull-request link |
| | Engineering `/engineering` | Stage pipeline; Queue tab: approve, reject, approve all, running now, planner order, capacity; Proposals tab: approve, reject; Reviews and outcomes tab; Run planner (`#planner` kept); `#requests` kept |
| | Support `/support` | Inbox with SLA, Replies to send, Complaints, New case (manual intake) |
| | Incidents `/incidents` | Incident list with next action and recovery evidence, response actions |
| | Releases `/releases` | Current release per target, history, rollback eligibility, `#<release id>` anchors |
| | Decisions `/decisions` | Approve and reject with note, exact action and evidence, proposed policies (simulate, approve), history; `#<decision id>` anchors |
| Team | Departments `/departments` | State, reason, queue, budget, open, ask the advisor |
| | Department `/departments/:id` | Tabs: Overview, Work (retry, cancel), Team, Conversation, Setup (schedules, permissions, event subscriptions); pause and resume; advisor chat beside the content |
| | Agents `/agents` | State filter, department filter, pause and resume role; Workers and models tab |
| | Agent `/agents/:id` | State, assignment, retry blocked task, tasks (retry, cancel), profile, permissions and technical details, activity, ask the advisor, pause role |
| Conversations | `/conversations[?d=]` | Thread list, thread, composer, command confirm, advisor retry, drafts, department context |
| Insights | Finance `/finance` | Tabs: Overview (materiality form), Forecast, Reconciliation (bank CSV import), Expenses, Valuation |
| | Growth `/growth` | Tabs: Campaigns, Content calendar, Leads |
| | Compliance `/compliance` | Tabs: Obligations, Source changes, Policy documents, Decisions |
| | Knowledge `/knowledge` | Versions and review dates |
| Settings | `/settings` | Landing list keeps the old anchors (`#emergency`, `#budgets`, `#integrations`, `#routing`, `#policies`, `#schedules`, `#people`); tabs: Controls and budgets (global pause, budget, concurrency, materiality), Integrations (pause, resume), Model routing, Policies (simulate), Schedules, People |
| | Audit `/audit` | Filters, CSV export |
| Everywhere | | Command menu and search, inspector drawer with full-page link, confirmations, CSRF, flash toasts, theme, live status, role masking of restricted data |

Removed on purpose: the per-room "focus" button on the office (the room name opens the department) and the Services panel on Headquarters (replaced by the Integrations figure; failing integrations appear in the attention list).

Role navigation (tested): founder sees all six; accountant sees Headquarters, Insights (Finance) and Settings (Audit); legal sees Headquarters and Insights (Compliance, Knowledge); viewer sees Headquarters.

## Before and after

Page height at 1440 px, same data:

| Page | Before | After |
|---|---|---|
| Settings | 5,103 px | 900 px landing, one category per tab |
| Finance | 2,951 px | 1,080 px |
| Engineering | 2,170 px | 1,075 px |
| Headquarters | 2,103 px | 1,756 px |
| Work | 1,548 px | 1,452 px |
| Team (agents) | 3,516 px | 3,502 px, now sorted with blocked and active agents first and filterable by state |
| Case | 1,392 px | 1,595 px: taller because linked work and figures were added above the timeline; technical records are collapsed |
| Department | 1,067 px | 1,229 px |

Steps for the brief's tasks (clicks from Headquarters):

| Task | Before | After |
|---|---|---|
| Highest-priority blocker and its next action | 1; list ordered decisions first | 1; list ordered by urgency, named in the page sentence, primary button on the first item |
| Agent's assignment, then its advisor | 2 | 2; assignment of active agents is also readable in the room without a click |
| Support issue into engineering and its outcome | 4 or more, with scrolling to a handoffs table and opening raw JSON | 2; outcome shown in "Linked work" at the top of the support case |
| Understand spend and open the evidence | AI spend was not on Finance; per-department figures only on Departments | 1 for spend by department on Finance; 2 to the department's work |
| Locate a policy, integration or schedule | 2 plus scrolling a 5,100 px page | 2, or command menu then Enter |
| Live update while composing | Kept | Kept (draft, focus and scroll verified) |

## Verification

- `pnpm lint`: clean.
- `pnpm test`: 47 pass, 1 fail. The failure is `docker sandbox` in `test/security.test.ts`, which needs the Docker daemon; it was not running on this machine.
- Five tests added in `test/server.test.ts`: role landing targets, Conversations access and composer, Settings anchors and tab actions with the budget in dollars, finance import redirect and tabs, attention count and badges.
- Browser checks (Playwright, headless Chromium, 24 assertions, all pass): the six tasks above, inspector focus return and Back, filter persistence and Clear, rail collapse, old settings anchor redirect, seat keyboard navigation, no page errors.
- Rendered and inspected at 1440, 1024 and 390 px in light and dark, plus an empty database with a silent supervisor.
- Impeccable detector: no anti-patterns.
- Acceptance tests (`pnpm acceptance`) were not run; they exercise workers, not the dashboard.

## Reviews

- **Codex, plan:** six findings, all addressed (role landing targets, a real `/conversations` route, settings anchors kept, finance redirect to the tab, Decisions and Incidents badges, checklist additions).
- **Codex, screens:** ten findings; eight applied (agent avatars on room lines, Working filter matches the Working figure, blocker text wraps, mobile tab fade and scroll-into-view, approval rows state the exact commands and scope, forecast labelled as placeholder, spend bars link to departments, attention order stated). Two declined: moving "Ask the advisor" into every room header, and 44 px targets on desktop.
- **Codex, final diff** and **Impeccable finish review:** see the end of this file.

## Limitations

- No real long-title or many-agent stress data beyond the 50 seeded agents; rooms wrap seats and truncate lines, but 100+ agents in one department was not rendered.
- The forecast chart shows one scenario because only one is recorded; no uncertainty band is drawn.
- Conversations has no unread state, because none is recorded.
- Filter memory and the collapsed rail are per browser (localStorage).
- Dark theme was inspected on Headquarters, Finance, Engineering and the board only.

## Follow-up: OPS-UI-03 and OPS-UI-04

The finish review found OPS-UI-02 was mostly a re-skin. OPS-UI-03 and 04 changed layout: separate stat cards with a card title and hairline, a 28 px title and 36 px figures, Headquarters opening on a Departments table (Office floor plan is a toggle), Work as a table with summary cards, Team as agent cards with idle agents collapsed, a two-column department page, Finance with chart beside spend and a highlighted exceptions card, Settings as cards, Engineering as a proportional pipeline bar, and real 7-day change pills on AI spend and cases opened. Screenshots in `after/` were regenerated from the final build (1440, 1024, 390; dark for Headquarters, Engineering, Finance and the board). Not built: a Finance range toggle (only the 13-week forecast exists).
