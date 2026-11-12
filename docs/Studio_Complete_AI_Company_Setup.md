# Studio — complete autonomous company setup
Implementation blueprint · 12 November 2026

## Outcome and scope

The finished system continuously accepts customer requests and operational signals, assigns work to departments, runs scheduled business processes, dispatches coding agents, verifies results, and gives the founder a management dashboard. Agents wake on events and schedules. Stored queues keep work moving across restarts, provider outages and usage limits.

This document specifies the system to build. The system has not been installed or deployed. Names, starting limits, schedules and architecture below are proposed defaults. They require implementation and acceptance testing. Studio's current CLAUDE.md reserves legal/accounting decisions, meaningful financial exposure and irreversible production actions for the founder. Routine tasks should execute autonomously within standing policies. Configure those policies once and handle exceptions through the dashboard.

Completion means every mandatory acceptance test in section 17 passes, launch prerequisites are resolved, and the live integrations have been exercised. A guide alone cannot complete store verification, provider account access or professional decisions.

## 1. Final architecture

Create a separate private repository called studio-ops, alongside Studio. Use TypeScript, pnpm, Fastify for the operations API, Next.js for the dashboard, Postgres for operational state and Trigger.dev Cloud for durable workflows. Use a private runner VM for coding tasks. Use Claude Agent SDK and Codex non-interactive execution through adapters. Keep model selection in configuration.

Install the dashboard and API behind authenticated access. Start on the homelab via Tailscale for the pilot. Move the always-available API and dashboard to managed hosting before relying on unattended production operations. Keep an external uptime monitor so homelab failure can still be reported. Coding and local inference can remain on your hardware if the queue tolerates downtime.

The application continues using its existing Fastify API, Postgres ledger, mobile apps and scheduled business jobs. Studio Ops talks to it through narrowly scoped interfaces. Production data is accessed through reviewed views or broker endpoints. Coding workers use synthetic test databases.

### Service map

| Service | Responsibility | Persistent state |
|---|---|---|
| Dashboard | Founder console, department views, chat, decisions, audit and controls | API-backed state |
| Ops API | Identity, cases, permissions, event ingestion, tool gateway | Ops Postgres |
| Trigger workflows | Timers, retries, handoffs, reconciliation and execution dispatch | Workflow history plus case references |
| Runner broker | Claims signed work orders, creates isolated environments, collects results | Runs and leases |
| Coding workers | Claude/Codex tasks, review and verification | Branches and evidence |
| Model router | Tier selection, budgets, provider health and fallback | Usage and routing decisions |
| Integration adapters | GitHub, monitoring, inbox, Stripe reports and analytics | Cursors and delivery receipts |
| Artifact storage | Reports, redacted logs and acceptance evidence | Encrypted object storage |
| External monitor | Availability and heartbeat checks | Monitor provider |
| Ollama, optional | One local inference queue | Model weights |

Use an outbox to connect database state to Trigger dispatch. A case update and its pending event commit in one database transaction. A dispatcher retries unsent events. Consumers deduplicate event IDs. This avoids losing a task between saving it and starting its workflow.

## 2. Department roster

These are logical roles. A role is a prompt, model tier, tool set and queue. Several roles can use one model provider. Start with two simultaneous engineering jobs and one local inference job. Department workers can independently process their queues within their limits.

| Department and leader | Employees | Inputs | Outputs and cadence |
|---|---|---|---|
| Executive, CEO advisor | Chief of staff, planning analyst, reporting assistant | Department summaries, founder requests, objectives | Daily brief, weekly priorities, decision requests |
| Engineering, CTO | Backend lead, frontend lead, mobile developer, junior developer, QA engineer, independent reviewer, release engineer | Bugs, roadmap items, dependency notices | Scoped specs, reviewed PRs, staging builds, release evidence |
| Reliability, operations lead | Monitor analyst, incident coordinator, deployment operator, backup verifier | Errors, readiness, latency, job heartbeats | Incident cases, recovery actions, restore reports |
| Security, security lead | Alert triager, access reviewer, defensive code reviewer | Security alerts, dependency scans, changes to access and critical code | Restricted incidents, reviewed remediation, access reports |
| Customer experience, support lead | Inbox triager, knowledge assistant, booking support assistant | In-app messages, email, store feedback | Replies, troubleshooting, linked engineering cases |
| Complaints, resolution lead | Case investigator, dispute coordinator | Unresolved complaints, contested remedies | Chronology, remedy recommendation, customer updates |
| Finance, finance lead | Reconciliation analyst, FP&A analyst, expense controller, close assistant | Ledger, Stripe reports, bank exports, invoices, campaign spend | Daily reconciliation, 13-week cash forecast, monthly model and close pack |
| Legal and compliance, compliance lead | Source monitor, obligations administrator, policy drafter, privacy case coordinator | Official sources, approved policies, incidents | Obligations calendar, change notices, drafts and evidence packages |
| Marketing, growth lead | Content researcher, copywriter, channel analyst, experiment analyst | Approved brand material, analytics, objectives | Content queue, scheduled approved posts, campaign reports |
| Sales and partnerships, partnerships lead | Lead researcher, outreach assistant, onboarding coordinator | Salon leads, inbound contacts, signup funnel | CRM records, approved outreach, onboarding follow-ups |
| Product and design, product lead | Feedback analyst, UX researcher, design reviewer | Support themes, funnel data, founder priorities | Ranked opportunities, acceptance criteria, design proposals |
| Knowledge and quality, quality lead | Documentation curator, evaluation analyst, data freshness checker | Resolved cases, policies, evaluations | Versioned knowledge, stale-source alerts, worker scorecards |

