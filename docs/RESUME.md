# Resume here

**What this is:** Studio's autonomous company: twelve departments with durable queues, schedules, policies and budgets, an engineering team that takes work from every department and improves Studio proactively, and a founder dashboard. Specification: `docs/Studio_Complete_AI_Company_Setup.md` plus the founder's M1–M7 (12 Nov 2026). Checklist: `docs/ACCEPTANCE_MATRIX.md`.

## Run it
```sh
docker compose up -d            # Ops Postgres on 127.0.0.1:54330
node src/main.ts migrate        # idempotent
node src/main.ts all            # dashboard http://127.0.0.1:4600 + supervisor + 3 department workers + 1 coding worker
scripts/service.sh status|restart|logs   # installed 13 Nov as a LaunchAgent; logs in ~/Library/Logs/studio-ops
```
Login: `var/founder-credentials.txt` (mode 600). Add users with `node src/main.ts user:add <id> <founder|accountant|legal|viewer>`.

## Map
- `src/queue.ts` leases, fencing, retries · `src/cases.ts` cases, handoffs, outbox · `src/actions.ts` idempotent effects · `src/policy.ts` tool gateway, decisions, budgets · `src/scheduler.ts` Sydney schedules with period keys
- `src/agents.ts` providers (Claude CLI, Codex, Ollama, fake) and router · `src/supervisor.ts` workers and housekeeping
- `src/engineering.ts` planner, implement, review, release, outcome · `src/departments.ts` the other departments · `src/advisor.ts` chat
- `src/server.ts`, `src/dashboard.ts`, `src/ui.ts`, `src/auth.ts` dashboard · `policies/standing.json` policy defaults · `migrations/` schema

## State at handoff (13 Nov 2026, end of session 1)
- Service runs under launchd (`scripts/service.sh status|restart|logs`, logs in `~/Library/Logs/studio-ops`). Dashboard http://127.0.0.1:4600. Tests: 34 unit + 22 acceptance green at HEAD.
- Founder has done: login, decisions, approved `customer-replies`, approved 12 dependency fixes, installed Codex (works, ChatGPT login), created the GitHub App (`.env`: GITHUB_APP_ID, GITHUB_APP_PRIVATE_KEY_PATH; token verified), said **yes to C1, C2, C3** in INSTRUCTION_CONFLICTS.md.
- PR creation + merge-on-decision-and-green-CI is built (`src/github.ts`, `releaseTask`), not yet exercised live.

## Do next, in order
1. **Fix: dependency scope.** `securityScan` gives dependency requests scope `package.json, pnpm-lock.yaml`; real upgrades also touch `apps/*/package.json` and `packages/*/package.json` (one failed this way). Set scope to every tracked `package.json` (`git ls-files '*package.json'`) plus the lockfile; the script/tamper check still guards them. Requeue the failed dependency case.
2. **Fix: permanent failure loop.** When an engineering work order fails non-retryably, its case stays `scheduled`, and the new orphan self-heal would reschedule it forever. In `queue.fail`, set engineering cases to `blocked` (keep next_action) when not retrying; self-heal already ignores `blocked`.
3. **Investigate: CI scanner found nothing.** Studio `main` CI is red (`apps/customer` `pnpm run test`, `test-native/payment-methods.test.tsx`, run 43173970990, after PR #97). `discoverCi` (now exported) ran 114 s and returned 0 findings: either setup failed silently (runChecks setup result ignored in discoverCi) or the test passes in the sandbox. Log setup/check results, then file the proposal. This is a real Studio defect worth fixing first.
4. **DOC-003 → first live PR.** Case is `ready_to_merge` (held before the GitHub App existed). Requeue its `eng.release` work order (or reset the case to `verified` and emit `eng.task.verified`) so it opens a PR; the merge then waits for the founder's `merge.execute` decision + green CI (blocked until #3 is fixed, since main is red).
5. **C1–C3 Studio PR** (founder said yes): branch `task/OPS-RULES-001` off `origin/main` in a temp clone (not the founder's working checkout, which is on `task/founder-12-nov` with untracked files); edit `ai/APPROVAL_LEVELS.md` (C1 wording) and `ai/AGENT_PROTOCOL.md` (C2, C3 wording) exactly as in INSTRUCTION_CONFLICTS.md; record in `ai/DECISIONS.md` + `ai/CHANGELOG.md`; open the PR with `gh`.
6. **Materiality setting UI:** founder couldn't find it because it does not exist. Add a form in `/settings` (and `/finance`) for `finance.materiality_cents`, editable by founder and accountant, audited.
7. **Flag GST and SERR:** obligations OBL-GST and OBL-SERR exist; set them to `awaiting_founder` with a next-review date and raise one `legal` decision each ("record the accountant's determination") so they show in `/decisions`. The founder will confirm them.
8. **Step 7 guide for the founder (OPS-STUDIO-001):** ssh `studio-lab`, find the staging Postgres container/db/user (`docker ps`, `docker exec studio-postgres psql -U ... -l`), give exact commands to create `ops_reader` with a generated password, grant SELECT on the view, restrict pg_hba to the Ops host's Tailscale IP, and set `STUDIO_SUPPORT_DATABASE_URL`. The migration 0049 ships as a Studio PR via the GitHub App.
9. **Cloud hosting (founder asked: cheapest, reachable anywhere, no devices on).** Plan: one small ARM VM (e.g. Hetzner CAX21 8 GB, or similar; verify current prices) running Postgres, the Ops service and the Docker sandbox. Tailscale for founder access (phone + laptop) without exposing ports; Cloudflare Tunnel only for `/hooks/*` when inbound email/Sentry are connected. Run workers as a separate unix user with no read access to Ops `.env` (also fixes the Codex-can-read-files caveat). Claude CLI on the VM via `claude setup-token`; Codex via `codex login --device-auth` (or API key). Write `infra/cloud/setup.sh` + systemd unit, migrate the DB with pg_dump/restore (restore drill already exists). Yes: with the VM, the separate backup coding worker isn't needed; the Mac can optionally run `node src/main.ts worker --coding` as spare capacity.

Founder still owes: Resend key, uptime monitor, Sentry, Stripe restricted key (step 8, in progress); accountant's materiality value; lawyer/accountant items in `/compliance`; cloud account + payment when ready.
