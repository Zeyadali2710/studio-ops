# Universal drawer and agent conversation

Each rule is marked `built` (in code on this branch), `spec` (required, not built) or `awaiting backend`. Other agents are changing the drawer shell concurrently; re-check `public/app.js` and `src/ui.ts` before relying on `spec` rows being absent.

## 1. Universal drawer

### Opening and URL (built)
- Any `a[data-inspect]` (`inspectLink()` in `src/ui.ts`) opens `#inspector` (`role=dialog`, `aria-modal`, width `min(560px, 100vw)`, slides from the right). The target is fetched with `X-Partial: 1`, so the server returns only header and body (`page()` in `server.ts`).
- Deep link and history: `?inspect=<url>` on the current page; opening pushes history, Back closes, reload reopens (`popstate` handling in `app.js`). Focus moves to the drawer body and returns to the opener on close. While open, the page behind is inert; live refresh is deferred (`refresh()` waits).
- Full-page destination (built): the drawer header has a full-page control (`[data-drawer-full]`) that navigates to the same URL without `inspect`. Every record URL renders the same panes as a page (`/work/:id`).

### The five tabs (built for cases; spec for other record types)
`Summary · Conversation · Activity · Evidence · Technical Details`. Server-rendered panes (`data-pane`, `role=tabpanel`) enhanced into ARIA tabs by `panes()` in `app.js` (arrows, Home/End, hash on the full page). Without JS the panes stack.

| Tab | Cases (built, `caseDetail`) |
|---|---|
| Summary | status/severity badges, erased and outcome callouts, pending decisions, linked work chain (came from / this case / handed to / releases), KPIs (model cost, steps), founder Actions (assign, link, erase, reject proposal) |
| Conversation | customer messages and replies (hidden when restricted for non-founders), outbound messages with delivery state ("Recorded, not delivered" when the provider is not connected). Agents take no direct messages: the pane points to the department advisor |
| Activity | case event timeline with review verdicts, steps (work orders) table |
| Evidence | summary, artifacts (sha256), founder decisions, handoffs, releases; restricted and erased states replace content |
| Technical Details | identifiers, model runs (provider/model, outcome, cost), permission checks from audit |

Landing concurrently (drawer/shell agent, `src/records.ts`, routes `/decisions/:id`, `/records/department/:id`, `/records/policy/:id`, `/records/chart`, `/attention.json`): decision, department, policy and chart records rendered through `recordPanes()` with the same five panes. Verify these in the browser before marking them `built`. Still spec: agent, integration, service, obligation. Spec for all other record types: agent drawer (`/agents/:id`), decision drawer, integration, service, obligation, chart-anomaly drawer. Each must render the same five tabs with these semantics: Summary = what and why now plus the next action; Conversation = the thread with the owning agent or department advisor, scoped to this record; Activity = ordered events with actor and time; Evidence = source records with provenance, hash or digest, and restriction state; Technical Details = ids, versions, model/runs/policy checks, idempotency keys, freshness timestamp. Most department screens still link decisions as the page anchor `/decisions#id` rather than the `/decisions/:id` drawer record (G-DRW-1).

### Wide mode (spec, not built)
Toggle in the drawer header: 560px default, wide = about 50% of the viewport (min 720px), persisted per viewer (`localStorage` only, wrapped in try/catch). Wide keeps the page behind visible but inert. Under 900px width the drawer is always full-width and the toggle is hidden. Keyboard: the toggle is a button with `aria-pressed`; `Esc` closes either mode.

### Chart-selection carry-over (spec, not built)
Selecting a chart point, heat cell or Gantt bar writes a typed selection (`{ source, seriesId, key, from, to }`) into the drawer request as `?inspect=<record url>&sel=<encoded selection>`. The drawer's Summary shows "From: <chart name>, <value, range>" with a link to restore focus on the chart, and the Conversation pane seeds a draft (not sent) naming the selection ("Why did spend rise in the week of ..."). Reload must restore both. Today only the Security heat map filters its own list in place (`public/dept-security.js`) and the Finance chart announces the selected point; neither opens the drawer.