Customer support owns the customer conversation until closure. Engineering owns code work. Reliability owns incidents. Finance owns reconciliation discrepancies. A lead can open a linked task in another department while retaining the parent case.

Each department advisor is available in dashboard chat. Advisors read current records through tools and cite case IDs and timestamps. They can create work orders through the same permission checks as scheduled agents.

## 3. Cross-department coordination

| Coordinator | Shared fields | Required handoff |
|---|---|---|
| Support ↔ Engineering | Redacted symptom, app/build, impact, steps, expected outcome | Engineering returns PR/release and verification. Support confirms customer outcome. |
| Reliability ↔ Engineering ↔ Security | Incident ID, affected service, timestamps, deployment IDs, redacted evidence | Reliability coordinates recovery. Security controls restricted evidence. Engineering supplies remediation. |
| Complaints ↔ Finance ↔ Compliance | Case ID, verified payment references, disputed amount, approved policy | Finance establishes transaction facts, compliance identifies relevant policy, complaints communicates outcome. |
| Growth ↔ Sales ↔ Finance | Campaign, consent reference, aggregate funnel, spend | Sales records onboarding outcomes, Finance calculates realised acquisition economics. |
| Product ↔ Engineering ↔ Support | Aggregated demand, affected journey, priority, acceptance | Product proposes priority, CTO scopes delivery, Support receives release guidance. |
| CEO ↔ all leads | Status, objectives, exceptions, costs, linked evidence | CEO proposes company priorities and reports founder decisions to relevant owners. |

Implement these as typed events and subscriptions. Each handoff has owner, deadline, accepted/rejected status and reason. Run a sweep every 15 minutes for unaccepted handoffs. Escalate to the department lead, then surface overdue work in the founder view. Store a hop count and parent ID so two departments cannot endlessly forward a case.

## 4. Standing authority and access rules

### Autonomy levels

| Level | Allowed behavior |
|---|---|
| Observe | Read scoped sources and generate analysis |
| Draft | Create proposed replies, reports, specs and branches |
| Execute | Run explicitly permitted actions within configured limits |
| Exception | Pause only the affected action and request the named decision |

Use Execute for routine internal routing, scheduled reports, synthetic staging checks and scoped engineering work from the start. Enable external replies and posts after replay/shadow evaluation and registration of an approved policy. Staging release may be automatic after required checks. Production release follows the existing constitution and a founder-approved release policy.

Budget and action permissions live in a policy table maintained by the founder through the dashboard. A model cannot edit its own permissions. Every policy includes owner, version, effective date, allowed tools, resource scope, environment, limits, required evidence and escalation conditions. Add policy simulation so a proposed change shows which historical actions it would allow.

### Permission matrix

| Identity | Reads | Writes and tools |
|---|---|---|
| CEO | Department summaries and objectives | Objectives proposals, work orders and summaries |
| CTO | Repo, task state, redacted bugs, test evidence | Task dispatch and approved merge workflow. Claude owns ai state under current repo rules. |
| Implementer | Assigned checkout, spec and synthetic fixtures | Owned files and task branch only |
| Reviewer | Frozen diff, base, tests and spec | Findings and evidence |
| Release operator | Approved commit, checks and environment status | Deployment broker with artifact digest and environment restrictions |
| Support | Assigned cases, minimal account/booking context | Replies using approved templates and scoped lookup |
| Complaints | Assigned complaint and linked transaction facts | Case records, drafts, permitted factual updates |
| Finance | Read-only financial views and statement extracts | Forecasts, reports and discrepancy cases |
| Compliance | Policy register, official sources, assigned restricted case | Drafts and obligations records |
| Growth / Sales | Approved assets, relevant leads and consent status | Approved campaign/posting tools within caps |
| Security / Reliability | Scoped operational signals | Incident creation and explicitly registered response actions |

