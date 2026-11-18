# Frontend contracts

Typed (zod) request and response shapes that the UI depends on, so that a demo adapter and the real service implement one interface (ARCHITECTURE.md). Files live in `src/contracts/*.ts`. This document summarises what exists on `redesign-03` when written, the conventions every contract must follow, and the cross-department link model. Backend agents were still adding files when this was written: re-list `src/contracts/` and `migrations/` before relying on the table below, and have the lead append anything new.

## 1. Conventions (apply to every contract)

| Concern | Rule |
|---|---|
| Transport | Same-origin JSON under `/api/v1/...` (session cookie, same role check as pages, `Cache-Control: no-store`) or server-rendered pages. Mutations are `POST` with `csrf` in the body; failure to match is 403. Unauthorised roles get 404, never 403, so existence is not disclosed (`act()` in `server.ts`). |
| Ids | UUID strings for records; short prefixes (8 chars) only for display (`idChip`). References between records use full ids. Department ids are the `org.ts` ids (`support` = Customer Experience, `growth` = Marketing, `compliance` = Legal & Compliance). |
| Response envelope (target) | `{ state, source, asOf, data?, page?, error? }`. `state` is the vocabulary `ready \| loading \| empty \| clear \| partial \| stale \| disconnected \| restricted \| not_connected \| error \| awaiting_backend \| demo`; `source` is `live \| demo`; `asOf` ISO instant for freshness; a zero appears only in `data` when measured. `GanttResponse` follows this today; the other files mostly define command inputs and row types and are not yet wrapped in the envelope (G-CON-1). |
| Permissions | Each contract states the role set that may read and write; restricted records are returned masked server-side (`title` becomes "Restricted <kind> case", customer text omitted), never filtered in the browser. |
| Filter, sort, pagination | Query params `filter[...]`, `sort=<field>:<asc\|desc>`, `limit` (default 50, max 200), keyset `after=<cursor>`; the response echoes the applied filter and returns `next`. Today lists are hard-limited in SQL (`LIMIT 40..300`) and have no cursor (G-CON-2). |
| Mutation result | `{ ok, simulated, error?, detail?, <entity>? , auditId? }` (see `MoveResult`). `simulated:true` only from the demo adapter and the UI says "Simulated". Real results carry the audit id that proves them. |
| Job progress | Long work is a work order. A job view is `{ id, status: queued\|leased\|waiting\|blocked\|failed\|succeeded\|cancelled, progress?, waitReason?, lastError?, attempts, updatedAt }`; the UI polls the work order or listens to SSE (`/events/stream`, resumable with `Last-Event-ID`). |
| Freshness | Every read model that is not a direct table read carries `asOf`; a snapshot older than its cadence is `stale` and rendered "Last known <time>". Forecasts carry `assumption_version`. |
| Idempotency | Mutations accept `idempotencyKey` (min 8 chars). A repeat with the same key returns the first result. Decisions are idempotent by `action_digest` (migration 004); advisor commands by message id plus digest. |
| Concurrency | State-changing commands name the expected current state (for example finding status, decision `pending`) and fail with a typed error rather than overwriting; decisions use `FOR UPDATE`. Money is integer minor units; schedules and dates use ISO `YYYY-MM-DD` or instants, rendered in Sydney time for founders. |

## 2. Contract files that exist now

| File | Domain | Main schemas | Status |
|---|---|---|---|
| `src/contracts/gantt.ts` | Engineering timeline | `GanttTask`, `GanttResponse` (`source`, `state`, `asOf`, `today`, tasks, milestones), `MoveRequest`, `MoveResult`; served by `GET /api/v1/engineering/gantt` and `POST .../gantt/move` | live contract; data demo-only unless backend chunk 010 is wired |
| `src/contracts/engineering.ts` | Delivery plan, code changes, builds | `CreatePlanItem`, `BuildRunRow`, `CodeChangeRow`, `MilestoneRow` | in progress (backend chunk, migration 010) |
| `src/contracts/reliability.ts` | Probes, backups, runbooks | `RunbookRequest`/`RunbookRequestResult`, `ProbeSample`, `ProbeSummary`, `BackupSummary` | in progress (011) |
| `src/contracts/security.ts` | Findings, vulnerabilities, access reviews | `FindingStatusCmd`/`Result`, `AccessReviewCmd`/`Result`, `FindingRow`, `VulnRow`, `ReviewRow` | in progress (012) |
| `src/contracts/finance.ts` | Money | `BankBalanceInput`, `VerifyBalanceInput`, `RevenueInput`, `LiabilityInput`, `SettleLiabilityInput`, `ScheduledExpenseInput`, `CancelScheduledInput`, `ScenarioName` (base, conservative, optimistic), `ScenarioInput`, `ValuationInput`, `AssignExceptionInput`, `AddEvidenceInput`, `ExportInput`, `Basis` (actual, estimate, verified, unrecorded), `MoneyOverview` | in progress (020) |
| `src/contracts/growth.ts` | Marketing | `AssetCreate`, `AssetDecision`, `AudienceCreate`, `AttributionCreate`, `ChannelMetricRecord`, `ChannelView` | in progress (030) |
| `src/contracts/sales.ts` | Sales | `DEAL_STAGES` (lead, contacted, qualified, proposal, negotiation, won, lost), `DealCreate`, `DealQuote`, `DealMove`, `InteractionCreate`, `ChecklistCreate`, `ChecklistItemUpdate` | in progress (031) |
| `src/contracts/product.ts` | Product & design | `ExperimentCreate`, `ExperimentResultRecord`, `ExperimentConclude`, `DesignAssetCreate`, `DesignReviewRequest`, `DesignReviewDecision`, `ExperimentAssessment` | in progress (032) |
| `src/contracts/knowledge.ts` | Knowledge | `KnowledgeTag`, `EvaluationRunRequest`, `EvaluationRunView` | in progress (033) |
| `src/contracts/compliance.ts` | Legal & compliance | `ReviewCreate`, `ReviewDecision` (confirmed, declined, needs_more), `PrivacyLogEntry`, `DocumentRegister`, `DocumentVersionAdd` | in progress (034) |

