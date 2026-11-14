# Studio Ops implementation backlog

States: `READY` (next to build) · `BLOCKED-EXT` (needs you or a third party; exact next action given) · `DONE` (evidence in `EVIDENCE.md`).
Pick order for the next session: the top READY item, unless a BLOCKED-EXT item was unblocked.

## Blocked on you (exact next action)

| ID | What it unblocks | Your next action |
|---|---|---|
| OPS-STUDIO-001 | Automatic Studio support ingestion (spec §10) | Approve decision "Studio migration 0049" in `/decisions`; then create the `ops_reader` role (runbook in `docs/studio-interface/OPS-STUDIO-001.md`) and put `STUDIO_SUPPORT_DATABASE_URL` in `studio-ops/.env` |
| OPS-ENG-DEP | Dependency fixes for 13 Studio modules (high/critical advisories) | In `/engineering`, Approve the dependency requests you want (they run `pnpm update/install`, so each needs your yes) |
| OPS-POL-01 | Unattended customer replies, Studio merges and staging deploys, posting and outreach | Review `docs/STANDING_POLICIES.md`, then approve the policies you accept in `/decisions` |
| OPS-INT-CODEX | Independent review by a second model family (today: same family, different model, recorded as such) | `npm i -g @openai/codex && codex login`. The router picks it up automatically for critical reviews. |
| OPS-INT-GH | Ops opens Studio PRs (merge stays a decision) | Register a GitHub App on `Zeyadali2710/Studio` only (pull_requests: write, checks: read, contents: write on `ops/*`); set `GITHUB_APP_ID` and `GITHUB_APP_PRIVATE_KEY` |
| OPS-INT-MAIL | Replies actually delivered (now journaled as "recorded, not delivered") | Restricted Resend key for support@join-studios.com in `RESEND_API_KEY`; route inbound support@ mail to `/hooks/inbound-email` with `INBOUND_WEBHOOK_SECRET` once Ops has a public URL (the relay must sign `<timestamp>.<body>` with HMAC-SHA256 into `x-ops-signature` and send `x-ops-timestamp`) |
| OPS-INT-UPTIME | §17.21: external alert when Ops itself is down | Create Better Stack or UptimeRobot monitors for `https://api-staging.join-studios.com/ready` and the Ops `/ready`, alerting your phone |
| OPS-INT-SENTRY | Error signals into Reliability | Sentry projects (api, customer, business, ops); internal integration webhook to `/hooks/sentry` with `SENTRY_WEBHOOK_SECRET` |
| OPS-INT-STRIPE | Real reconciliation (demo data today) | Restricted Stripe key with balance-transaction and payout read in `STRIPE_RESTRICTED_KEY`; and an accountant-approved `finance.materiality_cents` |
| OPS-INFRA-01 | Always-on API reachable from your phone | Choose: keep it on this Mac behind Tailscale (`OPS_HOST=<tailscale ip>`), or move API + DB to managed hosting (spec §1). `studio-lab` has only 4 GB and no Node. |
| OPS-INFRA-02 | Hosted worker fallback (M3) | Choose a host for `node src/main.ts worker --coding` (small VM, or GitHub Actions on a schedule). It needs Tailscale access to Ops Postgres and a Claude login. |
| OPS-IDP | Spec §5.11 IdP with MFA | Optional: today it is password + TOTP (DEC-OPS-005). Choose Cloudflare Access or similar when Ops goes public. |
| OPS-LEGAL | Compliance determinations | The obligations seeded from Studio blockers (B6, B7, B8, B16, B17, B23, B24, B27) stay with your lawyer and accountant |

## Ready to build next (agent-executable)

| ID | Item | Acceptance |
|---|---|---|
| OPS-ENG-06 | Studio PR creation in `eng.release` behind a proposed `studio-pull-requests` policy (needs OPS-INT-GH) | A verified Studio task opens a PR with diff, review and QA evidence in the body |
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
