# Studio Ops on one small cloud VM

Goal: Ops keeps running with every one of your devices off, you reach it from your phone and laptop, nothing is exposed to the internet, and the coding worker can't read Ops secrets. With this VM running, no separate backup coding worker is needed. The Mac can still add spare capacity with `node src/main.ts worker --coding` if you want it.

**Status: running on the homelab as CT 106 since 13 Nov 2026** (the LXC variant at the end of this file).

## 1. Pick the VM (prices checked 13 Nov 2026, excl. VAT)

| Option | Spec | Price | Note |
|---|---|---|---|
| **Hetzner CAX21** (recommended) | 4 Ampere vCPU, 8 GB, 80 GB NVMe, 20 TB | **€10.99/mo**, billed hourly with a monthly cap, no contract | The cost-optimized page currently says "currently unavailable" for every CAX size. Try the console (NBG1/HEL1/FSN1); stock comes and goes |
| netcup VPS 1000 ARM G12.5 | 4 ARM vCore, 8 GB, 128 GB NVMe | **€14.50/mo** on a 12-month term (1-month term exists, price not shown) | Fallback if CAX is still out of stock |
| Hetzner CAX11 | 2 vCPU, 4 GB | €6.49/mo | Too small: the Docker sandbox alone is capped at 4 GB |

8 GB is enough with coding concurrency 1 (Postgres ~0.5 GB, Ops ~0.5 GB, one sandbox ≤4 GB, model CLI ~0.5 GB). Both providers are in Europe, roughly 300 ms from Sydney. That is fine for a dashboard, and the API calls made from the VM don't care.

## 2. Base setup (on the VM, Ubuntu 24.04 arm64)

```bash
git clone https://github.com/<you>/studio-ops.git /tmp/ops-src     # or scp the repo
sudo bash /tmp/ops-src/infra/cloud/setup.sh
sudo tailscale up --ssh                 # approve in the browser; then the VM is on your tailnet
# From your laptop: `tailscale ssh root@<vm>` works? Then close public SSH:
sudo ufw enable                          # only Tailscale (and its UDP port) gets in from now on
```

## 3. Code, secrets, logins

```bash
sudo -iu ops
git clone <studio-ops repo> /srv/studio-ops && cd /srv/studio-ops && pnpm install --frozen-lockfile
# Studio: a read-only deploy key on the Studio repo (GitHub → Settings → Deploy keys) for fetching; PRs use the GitHub App.
ssh-keygen -t ed25519 -N '' -f ~/.ssh/studio_ro && cat ~/.ssh/studio_ro.pub
GIT_SSH_COMMAND='ssh -i ~/.ssh/studio_ro' git clone git@github.com:<you>/Studio.git /srv/studio-ops/Studio
git -C /srv/studio-ops/Studio config core.sshCommand 'ssh -i /home/ops/.ssh/studio_ro'
cp ~/.ssh/studio_ro* /tmp/ && exit
sudo install -o opsworker -m 0700 -d /home/opsworker/.ssh && sudo install -o opsworker -m 0600 /tmp/studio_ro* /home/opsworker/.ssh/ && sudo rm /tmp/studio_ro*
```

- **`/srv/studio-ops/.env`** (owner `ops`, mode 0600): copy the Mac's `.env`, then replace `OPS_DATABASE_URL` with the line from `/etc/studio-ops/db.env`. Copy the GitHub App key to `/srv/studio-ops/github-app.pem` (0600) and point `GITHUB_APP_PRIVATE_KEY_PATH` at it.
- **Claude**, once per user (long-lived token from your subscription):
  `sudo -iu ops claude setup-token` and put the token in `.env` as `CLAUDE_CODE_OAUTH_TOKEN=…`.
  `sudo -iu opsworker claude setup-token` and put that token in `/etc/studio-ops/worker.env`.
- **Codex** (coding worker only): `sudo -iu opsworker codex login --device-auth`.
- **`/etc/studio-ops/worker.env`** holds only `OPS_DATABASE_URL=…` (the restricted `opsworker` login, written by setup.sh) and `CLAUDE_CODE_OAUTH_TOKEN=…`. Then `sudo rm /etc/studio-ops/db.env`.

## 4. Move the database (stop the Mac first so nothing writes during the copy)

On the Mac:
```bash
scripts/service.sh uninstall
docker exec studio-ops-postgres pg_dump -U ops -d studio_ops -Fc > /tmp/studio_ops.dump
scp /tmp/studio_ops.dump <vm-tailscale-name>:/tmp/
```
On the VM:
```bash
sudo -iu ops sh -c '. /srv/studio-ops/.env; pg_restore --no-owner --role=ops -d "$OPS_DATABASE_URL" /tmp/studio_ops.dump' && rm /tmp/studio_ops.dump
sudo -iu ops sh -c '. /srv/studio-ops/.env; psql "$OPS_DATABASE_URL"'   # then run the next line inside psql
#   UPDATE settings SET value = jsonb_set(value, '{fixture,path}', '"/srv/ops-shared/var/fixture-repo"') WHERE key = 'repos';
sudo systemctl enable --now studio-ops studio-ops-worker
sudo tailscale serve --bg 4600   # dashboard at https://<vm>.<tailnet>.ts.net from your phone and laptop
```
Then check: `/ready` returns `ready`, `/settings` lists both workers, and the restore drill (Reliability) passes on the next run. Old Mac-path artifacts in the DB still point at `~/Desktop/...`. They stay readable as metadata only, and new evidence lands in `/srv/ops-shared/var`.

