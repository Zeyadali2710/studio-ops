#!/usr/bin/env bash
# One-time setup of a fresh Ubuntu 24.04 VM (arm64 cloud, or amd64 e.g. a Proxmox VM on the homelab) for Studio Ops (see README.md).
#   sudo bash setup.sh            # safe to re-run
# Two unix users:
#   ops       dashboard, supervisor, department workers. Owns .env and the GitHub App key.
#   opsworker coding worker (model CLIs with file tools). Cannot read .env; gets only
#             the database URL and its own model login.
# Each user has its own rootless Docker, so a sandboxed check (or a model with a
# shell) cannot reach the host's root daemon. Nothing listens publicly: the
# dashboard is on 127.0.0.1 and published to your tailnet with `tailscale serve`.
set -euo pipefail
NODE_VERSION=22.23.2
ROOT=/srv/studio-ops            # code + .env (owner ops)
SHARED=/srv/ops-shared          # var/ (artifacts) and ws/ (task clones), group ops
[ "$(id -u)" = 0 ] || { echo "run with sudo"; exit 1; }
ARCH=$(dpkg --print-architecture)   # arm64 | amd64
case "$ARCH" in arm64) NODE_ARCH=arm64 ;; amd64) NODE_ARCH=x64 ;; *) echo "unsupported arch $ARCH"; exit 1 ;; esac

apt-get update -q
apt-get install -yq ca-certificates curl git jq uidmap slirp4netns dbus-user-session postgresql postgresql-contrib unattended-upgrades

# Node (pinned, official arm64 build) and pnpm via corepack.
if [ "$(node -v 2>/dev/null)" != "v$NODE_VERSION" ]; then
  curl -fsSL "https://nodejs.org/dist/v$NODE_VERSION/node-v$NODE_VERSION-linux-$NODE_ARCH.tar.xz" | tar -xJ -C /usr/local --strip-components=1
fi
corepack enable

# Docker from Docker's apt repo (rootless extras are not in Ubuntu's docker.io). The root daemon stays off.
if ! command -v dockerd-rootless-setuptool.sh >/dev/null; then
  install -m 0755 -d /etc/apt/keyrings
  curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
  echo "deb [arch=$ARCH signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu $(. /etc/os-release; echo "$VERSION_CODENAME") stable" > /etc/apt/sources.list.d/docker.list
  apt-get update -q && apt-get install -yq docker-ce docker-ce-cli docker-ce-rootless-extras
  systemctl disable --now docker.service docker.socket
fi

# Tailscale (founder access from phone and laptop; no public ports).
command -v tailscale >/dev/null || curl -fsSL https://tailscale.com/install.sh | sh
# Firewall: nothing inbound except over Tailscale. Enabled later (README step 2), once `tailscale ssh` works, so this session is not cut off.
apt-get install -yq ufw
ufw default deny incoming && ufw default allow outgoing
ufw allow in on tailscale0 && ufw allow 41641/udp

# Model CLIs, installed globally; each user logs in separately (README).
npm install -g @anthropic-ai/claude-code @openai/codex

# Users and directories.
id ops >/dev/null 2>&1 || useradd -m -s /bin/bash ops
id opsworker >/dev/null 2>&1 || useradd -m -s /bin/bash -G ops opsworker
for u in ops opsworker; do loginctl enable-linger "$u"; done
mkdir -p "$ROOT" "$SHARED/var" "$SHARED/ws" /etc/studio-ops
chown ops:ops "$ROOT"; chmod 0750 "$ROOT"
chown -R ops:ops "$SHARED/var"; chown ops:ops "$SHARED"; chmod 2770 "$SHARED" "$SHARED/var"   # setgid: shared files stay group ops
# Task clones are the worker's alone: release reads review bundles from var/, never a clone. Group ops here would also
# break pnpm inside the rootless sandbox (it chowns files to their group, which the container cannot map).
chown -R opsworker:opsworker "$SHARED/ws"; chmod 0700 "$SHARED/ws"; find "$SHARED/ws" -type d -exec chmod g-s {} +
touch /etc/studio-ops/worker.env; chown opsworker:opsworker /etc/studio-ops/worker.env; chmod 0600 /etc/studio-ops/worker.env
# OPS-INFRA-02. opsworker is in group ops so it can read the code and the shared folder, which means
# anything group-writable under $ROOT or ~ops is a way into the ops account (code, .claude hooks).
# ops's home is private, its shell umask keeps deploys and installs read-only to the group,
# and release works in ~ops/release (OPS_RELEASE_DIR), which the worker cannot reach.
chmod 0700 /home/ops
grep -q '^umask 022' /home/ops/.profile || echo 'umask 022' >> /home/ops/.profile
install -o ops -g ops -m 0700 -d /home/ops/release
# Only the worker opens a clone it does not own: it clones tasks from ops's Studio checkout. Ops never runs git in worker clones.
git config --system --unset-all safe.directory 2>/dev/null || true
git config --system --add safe.directory "$ROOT/Studio"
git config --system --add safe.directory "$ROOT/Studio/.git"   # git checks this path when cloning from it

