# Studio Ops: setup guide (finances, accounts, deployment, monitoring)

Written 16 Nov 2026 from the repo, `docs/BACKLOG.md`, `docs/RESUME.md` and a look at CT 106. Order matters: do Part 1 first, because it protects everything else.

How to read it: **You** = needs your login, money or sign-off. **Check** = something I could not confirm from here.

Where things live on CT 106 (`192.168.0.189`, `ssh -i ~/.ssh/pve_ops root@192.168.0.189`):
- Ops secrets: `/srv/studio-ops/.env` (owner `ops`, mode 0600). Currently holds: GITHUB_APP_ID, GITHUB_APP_PRIVATE_KEY_PATH, OPS_DATABASE_URL, OPS_SANDBOX_MEMORY, CLAUDE_CODE_OAUTH_TOKEN, STUDIO_SUPPORT_DATABASE_URL.
- Worker secrets: `/etc/studio-ops/worker.env`.
- After editing `.env`: `systemctl restart studio-ops` and then `systemctl restart studio-ops-worker` (that order).
- Add a secret as `sudo -iu ops bash -c 'echo "NAME=value" >> /srv/studio-ops/.env'`, then restart.

---

## Part 1. Backups (do this first)

**Finding:** CT 106 has no backup job. No cron or timer for a database dump, and `/var/backups` only has the OS's own package files. `docs/ACCEPTANCE_MATRIX.md` mentions `scripts/restore-drill.sh`, but that file is not in the repo. Everything Ops knows (decisions, audit, finance, cases) lives in one local Postgres on one LXC.

1. **Proxmox snapshot backup (You, 5 minutes).** In the Proxmox web UI (`https://192.168.0.50:8006`): Datacenter, Backup, Add. Select CT 106 only. Schedule nightly. Mode: snapshot. Storage: any disk that is not the same one as the container. Keep last 7.
2. **Off-box copy (You).** Proxmox backups on the same machine do not survive the machine dying. Copy the nightly dump to your Mac or a cloud bucket. Simplest: a weekly `scp` of the dump below to your Mac.
3. **Database dump on CT 106.** As root on CT 106:
   ```bash
   install -d -o ops -m 0700 /home/ops/backups
   cat >/etc/cron.d/studio-ops-dump <<'EOF'
   17 3 * * * ops . /srv/studio-ops/.env; pg_dump "$OPS_DATABASE_URL" -Fc -f /home/ops/backups/ops-$(date +\%a).dump
   EOF
   ```
   This keeps seven rolling files (Mon..Sun). **Check** that `pg_dump` is installed on CT 106 (`which pg_dump`); if not, `apt install postgresql-client-16`.
4. **Prove a restore works.** On any machine with Postgres: `createdb restore_test && pg_restore --no-owner -d restore_test ops-Mon.dump`, then `psql restore_test -c 'select count(*) from audit'`. A backup you have not restored is a guess.

---

## Part 2. The failing integration (hosted-worker)

Dashboard shows `hosted-worker is failing`: "Failed after retries: Backup bucket returned 403 (credentials expired)". That wording comes from the design data; in your live data open **Settings, Integrations** to read the real error before acting.

1. Open **Settings, Integrations, hosted-worker** and read the error and "next action".
2. If it is the coding worker's Claude login: on CT 106 run `sudo -iu opsworker claude setup-token`, put the token in `/etc/studio-ops/worker.env` as `CLAUDE_CODE_OAUTH_TOKEN=...`, then restart both services.
3. If it is Codex: `sudo -iu opsworker codex login --device-auth`.
4. Re-run the check. The integration returns to ok on the next supervisor pass.

---

## Part 3. Decisions waiting in the app (You, in `/decisions`)

None of these need a key. They unlock unattended work.

