# Backend-gap register

Links each UI capability to its contract, the backend gap, an acceptance test id (steps in ACCEPTANCE.md) and status. Rows from earlier sessions and other agents are kept. Status values: `todo`, `in progress (backend chunk)` (owned by a backend agent; the lead sets the final status after verification), `ext` (needs an external account or decision), `demo only`, `defect`, `done`. Backend chunk ownership: migrations 010-019 engineering/reliability/security, 020-029 finance/executive/support/complaints, 030-039 compliance/growth/sales/product/knowledge. Contract file column names the zod file in `src/contracts/` (see CONTRACTS.md for what exists).

## Environment and cross-cutting

| ID | UI capability | Contract | Gap | Acceptance | Status |
|---|---|---|---|---|---|
| G-ENV-1 | Run the rendered product locally | none | No Docker daemon or Postgres on this machine | F5, F13 | ext: start Docker Desktop (`docker compose up -d`) or give `OPS_TEST_DATABASE_URL` |
| G-ENV-2 | Impeccable and Taste skills | none | Not installed | A3 | ext: install, or accept `design-skills:*` substitution |
| G-NAV-1 | Notifications link to the exact record | `attention.item` | Count exists; per-item feed not built | F13 | todo |
| G-WF-1 | Workforce capacity and model/permission editing | `workforce.*` | No write endpoints for routing or permissions; Models & Permissions is read-only | F10 | todo |
| G-DEP-* | Per-tab department data | `dept.<id>.<tab>` | Added row by row as each screen lands (SITEMAP.md) | F3, F5 | todo |
| G-ENG-1 | Delivery timeline (dated plans, dependencies, move) | `contracts/gantt.ts` | No planning records with dates; moves have no command | F5 | demo only; Pass B: planning tables + move command (see GAP-ENG-1) |
| G-STATE-1 | Per-panel loading, error, stale, restricted, partial states (E21) | `envelope.state` | Only empty and awaiting-backend are per-panel; a failed query fails the page; staleness only on HQ floor and live indicator | F6, F11, F15 | todo |
| G-CON-1 | Uniform response envelope (`state`, `source`, `asOf`) | all `src/contracts/*.ts` | Only `GanttResponse` has it; others are command inputs and row types | F6 | todo |
| G-CON-2 | Filter, sort, cursor pagination | list contracts | Lists are hard `LIMIT`ed in SQL, no cursor, few filters in URL | F13 | todo |
| G-BUG-1 | Reliability > Backups & Recovery | none | Code defect: module checks slug `backups-recovery`, nav slug is `backups-and-recovery`; tab shows generic awaiting panel | F1, F3 | defect (fix in `src/depts/reliability.ts` when owner next edits) |
| G-ADV-1 | Dedicated Advisor tab per department | `conversation.thread` | Advisor tab renders the generic overview body plus the docked chat | F4 | todo |
| G-DRW-1 | Drawer for agents, decisions, integrations, services, obligations, chart anomalies; wide mode; chart-selection carry-over | `drawer.record` | Five tabs built for cases; decision, department, policy and chart records landing in `src/records.ts` (unverified); agent, integration, service, obligation records and wide mode not built; chart selection not yet carried by dept charts | F4, F11 | in progress (drawer/shell agent) |
| G-CNV-1 | Per-record conversation threads | `conversation.thread` | Threads are per department (`chat_messages.department`); no record key | F4 | todo |
| G-APR-1 | Show execution stage of an approved decision | `approvals.execution` | Approvals screen stops at "approved"; work-order status and audit evidence not shown | F9 | todo |
| G-APR-2 | Revoke a standing policy; label one-time vs standing | `approvals.decision` | Retire route added (migration-free); needs lead verification | F9 | done-unverified |
| G-AUD-1 | Audit date range, pagination beyond 300 | `audit.list` | 300-row cap, no date filter | F12 | todo |
| G-LNK-1 | Explicit review step in ticket-to-release chain | `record.ref` | Review is visible only as case events | F7 | todo |
| G-LNK-2 | Obligation to policy to implementation evidence edges | `record.ref` | Evidence is free text on `obligations`; no typed edge | F2, F12 | todo |
| G-LNK-3 | Audit when a restricted record is opened by traversal | `record.ref` | `record.opened` audit not written | F12 | todo |