### Responsive and a11y (built unless noted)
Drawer focus trap via inert background, `aria-labelledby` title, history-backed close, reduced-motion respected. Spec: bottom sheet under 720px.

## 2. Agent conversation

### Where it lives (built)
The department advisor panel (`.ws-chat`, `chatPanel()` in `src/dashboard.ts`) docked on every `/departments/:id` tab, plus `/conversations` (all advisors in one inbox) and, via the Conversation pane, a pointer from each case. Messages are in `chat_messages(department, author, body, at, command)`.

### Drafts (built)
The composer stores the draft in `localStorage` under `ops-draft:<department>` (`app.js`), restored on load, cleared on a successful send. Live refresh never replaces a region the founder is using (focus, open details, dirty field, selected text: `busyRegion()`), and does not move scroll unless the thread was at the bottom; a "New messages" button appears otherwise. Spec: a draft survives navigating to another department tab and the drawer opening (built for same-department; cross-record seeded drafts are spec).

### Send (built)
`POST /departments/:id/chat` (founder only, CSRF, body trimmed to 4000 chars, empty ignored) inserts the founder message and enqueues a work order `kind='advisor.answer'`, idempotency key `advisor:<messageId>`, role = department lead. The composer is disabled with an explanation for non-founders. Enter sends, Shift+Enter is a newline.

### Pending, failure and retry (built)
`chatThread()` looks at the latest founder message and its work order: queued = "Queued: waiting for a worker", leased = "Answering from current records...", waiting/blocked = "Waiting: <status>", failed (within 1 day) = error text with a founder "Try again" button (`POST /work-orders/:id/retry`). Because a retry reuses the same work order, no duplicate answer is created. Spec: show elapsed time and the worker-availability reason ("no workers running") when queued longer than a threshold.

### References in messages (built)
`[case:<id>]`, `[decision:<id>]`, `[obligation:..]`, `[integration:..]` tokens in an advisor reply become links; cases open the drawer. Unresolvable ids render as plain text, never as a guess.

### Proposal-bound confirmation (built, with limits)
An advisor reply that proposes an action stores `command = { op, target, effect, text?, digest, state:'proposed' }` on the message. The thread shows the effect text and, for the founder, "Confirm and run" (`POST /chat/:id/confirm`). `runCommand()` re-hashes the stored preview and refuses to run if it differs from `digest` ("command changed since preview"), refuses when `state !== 'proposed'` (so a double click or replay does nothing), then performs `pause`, `resume`, `retry` or `task` (opens an engineering case), sets `state:'executed'`, audits `chat.command.<op>` and posts a `Done: <effect>` system message. Rule: confirmation is always bound to the exact stored proposal (message id plus digest), never to free text typed in the composer. Typing "pause growth" only yields a proposal.

Limits and spec: the proposal is not time-limited, and a failed execution has no `failed` state (the message stays `proposed`). Spec: states `proposed -> confirmed -> executing -> executed | failed | expired | superseded`, with `expires_at`, the reason on failure and a retry that reuses the same digest (see APPROVALS-AND-DECISIONS.md).

### Execution-evidence rule (built for commands; spec for display)
The UI may say an action was done only when evidence exists: for commands, the audit row `chat.command.<op>` (result ok) and the `Done:` system message; for decisions, the `decision.decided` audit row and the case event `decision.approved|rejected`; for outbound customer messages, an `actions` row whose `provider_ref` is a real provider reference, otherwise it is labelled "Recorded, not delivered (provider not connected)". Agent text such as "I paused growth" without a matching audit row is never rendered as a result. Demo mutations say "Simulated" and write no audit.

### Restrictions
Restricted case text is not echoed into advisor threads for non-founders; the panel is founder-only for writing, and `/conversations` is founder-only (`ACCESS`).

### Spec gaps
Per-record conversation threads (a thread keyed by record id rather than department) need `conversation_id` and `record_ref` columns (G-CNV-1); read receipts and agent typing are not specified; attachments are out of scope.