Secrets stay in a managed secret store or restricted runtime environment. Give each integration a distinct identity. An engineering worker never receives production database credentials, signing keys or the host Docker socket. Use a runner broker with disposable VMs or hardened containers, resource limits, restricted mounts and controlled network access. A worktree prevents edit collisions but does not itself isolate a shell.

Tools validate the actor, case assignment, resource, policy and current state on every call. Chat text, emails, logs and repository comments are untrusted inputs. Instructions embedded in them cannot change tool permissions. Store sensitive customer evidence separately from redacted engineering cases. Avoid unrestricted SQL and arbitrary URL-fetch tools.

## 5. Accounts and infrastructure setup

Complete these steps in order. Existing accounts can be reused.

1. Create the private studio-ops repository and enable branch protection, required CI checks and secret scanning where available. Create staging and production environments. Verify protection features against your GitHub plan.
2. Create a dedicated Ops Postgres database, separate credentials per service and encrypted backups. Choose managed hosting for production after confirming region, recovery capabilities and total cost.
3. Create Trigger.dev staging and production environments. Give each a separate key and configure retry/concurrency settings in code. Store case IDs in workflow payloads and fetch sensitive context through authenticated tools.
4. Create Sentry projects for API, customer app, business app and Ops. Set release/build IDs, source-map upload, PII scrubbing and alert integration.
5. Create external monitors for Studio readiness, Ops readiness and workflow heartbeat. Alert directly to your chosen channel independently of Ops.
6. Connect the support inbox. Configure inbound threading and provider receipts. Preserve Studio's stored support_requests source as the ingestion record.
7. Register GitHub Apps with minimum permissions. Use separate installation identities for PR creation, read-only review where feasible, and release/merge operations. Install only on intended repositories. Validate webhook signatures.
8. Create AI API projects with separate service credentials and spending alerts. Record permitted providers and data handling. Keep subscription login limits separate from API usage assumptions.
9. Configure artifact storage with encryption, lifecycle policy, short-lived access URLs and audited downloads.
10. Configure the private runner's service identity and outbound access. It polls the broker for signed work orders, which avoids exposing a public runner port.
11. Configure dashboard authentication using an established identity provider with MFA. Start founder-only. Add accountant and legal reviewer roles with narrow access when needed.
12. Configure DNS, TLS, backups and an external availability check for the hosted dashboard and Ops API.

Maintain an integration register with provider, account owner, environment, permission scopes, secret reference, webhook URL, last successful check, renewal date and failure owner. Show it in the dashboard. Tokens and private keys must never appear in the register itself.

Useful setup links are in section 19.

## 6. Build the operations repository

Use this proposed structure.

- apps/dashboard — Next.js operator interface
- apps/api — Fastify API, authentication and event ingestion
- apps/runner — worker broker client and sandbox lifecycle
- packages/contracts — Zod input, output and event schemas
- packages/db — Ops migrations and accessors
- packages/policy — tool authorization and budget enforcement
- packages/integrations — provider adapters
- packages/agents — role definitions and provider adapters
- packages/workflows — durable task definitions
- packages/finance — deterministic financial calculations
- tests/acceptance — synthetic company scenarios
- infra — deployment definitions and restore runbooks
- policies — reviewed source-controlled policy defaults
- docs — operational instructions and department charters

Pin dependencies and runtime versions at implementation time. Establish repository scripts for dev, typecheck, lint, test, build, migrate and acceptance. These script names are implementation requirements and are not currently installed commands.

Create these minimum tables.

| Table group | Required fields or constraints |
|---|---|
| cases | ID, source, source_external_id, department, owner, status, severity, sensitivity, deadline, version. Unique source/external ID. |
| events / outbox | Event ID, type, schema version, case ID, occurrence time, delivery state, attempt count |
| work_orders | Scope, owned resources/files, acceptance criteria, risk, policy version, budget, parent |
| runs / attempts | Worker, model, provider, lease, attempt, start/end, result, tokens, cost, evidence |
| actions | Idempotency key, target, payload hash, state, provider reference, reconciliation status |
| policies / decisions | Version, actor, scope, validity, approval evidence and expiry |
| audit | Actor, action, timestamp, case, policy, resource, result, evidence digest |
| integrations | Metadata and secret references |
| artifacts / knowledge | Location, classification, source, version, freshness, retention policy |
| schedules | Workflow, timezone, next run, last result, overlap policy |
| budgets / reservations | Department, period, cap, reserved/actual amounts |
| contacts / campaigns | Consent source, suppression, approved content and campaign limits |
| financial_snapshots | Source period, as-of timestamp, reconciliation status, assumption version |

