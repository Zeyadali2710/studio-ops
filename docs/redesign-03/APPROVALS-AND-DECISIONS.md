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
After approval the worker leases the work order and the tool call is checked again against policy at execution time (`policy.ts`), recorded in audit as `tool.<name>`. The case Evidence and Technical Details panes show decisions, model runs and permission checks. Built (G-APR-1): `src/approvals.ts` (`loadExecutions`, `lifecycleOf`, `lifecycleView`) renders Proposed, Authorised (who, when, note), Execution (bound work order status, attempts, last error) and Completion on `/attention` (Approvals and Decisions tabs), the decision record and `/decisions`. Completion is shown only when the work order's `<kind>.completed` audit row exists; a `succeeded` work order without it is shown as unverified, and a decision with no work order is complete only with its `decision.decided` audit row. Failed or blocked work shows its cause and a Retry button (`POST /work-orders/:id/retry`).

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

## 7. Expiry and lapse (decision, reviewed in code)

What `decide()` does: on approve it sets `expires_at = now() + 24h`. Who reads it afterwards: only `useTool` in `policy.ts`, which accepts an approved decision when `status='approved' AND expires_at > now()` and `approvalMatchesRequest` holds (`kind='policy_exception'`, same digest, same work order, same tool). Nothing else checks `expires_at` after approval; the worker does not requeue or cancel on lapse.

So if the approved work order has not made its tool call within 24h (paused department, budget hold, long queue), the call finds no valid approval, audits `needs_decision`, files a new pending decision (idempotent per digest and work order) and parks the work order again. This fails safe: authority is bounded, never silently widened. Decision: semantics unchanged. It is not a clear bug, because a stale authorisation for a side-effecting tool is the risk the window exists to cap, and removing the lapse while the work waits would let an old yes cover changed circumstances. What was dishonest was the display, now fixed: an authorised but unexecuted `policy_exception` decision shows "Authorisation lapses at ... (Sydney)", or "lapsed" with the consequence, and other kinds (whose expiry is not checked after approval) say the window does not gate them.

Single use: an approval is bound to digest, tool and work order, so a different action or work order cannot reuse it. Within its window the same work order repeating the identical call reuses the same approval (it is the same action); it is not consumed on first use. Making it single use needs a consumed marker (new migration) and a retry policy for transient failures; left as a gap.

## 8. Advisor commands (chat panel)

A proposal is a `chat_messages.command` with a digest of the exact preview. `runCommand` (`src/advisor.ts`): refuses a changed or mismatched digest (the confirm form posts the digest; `/chat/:id/confirm` passes it); refuses after `COMMAND_TTL_MINUTES` (30) from the message time and marks it `expired`; re-checks current state (department already paused or not paused, work order missing, ambiguous or not retryable) and refuses a stale proposal with a system message explaining why; claims `proposed -> running` atomically so only one confirmation executes; executes; reads the result back (department flag, work order status, case row) and only then writes `executed` with the evidence, audits it and posts "Done ... Evidence: ...". A throw or failed read-back writes `failed` with the reason, a `failed` audit row and a "Failed" message. States: proposed, running, executed, failed, expired.

## 9. One-time versus standing labels

Every decision surface carries a label: "One-time: this exact action only" or "Standing: applies to future work" (`policy_activation` decisions and proposed policies, whose button reads "Approve standing policy"). An approved standing decision shows the policy's current status and a link to the policy record. A founder can retire an active standing policy (POST /policies/:id/retire, audited, idempotent; effective for the next tool call, running work unaffected), or a new version supersets it.

One-time gate kinds (`policy_exception`, and `production_release` for deploy.production*) are consumed on first matching tool call (migration 051: uses_granted, uses_remaining, consumed_at); a replay files a new decision. The same `idemKey` on a retry returns the stored result without a second approval.