Migrations present at writing: 010 engineering plan; 011 reliability ops; 012 security data; 020 finance; 021 executive (objective dates, progress, milestones, dependencies, briefings); 022 support and complaints (SLA policies, CSAT, article stats, complaint state, disputes); 030 marketing; 031 sales; 032 product; 033 knowledge; 034 compliance. Not yet present: contract files for executive (021), support/complaints (022); contracts for the drawer, conversation, approvals and workforce flows (specified in DRAWER-AND-CONVERSATION.md, APPROVALS-AND-DECISIONS.md, WORKFORCE-FLOWS.md; planned names `contracts/drawer.ts`, `contracts/conversation.ts`, `contracts/approvals.ts`, `contracts/workforce.ts`). `src/centre/attention.ts` (Command Centre) is untracked and in progress.

## 3. Planned cross-cutting contracts (spec)

| Contract id | Shape (essential fields) | Notes |
|---|---|---|
| `record.ref` | `{ kind, id, department, title, restricted:boolean, href }` | the unit of every link; `title` already masked |
| `drawer.record` | `record.ref` + `summary`, `conversation`, `activity[]`, `evidence[]`, `technical{}` + `freshness` | one response for the five tabs (`?inspect=`) |
| `conversation.thread` | `{ id, recordRef, messages[{id, author, body, at, command?}], pending?{workOrderId, status}, draftKey }` | per-record threads need new columns (G-CNV-1) |
| `approvals.decision` | `{ id, kind, title, action, digest, impact, evidence[], requestedBy, expiresAt, status, ranking{reason, factors[]}, execution?{workOrderId, status, lastError, auditId} }` | prioritisation and execution fields spec |
| `approvals.history` | decisions list with outcome, decidedBy, decidedAt, note, executionStatus | filterable by kind, outcome, date |
| `workforce.agent` | `{ id, title, dept, tier, state, reason, task?, counts, lastActive, workerKind }` | mirrors `Agent` in `office.ts` |
| `workforce.change` | `{ target, change, scope, effectPreview, idempotencyKey }` -> `MutationResult` with `affected` | see WORKFORCE-FLOWS.md |
| `attention.item` | `{ id, tone, title, why, recordRef, action, expiresAt? }` | feeds notifications (G-NAV-1) |

## 4. Cross-department link model

Links are typed edges between records. Each edge is stored (or derivable) and is traversed only through `record.ref`, which applies the viewer's permission to the *target*, not just the source.

| Chain | Edges (source -> target, stored as) | Built today | Notes |
|---|---|---|---|
| Ticket to customer outcome | support case `->` handoff (`handoffs.parent_case/child_case`) `->` engineering case `->` review (`work_orders` with reviewer roles, `case_events kind='review'`) `->` merge decision `->` release (`releases.case_id`) `->` outcome (`cases.data.outcome`) | Tickets tab shows the trail (handoff, engineering case, latest release, outcome for founder); case drawer "Linked work" shows came-from, this, handed-to, releases | review step visible only as events; no explicit review entity (G-LNK-1) |
| Finance exception to evidence to assignment | `cases kind='finance_exception'` `->` `exception_evidence` `->` `exception_assignments` (migration 020) | exceptions listed with amount and drawer; evidence and assignment awaiting UI | contract `AssignExceptionInput`, `AddEvidenceInput` |
| Complaint to financial records | complaint case `->` handoff `kind='transaction_facts'` to Finance `->` `fin_lines` (by provider reference in `cases.data.refs`) `->` refund `decisions` | Complaints > Disputes lists requested facts; Active Cases lists transaction references | dispute sync via `complaint_disputes` (022) |
| Obligation to policy to implementation evidence | `obligations` `->` policy/knowledge document (`knowledge slug`, `document_register`) `->` implementation evidence (`obligations.evidence`, cases, releases) | obligations show evidence text and coverage; policy diff on Policies tab | no typed edge from obligation to policy (G-LNK-2) |

### Permission-safe traversal rules
1. Authorise the target, not the path. Following a link from a permitted record to a restricted one returns a `restricted` ref (kind, department, "Restricted ... case", no title, no counts) and the click opens a "Restricted" state, not a 404 that implies absence and not content.
2. Counts and aggregates over linked records exclude restricted rows for non-founders, or the whole aggregate is withheld; a figure must never let a viewer infer a restricted row.
3. Search, command menu (`/search.json`), drawer, live refresh and SSE use the same `record.ref` masking (F12). The audit stream is redacted before it is sent.
4. Chains stop at a department boundary the viewer cannot open: the edge is shown as "<Department> record (no access)".
5. Cycles and depth: render at most 4 hops per chain, dedupe by `kind:id`.
6. Erased or retained-out records (`data.erasedAt`) keep the edge and show "Customer content erased"; the audit trail remains.
7. Every traversal that opens a restricted record is audited (spec: `record.opened` with actor and ref; not built, G-LNK-3).
