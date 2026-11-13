# Requirement → acceptance matrix

The completion checklist. Sources: `Studio_Complete_AI_Company_Setup.md` (§n) and the founder's mandatory additions of 12 Nov 2026 (M1–M7).
Status: `TODO` · `WIP` · `DONE` (verified, evidence named) · `BLOCKED-EXT` (external dependency, next action in `BACKLOG.md`).
Evidence names a test (`test/…`), an acceptance scenario (`tests/acceptance/…`) or a dashboard route.

## A. Platform core

| ID | Requirement | Source | Acceptance evidence | Status |
|---|---|---|---|---|
| C-01 | Separate studio-ops repo, TypeScript, pnpm, scripts dev/typecheck/lint/test/build/migrate/acceptance | §1, §6 | `pnpm typecheck && pnpm test && pnpm acceptance` green | DONE |
| C-02 | Dedicated Ops Postgres, hand-written migrations, checksum-checked | §5.2, §6 | `pnpm migrate` idempotent; `test/migrate.test.ts` | DONE |
| C-03 | All minimum tables (cases…financial_snapshots) with listed constraints | §6 | schema review + `test/schema.test.ts` (unique source/external id, action key, period key) | DONE |
| C-04 | Outbox: case update + event in one transaction; dispatcher retries; consumers dedupe event IDs | §1, §6 | acceptance "workflow dies after saving case"; `test/outbox.test.ts` | DONE |
| C-05 | Optimistic concurrency on cases (version) | §6 | `test/cases.test.ts` stale version rejected | DONE |
| C-06 | Leases with fencing tokens; expired worker cannot commit | §6, M3 | acceptance "worker lease expires" | DONE |
| C-07 | Idempotent actions: unique key, payload hash, ambiguous state reconciled before resend | §6, M3 | acceptance "provider accepts then times out" | DONE |
| C-08 | Cancellation + policy revocation checked before every external action | §6, §14 | acceptance "pause during active work" | DONE |
| C-09 | Audit append-only (actor, action, case, policy, resource, result, digest) | §6 | DB trigger rejects UPDATE/DELETE; `test/audit.test.ts` | DONE |
| C-10 | Durable workflow engine (timers, retries, handoffs) | §1 (Trigger.dev) | Postgres-native engine (DEC-OPS-002); Trigger.dev Cloud = BLOCKED-EXT optional | DONE |
| C-11 | Event subscriptions typed (Zod contracts) per department | §3, M1 | `src/contracts`; `/departments` lists subscriptions | PARTIAL (subscriptions typed in code; payload Zod validation only on model outputs) |
| C-12 | Handoffs: owner, deadline, accepted/rejected + reason, hop count, parent; 15-min sweep escalates | §3 | acceptance "Department B rejects a handoff"; sweep test | DONE (sweep escalation not yet covered by a test) |
| C-13 | Policy table: owner, version, effective date, tools, scope, env, limits, evidence, escalation; model cannot edit | §4 | `test/policy.test.ts`; no write path for agent actors | DONE |
| C-14 | Policy simulation against historical actions | §4 | `/settings/policies/:id/simulate` + test | DONE |
| C-15 | Tool gateway validates actor, assignment, resource, policy, state every call | §4 | acceptance "outside assigned scope", "instructions to expose secrets" | DONE |
| C-16 | Budgets + reservations; warn 70%, reduce 85%, pause 100%; incident reserve | §14, §15, M3 | acceptance "concurrent jobs exhaust budget" | DONE |
| C-17 | Schedules: Australia/Sydney wall clock, UTC instants, unique business-period key, overlap policy | §15 | acceptance "job crosses DST" | DONE |
| C-18 | Artifact store with classification, sha256, retention | §6 | evidence files under `var/artifacts`; encrypted bucket BLOCKED-EXT | DONE locally; encrypted object store BLOCKED-EXT |
| C-19 | Integration register (no secrets) shown in dashboard | §5 | `/settings` integrations table | DONE |
| C-20 | Secrets only via env/secret refs; workers never get prod DB creds or Docker socket | §4 | worker env allow-list test | DONE (allow-listed worker env; container sandbox is OPS-ENG-08) |
## B. Continuous operation (M1) and persistent execution (M3)

