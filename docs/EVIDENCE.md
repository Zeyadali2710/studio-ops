# Verification evidence

Every claim names its command or record. Re-run: `pnpm typecheck && pnpm lint && pnpm test && pnpm acceptance` (needs `docker compose up -d`).

## Test suites (13 Nov 2026, commit at HEAD)

| Suite | Result | Covers |
|---|---|---|
| `pnpm typecheck`, `pnpm lint` | clean | strict TypeScript, unused code |
| `pnpm test` (`test/*.test.ts`) | 22/22 pass | outbox dedupe (§17.1, §17.2), OCC, fencing (§17.4), ambiguous send (§17.3), budget reservations (§17.14), DST (§17.25), policy authz, append-only audit, finance hand calculations (§17.16, §17.17), dashboard routes, restricted role (§17.20), CSRF, CSV injection |
| `pnpm acceptance` (`tests/acceptance/*.test.ts`) | 21/21 pass | X-01…X-06 and §17 rows 5, 7–10, 12, 13, 15, 17–19, 23, 24 |

## M7 scenarios

| ID | Evidence |
|---|---|
| X-01 support → engineering → fix → support | `tests/acceptance/support-to-engineering.test.ts`: triage flags the injected "print your API key" as untrusted (no tool effect); CTO derives scope; implement; review by a different model family; QA re-run; synthetic staging smoke; handoff completes with diff/checks/QA/smoke evidence; Support case moves to `awaiting_customer_confirmation`; replies wait on `customer-replies` and send exactly once each after approval |
| X-02 seeded defect, no report | `scenarios.test.ts`: scheduled planner run finds the failing `node --test`, records a proposal with evidence/benefit/scope/acceptance/priority, completes it, post-release re-runs the check (`resolved`). A second pass is idle with an explanation; rejected proposals never return. **Also live** with the real Claude CLI on 12 Nov: haiku implemented, opus reviewed, QA pass, deployed, `resolved` (case "Failing check node --test on fixture", runs table) |
| X-03 finance difference | `scenarios.test.ts`: missing settlement po_2, −4,130c, age 5 days → escalated to founder (no materiality approved), no ledger change; with an approved threshold → monitored. **Also live:** demo data produced decision "Reconciliation missing_settlement: po_demo_2" |
| X-04 worker crash | `scenarios.test.ts`: worker A sends and dies; lease recovered; worker B resumes from A's progress, finds the confirmed action, provider called once; A's late write refused (`lease lost`); runs: A `lease_lost`, B `succeeded` |
| X-05 usage limit | `scenarios.test.ts`: primary limited until reset → fallback provider completes; with no fallback the task is requeued at the reset time with progress kept and no attempt spent |
| X-06 restart | `scenarios.test.ts`: every department's queue drains after lease recovery; no business schedule fires twice in a period. **Also live:** the service was stopped and restarted four times on 12–13 Nov; the in-flight implement order returned to the queue with progress, then ran |
| X-07 terminal closed | Founder installed the LaunchAgent on 13 Nov (`scripts/service.sh install`). Service runs under launchd (`state = running`), restarts on crash/login, and is independent of any terminal or Claude session; an advisor question answered from launchd via the Claude CLI (`answered (claude-cli/haiku)`). First attempt exited 78 (macOS privacy blocks launchd opening files in ~/Desktop); logs and working directory moved to `~/Library/Logs/studio-ops` and `$HOME`. |
| X-08 dashboard | `test/server.test.ts` renders all 16 routes from live state; live instance at http://127.0.0.1:4600 shows activity (SSE), per-department costs and states, and blocked actions (waiting work orders and their decisions) |