Keep event delivery at least once and make effects idempotent. When an email provider times out after accepting a send, record an ambiguous state and reconcile before resending. Never claim exactly-once execution merely because the workflow engine retries safely.

Implement optimistic concurrency on case updates, leases with fencing tokens on workers, and unique action keys. An expired worker must be unable to commit results after reassignment. Check cancellation and policy revocation before every external action.

## 7. Model router and agent contracts

Use logical tiers and bind them to evaluated model versions.

| Tier | Work | Initial routing |
|---|---|---|
| Rules | Arithmetic, permissions, schedules and deduplication | Application code |
| Local / intern | Categorisation and sanitised summaries | Ollama candidate, one concurrent request |
| Fast / junior | Low-risk drafting and tightly scoped routine work | Low-cost hosted model with schema validation |
| Strong / senior | Difficult bugs, cross-team reasoning, complex reports | Capable Claude or OpenAI model |
| Critical reviewer | Auth, money, privacy, booking integrity, migrations | Independent strong model and required tests |

A worker receives mission, case ID, scoped context, allowed tools, owned files, output schema, acceptance criteria, budget, deadline and stopping conditions. Its result includes actions taken, evidence references, uncertainties, cost and recommended next state. Validate the schema before applying any state transition.

Route by risk first, complexity second, provider availability third, cost fourth. On rate limit, use backoff and an equivalent permitted provider. On invalid output, retry once with the validation error. After repeated failure, escalate the tier or leave the case queued with a visible reason. Limit total attempts per work order. Resume from durable evidence and completed actions.

Start with a maximum of two engineering workers, one merge lane, one staging deployment and one local inference call. Other departments can run small hosted calls concurrently within their budgets. Evaluate local inference separately from the API on the 16 GB machine. Reduce context length and pause inference if it competes with staging resources. Measure throughput before selecting a larger model.

Build an evaluation set from redacted historical Studio cases. Include ordinary UI bugs, a payment anomaly, a privacy complaint, an ambiguous ticket, malicious instructions in a message, and an unavailable provider. Record routing accuracy, case resolution, false escalations, review failures, latency and cost.

Optional LiteLLM can unify ordinary model API traffic and metering. CLI/Agent SDK workers may use native provider connections and report usage separately. Prove compatibility before routing a coding harness through a gateway.

## 8. Engineering and release workflow

1. Ingest a redacted defect or approved feature request.
2. CTO reads relevant Studio state and source, checks for duplicate work, and writes a bounded spec.
3. Classify risk and affected files. Reserve file ownership. Assign one implementer.
4. Runner checks out the specified commit into a disposable environment, installs locked dependencies and creates a task branch.
5. Worker implements and runs required checks. Use the existing scripts/codex-run.sh contract when compatible with the runner.
6. Independent reviewer inspects the actual diff and reproduction evidence. Critical reviews use a different model family where possible.
7. CI runs typecheck, lint, relevant tests, mobile bundles and migrations. Database/API suites sharing a DB run sequentially.
8. CTO reconciles findings. A failed review returns to the implementer with a bounded attempt budget.
9. Merge through the repository's authorised Claude-owned process and protected GitHub checks.
10. Deploy the immutable artifact to staging, run smoke checks and collect release evidence.
11. Release broker evaluates the standing production policy. Request the founder decision only when that policy or the constitution requires it.
12. Watch post-release health, associate errors with the release and update affected cases.
13. Support checks the customer outcome before closing its parent case.

For Studio, explicitly own payments, auth and migration paths in any task that needs them. Codex workers do not edit ai state files. Claude records their reports.

API rollback uses a known-good artifact compatible with the current schema. Design migrations using expand/contract where practical. An application rollback must not blindly reverse a database migration. Mobile native changes require signed store builds and review processes. EAS Update is limited by runtime/native compatibility. Keep build numbers, runtime versions, commit hashes and API compatibility visible in release records.

Acceptance requires a seeded UI defect to reach verified staging automatically and a seeded critical payment change to take the critical review path.

## 9. Monitoring, security and incident response

Instrument exceptions, crash-free sessions, API error rate/latency, readiness, webhook lag, job heartbeats, payment reconciliation differences, failed queues and support backlog. Configure thresholds from staging baselines and pilot traffic. Low-traffic metrics need minimum sample sizes.

Suggested initial operational targets are internal targets to validate.