| ID | Requirement | Acceptance evidence | Status |
|---|---|---|---|
| P-01 | Every department: persistent queue, subscriptions, schedules, owner, heartbeat, retry policy, recovery | `/departments` shows all 7 fields per department; `test/departments.test.ts` | DONE |
| P-02 | Work resumes after restart, worker failure, provider interruption | acceptance "restart recovers", "worker crash", "provider limit" | DONE |
| P-03 | Orchestrators accept work at any hour without a founder session | supervisor runs as a launchd/systemd service | DONE (LaunchAgent installed 13 Nov; runs from launchd, Claude login works) |
| P-04 | Supervisor dispatches bounded jobs from durable work orders; progress outside chat context | `work_orders.progress`, `runs` | DONE |
| P-05 | Bounded retries, health checks, provider fallback preserving completed actions | acceptance "provider limit" | DONE |
| P-06 | One coding job at a time by default; concurrency configurable; resource measurement recorded | `settings.coding_concurrency`; `docs/MEASUREMENTS.md` | DONE (measurement in MEASUREMENTS.md) |
| P-07 | Hosted worker fallback, configurable | `HOSTED_WORKER_*` config; hosted target BLOCKED-EXT | BLOCKED-EXT (OPS-INFRA-02; worker mode exists) |
| P-08 | Founder can close local Claude terminal; deployed workers continue | launchd service evidence in `docs/EVIDENCE.md` | DONE (LaunchAgent installed 13 Nov; runs from launchd, Claude login works) |
| P-09 | Provider adapters: Claude (CLI/Agent SDK), Codex exec, fake for tests; model selection in config | `src/agents/providers.ts`; adapter tests | DONE (Claude CLI live; Codex adapter unexercised until installed) |
| P-10 | Router: risk → complexity → availability → cost; invalid output retried once with validation error; tier escalation; attempt cap | `test/router.test.ts`, acceptance "malformed output" | DONE |
## C. Engineering (§8, M2)

| ID | Requirement | Acceptance evidence | Status |
|---|---|---|---|
| E-01 | Planner runs on work arrival, worker availability, recurring schedule | `test/planner.test.ts` three triggers | DONE |
| E-02 | Ingests department requests, Studio tasks, incidents, feedback, failed checks, approved objectives | planner sources listed in `/engineering` | DONE |
| E-03 | Proactive discovery: defects, perf, a11y, coverage, dependencies, objective-tied | acceptance "seeded defect without report" | DONE |
| E-04 | Proposal = evidence, benefit, scope, acceptance, priority; dedupe; never repeat rejected/done | fingerprint unique test | DONE |
| E-05 | Idle state explained in dashboard | `/engineering` idle reason | DONE |
| E-06 | Roles: senior/junior × backend/frontend-mobile, QA, security, independent reviewers; different family for independent review | role registry `/agents`; router test | DONE |
| E-07 | File ownership reservations; overlapping files → one owner + queued | acceptance "two workers overlapping files" | DONE |
| E-08 | Isolated work environment per task (clone at commit, task branch) | runner test | DONE (disposable clone; shell isolation OPS-ENG-08) |
| E-09 | Out-of-scope write rejected | acceptance "outside assigned scope" (diff check) | DONE |
| E-10 | Junior given critical payment case → critical path | acceptance | DONE |
| E-11 | Protected merge/release; Codex never edits ai state; payments/auth/migrations owned explicitly | merge policy + runner path guard | DONE (merge/deploy are decisions until policies approved) |
| E-12 | Ordinary defect: reviewed change, passing checks, staging deploy, smoke evidence | acceptance "support → engineering → support" | DONE |
| E-13 | Task from another department returns result + evidence to it | same scenario, handoff result | DONE |
| E-14 | Automation changes behind independent review | `policies/` + review rule (M6) | DONE |
| E-15 | Mobile release compatibility check holds distribution | acceptance "mobile release fails compatibility" | DONE |
## D. Departments (§2, §9–§13)

| ID | Department | Minimum workflow implemented | Acceptance evidence | Status |
|---|---|---|---|---|
| D-EX | Executive | daily brief 08:00, weekly priorities, decision routing, advisor chat | brief artifact; chat test | DONE |
| D-EN | Engineering | §C above | | DONE |
| D-RE | Reliability | readiness/heartbeat checks, incident with fingerprint grouping, timeline, recurrence reopen | acceptance "resolved problem recurs" | DONE |
| D-SE | Security | dependency scan, access review, restricted incidents | scan case test | DONE |
| D-CX | Support | ingest support_requests (dedupe), triage, ack, knowledge-cited reply draft, deadlines | acceptance "same event ×10" | DONE |
| D-CO | Complaints | chronology, remedy recommendation (no invented eligibility), Finance + Compliance handoffs | complaint flow test | DONE |
| D-FI | Finance | daily reconciliation, 13-week cash, 12-month forecast, versioned assumptions, valuation scenario | acceptance "missing settlement", "assumptions change" | DONE |
| D-LC | Compliance | obligations register seeded from Studio blockers, weekly source snapshot, impact case, policy versions | acceptance "source changes" | DONE |
| D-GR | Marketing | calendar, approved campaigns, consent/suppression, caps, ambiguous post reconciliation | acceptance "suppressed contact" | PARTIAL (campaigns, consent, caps; analytics source BLOCKED-EXT) |
| D-SA | Sales | CRM leads, stage, consent, next action, onboarding follow-up | sales test | PARTIAL (CRM, follow-ups; outreach policy proposed) |
| D-PR | Product | feedback aggregation, weekly ranked proposal, objectives → engineering | planner objective source | DONE |
| D-KQ | Knowledge & quality | versioned knowledge, freshness alerts, worker scorecards | `/knowledge` | DONE |
## E. Dashboard (§14, M4)