1. **Standing policies.** Read `docs/STANDING_POLICIES.md`, then approve only the ones you accept. They gate: customer replies, Studio merges, staging deploys, posting. `customer-replies` is already approved. Unapproved policies make work wait with "is proposed, not approved".
2. **Dependency fixes.** `/engineering`, Approve the dependency requests you want. Each runs `pnpm update/install` in a sandbox clone, then independent review, then a PR. Start with the critical ones.
3. **Studio PRs.** Merge on GitHub the Studio PRs listed in `docs/RESUME.md` (#99, #100, #101) if still open. **Check** whether they were already merged. Merging is always your action.
4. **Legal obligations.** OBL-GST and OBL-SERR are marked `awaiting_founder`. Approving one confirms the obligation and stores your note as evidence. Talk to your accountant or lawyer first.

---

## Part 4. Finances

### 4a. Real bank data (works today)
1. **Finance, Reconciliation tab**: paste a bank CSV with columns `date,description,amount,reference`. Example row: `2026-11-03,PAYOUT,184.50,po_xxx`. Use the payout id from Stripe in the reference so the bank line settles against the Stripe payout.
2. Rejected files say why (the page shows "bank file was rejected" and the reason).

### 4b. Materiality threshold (You + accountant)
1. Ask your accountant for a dollar figure below which a mismatch is ignorable (for example A$1).
2. Enter it on **Finance, Overview, Exceptions** (founder or accountant) or **Settings, Controls and budgets**. Until set, every difference escalates.

### 4c. Stripe
**Finding:** `STRIPE_RESTRICTED_KEY` is listed on the integration, but nothing in `src/` calls the Stripe API (the only outbound API call in `src/` is Resend). A key alone will not pull Stripe data. Today Stripe lines come from the demo fixture. Real reconciliation needs either a small ingest job to be built, or a Stripe CSV import. Ask me to build it; the key steps below are what you would do first.
1. Stripe Dashboard, Developers, API keys, **Create restricted key**.
2. Give it read only on: Balance transactions, Payouts. Nothing else.
3. Add to `.env` as `STRIPE_RESTRICTED_KEY=rk_live_...` (use a test-mode key first).

### 4d. Real forecast inputs
The forecast is labelled "placeholder inputs". Open **Finance, Forecast tab**, Assumptions, and replace placeholders with real opening cash, expected receipts and costs, then save. Each change creates a new version. Review the numbers with your accountant before relying on runway.

### 4e. Accountant login
On CT 106: `sudo -iu ops bash -c 'cd /srv/studio-ops && node src/main.ts user:add accountant accountant'`. It prints how to set the password and TOTP. The accountant role only sees Headquarters, Finance and the Audit log.

---

## Part 5. Outbound email (Resend)

1. resend.com, Domains: add and verify `join-studios.com` (it gives you DNS records for Cloudflare: SPF, DKIM).
2. API Keys, create a key with permission **Sending access**, domain `join-studios.com`.
3. `.env`: `RESEND_API_KEY=re_...`. Optional: `SUPPORT_FROM="Studio Support <support@join-studios.com>"`.
4. Restart both services.
5. Make sure the `customer-replies` policy is approved. Test with one low-stakes support case and check Resend's log.
Until this is done, replies are journaled as "recorded, not delivered".

---

## Part 6. Inbound support email and other webhooks

**Important constraint:** Ops is reachable only on your tailnet. Resend, Sentry and Stripe cannot reach a tailnet address. Choose one:
- **Tailscale Funnel** for one path only (public HTTPS to `/hooks/*`), or
- a small **Cloudflare Worker / Email Routing** relay that forwards to a Funnel URL.

**Second constraint:** `/hooks/inbound-email` and `/hooks/sentry` verify an HMAC-SHA256 over `"<unix-seconds>.<raw body>"` with headers `x-ops-timestamp` and `x-ops-signature` (Sentry: `sentry-hook-signature`). Sentry and Resend sign differently by default (no `x-ops-timestamp`), so their webhooks will be rejected with 401 unless a relay adds those headers. A relay (Cloudflare Worker, about 30 lines) is the clean answer. Ask me to write it.

Secrets: generate each with `openssl rand -hex 32`, then `.env`:
- `INBOUND_WEBHOOK_SECRET=...` for support@ mail
- `SENTRY_WEBHOOK_SECRET=...` for Sentry

### Inbound support email
1. Cloudflare Email Routing (or Resend Inbound) for `support@join-studios.com` to the relay.
2. Relay posts JSON `{"messageId","inReplyTo","from","subject","text"}` to `https://<funnel-host>/hooks/inbound-email` with the two headers above. `from` is the single SMTP envelope sender.
3. Replies on a known thread attach to that case; new mail opens a support case.

### Sentry
1. Create four projects: api, customer, business, ops.
2. Settings, Developer settings, **Internal integration**: webhook URL = relay, scope: issue read, event: issue.
3. Fatal issues open as P1, others P2 in Reliability.

---

## Part 7. External uptime monitor (You, 10 minutes)

This is the one signal that does not depend on Ops being alive.
1. Better Stack or UptimeRobot free tier.
2. Monitor 1: `https://api-staging.join-studios.com/ready`. Monitor 2: Ops `/ready`.
3. Ops is on a tailnet, so monitor 2 cannot be checked from the internet. Options: Funnel just `/ready`, or run the monitor from a device on the tailnet, or use a heartbeat (Ops pings the monitor). **Check** which fits; the simplest is a Funnel on `/ready` only.
4. Alert to your phone (push or SMS, not email).

---

## Part 8. Studio support intake (already live)

`STUDIO_SUPPORT_DATABASE_URL` is in `.env` and migration 0049 is applied on staging. Dashboard still shows `studio-support-source` as not configured in the local design data; on the live site **Check Settings, Integrations**. If it shows not set up, run the runbook in `docs/studio-interface/OPS-STUDIO-001.md` (steps 1 and 2) from a machine on the tailnet.

---

## Part 9. Optional, later

- **Search Console** (growth analytics): Google Cloud, create a service account, enable Search Console API, add its email as a user on the property, `GSC_SERVICE_ACCOUNT=<json>` in `.env`. No ingest code was found in `src/`, so ask before spending time on it.
- **Social channel**: choose one channel first. Nothing posts without an approved policy.
- **Trigger.dev**: not needed while the built-in scheduler works.
- **Cloud VM** (`infra/cloud/README.md`): only if you want Ops to run when the homelab is off. Cost about €11 per month.
- **IdP/MFA**: password plus TOTP is in place; add Cloudflare Access only if Ops goes public.

---

## Suggested order

1. Part 1 (backups). 2. Part 2 (hosted-worker). 3. Part 3 (decisions). 4. Part 7 (uptime). 5. Part 4a, 4b, 4d, 4e (finance basics). 6. Part 5 (Resend). 7. Part 6 only when you want inbound mail or Sentry; ask me for the relay. 8. Part 4c only after the Stripe ingest exists.