Inbound webhooks (`/hooks/*`, needed for email and Sentry) are not exposed by this setup. When those are connected, add a Cloudflare Tunnel for `/hooks/*` only.

## Isolation (OPS-INFRA-02, done 14 Nov 2026)

The coding worker (`opsworker`) runs model sessions, so everything it can reach is treated as reachable by a model with a shell. It is in group `ops` only to read the code and the shared folder.
- **Database:** its own login, `opsworker`. Ops re-applies an allow-list on every start (`grantWorker` in `src/bootstrap.ts`): it writes only the queue, run, case, artifact and heartbeat tables it needs; it cannot touch `settings`, `policies`, `integrations`, `budgets`; cannot read `users` or `sessions`; can only append to `audit`; and can file a decision but never set its status. `test/security.test.ts` checks each denial; the acceptance suite runs all coding work under this role.
- **Release:** review writes the approved commit to a git bundle in the shared folder. Release (as `ops`) fetches it into its own repository in `~ops/release` (`OPS_RELEASE_DIR`), checks the SHA against the reviewed commit, and pushes from there. Ops never runs git inside a worker clone.
- **Task clones:** `/srv/ops-shared/ws` belongs to `opsworker` alone (0700). Ops never reads a clone.
- **Files:** `/home/ops` is 0700 (so `.claude`, `.codex` and keys are out of reach), ops's shell umask is 022, and setup.sh removes group write under `/srv/studio-ops`. Before this, 3,741 files there, including `src/` and `node_modules`, were group-writable: the worker could have edited Ops itself.
- The worker cannot read `.env` or the GitHub App key, and it has its own rootless Docker.

Still open: the worker can insert or update work orders (it needs to, for its own leases and to queue a review), so it could queue work. Anything with an effect still goes through the policy gate, and merges wait for your decision. Artifact files in the shared folder are worker-writable; their SHA-256 is recorded in the database when written.

## Alternative: the homelab (GMKtec NucBox M8), A$0

Host: Ryzen 5 PRO 6650H (6 cores / 12 threads), **16 GB soldered LPDDR5 (cannot be upgraded)**, 512 GB NVMe, one spare M.2 slot. Proxmox runs `studio-lab` as a 4 GB LXC (it uses about 0.4 GB).
Measured Ops need (`docs/MEASUREMENTS.md`): service 60 MB, Postgres ~200 MB, Claude CLI ~190 MB per session, one coding job peaks at 1.8 GB, and Studio's jest suite ~1 GB per sandbox container.

Measured on the host (13 Nov): 14 GiB usable, 7.9 GiB used plus 1.9 GiB swap, 6.5 GiB available. Running guests: crafty-controller (5.7 GB limit), studio-lab (4), lifeos VM (4), uptimekuma (1), filedrop (0.5). job-agent (8), jellyfin (2) and kali (2) are stopped.

Plan: an **LXC container** (CT 106), not a VM. An LXC limit is a ceiling rather than a reservation, so Ops uses ~0.5 GB idle and ~3 GB only during a coding job. A VM would hold its full 6 GB permanently. Give it 4 cores, a 6 GB limit, 2 GB swap, 64 GB disk, and `OPS_SANDBOX_MEMORY=3g`. Keep job-agent and jellyfin stopped while Ops runs. If swap keeps growing, lower crafty-controller's limit or stop it when nobody is playing.

```bash
# on pve
pveam update && pveam available | grep ubuntu-24.04          # note the exact template name
pveam download local <ubuntu-24.04-standard_…_amd64.tar.zst>
pct create 106 local:vztmpl/<that template> --hostname studio-ops --cores 4 --memory 6144 --swap 2048 \
  --rootfs local-lvm:64 --net0 name=eth0,bridge=vmbr0,ip=dhcp --unprivileged 1 --features nesting=1,keyctl=1 --onboot 1
# Tailscale inside an unprivileged LXC needs the tun device:
printf 'lxc.cgroup2.devices.allow: c 10:200 rwm\nlxc.mount.entry: /dev/net/tun dev/net/tun none bind,create=file\n' >> /etc/pve/lxc/106.conf
pct start 106 && pct enter 106    # then steps 2–4 above
```
Untested here: rootless Docker inside an unprivileged LXC (nesting and keyctl are what it needs). If `dockerd-rootless-setuptool.sh` fails, use a VM with 5 GB instead.
What you give up compared with the cloud: it stops during home power or internet outages (a UPS covers short ones), and a heavy job slows staging and Minecraft (they share 6 cores).
