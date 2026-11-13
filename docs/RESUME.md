# Resume here

**What this is:** Studio's autonomous company: twelve departments with durable queues, schedules, policies and budgets, an engineering team that takes work from every department and improves Studio proactively, and a founder dashboard. Specification: `docs/Studio_Complete_AI_Company_Setup.md` plus the founder's M1–M7 (12 Nov 2026). Checklist: `docs/ACCEPTANCE_MATRIX.md`.

## Run it
**Production Ops runs on the homelab** (since 13 Nov): Proxmox `pve` (192.168.0.50), LXC **CT 106 `studio-ops`** (192.168.0.189, Tailscale `studio-ops` 100.85.239.21). Dashboard: **https://studio-ops.tailf137cc.ts.net** (tailnet only). The Mac LaunchAgent is uninstalled; don't run `node src/main.ts all` against the Mac DB as if it were live.
```sh
# deploy a studio-ops change: push to GitHub (private Zeyadali2710/studio-ops), then
ssh -i ~/.ssh/pve_ops root@192.168.0.189 'sudo -iu ops git -C /srv/studio-ops pull --ff-only && systemctl restart studio-ops studio-ops-worker'
ssh -i ~/.ssh/pve_ops root@192.168.0.189 'journalctl -u studio-ops -u studio-ops-worker -n 50'   # logs
```
Layout: `infra/cloud/README.md`. Users `ops` (service, `.env`, GitHub App key) and `opsworker` (coding worker, `/etc/studio-ops/worker.env`), rootless Docker each, Postgres 16 local. Local development still works on the Mac (`docker compose up -d`, `pnpm test`); tests use their own database.

## Map
- `src/queue.ts` leases, fencing, retries · `src/cases.ts` cases, handoffs, outbox · `src/actions.ts` idempotent effects · `src/policy.ts` tool gateway, decisions, budgets · `src/scheduler.ts` Sydney schedules with period keys
- `src/agents.ts` providers (Claude CLI, Codex, Ollama, fake) and router · `src/supervisor.ts` workers and housekeeping
- `src/engineering.ts` planner, implement, review, release, outcome · `src/departments.ts` the other departments · `src/advisor.ts` chat
- `src/server.ts`, `src/dashboard.ts`, `src/ui.ts`, `src/auth.ts` dashboard · `policies/standing.json` policy defaults · `migrations/` schema

## State at handoff (13 Nov 2026, end of session 2)
- Service runs under launchd (`scripts/service.sh status|restart|logs`, logs in `~/Library/Logs/studio-ops`). Dashboard http://127.0.0.1:4600. Tests: 37 unit + 22 acceptance green at HEAD.
- Founder has done: login, decisions, approved `customer-replies` and 12 dependency fixes, Codex (ChatGPT login), the GitHub App, and yes to C1–C3.
- Session 2 shipped all nine items from session 1's list (evidence in `EVIDENCE.md`, "Session 2"):
  1. Dependency handoffs own every tracked `package.json` plus the lockfile. The 12 pending dependency cases were widened, and shell-quote (`5218e704`) was requeued.
  2. A non-retryable failure sets an active engineering case to `blocked`, so self-heal can't loop it.
  3. CI scanner: Studio main's red run 43173970990 was a **flake**. It passed in the sandbox (12 runs, including CPU-limited and Sydney-TZ parallel runs) and on CI rerun (attempt 2 green). Main is green now. The scanner now logs unreproduced reds and setup failures instead of dropping them silently.
  4. DOC-003 is **Studio PR #99**; merge waits on decision `079a0f86` (policy `studio-merge@1` is proposed, not approved).
  5. C1–C3 is **Studio PR #100** (temp clone, branch `task/OPS-RULES-001`, DEC-072 + CHANGELOG).
  6. Materiality: `POST /finance/materiality` (founder, accountant), with forms on `/finance` and `/settings`. Audited and serialised.
  7. OBL-GST and OBL-SERR are `awaiting_founder` (next review 27 Nov), with legal decisions `054780e2` and `49af8513`. Approving one confirms the obligation and stores the note as evidence.
  8. Step-7 commands are in `docs/studio-interface/OPS-STUDIO-001.md` (Tailscale SSH needed browser approval, so they start with discovery). Migration 0049 is **Studio PR #101**.
  9. Cloud: `infra/cloud/` (setup.sh, two systemd units, README with prices and the DB move). Not yet run on a VM.

## Do next, in order
1. **Founder:** decide PRs #99, #100, #101 (approve `079a0f86` for #99 in /decisions; #100/#101 merge on GitHub). After #101 merges and staging migrates, run the step-7 commands.
2. **Founder:** order the VM (Hetzner CAX21 if back in stock, else netcup VPS 1000 ARM) and follow `infra/cloud/README.md`. The first real run may surface fixes in setup.sh.
3. Watch shell-quote (`5218e704`) go through implement → review → PR.
4. Flaky `apps/customer` `payment-methods.test.tsx` ("removes a card only after confirming"): it failed once on CI. If it fails again, file it with both logs; its root cause is not yet known.
5. OPS-INFRA-02 (BACKLOG): worker→ops isolation (restricted DB role, release without git in worker clones). Do it before or right after the VM move. Also: run the CI scanner's reproduction with the workflow's env (native suites use `TZ=Australia/Sydney`).

Founder still owes: Resend key, uptime monitor, Sentry, Stripe restricted key; accountant's materiality value (now settable in /finance) and the GST/SERR determinations; lawyer/accountant items in `/compliance`; cloud account + payment.
