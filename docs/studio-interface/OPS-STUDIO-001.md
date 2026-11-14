# OPS-STUDIO-001 — read-only support intake view for Studio Ops

**Status:** live on staging since 14 Nov 2026. Migration 0049 (Studio PR #101) was applied with the staging redeploy of `e0fd8fc`. Role `ops_reader` exists on the staging Supabase project (case A), and the Ops service on CT 106 has `STUDIO_SUPPORT_DATABASE_URL` (pooler user `ops_reader.<ref>`, `sslmode=require`). Checked as `ops_reader`: it can read the view; `support_requests`, `users` and DDL are denied. Production needs the same steps on the Sydney project.
**Why:** spec §10 asks for Studio's stored `support_requests` to reach Ops through a reviewed read interface. Ops must never hold Studio's application database credentials.

## Studio migration `0049_ops_support_view.sql` (proposed text)

```sql
-- OPS-STUDIO-001. Studio Ops reads new support requests through this view only.
-- Columns are limited to what triage needs. The user id is replaced by a
-- per-request reference, so Ops never learns who sent which message; Support
-- replies go back through Studio's own email path.
CREATE VIEW ops_support_requests AS
  SELECT id, app, topic, message, created_at
    FROM support_requests;

COMMENT ON VIEW ops_support_requests IS 'Read by Studio Ops (OPS-STUDIO-001). Erasure deletes the base row, so the view follows.';
```

## Operator step (runbook; credentials never go in a migration)

```sql
CREATE ROLE ops_reader LOGIN PASSWORD '<generated, stored only in the Ops secret store>';
GRANT CONNECT ON DATABASE studio TO ops_reader;
GRANT USAGE ON SCHEMA public TO ops_reader;
GRANT SELECT ON ops_support_requests TO ops_reader;
ALTER ROLE ops_reader SET statement_timeout = '5s';
```

Then set `STUDIO_SUPPORT_DATABASE_URL` for Ops (staging first). Ops reads `id, app, topic, message, created_at` (`src/departments.ts`, `supportIngest`). Before applying, switch that query to `FROM ops_support_requests`.

## Security notes
- Erasure: Studio deletes `support_requests` rows on account erasure (migration 0040), and the view follows. Ops copies stay in a `restricted` case; Ops retention for them needs your privacy decision (BACKLOG OPS-PRIV-01).
- Network: staging Postgres is on `studio-lab`, reachable over Tailscale only. Restrict `pg_hba` for `ops_reader` to the Ops host's Tailscale address.

## Step 7: exact commands (run after PR #101 is merged and migrated on staging)

I could not look this up myself: Tailscale SSH to `studio-lab` needs your browser approval. Studio's runbook says the staging API reads `DATABASE_URL` from `~/studio-api/api.env`, and that the database name is `postgres` on Supabase. So step 1 tells you which case you are in. Ops host Tailscale IP today: `100.72.245.69` (this Mac; it changes when Ops moves to the VM).

**1. Find the database (prints host, db and user, never the password).**
```bash
ssh zeyad@100.77.188.62
docker ps --format '{{.Names}}\t{{.Image}}\t{{.Ports}}'
docker exec studio-api-api-1 printenv DATABASE_URL | sed -E 's#(//[^:]+):[^@]*@#\1:***@#'
```
If the host ends in `supabase.co` or `supabase.com`, follow **A**. If it is a container name such as `studio-postgres` or `localhost`, follow **B**.

**2. Create the role (both cases; uses the API's own connection, the password is generated on the box).**
```bash
DB="$(docker exec studio-api-api-1 printenv DATABASE_URL)"
PW="$(openssl rand -base64 24 | tr -d '/+=')"
docker run --rm -i -e DB="$DB" -e PW="$PW" postgres:16-alpine sh -c 'psql "$DB" -v ON_ERROR_STOP=1 -v pw="$PW"' <<'SQL'
SELECT 1 FROM ops_support_requests LIMIT 0;            -- fails if 0049 is not applied yet
CREATE ROLE ops_reader LOGIN PASSWORD :'pw';
SELECT format('GRANT CONNECT ON DATABASE %I TO ops_reader', current_database()) \gexec
GRANT USAGE ON SCHEMA public TO ops_reader;
GRANT SELECT ON ops_support_requests TO ops_reader;
ALTER ROLE ops_reader SET statement_timeout = '5s';
ALTER ROLE ops_reader SET default_transaction_read_only = on;
SQL
echo "$PW"   # copy it once, then: unset PW; clear
```

**3A. Supabase.** There is no pg_hba. The role can read one view and nothing else, read-only, 5 s per query. Network restrictions in the Supabase dashboard (Database → Network restrictions) apply to every role, the staging API included, so only allowlist if you add studio-lab's public IP too. Connection string for Ops, same host and port as the API's URL: user `ops_reader` on a direct connection (`db.<ref>.supabase.co:5432`), or `ops_reader.<ref>` on the pooler (`*.pooler.supabase.com`), plus `?sslmode=require`.

**3B. Postgres container on studio-lab.** Allow `ops_reader` only from the Ops host. First match wins, so insert the two lines at the top (replace `<ctr>`, `<user>`, `<db>` with what step 1 printed):
```bash
HBA="$(docker exec <ctr> psql -U <user> -d <db> -Atc 'SHOW hba_file')"
docker exec <ctr> sed -i "1i host all ops_reader 0.0.0.0/0 reject" "$HBA"
docker exec <ctr> sed -i "1i host <db> ops_reader 100.72.245.69/32 scram-sha-256" "$HBA"
docker exec <ctr> psql -U <user> -d <db> -c 'SELECT pg_reload_conf()'
```
Postgres must also listen on studio-lab's Tailscale address (`docker ps` shows the port mapping; it must not be `127.0.0.1:` only). Docker's proxy can hide the client IP. After the first Ops connection, check `SELECT client_addr FROM pg_stat_activity WHERE usename = 'ops_reader'` shows `100.72.245.69`; if it shows a `172.` address, tell me and I'll adjust the rule.

**4. Give Ops the URL** (on the Ops host, never in git). Add `?sslmode=require` at the end for A; leave it off for B (Tailscale already encrypts the link):
```bash
cd ~/Desktop/Projects/studio-ops
echo 'STUDIO_SUPPORT_DATABASE_URL=postgres://ops_reader:<password>@<host>:<port>/<db>' >> .env
scripts/service.sh restart
```
The `support.ingest` schedule polls every 60 seconds, so in-app requests show up in `/support` within about a minute, as cases with source `studio.support_requests`.