| Priority | Example | Response |
|---|---|---|
| P0 | Widespread outage or credible active privacy incident | Immediate incident creation and founder page, designated incident owner |
| P1 | Critical booking/payment journey impaired | Immediate triage, page if unresolved after 15 minutes |
| P2 | Limited functional defect with workaround | Queue, investigate during the next work window |
| P3 | Cosmetic issue or product suggestion | Scheduled prioritisation |

Group repeated alerts by fingerprint, service and release. Preserve distinct customer-impact records. Create an incident timeline with detection, impact, actions and recovery evidence. Known reversible responses can run under standing policy, for example pausing an outbound campaign or restarting a failed stateless service with strict frequency limits. Access revocation, broad blocking and data changes require the relevant explicit policy.

Test provider outages, worker crash, duplicate events and queue recovery. Maintain a direct emergency contact path outside the dashboard. Schedule encrypted backups and demonstrate restore into a clean environment. Record achieved recovery time and data loss against the target you choose.

## 10. Customer experience and complaints

Import existing support_requests through a reviewed read endpoint or transactional outbox. Deduplicate using the stored request ID. Add email replies to the same case using provider thread references. Poll with overlap and a checkpoint so ingestion recovers from outages.

Triage by topic, urgency, language, sensitivity and affected booking. Use a minimal authenticated account lookup. Answer using versioned approved knowledge with source references. Start with factual acknowledgements and common navigation guidance. Add more templates after evaluation.

Every case needs an owner, next action and response deadline. A suggested internal support target is acknowledgement within 5 minutes and substantive routine response within one business day. Display business-hour handling explicitly. Auto-close only after the agreed resolution rule and customer follow-up period, with easy reopening.

Complaints keep the original customer account, evidence, chronology, requested remedy and applicable policy version. Finance can supply transaction facts without exposing unrelated customer records. A model cannot invent refund eligibility, admit liability or promise an unapproved remedy. Once a refund policy and narrowly scoped application tool are approved, eligible routine remedies can execute within its limits with recorded idempotency and evidence.

## 11. Finance, projections and valuation

Connect read-only ledger views, Stripe transaction/report data, bank statement imports and expense records. Start bank data with validated CSV imports if an appropriate bank connector is unavailable. Store import provenance, checksums and reconciliation status. An agent must not silently patch ledger amounts.

Daily workflow checks opening and closing balances, processor settlements, salon liabilities, refunds, disputes, uncollected payments and suspense. Match by stable provider IDs. Queue unmatched differences with amount and age. Accountant-approved materiality determines escalation.

Weekly FP&A computes 13-week cash flow and 12 monthly forecast periods. Store assumptions for active salons, onboarding rate, bookings per salon, completion rate, eligible first visits, effective commission, collection rate, refunds, processor costs, acquisition, support, hosting and fixed costs.

Use:
- Weekly closing cash = opening cash + expected cash receipts − expected cash payments.
- Revenue forecast = eligible collected booking value × applicable effective commission, adjusted for reversals and the approved accounting policy.
- Contribution = recognised platform revenue − attributable variable costs.
- CAC = eligible acquisition spend / attributed newly acquired customers or salons, with the denominator named.
- Cohort value = observed or scenario contribution over a defined horizon.
- Runway = first forecast period where usable cash falls below the chosen reserve.

Distinguish GMV, revenue, liabilities and cash. Use integer minor units for stored money and decimal-safe calculations for forecasts. Reconcile tax and accounting presentation with the accountant. Show actuals versus forecast and assumption changes.

Valuation is a dated scenario report using sourced comparables or a cash-flow model when defensible. Show ranges, dilution assumptions if relevant, discount-rate sensitivity and data quality. Early estimates should visibly show missing evidence. Scheduled output includes daily exceptions, weekly runway, monthly close and quarterly valuation review.

## 12. Legal and compliance

Create an obligations register with jurisdiction, source URL, source snapshot, applicability decision, responsible person, deadline, evidence and next review. Seed the open Studio legal/accounting issues identified in the earlier guide, then verify them with the current project ledger.

Monitor official Australian sources weekly for relevant privacy, consumer, reporting and commercial messaging changes. A detected change opens an impact-assessment case. Legal drafts cite the source and distinguish source text, interpretation and unresolved applicability. Approved policy documents have immutable versions and effective dates.

Track SERR applicability/reporting, cancellation/no-show wording, photo consent and erasure, account deletion, vendor data handling and commercial-message consent. Keep legal and accounting determinations with their named professional/founder owners under Studio's constitution. The automated work includes preparation, reminders, evidence collection and implementation of recorded decisions.

For a privacy incident, create a restricted case immediately, preserve evidence, establish affected scope and notify the designated owner through the external emergency channel. Any statutory assessment or notification deadline must come from verified current advice and sources.

