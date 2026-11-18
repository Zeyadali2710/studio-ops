# Existing-feature preservation matrix

Legacy URLs are unchanged and still render the real screens. Destination = where the new sidebar leads to the same capability.

| Existing route / feature | New destination | Equivalent today |
|---|---|---|
| `/overview` HQ, office, activity | Headquarters | yes (unchanged) |
| `/decisions` approve/reject, policy activate/simulate | Needs Your Attention → Approvals (and `/decisions`) | yes (same component) |
| `/incidents` | Needs Your Attention → Incidents; Reliability → Incidents link | yes |
| `/work`, `/work/:id` case assign/reject/approve/link/close/erase | Engineering → Work Board link; Needs Your Attention → Blocked Work | yes |
| `/engineering` plan, approve-all-dependency | Engineering tabs link | yes |
| `/releases` | Engineering → Releases link | yes |
| `/support` intake | Customer Experience → Inbox/Tickets link | yes |
| `/finance` materiality, assumptions, bank import, Stripe sync | Finance tabs link | yes |
| `/growth`, `/compliance`, `/knowledge` | Marketing/Sales, Legal & Compliance, Knowledge & Quality tab links | yes |
| `/agents`, `/agents/:id`, worker and model health | AI Workforce → Employees, Capacity | yes |
| `/conversations`, department chat, command confirm | Department → Advisor tab; AI Workforce | yes (chat panel same) |
| `/departments`, `/departments/:id` pause/resume, queue, team, setup | Department destination (legacy tabs `queue`/`team`/`setup` still routable) | yes |
| `/settings` budgets, concurrency, integrations, routing, schedules, people, emergency pause | Settings; AI Workforce → Models & Permissions | yes |
| `/audit`, `/audit.csv` | Audit History | yes |
| Command menu, `/search.json` | Command menu now lists all department tabs | yes |
| SSE live regions, flash toasts, theme toggle | unchanged; default theme is now dark | yes |
| Role masking (accountant, legal, viewer) | Rail items they cannot open are removed; Finance, Legal & Compliance and Knowledge & Quality link to their existing screens | yes |

Not verified at runtime: this machine has no Postgres, so the DB-backed test suite and the live app have not been run on this branch (G-ENV-1).
