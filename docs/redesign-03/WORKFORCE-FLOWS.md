# AI Workforce flows

Screens: `/workforce` tabs Organisation, Employees, Live Activity, Capacity, Models & Permissions; agent page `/agents/:id`; HQ floor views. Source of the state model: `floor()` in `src/office.ts`. `built` = in code; `spec` = required, not built.

## 1. Configured role versus active process (built)

Two different facts, never merged into one "online" light:
- Configured role: a row in `roles` (id, title, `department_id`, `tier`, `tools[]`, `paused`, `last_heartbeat`). It says an employee exists and what it may do.
- Active process: a worker process (`workers`, kinds `coding` and `department`) with a heartbeat within 2 minutes and `status <> 'gone'`, plus a leased `work_orders` row. A role is "working" only while a work order is leased to it.
A role maps to a worker kind by its tools: `repo.write.owned` or `review.write` means `coding`, otherwise `department`. Capacity for a role is the live worker count of its kind; concurrency limit for coding is a setting (1 to 4, `POST /settings/concurrency`).

## 2. States (built, precedence top to bottom)

| State | Rule | Reason text |
|---|---|---|
| Paused | role `paused`, or department paused, or global pause | who paused and that queued work is kept |
| Working | a work order is `leased` to the role | task kind and mission line; restricted case is masked for non-founders |
| Blocked | a work order `blocked`, or `failed` (24h, not superseded by a later success) | "Failed after retries: <error>" or wait reason |
| Waiting | a work order `waiting` (decision, dependency), or `queued` with `not_before` in the future (retry scheduled) | wait reason or retry time (Sydney) |
| Unavailable | ready queued work but no live worker of its kind, or no worker at all | last heartbeat time, "configured, but nobody is running" |
| Queued | ready work and a live worker will claim it | count |
| Idle | nothing assigned and a live worker exists | last active time |
Stale: if the `supervisor` heartbeat is older than 2 minutes the whole floor is marked "Last known" (`Floor.stale`), shown on HQ and the top-bar indicator (`Live` only with live workers; otherwise `Connected - no workers running`). Colour is never the only carrier: each state has icon and word.

## 3. Capacity versus idle (built / spec)

- Built: Capacity tab = `/agents?tab=infra`: worker processes (kind, state from heartbeat age, last heartbeat) and model provider health (`provider_health`: status, until, last error). Department budget used vs cap on Settings > Controls.
- Rules (spec for the Capacity tab): "Idle" means a live worker and no work; "Unavailable" means work exists but no worker, so idle and unavailable are counted separately and never summed into "available". Capacity per department = live workers of the kinds its roles need minus leased work; queue depth and oldest queued age are shown beside it. A zero is shown only when measured (workers table queried successfully); otherwise "not measured".

## 4. Changes: scope, effect, validation, audit

| Change | Built today | Scope and effect | Validation | Audit |
|---|---|---|---|---|
| Pause or resume a role | `POST /roles/:id/pause|resume` (founder, CSRF) | one role; its queued work stays queued; running work is not cancelled by role pause | role must exist | yes |
| Pause or resume a department | `POST /departments/:id/pause|resume` | all roles in it; leased work gets `cancel_requested` on pause; queued kept | department must exist; confirm dialog states effect | `department.pause|resume` |
| Global emergency pause | `POST /pause/global/:state` | every department; leased work cancellation requested | founder only | `pause.global|resume.global` |
| Retry or cancel work | `POST /work-orders/:id/retry|cancel` | one work order | status must allow | yes |
| Model routing (tier to ordered model list) | read-only table on Settings > Model routing | spec: per-tier ordered list; effect applies to new runs only, running work keeps its model | spec: models must exist in the provider catalogue, at least one remains eligible per tier, cost ceiling respected | spec: `workforce.routing.changed` with before/after |
| Role permissions (tools, tier) | read-only (Security > Access agent privileges, Settings > Policies) | spec: grants are policy-bound; widening a tool grant is a decision, narrowing is immediate | spec: tool must be a known tool; cannot grant a restricted tool without a policy naming it | spec |
| Reassign work to another role | case assign (`POST /cases/:id/assign`, free text role id, founder) | the case owner changes; existing work orders are not re-leased | built: truncated text only; spec: owner must be an existing role in an allowed department | `case.assign` |
| Reassign an agent to another department | not built | spec: role `department_id` change is a configuration change requiring confirmation and an effect preview ("N queued work orders move, M leased finish first") | spec | spec |

Spec rule for every change control: show scope and effect before confirm; apply with an idempotency key; return a mutation result (`ok`, `effective_at`, `affected: { work_orders, roles }`); write the audit row with actor, before, after; render the result from that audit record. The Models & Permissions tab must say "read-only" until the write endpoints exist (G-WF-1); nothing may imply a saved change that did not happen.

## 5. Screens and what each answers

- Organisation: structure (departments and leads). Built from `departments()`; reporting lines are department membership only (`org.ts` has no finer tree).
- Employees: roster of agent cards (state pill, task, tier, last run). Built.
- Live Activity: the office floor; "Working only while a work order is leased". Built.
- Capacity: workers and providers. Built (see 3 for spec).
- Models & Permissions: routing table (read). Partial.
- Agent page `/agents/:id`: current task, history, state reason, runs; founder pause/resume. Built.

## 6. Permissions
Founder only for all `/workforce`, `/agents`, role/department pause, routing. Restricted-case task titles are masked in agent state reasons for non-founders (`hide()`); non-founders cannot reach these routes anyway (`ACCESS`).

## 7. Failure and loading
No workers: every ready role shows Unavailable with the explanation, not Idle. Supervisor silent: Last known stamp. Provider down: provider row Down/Limited and routing falls to the next model by tier order (`risk, availability, cost`). A failed role-pause request leaves state unchanged and the redirect flash shows the failure (no optimistic UI).