## Department capability gaps (reported by department agents)

| ID | UI capability | Contract | Gap | Acceptance | Status |
|---|---|---|---|---|---|
| GAP-ENG-1 | Engineering Roadmap and Overview Gantt: dated delivery plan, milestones, dependencies, move | `gantt.ts`, `engineering.ts` (`CreatePlanItem`, `MilestoneRow`) | No dated delivery plan or milestones in production; Gantt is demo-only | F3, F5, F7 | in progress (backend chunk, migration 010) |
| GAP-ENG-2 | Reviews and Releases: diffs, pull requests, build and test results | `engineering.ts` (`CodeChangeRow`, `BuildRunRow`) | Diffs, PR links, build and test pass rates not stored | F7 | in progress (backend chunk, migration 010) |
| GAP-ENG-3 | Next release and release calendar | `engineering.ts` (`MilestoneRow.releaseId`) | No release schedule; only latest recorded release | F7 | in progress (backend chunk, migration 010) |
| GAP-REL-1 | Reliability service health, Performance charts | `reliability.ts` (`ProbeSample`, `ProbeSummary`) | No service metrics or probes; customer-facing services "Not monitored" | F3, F15 | in progress (backend chunk, migration 011) |
| GAP-REL-2 | Scheduled maintenance | `reliability.ts` | No maintenance windows | F3 | in progress (backend chunk, migration 011) |
| GAP-REL-3 | Backups and recovery inventory, RTO/RPO | `reliability.ts` (`BackupSummary`) | No backup inventory or recovery targets (also G-BUG-1 hides the tab) | F3, F15 | in progress (backend chunk, migration 011) |
| GAP-REL-4 | Runbooks | `reliability.ts` (`RunbookRequest`) | No runbook entity (today knowledge slug match) | F3 | in progress (backend chunk, migration 011) |
| GAP-SEC-1 | Security threat timeline, scanners connected | `security.ts` | No scanner or threat records | F3, F15 | in progress (backend chunk, migration 012) |
| GAP-SEC-2 | Dependencies and vulnerabilities | `security.ts` (`VulnRow`) | No dependency or vulnerability table | F3 | in progress (backend chunk, migration 012) |
| GAP-SEC-3 | Access reviews | `security.ts` (`AccessReviewCmd`, `ReviewRow`) | No access-review records | F3, F12 | in progress (backend chunk, migration 012) |
| GAP-SEC-4 | Risk by area/system | `security.ts` (`FindingRow`) | No area or system column on cases (area is `data.area`) | F3 | in progress (backend chunk, migration 012) |
| GAP-FIN-1 | Actual cash | `finance.ts` (`BankBalanceInput`) | No bank balance (bank CSVs carry movements only) | F8 | in progress (backend chunk, migration 020) |
| GAP-FIN-2 | Actual platform revenue | `finance.ts` (`RevenueInput`) | Revenue shown is forecast only | F8 | in progress (backend chunk, migration 020) |
| GAP-FIN-3 | Upcoming and scheduled expenses | `finance.ts` (`ScheduledExpenseInput`) | No scheduled expenses | F8 | in progress (backend chunk, migration 020) |
| GAP-FIN-4 | Named forecast scenarios (Base, Conservative, Optimistic) | `finance.ts` (`ScenarioInput`) | One assumption set per version | F8 | in progress (backend chunk, migration 020) |
| GAP-FIN-5 | Exception evidence and assignment | `finance.ts` (`AddEvidenceInput`, `AssignExceptionInput`) | Cannot attach evidence or assign an owner | F8 | in progress (backend chunk, migration 020) |
| GAP-FIN-6 | Valuation history and sensitivity | `finance.ts` (`ValuationInput`) | One scenario per run, no dated history | F8 | in progress (backend chunk, migration 020) |
| GAP-FIN-7 | Report exports | `finance.ts` (`ExportInput`) | No CSV or PDF export | F8 | in progress (backend chunk, migration 020) |
| GAP-EXEC-1 | Objectives: dates, milestones, dependencies, progress | `executive.ts` (not yet present) | No objective dates, milestones, dependencies or percent complete | F3 | in progress (backend chunk, migration 021) |
| GAP-EXEC-2 | Briefings | `executive.ts` (not yet present) | Briefings are not stored | F3 | in progress (backend chunk, migration 021) |
| GAP-CX-1 | Satisfaction, ticket SLA by priority, article analytics | `support.ts` (not yet present) | No CSAT, no per-priority SLA, no article analytics, no reopen event | F3 | in progress (backend chunk, migration 022) |
| GAP-CMP-1 | Acknowledged state, category, dispute sync | `complaints.ts` (not yet present) | No acknowledged complaint state or category; processor disputes not synced | F3, F8 | in progress (backend chunk, migration 022) |
| GAP-CMP-OBL-1 | Compliance reviews, privacy case log, document register and versions | `compliance.ts` | Per-document access grants and typed obligation-policy links not recorded | F2, F12 | in progress (backend chunk, migration 034) |
| GAP-MKT-1 | Creative assets, channel analytics, attribution, audience definition | `growth.ts` | None stored; Analytics shows Awaiting backend | F3 | in progress (backend chunk, migration 030) |
| GAP-SAL-1 | Deal value, stage history, onboarding checklist, account interaction log | `sales.ts` | No deal value, stage history, checklist or interaction log | F3 | in progress (backend chunk, migration 031) |
| GAP-PRD-1 | Experiments, design assets, design reviews | `product.ts` | No experiment, design-asset or design-review tables | F3 | in progress (backend chunk, migration 032) |
| GAP-KNO-1 | Knowledge department tags, stored evaluation history | `knowledge.ts` | Departments are derived from slug; only the latest scorecard is stored | F3 | in progress (backend chunk, migration 033) |
| G-ENG-1b | Delivery plan, milestones, move command (live) | `contracts/gantt.ts`, `contracts/engineering.ts` | Tables and `movePlanItem` live (migration 010); nothing creates plan items from cases yet, only `createPlanItem` (service, no UI form) | F5 | done (Backend A); ext: none. Follow-up: UI form or planner that writes plan items |
| G-ENG-2 | PRs, diff stats, build and test runs | `contracts/engineering.ts` | `code_changes` and `build_runs` exist; smoke rows backfilled from releases. Nothing writes PR rows or CI build/test results | F5 | ext: GitHub PR/check-run ingestion (existing GitHub token) to write `code_changes` and `build_runs`; diff bodies are intentionally not stored |
| G-REL-1 | Service probes, uptime and latency | `contracts/reliability.ts` | `service_probes` + `service_metrics` + `recordProbeSample` live (migration 011); no prober runs | F5 | ext: a prober (e.g. Uptime Kuma or a scheduled http check) and probe rows naming real targets |
| G-REL-2 | Maintenance windows, backup inventory, restore exercises, runbooks | `contracts/reliability.ts` | Tables live; empty until recorded. Runbook run request opens a founder decision only, no executor | F5 | ext: backup job reporting into `backups`; runbook executor per step |
| G-SEC-1 | Scanner findings, vulnerability table, access reviews | `contracts/security.ts` | Tables, status command and access-review command live (migration 012); empty until a scanner or reviewer records | F5 | ext: dependency scanner (e.g. npm audit / GitHub advisories) and a security scanner writing `security_findings` / `vulnerabilities` |
| G-SEC-2 | Area/system column on cases | none | Still read from `cases.data->>'area'`/`'system'`; `cases` is core and not changed here | F5 | todo: promote to real columns in a core migration |
| G-MKT-1 | Creative assets with approval state | `contracts/growth.ts` | `creative_assets` + approve/reject API (decision only, never publishes) | F5 | live (migration 030) |
| G-MKT-2 | Channel analytics (reach, impressions, engagement) | `channel_connections`, `channel_metrics` | Tables and refusal rules exist; values stay null | F5 | ext: social needs a connected business account on the chosen platform plus `SOCIAL_TOKEN` (analytics read scope); email needs `RESEND_API_KEY` with delivery/open/click events; search needs a verified Search Console property plus `GSC_SERVICE_ACCOUNT`. A sync job that calls `recordChannelMetric` is not written (no provider) |
| G-MKT-3 | Campaign attribution, audience definition | `campaign_attribution`, `audiences` | Evidence-backed outcomes; audience size computed with consent and suppression | F5 | live (migration 030). Tracked-link/promo capture on the Studio side is not built; entries are recorded by a human or agent with stated evidence |
| G-SAL-1 | Deal value, stage history, onboarding checklist, account interaction log | `contracts/sales.ts` | `deals`, `deal_stage_history`, `onboarding_*`, `account_interactions` | F5 | live (migration 031). Salon bookings/plan/revenue still not linked (Studio salon account is not read by Ops) |
| G-PRD-1 | Experiments, design assets, design reviews | `contracts/product.ts` | Experiment sufficiency rule enforced in service and CHECK constraint | F5 | live (migration 032). Effort and revenue impact still not recorded |
| G-KNW-1 | Department tags, evaluation run history | `contracts/knowledge.ts` | `knowledge_department_tags`, `evaluation_runs` | F5 | live (migration 033). The weekly scheduled run is not wired: call `runAndRecordEvaluation` from a schedule with key `weekly:<ISO week>` |
| G-CMP-1 | Review decisions, privacy case log, document register | `contracts/compliance.ts` | `compliance_reviews`(+decisions), `privacy_case_log` (founder only), `document_register`(+versions, access class) | F5 | live (migration 034). Per-person document access grants are not recorded (four access classes only) |
| G-FIN-1 | Actual cash balance | `finance/overview` | `bank_balances` (020): typed from a statement, Unverified until a named person verifies | F5 | live (manual); ext: bank feed provider (e.g. Basiq or Plaid, read-only) for automatic balances |
| G-FIN-2 | Platform revenue vs booking value (GMV) vs liabilities | `finance/overview`, `v_money_monthly` | `revenue_recognition`, `liabilities`, de-duplicated monthly view (020) | F5 | live; commission actuals are entered with evidence (no Stripe application-fee sync yet) |
| G-FIN-3 | Scheduled and upcoming expenses | `finance/scheduled-expense`, `finance/upcoming` | `scheduled_expenses` with recurrence expansion (020) | F5 | live |
| G-FIN-4 | Named scenarios Base/Conservative/Optimistic | `finance/scenario` | `forecast_scenarios` versioned, frozen assumptions and result, reproducibility check (020) | F5 | live |
| G-FIN-5 | Valuation history | `finance/valuation` | `valuation_history`, two rows per run (revenue multiple, DCF) (020) | F5 | live; multiples remain placeholders until comparables are sourced |
| G-FIN-6 | Exception evidence and assignment | `finance/exception/*` | `exception_assignments`, `exception_evidence` (020) | F5 | live |
| G-FIN-7 | Report exports | `finance/export` | `report_exports` + CSV in the artifact store (020) | F5 | live (CSV); PDF not built |
| G-EXE-1 | Objective dates, milestones, dependencies | `executive/*` | `objectives.target_date/progress_pct`, `objective_milestones`, `objective_dependencies` (021) | F5 | live |
| G-EXE-2 | Stored daily and weekly briefings | `executive/briefing` | `briefings`, deterministic counts, one per kind and day (021) | F5 | live; no model-written narrative |
| G-CX-1 | Ticket SLA policy | `support/sla-policy`, `support/sla` | `ticket_sla_policies` (022), no defaults seeded | F5 | live; founder must set targets |
| G-CX-2 | CSAT | `support/csat` | `csat_responses` (022), manual entry | F5 | live (manual); ext: outbound email sender and signed rating links to survey customers |
| G-CX-3 | Article analytics | `support/article-stats` | `help_article_stats` (022), per article-day totals | F5 | live (entered); ext: customer apps must report views and ratings |
| G-CO-1 | Complaint acknowledged state and category | `complaints/acknowledge`, `complaints/categorise` | `complaint_state` (022); acknowledging sends nothing | F5 | live |
| G-CO-2 | Dispute sync | `complaints/sync-disputes` | `complaint_disputes` (022), read-only Stripe GET /v1/disputes | F5 | live when `STRIPE_RESTRICTED_KEY` has dispute read access; otherwise shows integration not connected |
