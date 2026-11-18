# Approvals and decisions

Entry points today: `/attention` (tab Approvals = `decisionsPage()`, tab Decisions = history), `/decisions` (legacy, same component), Executive > Decisions, per-department rails that link to `/decisions#<id>`. `built` = in code now; `spec` = required, not built.

## 1. Lifecycle: proposal -> authorisation -> execution -> outcome

### Proposal (built)
An agent asks for authority through the policy engine (`src/policy.ts`). A `decisions` row records: `kind` (policy_activation, production_release, refund, legal, spend, merge, ...), `title`, `proposed_action` (exact action, jsonb), `action_digest` (hash of that action), `impact` (plain-language effect), `evidence` (jsonb list), `requested_by`, `case_id`, `work_order_id` (the work order parked in `waiting`), `expires_at`. Migration 004 makes a pending request idempotent: one pending row per `(action_digest, work_order_id)`, and per digest when there is no work order. The UI shows the exact action and evidence in a disclosure, never a summary alone.

### Authorisation (built)
Founder only (`POST /decisions/:id/approve|reject`, CSRF, role check returns 404 to others). Approve takes an optional note, Reject requires one; both go through a confirm dialog that restates the action. `decide()` runs in one transaction with `FOR UPDATE`:
- not pending -> error "decision is not pending" (double submit is safe);
- past `expires_at` -> row set `expired`, error "decision expired; the action must be re-requested against current state" (stale approvals cannot be used);
- approve -> `status='approved'`, `decided_by/at/note`, and `expires_at` is reset to now + 24h (this becomes the window in which the parked work may run); policy_activation decisions activate the policy; `legal` decisions confirm the obligation (only if it was awaiting the founder); the parked work order moves `waiting -> queued`;
- reject -> `status='rejected'`; the parked work order is `cancelled` with reason "founder rejected: <note>";
- writes a `decision.approved|rejected` case event and a `decision.decided` audit row.

### Execution (built, with a display gap)
After approval the worker leases the work order and the tool call is checked again against policy at execution time (`policy.ts`), recorded in audit as `tool.<name>`. The case Evidence and Technical Details panes show decisions, model runs and permission checks. Spec gap: the Approvals screen itself does not yet show the post-approval stages (queued, running, succeeded, failed) of the parked work order; it must (G-APR-1).

### Display states the UI must distinguish (spec; `built` where noted)
| State | Meaning | Source | UI |
|---|---|---|---|
| Proposed | pending, not expired | `decisions.status='pending'` | built: card with expiry pill (warn under 24h) |
| Authorised, not started | approved, work order `queued` | decision + work order | spec |
| Executing | work order `leased` | work_orders | spec |
| Completed | work order `succeeded` and evidence exists | audit + case event | spec; evidence rule in DRAWER-AND-CONVERSATION.md |
| Failed | work order `failed` or `blocked` with `last_error` | work_orders | spec; offer retry (`POST /work-orders/:id/retry`, built) |
| Rejected | `rejected`, parked work cancelled | decisions | built (History) |
| Expired | `expired`, nothing ran | decisions | built (History); spec: offer "re-request" |
| Authorised window lapsed | approved, 24h window passed before the work ran | expires_at | spec: show "approval lapsed, re-request" |

Execution evidence rule: never show "Completed" from the approval click alone. It requires the executing work order's `succeeded` status plus the audit row (see rule in DRAWER-AND-CONVERSATION.md). Simulated (demo) outcomes show "Simulated" and never write audit.

## 2. Prioritisation and explanation

### Built
Pending decisions are ordered by creation (`ORDER BY (status='pending') DESC, created_at DESC`); the HQ attention list orders by what stops work soonest: stale status, incidents, blocked agents, failing integrations, decisions (by soonest expiry), overdue cases, paused departments. The Executive Overview surfaces "Highest-impact decision" as the pending decision that expires soonest and says so, because impact is not scored by the backend.

### Rules (spec)
Sort key for Approvals, stable and explained on the screen in a "Why this order" disclosure:
1. Expired-soon first: `expires_at` within 24h.
2. Blocking: decisions whose parked work order blocks other queued work or a customer deadline (`cases.deadline`).
3. Reversibility: irreversible kinds (production_release, refund, spend, erasure) before reversible.
4. Age.
Each row shows the one-line reason it ranks where it does (for example "Expires in 3h; blocks 2 queued tasks"). No hidden scoring: if a factor is not recorded (impact value, revenue at risk) it says "not recorded" rather than being inferred. Grouping filters: kind, department, owner, case.

### Explanation content per decision (built as disclosure; spec to promote)
Impact sentence, exact action (`proposed_action`), evidence list, requester, linked case, policy that required a human (`autonomy='exception'` policy name and version, spec: show it), what happens on approve and on reject (spec: render from kind; today the confirm dialog text carries it).

## 3. Decision history

Built: `/attention?tab=decisions` and the Approvals History table: decision, kind, outcome, decided by, when, note, latest 100. Executive > Decisions has its own history. Spec: filter by kind, outcome and date range; link each row to its case and to the resulting work order and audit rows; an "authorised vs executed" column so a rejected or lapsed approval is visible; export through the audit CSV.

## 4. One-time versus standing permission

- One-time: a `decisions` row for a single action. After approval it authorises that action (digest-bound) within its 24h window. A different action (different digest) needs a new decision.
- Standing: a policy with `autonomy='execute'` for named departments and tools, within `limits` (`policies` table). Policies are proposed (`status='proposed'`), appear under "Proposed standing policies" with rationale, tools, limits and a Simulate link (`/policies/:id/simulate`, shows what it would have allowed), and become active only through founder approval (`POST /policies/:id/activate`, or a `policy_activation` decision). The confirm text states "Matching routine work then runs without asking again".
- Autonomy levels in the engine: `observe` and `draft` never execute; `execute` runs inside limits; `exception` forces a per-action founder decision.
- Spec rules for the UI: label every approve control "Approve once" (decision) or "Approve standing policy" (policy), never the same wording; show scope (departments, tools, environments, limits), expiry (`policies.expires_at`), and a "Revoke" control with the same audit trail (G-APR-2: no revoke endpoint today; policies are superseded by versions); a standing policy never covers restricted kinds (refund above limit, erasure, production release, legal) unless the policy names them explicitly; Simulate must be shown before the approve control.

## 5. Permissions

Only the founder authorises; accountant and legal can open their own legacy screens (Finance, Compliance) but not `/decisions` (`ACCESS`). Decision text for restricted cases is not shown to non-founders. Every authorisation and rejection is audited with actor, digest and note.

## 6. Acceptance hooks
F9 (approval shows proposal, authorisation, execution): see ACCEPTANCE.md. Contract: `approvals.decision`, `approvals.history`, `approvals.execution` in CONTRACTS.md.
