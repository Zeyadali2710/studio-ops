# Studio Ops implementation backlog

States: `READY` (next to build) · `BLOCKED-EXT` (needs you or a third party; exact next action given) · `DONE` (evidence in `EVIDENCE.md`).
Pick order for the next session: the top READY item, unless a BLOCKED-EXT item was unblocked.

## Status of the founder items (17 Nov 2026, checked against the live system)

| ID | State | Evidence / what is left |
|---|---|---|
| OPS-STUDIO-001 | DONE | Migration 0049 approved and applied; `ops_reader` role in use; `studio-support-source` ok |
| OPS-ENG-DEP | IN PROGRESS | Dependency requests run on their own once policies allow; four were stuck behind file locks and are being rescheduled |
| OPS-POL-01 | DONE | All 14 standing policies active (16 and 17 Nov); `studio-pull-requests` raised to 25 per day |
| OPS-INT-CODEX | DONE | `codex-cli` probe ok |
| OPS-INT-GH | DONE | `github-app` probe ok; Ops opened Studio PR #107 |
| OPS-INT-MAIL | DONE | Resend key live; inbound mail through the Cloudflare relay; reply to a test email confirmed |
| OPS-INT-UPTIME | DONE (external) | Uptime Kuma on studio-lab watches Ops `/ready`; Ops cannot see it, so it is confirmed by the founder on Settings |
| OPS-INT-SENTRY | DONE | Projects `studio-api`, `studio-customer`, `studio-business`, `studio-ops`; webhook through the relay verified end to end |
| OPS-INT-STRIPE | PARTIAL | Test-mode key probed and importing; test data is kept out of reconciliation. Needs a live key and a real bank CSV at launch |
| OPS-INFRA-01 | DONE | Ops on CT 106; API on staging; both reachable over Tailscale |
| OPS-INFRA-02 | NOT NEEDED NOW | CT 106 runs the real worker; a hosted fallback is only worthwhile if the homelab is a single point of failure you cannot accept |
| OPS-IDP | OPTIONAL | Password plus TOTP in place |
| OPS-LEGAL | YOURS | Open obligations are for your lawyer and accountant (GST and SERR confirmed) |
| OPS-BACKUP | DONE | Nightly `scripts/backup.sh` on CT 106; restore drill passed 17 Nov |

## Ready to build next (agent-executable)

| ID | Item | Acceptance |
|---|---|---|
| OPS-ENG-06 (DONE 17 Nov: PR #107) | Studio PR creation in `eng.release` behind a proposed `studio-pull-requests` policy (needs OPS-INT-GH) | A verified Studio task opens a PR with diff, review and QA evidence in the body |
| OPS-ENG-07 | Run Studio's DB suites (`TZ=UTC pnpm --filter @studio/db test`, then api) sequentially against the synthetic test DB inside task clones | Ops checks match Studio CI for touched packages |
| OPS-ENG-08 | DONE for checks (Docker sandbox, Studio default). Remaining: run the Claude CLI session itself in a container (needs a container-side login) | `docker run` with a read-only mount of the clone, no network except the npm registry, memory limit |
| OPS-ENG-09 | Approve/reject of in-flight Studio tasks from `/engineering` pushes results back into Studio `ai/TASKS.md` (after INSTRUCTION_CONFLICTS C2 is accepted) | Merged Ops work appears in Studio state |
| OPS-PRIV-01 | Retention for restricted customer evidence in Ops (erasure parity with Studio) | Your privacy decision recorded; an erasure event purges Ops copies |
| OPS-EVAL-01 | Evaluation set from redacted historical Studio cases (spec §7): UI bug, payment anomaly, privacy complaint, ambiguous ticket, injection, provider outage | Routing accuracy, false escalations, cost, recorded weekly by `knowledge.scorecards` |
| OPS-GROWTH-01 | Analytics source (Search Console) and attributed test conversion (spec §13) | Needs the Search Console grant |
| OPS-SEC-01 | Webhook timestamps DONE (signature covers timestamp, 5-min window, reply dedupe). Remaining: Resend ambiguous sends older than 24h reconcile via the email list API; bind approved decisions to the requesting work order | Replayed webhook is ignored; late ambiguous send not duplicated |
| OPS-SCALE-01 | Raise `coding_concurrency` to 2 only if `docs/MEASUREMENTS.md` shows headroom | Peak tree RSS under 50% of free RAM with one job |

## Done in this session
See `ACCEPTANCE_MATRIX.md` (statuses) and `EVIDENCE.md` (commands and results).

| OPS-INFRA-02 | DONE 14 Nov | Worker→ops isolation on the VM (Codex review 13 Nov): restricted `opsworker` Postgres role (no writes to settings/policies/users/integrations, no UPDATE on decisions), suites green under that role; release fetches the commit into an ops-owned clone instead of running git in worker-owned clones. Needed before relying on `infra/cloud` user separation. |