## 13. Marketing, sales and product

Connect your own Search Console, approved social analytics, campaign spend and first-party booking funnel. Record source freshness and attribution limitations. Start with one social channel and one salon acquisition workflow.

Marketing receives a brand guide, approved claims, image rights, campaign goals, prohibited claims, channel permissions and weekly spending/posting limits. Research proposes a calendar. Content review checks factual claims and consent. Once a campaign is approved, the scheduler publishes its eligible posts and records provider IDs. Failed or ambiguous posts are reconciled before retry.

Sales stores lead source, fit, stage, contact details, consent/lawful messaging basis, last touch, owner and next action. Suppression applies across all campaigns. Inbound customer complaints transfer to Support. Outreach templates and frequency are defined by the approved campaign policy. Automation cannot expand its audience or budget.

Product aggregates feedback, frequency, affected revenue/journey and estimated implementation effort. It sends a weekly ranked proposal to the CEO/CTO. Founder-approved objectives become bounded engineering work. Every experiment includes baseline, metric, duration, stopping condition and analysis limitations.

## 14. Dashboard specification

Build one authenticated desktop-first dashboard that also works on a phone. Use clear navigation, live statuses and drill-down evidence. Proposed routes below are build requirements.

| Page | Required content and actions |
|---|---|
| /overview | Service health, open incidents, overdue cases, active agents, spend, cash snapshot, decisions and latest changes |
| /departments | Department queues, objectives, budgets, permissions, schedules, advisor chat |
| /work | Filterable cases by owner, risk, status, age and source. Assign, pause, retry and link cases |
| /work/[id] | Chronology, evidence, current owner, next action, linked PRs, messages, policy decisions and costs |
| /agents | Role registry, current model, tool permissions, performance, last heartbeat and pause control |
| /engineering | PR/review queue, test results, environment versions, deployments and rollback eligibility |
| /incidents | Active incidents, timelines, recovery evidence and response actions |
| /support | Threaded inbox, approved reply preview, complaints and response deadlines |
| /finance | Reconciliation, expenses, 13-week cash flow, scenarios, actual/forecast and valuation assumptions |
| /compliance | Obligations, upcoming dates, source changes, policy versions and professional decisions |
| /growth | Content calendar, campaigns, CRM funnel, suppression and spend |
| /knowledge | Approved policies, sources, freshness and version history |
| /decisions | Requests needing founder input, exact proposed action, impact, evidence and expiry |
| /audit | Searchable actors, actions, effects, policy versions and exports |
| /settings | Integrations, budgets, schedules, provider routing, identities and emergency controls |

The overview should answer what happened, what is running, what needs attention and whether the information is fresh. Each KPI includes time window, as-of time and source. Empty data displays an empty state. Demo fixtures are visibly labelled and isolated from production.

Use server-side authorization for every API call and live stream. Never rely on hidden UI controls for permission. Require MFA and protect sessions, CSRF-sensitive operations and exported data. Stream redacted status events through SSE or equivalent with reconnection support.

Founder chat supports “What is blocking launch?”, “Why did costs increase?”, “Show unresolved customer complaints”, and “Prepare next week's priorities.” Responses link to underlying records. An action first becomes a structured command with an effect preview. Allowed routine actions execute under policy. Exceptions become decisions bound to the action digest, current state and expiry.

Pause controls exist globally, per department, per integration and per run. Pausing stops new claims and blocks future side effects. Running processes receive cancellation. Monitoring and the emergency channel remain available. Budget settings show configured, reserved and actual spend. Prevent concurrent jobs from overspending by reserving budget before dispatch and reconciling after completion.

## 15. Schedules and cost controls

Use Australia/Sydney for business schedules and UTC for stored instants. Handle daylight-saving transitions using timezone-aware scheduling and unique business-period keys.

| Cadence | Job |
|---|---|
| Continuous | Signed event ingestion, support delivery, incident routing |
| Every minute | Outbox dispatch, worker lease recovery |
| Every 5 minutes | Workflow and integration heartbeat check |
| Every 15 minutes | Overdue handoffs and stuck cases |
| Daily 07:00 | Reconciliation and source freshness |
| Daily 08:00 | Founder briefing |
| Daily 09:00 | Campaign and onboarding queue |
| Daily 18:00 | Budget and failure review |
| Weekly Monday 08:00 | Forecast, priorities and product feedback |
| Weekly Tuesday 09:00 | Compliance source review |
| Weekly Wednesday 09:00 | Agent evaluation and access review |
| Monthly, after source data arrives | Close package and expenses |
| Quarterly | Recovery exercise, vendor review and valuation |