# Rootless Docker per user.
# In an LXC, Ubuntu's rootlesskit AppArmor profile is not honoured as "unconfined" and denies
# dockerd's network sockets. It only exists to allow user namespaces, which this kernel does not restrict.
# slirp4netns has the same kind of profile; while it is loaded, containers have no network (inet sockets denied).
if [ "$(systemd-detect-virt)" = lxc ] && [ "$(sysctl -n kernel.apparmor_restrict_unprivileged_userns 2>/dev/null || echo 0)" = 0 ]; then
  for p in rootlesskit slirp4netns; do
    [ -f /etc/apparmor.d/$p ] || continue
    ln -sf /etc/apparmor.d/$p /etc/apparmor.d/disable/$p
    apparmor_parser -R /etc/apparmor.d/$p 2>/dev/null || true
  done
fi
for u in ops opsworker; do
  uid=$(id -u "$u")
  sudo -iu "$u" env XDG_RUNTIME_DIR=/run/user/$uid sh -c 'dockerd-rootless-setuptool.sh install >/dev/null && systemctl --user enable --now docker'
done

# Postgres: local socket and 127.0.0.1 only (Ubuntu default). Role and database for Ops.
if ! sudo -u postgres psql -Atc "SELECT 1 FROM pg_roles WHERE rolname = 'ops'" | grep -q 1; then
  PW=$(openssl rand -hex 24)
  sudo -u postgres psql -v ON_ERROR_STOP=1 -c "CREATE ROLE ops LOGIN PASSWORD '$PW'" -c "CREATE DATABASE studio_ops OWNER ops"
  echo "OPS_DATABASE_URL=postgres://ops:$PW@127.0.0.1:5432/studio_ops" > /etc/studio-ops/db.env
  chmod 0600 /etc/studio-ops/db.env
  echo "Database created. URL is in /etc/studio-ops/db.env (copy it into $ROOT/.env, then delete db.env)."
fi
# The coding worker's own login (OPS-INFRA-02). Ops grants it an allow-list on every start (src/bootstrap.ts).
if ! sudo -u postgres psql -Atc "SELECT 1 FROM pg_roles WHERE rolname = 'opsworker'" | grep -q 1; then
  PW=$(openssl rand -hex 24)
  sudo -u postgres psql -v ON_ERROR_STOP=1 -c "CREATE ROLE opsworker LOGIN PASSWORD '$PW'" -c "GRANT CONNECT ON DATABASE studio_ops TO opsworker"
  sed -i '/^OPS_DATABASE_URL=/d' /etc/studio-ops/worker.env
  echo "OPS_DATABASE_URL=postgres://opsworker:$PW@127.0.0.1:5432/studio_ops" >> /etc/studio-ops/worker.env
  echo "Worker database login created in worker.env. Restart studio-ops first (it applies the grants), then studio-ops-worker."
fi

install -m 0644 "$(dirname "$0")/studio-ops.service" "$(dirname "$0")/studio-ops-worker.service" /etc/systemd/system/
sed -i "s/@OPS_UID@/$(id -u ops)/; s/@WORKER_UID@/$(id -u opsworker)/" /etc/systemd/system/studio-ops.service /etc/systemd/system/studio-ops-worker.service
systemctl daemon-reload
[ -d "$ROOT" ] && chmod -R g-w "$ROOT"   # re-run after any deploy done with a group-writable umask
echo "Base setup done. Continue with README.md step 3 (code, .env, logins), then: systemctl enable --now studio-ops studio-ops-worker"
