-- Backend A: reliability probes, metric samples, maintenance windows, backups, restore exercises, runbooks and runbook execution requests.
-- No synthetic samples. A probe row only declares a target; samples arrive from a real prober (external: see GAP-REGISTER G-REL-1).

CREATE TABLE service_probes (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  service_id   text NOT NULL,               -- matches Svc.id in reliability-services.ts (api, database, customer-app, ...)
  name         text NOT NULL,
  kind         text NOT NULL CHECK (kind IN ('http','tcp','heartbeat','manual')),
  target       text NOT NULL,               -- URL / host:port / heartbeat component
  interval_s   integer NOT NULL DEFAULT 300 CHECK (interval_s >= 30),
  enabled      boolean NOT NULL DEFAULT true,
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (service_id, name)
);

CREATE TABLE service_metrics (
  id          bigserial PRIMARY KEY,
  probe_id    uuid NOT NULL REFERENCES service_probes(id) ON DELETE CASCADE,
  at          timestamptz NOT NULL DEFAULT now(),
  up          boolean NOT NULL,
  latency_ms  integer CHECK (latency_ms >= 0),
  status_code integer,
  error       text
);
CREATE INDEX service_metrics_probe_at ON service_metrics (probe_id, at DESC);

CREATE TABLE maintenance_windows (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  service_id  text,
  title       text NOT NULL,
  starts_at   timestamptz NOT NULL,
  ends_at     timestamptz NOT NULL,
  status      text NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled','in_progress','completed','cancelled')),
  notes       text,
  created_by  text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  CHECK (ends_at > starts_at)
);
CREATE INDEX maintenance_windows_start ON maintenance_windows (starts_at);

CREATE TABLE backups (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  system       text NOT NULL,               -- e.g. database, object-storage
  taken_at     timestamptz NOT NULL,
  size_bytes   bigint CHECK (size_bytes >= 0),
  location     text NOT NULL,
  retain_until timestamptz,
  digest       text,
  status       text NOT NULL DEFAULT 'ok' CHECK (status IN ('ok','failed','expired')),
  rto_minutes  integer CHECK (rto_minutes > 0), -- recovery time objective for this system
  rpo_minutes  integer CHECK (rpo_minutes > 0), -- recovery point objective
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX backups_system_taken ON backups (system, taken_at DESC);

CREATE TABLE restore_exercises (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  backup_id     uuid REFERENCES backups(id),
  work_order_id uuid REFERENCES work_orders(id),
  started_at    timestamptz NOT NULL DEFAULT now(),
  finished_at   timestamptz,
  status        text NOT NULL DEFAULT 'running' CHECK (status IN ('running','succeeded','failed')),
  rto_actual_ms bigint CHECK (rto_actual_ms >= 0),
  notes         text
);
CREATE INDEX restore_exercises_started ON restore_exercises (started_at DESC);

CREATE TABLE runbooks (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug        text NOT NULL UNIQUE,
  title       text NOT NULL,
  service_id  text,
  steps       jsonb NOT NULL DEFAULT '[]',   -- ordered [{ "title": "...", "detail": "..." }]
  risk        text NOT NULL DEFAULT 'medium' CHECK (risk IN ('low','medium','high','critical')),
  version     integer NOT NULL DEFAULT 1,
  reviewed_at timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now()
);

-- A request to run a runbook. It never executes anything: it opens a founder decision (policy path). Execution tooling is external.
CREATE TABLE runbook_executions (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  runbook_id   uuid NOT NULL REFERENCES runbooks(id),
  case_id      uuid REFERENCES cases(id),
  decision_id  uuid REFERENCES decisions(id),
  requested_by text NOT NULL,
  reason       text NOT NULL DEFAULT '',
  status       text NOT NULL DEFAULT 'requested' CHECK (status IN ('requested','approved','rejected','cancelled')),
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX runbook_executions_runbook ON runbook_executions (runbook_id, created_at DESC);