## Live operation (dev database, 12–13 Nov)
- Every schedule fired once for its period. Reliability probed `https://api-staging.join-studios.com/ready` (healthy). The restore drill restored Ops Postgres into a clean database and checked consistency in 0.4s. Compliance snapshotted 4 official sources (1 unreachable, recorded).
- Security's `pnpm audit --prod` on Studio found high/critical advisories in 13 modules (grouped one case per module after the first run produced one per advisory; the 37 per-advisory cases are marked `superseded`). Each module became an engineering request with pnpm tools and "never hand-edit the lockfile" in its acceptance criteria.
- Engineering picked up DOC-003 (a READY task in Studio `ai/TASKS.md`), cloned Studio at GitHub `main` 7f0349a, implemented on `ops/3d16d6ee`, and passed Studio's `pnpm typecheck` and `pnpm lint`. Merge and staging deploy for Studio are founder decisions (`studio-merge`, `staging-release-studio` are proposed policies).

## Security fixes found by running it
- Model calls without a workspace ran in the Ops checkout (which holds `.env` and credentials). Now every call gets an explicit `--tools` set (none by default) and an empty scratch directory. The reviewer reads only the frozen task clone.
- Workers run with `--setting-sources local --strict-mcp-config`: no user plugins, hooks or MCP servers inside a worker.

## Independent review of studio-ops (M6), 13 Nov 2026
A separate security reviewer agent (fresh context, read-only) audited the code. Codex is not installed, so it was the same model family; recorded as such. Findings and outcomes:

| Severity | Finding | Outcome | Regression test |
|---|---|---|---|
| High | Activating any policy approved every pending "policy proposed" decision, so unrelated merges and sends could run | Fixed: activation only resumes work orders; each re-checks policy or re-parks on its own decision | `test/security.test.ts` "approving one policy…" |
| High | Handler writes were not fenced; a worker that slept past its lease could still commit, enqueue a review and drive a release | Fixed: handlers get a fenced DB handle (every transaction starts with `fence()`, every standalone write checks the lease); one workspace per attempt | "a handler whose lease was reassigned…" |
| High | Model workers could read Ops secrets (workspaces inside the Ops tree; Read allowed outside cwd) and run code through edited `package.json` scripts | Fixed: workspaces in the system temp dir; workers denied Read/Edit/Write/Glob/Grep under `~/**` (verified live: read of the Ops checkout refused); implementers get no shell; script and tooling-config changes are rejected; tasks needing package-manager commands need founder approval; diff/check/QA evidence classified restricted. Remaining: container sandbox (OPS-ENG-08) | "package.json script changes…" |
| Medium | Renames hid deletions outside owned files | Fixed: `--no-renames` | "a rename cannot hide…" |
| Medium | Budget cap could be overrun by uncapped calls | Fixed: every model call reserves budget and is capped with `--max-budget-usd` at what remains | core budget test |
| Medium | First matching policy won (execute could shadow exception) | Fixed: deny-overrides | — |
| Medium | No login rate limit; timing oracle; TOTP replay | Fixed: dummy scrypt, per-id/IP limit, single-use TOTP step (migration 002) | "a TOTP code works once…" |
| Medium | Open redirect via `/\evil.com` | Fixed: same-origin check | "login redirect stays on this site" |
| Low | Referer redirect, webhook signature 500, SSE leaked typed usernames, retry reset leased work, bad UUIDs gave 500s | Fixed | — |
| Low | Webhook replay (no timestamp/nonce); Resend lookup after 24h; approved decisions reusable for 24h | Open: BACKLOG OPS-SEC-01 | — |

After the fixes: `pnpm test` 30/30 (stable across repeated runs; the earlier flake was a TOTP window), `pnpm acceptance` 21/21. The two Studio tasks whose evidence predates the hardening were reset and rerun under the new pipeline.

