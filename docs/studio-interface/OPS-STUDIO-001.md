# OPS-STUDIO-001 — read-only support intake view for Studio Ops

**Status:** prepared, not applied. It adds a Studio migration, so Studio's approval Level 2 applies: you see the change before it lands.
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