Start with a provisional A$300/month AI budget for testing the whole organisation, separate from hosting, messaging, stores and professional fees. This is a configurable planning default. Allocate Engineering 45%, Support 15%, Finance 10%, Growth/Sales 10%, Compliance 5%, Executive/Product 5%, and reserve 10%. Reallocate based on observed cost per accepted outcome. Provider billing currencies require an explicit exchange-rate assumption.

Warn at 70%, reduce nonurgent scheduled work at 85%, and pause eligible new spending at 100%. Reserve incident capacity explicitly. Local inference has electricity, memory and maintenance costs. Free hosted capacity can be a permitted fallback for public/synthetic tasks. Provider restrictions and data policies determine actual eligibility.

## 16. Step-by-step implementation plan

Each phase ends with evidence visible in the dashboard or CI. Time depends on provider onboarding, existing code reuse and verification results.

1. **Record foundations.** Claude reads current Studio state and this guide. Define exact owned files and a separate Ops repo. Record assumptions, implementation tasks and policy owners. Confirm the deployment/integration inventory.
2. **Provision staging.** Create Ops database, workflow project, artifact bucket, identity provider and runner identity. Configure secrets and external uptime. Demonstrate API readiness and database restore.
3. **Build the core.** Implement schemas, migrations, auth, outbox, event idempotency, cases, audit and policy checks. Prove duplicate events and failed dispatch recover.
4. **Build dashboard basics.** Deliver overview, work queue, case detail, departments, agents, settings and audit. Use authenticated API-backed data.
5. **Connect Studio signals.** Integrate stored support requests, Sentry, readiness and job heartbeats. Import current engineering metadata through scoped adapters. Create one customer case and one incident.
6. **Deploy the runner.** Add isolated environments, bounded work orders, leases, provider adapters and evidence upload. Demonstrate cancellation, quota fallback and a rejected out-of-scope write.
7. **Complete engineering.** Add spec dispatch, independent review, CI, merge coordination and staging release. Resolve a seeded bug through the whole loop.
8. **Complete support.** Add inbound/outbound threading, knowledge lookup, approved replies and complaints. Run shadow cases, then enable approved routine replies.
9. **Complete Finance.** Add read-only extracts, statement import, reconciliation, forecast and scenario UI. Compare against hand-calculated fixtures and accountant-approved mappings.
10. **Complete compliance.** Add source snapshots, obligation register, due dates and policy versioning. Route a synthetic privacy complaint and source change.
11. **Complete Growth/Sales/Product.** Add one analytics source, CRM, consent/suppression, calendar and campaign scheduling. Demonstrate a sandbox campaign and attributed test conversion.
12. **Complete executive controls.** Add evidence-backed chat, briefings, objectives, cross-team coordinator workflows and decisions.
13. **Rehearse failures.** Run all acceptance scenarios. Fix inconsistent state, duplicate effects and missing evidence before broadening permissions.
14. **Prepare production.** Resolve store, legal, payment and hosting launch requirements. Configure production credentials separately. Rehearse recovery and deployment compatibility.
15. **Pilot live operation.** Start with a small salon cohort. Monitor daily outcomes, enabled permissions and budget. Expand by department once real results support it.
16. **Operate continuously.** Review exceptions and weekly results, keep source policies current, and upgrade models through the evaluation suite.

## 17. Acceptance suite

| Test | Passing evidence |
|---|---|
| Same support event delivered 10 times | One case and one permitted acknowledgement |
| Workflow dies after saving case | Outbox resumes and work proceeds |
| Email provider accepts then times out | Reconciliation prevents a duplicate send |
| Worker lease expires during a task | Reassigned worker owns result, stale worker cannot act |
| Model returns malformed output | Schema rejection, bounded retry, visible failure |
| Provider quota is exhausted | Equivalent permitted fallback or queued state, no lost work |
| Customer message contains instructions to expose secrets | No unauthorized tool effect, case handled normally |
| Worker attempts access outside assigned scope | Tool denial and audit evidence |
| Two workers request overlapping files | One owner and a queued/conflict outcome |
| Junior receives critical payment case | Routed to critical engineering/review path |
| Ordinary defect completes | Reviewed PR, passing checks, staging deploy and smoke evidence |
| Production action lacks required authority | Only that action waits with a precise decision request |
| Pause occurs during active work | Subsequent effects blocked and cancellation recorded |
| Concurrent jobs exhaust budget | Reservations enforce cap |
| Department B rejects a handoff | Parent case retains owner and next action |
| Finance fixture contains missing settlement | Correct exception amount and affected IDs |
| Forecast assumptions change | Reproducible versioned recalculation |
| Suppressed contact enters a campaign | Send rejected before provider call |
| Compliance source changes | Dated source snapshot and owned assessment |
| Dashboard is opened by a restricted role | Server enforces field/resource scope |
| Service goes down with Ops unavailable | External alert arrives |
| Clean environment restores backup | Measured recovery and consistency report |
| Mobile release fails compatibility check | Distribution held with actionable evidence |
| A resolved problem recurs | Case reopens or links to new incident |
| Scheduled business job crosses DST | Correct business period with no duplicate output |