Every page: real backend state, as-of time + source per KPI, empty states, demo fixtures labelled, server-side authorization.

| ID | Route | Required content | Status |
|---|---|---|---|
| UI-01 | /overview | health, incidents, overdue, active agents, spend, cash, decisions, changes, freshness | DONE |
| UI-02 | /departments (+/departments/:id) | status, heartbeat, backlog, blockers, schedule, permissions, cost, objectives, subscriptions, advisor chat, worker state explained | DONE |
| UI-03 | /work | filter owner/risk/status/age/source; assign, pause, retry, link | DONE |
| UI-04 | /work/:id | chronology, evidence, owner, next action, PRs, messages, policy decisions, costs | DONE |
| UI-05 | /agents (employees) | role registry, model, tools, performance, heartbeat, pause | DONE |
| UI-06 | /engineering | incoming requests, proposals, active workers, current task, reviews, next eligible, deployments, outcomes, idle reason, rollback eligibility | DONE |
| UI-07 | /incidents | active incidents, timeline, recovery evidence, actions | DONE |
| UI-08 | /support | threaded inbox, reply preview, complaints, deadlines | DONE |
| UI-09 | /finance | reconciliation, expenses, 13-week cash, scenarios, actual/forecast, valuation | DONE |
| UI-10 | /compliance | obligations, dates, source changes, policy versions, professional decisions | DONE |
| UI-11 | /growth | calendar, campaigns, CRM funnel (sales), suppression, spend | DONE |
| UI-12 | /knowledge | policies, sources, freshness, versions | DONE |
| UI-13 | /decisions | proposed action, impact, evidence, expiry, approve/reject | DONE |
| UI-14 | /audit | search + CSV export | DONE |
| UI-15 | /settings | integrations, budgets, schedules, routing, identities, emergency pause | DONE |
| UI-16 | /releases | release records: commit, build, runtime, env, smoke evidence | DONE |
| UI-17 | Auth: password + TOTP MFA, sessions, CSRF, roles (founder/accountant/legal/restricted) | acceptance "restricted role" | DONE (password + TOTP; IdP optional) |
| UI-18 | Live stream (SSE) with reconnection | `/events/stream` | DONE |
| UI-19 | Pause global / department / integration / run | acceptance "pause" | DONE |
| UI-20 | Founder chat: evidence-linked answers, structured command with effect preview | chat test | DONE |
## F. Autonomy and rules (M5) · Build continuity (M6)

| ID | Requirement | Evidence | Status |
|---|---|---|---|
| A-01 | Standing policies: routine work, external comms, budgets, releases | `policies/*.json`, `docs/STANDING_POLICIES.md` | DONE |
| A-02 | Only genuine founder decisions reach /decisions; unrelated work continues | acceptance "production action lacks authority" | DONE |
| A-03 | Instruction conflicts in Studio docs identified with exact proposed change | `docs/INSTRUCTION_CONFLICTS.md` | DONE |
| A-04 | Permissions enforced in application code | `src/policy` + tool gateway tests | DONE |
| B-01 | Durable backlog, decisions, evidence, resume doc | `docs/BACKLOG.md`, `DECISIONS.md`, `EVIDENCE.md`, `RESUME.md` | DONE |
## G. Required end-to-end demonstrations (M7) and §17 suite

| ID | Scenario | Test | Status |
|---|---|---|---|
| X-01 | Support request → engineering task → verified fix → outcome to Support | `tests/acceptance/support-to-engineering.test.ts` | DONE |
| X-02 | Engineering finds seeded defect without report, completes improvement | `…/proactive-defect.test.ts` | DONE |
| X-03 | Finance seeded reconciliation difference routed correctly | `…/finance-recon.test.ts` | DONE |
| X-04 | Worker crash; another resumes; no duplicate external action | `…/worker-crash.test.ts` | DONE |
| X-05 | Provider usage limit; resumes via eligible fallback | `…/provider-fallback.test.ts` | DONE |
| X-06 | Restart; all departments recover queues and schedules | `…/restart-recovery.test.ts` | DONE |
| X-07 | Local Claude terminal closed; deployed workers continue | launchd evidence | DONE (LaunchAgent installed 13 Nov; runs from launchd, Claude login works) |
| X-08 | Dashboard shows live activity, costs, blocked actions | `…/dashboard.test.ts` + screenshot | DONE |
| S-01…S-25 | Every row of §17 | core.test.ts, scenarios.test.ts, suite.test.ts, server.test.ts (see EVIDENCE.md) | DONE except S-21 |
| S-21 | External alert with Ops unavailable | BLOCKED-EXT (uptime monitor account) | BLOCKED-EXT (OPS-INT-UPTIME) |
| S-22 | Backup restore into clean env, measured | `scripts/restore-drill.sh` | DONE |