# Completion matrix (20 Nov 2026, commit 6be92dd, deployed on the homelab from `redesign-03`)

Status: **Live** = real data or real writes on the server. **Needs account** = code is done, an external credential or step is missing. **Not built** = no code.

| Capability | Status | Notes |
|---|---|---|
| Layout, nav, 12 departments, Attention, Workforce, HQ, Settings, Audit | Live | Full-width pages, light and dark |
| Approvals (single-use or 1/24/72 h time-boxed), policy retire | Live | Time-boxed only for exception approvals |
| Schedules: pause, resume, disable, reschedule | Live | Override survives restarts |
| Stop work without pausing a role | Live | Not revertible |
| Restricted mode per role; daily cost cap per role | Live | Cap blocks work until retried |
| Add tools to a role; routing edit | Live | Tools limited to those defined in `org.ts` |
| Reporting tree (reports-to), org chart | Live | Falls back to department membership |
| Objective start and target dates; roadmap bars | Live | Set from Executive > Objectives |
| HQ department tile filters | Live | `?dept=` kept in the URL |
| Finance KPI strip fails per tile | Live | |
| Service probes (dashboard health and ready), uptime | Live | Product services are not probed |
| Backup and restore-drill reporting | Live | `backup:report`, `restore:report` in the scripts |
| Dependency scan (98 findings on first run), secret scan | Live | Nightly; needs triage |
| GitHub PRs and check runs | Live | GitHub App credentials present |
| Search Console metrics | Live | Property `sc-domain:join-studios.com` |
| Stripe balance sync | Live | |
| Stripe disputes | Needs account | The restricted key cannot read disputes; add the dispute read permission |
| Commission actuals (application fees) | Live, empty | Writes nothing until a Connect account earns fees |
| CSAT survey emails and rating links | Needs account | Needs a public https `SURVEY_BASE_URL`, and the `support-csat` template approved in Knowledge |
| Bank statement import (CSV or OFX) | Live | Reconciliation tab |
| Bank feed provider | Not built | Use the import |
| Social analytics (`SOCIAL_TOKEN`) | Not built | No provider chosen |
| Resend open and click analytics | Not built | |
| tcp, heartbeat and manual probes; runbook execution | Not built | Runbook requests open a decision only |

Known follow-ups: stripe `application_fee` rows count as processor fees in `v_money_monthly`; work blocked by a role cap does not resume at midnight; bank withdrawals show as unexplained deposits in `reconcile()`; the `/agents/:id` page has no control buttons.

Tests: `tsc` clean; the suite is 260 tests, with only the 7 Windows-only engineering-scope and docker-sandbox failures plus one timing-flaky TOTP test (passes alone).