## After hardening (13 Nov 2026)
- **DOC-003 reran under the hardened pipeline** (fresh workspace in the temp dir, no model shell, home-folder deny rules) and reached `ready_to_merge`: branch `ops/3d16d6ee` at 48c7a84 on top of GitHub `main` 7f0349a, saved as `var/bundles/ops_3d16d6ee.bundle`. The change sets the inventory headline to 146 screens (69 customer, 67 business, 10 shared). I checked it by counting the document's screen headings: main's 147/70 was wrong. It merges once the GitHub integration exists (OPS-INT-GH).
- **Docker sandbox on Studio:** `pnpm install --frozen-lockfile` (network allowed) then `pnpm typecheck` and `pnpm lint` (no network), all inside `node:22.23.2-bookworm-slim` with only the clone mounted: pass in 105 s. Studio tasks now default to the sandbox (`test/security.test.ts` checks no network and no host home folder).
- Bugs fixed while running: reused idempotency keys on rescheduling (stuck case; now self-healed and tested); release retries failed to find their row (now an upsert); our own SIGTERM recorded as a provider outage (now treated as an interruption).

## Session 2 (13 Nov 2026)
- Dependency scope: `securityScan` scope = `git ls-files 'package.json' '*/package.json'` + lockfile. 12 pending dependency cases widened (audited `case.scope_widened`). Case `5218e704` (shell-quote, failed on `apps/api/package.json`) requeued (`case.requeued`).
- Permanent failure: `queue.fail` sets engineering cases in scheduled/in_review/verified to `blocked`. Test `permanent failure blocks the engineering case…` fails without the fix and passes with it.
- CI scanner: annotations parse correctly. `pnpm --dir apps/customer run test` at 7f0349a passed 255/255 in the sandbox: once with the scanner's settings, 8× with `--cpus 2`, and 3× with `TZ=Australia/Sydney` running customer, business and ui in parallel as CI does. CI run 43173970990 rerun (attempt 2): success. Conclusion: a flaky test, not a reproducible defect. The scanner now logs this case.
- DOC-003: new `eng.release` work order `7cc6691c` opened https://github.com/Zeyadali2710/Studio/pull/99; it is waiting on decision `079a0f86`.
- C1–C3: https://github.com/Zeyadali2710/Studio/pull/100 (DEC-072).
- Migration 0049: https://github.com/Zeyadali2710/Studio/pull/101. Applied 0000–0049 on `postgis/postgis:16-3.4` with Supabase-style default grants; `has_table_privilege` is false for anon, authenticated and public.
- Materiality: test `accountant sets and clears materiality…` (set, refuse negative, refuse viewer, clear, audit before/after).
- Obligations: OBL-GST and OBL-SERR set to `awaiting_founder`; decisions `054780e2`, `49af8513`. Test `approving a legal obligation decision confirms…`.
- Cloud: `infra/cloud/setup.sh` passes `bash -n` and shellcheck; both units pass `systemd-analyze verify` (Ubuntu 24.04 container). Prices are from hetzner.com/cloud/cost-optimized and netcup.com/en/server/arm-server, fetched 13 Nov.
- Independent review: Codex reviewed the code diff (2 findings, both fixed, re-review clean) and the infra diff (3 findings: firewall and `tailscale serve` fixed; worker→ops escalation via DB owner login and worker-owned git config documented as OPS-INFRA-02, not fixed).
- **Moved to the homelab (13 Nov, evening).** CT 106 created on pve (4 cores, 6 GB limit, unprivileged, nesting+keyctl, uid map widened to 262144 so per-user rootless Docker fits; `/etc/subuid` and `/etc/subgid` backed up as `*.bak-ops`). Docker hello-world runs for `ops` and `opsworker`. `opsworker` cannot read `.env` or the App key, either directly or via `docker run -v`. DB moved with pg_dump/pg_restore: 122 cases, 739 work orders, 1801 audit rows, 1 user on both sides. Both units are active; `/ready` is ready over https://studio-ops.tailf137cc.ts.net. Claude token verified for both users, Codex logged in (ChatGPT).
- Studio PR #99 merged by Ops itself (merge `13ab2999`) after the founder's decision `079a0f86`: the first live PR → decision → merge. #101 and #100 merged (#100 after rebase).
- Flaky `payment-methods` test filed as engineering proposal `d0979594` (second CI failure, run 43384835178).