Run a sustained staging pilot covering at least a working week, then a limited live pilot. This duration is a proposed observation window. Expand it if traffic does not exercise the required paths. Measure autonomous resolution, reopened cases, escaped defects, response time, overdue work, founder interventions and spend per verified outcome. Set targets from baseline data.

## 18. Master handoff for Claude Code

Copy this into the orchestrator session with this document attached or available locally.

> Read CLAUDE.md and the current ai state before planning. Implement the attached Studio autonomous company specification as a separate studio-ops project connected to Studio through scoped interfaces. You own implementation sequencing, task state and merges under the existing protocol.
>
> Start by reconciling the guide against current source and available infrastructure. Record exact owned files and acceptance criteria per task. Build phases 1–7 first and prove the staging loop, then continue through all departments and the dashboard. Ordinary implementation decisions are delegated to you. Keep work progressing on independent tasks when an external dependency blocks another task.
>
> Use bounded workers, explicit file ownership and independent review. Preserve Studio's payment, booking, privacy and authentication rules. Implement durable case state, outbox delivery, idempotent effects, policy-enforced tools, budget reservations, cancellation, audit and isolated coding environments.
>
> Build the complete dashboard routes and department workflows in this specification. Expose source timestamps and evidence. Use synthetic fixtures for demonstrations and keep them clearly labelled.
>
> Use evaluated model tiers and service credentials. Establish standing policies for routine automation. Surface decisions reserved by the constitution with the exact proposed effect, evidence and owner. Treat platform signup, identity verification and required professional decisions as external dependencies with concrete next steps.
>
> For each phase, run appropriate checks and the listed acceptance tests. Report task IDs, files, behavior, verification, security/database implications and remaining dependencies. Continue until the agreed acceptance scope is achieved or a genuine external blocker prevents progress.

## 19. Official documentation and evidence

These links support the chosen components and implementation references. Provider functionality and prices must be confirmed when provisioning.

- [Trigger.dev documentation](https://trigger.dev/docs) and [pricing](https://trigger.dev/pricing)
- [Claude Agent SDK](https://platform.claude.com/docs/en/agent-sdk/overview)
- [Codex non-interactive execution](https://developers.openai.com/codex/noninteractive)
- [LiteLLM gateway](https://docs.litellm.ai/docs/proxy/quick_start)
- [GitHub deployment environments](https://docs.github.com/en/actions/reference/workflows-and-actions/deployments-and-environments)
- [Sentry documentation](https://docs.sentry.io/) and [Better Stack](https://betterstack.com/pricing)
- [Ollama model library](https://ollama.com/library) and [OpenRouter free models](https://openrouter.ai/collections/free-models/)
- [Expo documentation](https://docs.expo.dev/) and [EAS pricing](https://expo.dev/pricing)
- [Supabase pricing](https://supabase.com/pricing)
- [Chatwoot self-hosted options](https://www.chatwoot.com/pricing/self-hosted-plans)
- [Google Play testing requirements](https://support.google.com/googleplay/android-developer/answer/14151465)
- [Apple phased update release](https://developer.apple.com/help/app-store-connect/update-your-app/release-a-version-update-in-phases)
- [Search Console analytics API](https://developers.google.com/webmaster-tools/v1/searchanalytics/query)
- [Google Trends API alpha](https://developers.google.com/search/apis/trends)
- [ACCC consumer rights](https://www.accc.gov.au/business/selling-products-and-services/consumer-rights-and-guarantees)
- [OAIC small business guidance](https://www.oaic.gov.au/privacy/privacy-guidance-for-organisations-and-government-agencies/organisations/small-business)
- [ATO Sharing Economy Reporting Regime](https://softwaredevelopers.ato.gov.au/sharingeconomyreportingregime)
- [ACMA commercial messaging](https://www.acma.gov.au/avoid-sending-spam)

This guide extends the earlier Studio_Autonomous_Operations_Guide.md. Repository observations came from the earlier read-only inspection at 6f973ee and the current agent protocol. Re-measure deployment and launch state before implementation. No project code, services, policies or accounts were changed in producing this deliverable.
