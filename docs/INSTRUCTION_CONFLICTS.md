# Instruction conflicts with autonomous operation (founder requirement M5)

Read on 12 Nov 2026: Studio `CLAUDE.md`, `AGENTS.md`, `ai/AGENT_PROTOCOL.md`, `ai/APPROVAL_LEVELS.md`, `ai/ORG_CHART.md`, `ai/MODEL_ROUTING.md`, the setup guide. Studio files are **not** edited by studio-ops: each change below needs your yes, then it is one small Studio PR.

## C1. Production deploys are "Level 3: AI never executes"
- **Where:** `ai/APPROVAL_LEVELS.md`, Level 3: "irreversible production actions (prod deploys once live …)" — "AI may research and recommend. AI must never execute."
- **Conflict:** the guide (§8.11) wants a founder-approved standing release policy. Under Level 3 even an approved decision is ambiguous: "explicitly instructs the specific action" allows it, "must never execute" forbids it.
- **Proposed change:** replace the bullet with: "production deploys once live — executed by the Studio Ops release broker only when the founder has approved that specific release in /decisions, or a standing production-release policy the founder approved covers it; otherwise the founder acts personally."
- **Effect:** today's behaviour stays (every production release is one decision, `production-release@1` is exception-only). It becomes possible later to approve a narrow standing API release policy without editing the constitution again.

## C2. Task state lives only in `ai/TASKS.md`
- **Where:** `CLAUDE.md` "Source of truth for live execution"; `AGENTS.md` "Never edit ai/*.md … Claude records".
- **Conflict:** Ops engineering runs continuously and records tasks, evidence and outcomes in Ops Postgres. If only an interactive Claude session may write `ai/`, Ops-originated work is invisible in Studio's state until someone transcribes it.
- **Proposed change:** add to `ai/AGENT_PROTOCOL.md`: "Studio Ops work orders are recorded in Studio Ops (dashboard /engineering). When an Ops change merges, the merge commit (or the PR) includes the matching `ai/TASKS.md` and `ai/CHANGELOG.md` update, written by a Claude-family Ops worker. Codex-family Ops workers still never edit `ai/`."
- **Effect:** one source per kind of state, and no transcription step. Ops already enforces "Codex never edits ai/" in `engineering-scoped-change@1`.

## C3. Two CTOs can edit Studio at once
- **Where:** `CLAUDE.md` "Never knowingly have multiple agents edit the same file concurrently"; "The CTO must reconcile all changes".
- **Conflict:** an interactive Claude Code session and the Ops engineering planner can both start work on the same files.
- **Proposed change:** add to `ai/AGENT_PROTOCOL.md` "Before starting a task": "Check Studio Ops /engineering for active file reservations; reserve the files you will edit there (or pause Engineering) for the length of your session." Ops already serialises its own tasks by file reservation.
- **Effect:** no concurrent edits across the two orchestrators.

## C4. "CI green before a PR is proposed" vs Ops checks
- **Where:** `ai/AGENT_PROTOCOL.md` Git workflow; `CLAUDE.md` Definition of Done.
- **Conflict:** Ops runs `pnpm typecheck` and `pnpm lint` in the task clone. Studio's DB suites need the test Postgres and are not yet run by Ops, and Ops cannot open PRs until the GitHub App exists.
- **Proposed change:** none to Studio. Ops will not request a Studio merge until GitHub CI on the PR is green (`studio-merge@1` requires `ci-green`). Backlog item OPS-ENG-07 adds the sequential DB suites against the synthetic test database.
- **Effect:** Studio's rule is kept as written.

## C5. Obsolete assumptions from earlier documents (resolved in Ops, no Studio change)
- **Guide §2/§7: "start with two simultaneous engineering jobs".** Superseded by your 12 Nov instruction: one coding job at a time on the 16 GB host, configurable (`coding_concurrency` = 1).
- **Guide §1: Trigger.dev and Next.js.** Replaced by Postgres-native durable execution and a server-rendered dashboard (DEC-OPS-002, DEC-OPS-003). Trigger.dev stays optional in the integration register.
- **Guide: "16 GB homelab".** `studio-lab` (Studio staging) is a 4 GB VM with no Node or Claude CLI. The 16 GB machine available is this Mac. Ops runs here now; see BACKLOG OPS-INFRA-01 for moving the always-on API.
- **Studio `ai/PROJECT_STATE.md`** says staging runs `60da6c7`. GitHub `main` is now `7f0349a`. Ops reads live state, not this file, for engineering bases.

## No conflict found
- `CLAUDE.md` "Autonomous execution" (stop only for legal, tax, business-model, irreversible production, credentials, destructive data, conflicting requirements, financial exposure) matches the Ops decision queue exactly.
- `ai/MODEL_ROUTING.md` (never downgrade critical work; aliases opus/sonnet/haiku) is what the Ops router does.
- `AGENTS.md` (Codex owned files only; no payments/auth/migrations unless named) is enforced by `engineering-scoped-change@1`.
