# Resume here

**What this is:** Studio's autonomous company: twelve departments with durable queues, schedules, policies and budgets, an engineering team that takes work from every department and improves Studio proactively, and a founder dashboard. Specification: `docs/Studio_Complete_AI_Company_Setup.md` plus the founder's M1–M7 (12 Nov 2026). Checklist: `docs/ACCEPTANCE_MATRIX.md`.

## Run it
```sh
docker compose up -d            # Ops Postgres on 127.0.0.1:54330
node src/main.ts migrate        # idempotent
node src/main.ts all            # dashboard http://127.0.0.1:4600 + supervisor + 3 department workers + 1 coding worker
scripts/service.sh install      # run as a LaunchAgent (survives closing the terminal) — needs your go-ahead
```
Login: `var/founder-credentials.txt` (mode 600). Add users with `node src/main.ts user:add <id> <founder|accountant|legal|viewer>`.

## Map
- `src/queue.ts` leases, fencing, retries · `src/cases.ts` cases, handoffs, outbox · `src/actions.ts` idempotent effects · `src/policy.ts` tool gateway, decisions, budgets · `src/scheduler.ts` Sydney schedules with period keys
- `src/agents.ts` providers (Claude CLI, Codex, Ollama, fake) and router · `src/supervisor.ts` workers and housekeeping
- `src/engineering.ts` planner, implement, review, release, outcome · `src/departments.ts` the other departments · `src/advisor.ts` chat
- `src/server.ts`, `src/dashboard.ts`, `src/ui.ts`, `src/auth.ts` dashboard · `policies/standing.json` policy defaults · `migrations/` schema

## State at handoff (13 Nov 2026)
- All local suites green (`EVIDENCE.md`). X-01…X-06 proven by tests, X-02 and X-06 also live. X-07 waits on `scripts/service.sh install`.
- Live work: Engineering is working through Studio READY tasks and 13 grouped dependency-advisory requests, one coding job at a time. Nothing reaches Studio `main` or staging without your decision.
- Decisions waiting: OPS-STUDIO-001, the demo reconciliation difference, policy exceptions for proposed policies (replies, posting).

## Next
1. Founder actions in `BACKLOG.md` "Blocked on you" (top: service install, policies, Codex, GitHub App).
2. Then the READY items in `BACKLOG.md` in order.
3. Proposed Studio instruction changes: `INSTRUCTION_CONFLICTS.md` (C1–C3 need your yes).

Rules for whoever continues: changes to studio-ops itself need an independent review (different model family where available) and a green `pnpm test && pnpm acceptance`. Never edit Studio from here except through an Ops task branch and a founder-approved merge.
