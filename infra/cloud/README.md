# Studio Ops on one small cloud VM

Goal: Ops keeps running with every one of your devices off, you reach it from your phone and laptop, nothing is exposed to the internet, and the coding worker can't read Ops secrets. With this VM running, no separate backup coding worker is needed. The Mac can still add spare capacity with `node src/main.ts worker --coding` if you want it.

**Status: written, not yet run on a real VM.** The script and units pass `bash -n` and `systemd-analyze verify`. The first real run is step 2 below.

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
- **`/etc/studio-ops/worker.env`** holds only `OPS_DATABASE_URL=…` and `CLAUDE_CODE_OAUTH_TOKEN=…`. Then `sudo rm /etc/studio-ops/db.env`.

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

## Isolation, and what it does not cover yet

**Do not rely on the worker separation until OPS-INFRA-02 is done.** Independent review (Codex, 13 Nov) found that the worker can still reach the `ops` user two ways:
1. `worker.env` holds the database **owner** login. A model with a shell could edit `settings` (e.g. the `repos` check commands), `policies`, `decisions` or work-order inputs, and the `ops` service would then act on them.
2. Release (`ops`) runs git inside worker-owned task clones, and those clones' `.git/config` (hooks, `core.sshCommand`, filters) is under the worker's control.

The fix: a `opsworker` Postgres role with write access only to the queue/run/case/artifact tables it needs (no `settings`, `policies`, `users`, `integrations`, no `UPDATE` on `decisions`), tested by the suites running as that role; and release fetching the commit into an `ops`-owned clone instead of running git in the worker's clone. Until then the VM is no less safe than the Mac today, where everything runs as one user.

What the setup already gives:
- The coding worker (`opsworker`) cannot read `.env` or the GitHub App key. It has its own rootless Docker, so `docker run -v /:/host` reaches only its own files.
- It does hold the Ops database URL. A model with a shell could read work orders, though not secrets: integrations store env-var names, never values. A narrower Postgres role for the worker is a follow-up.
- `studio-lab`'s `pg_hba` rule for `ops_reader` must change to the VM's Tailscale IP (`tailscale ip -4` on the VM). See `docs/studio-interface/OPS-STUDIO-001.md`.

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
