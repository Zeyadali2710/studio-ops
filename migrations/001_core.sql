-- Studio Ops core schema. Hand-written SQL is the source of truth; applied
-- migrations are immutable (checksum-checked by src/db.ts).
-- Money: integer minor units (AUD cents). Instants: timestamptz (UTC).

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- Organisation -------------------------------------------------------------
CREATE TABLE departments (
  id            text PRIMARY KEY,
  name          text NOT NULL,
  lead_role     text NOT NULL,
  owner         text NOT NULL,              -- accountable human or role
  charter       text NOT NULL,
  paused        boolean NOT NULL DEFAULT false,
  pause_reason  text,
  retry_policy  jsonb NOT NULL DEFAULT '{"maxAttempts":3,"backoffSeconds":[30,300,1800]}',
  budget_share_bp integer NOT NULL CHECK (budget_share_bp BETWEEN 0 AND 10000)
);

CREATE TABLE roles (
  id            text PRIMARY KEY,           -- e.g. eng.senior_backend
  department_id text NOT NULL REFERENCES departments(id),
  title         text NOT NULL,
  tier          text NOT NULL CHECK (tier IN ('rules','local','fast','strong','critical')),
  seniority     text NOT NULL DEFAULT 'n/a',
  specialty     text NOT NULL DEFAULT 'general',
  tools         text[] NOT NULL DEFAULT '{}',
  paused        boolean NOT NULL DEFAULT false,
  last_heartbeat timestamptz
);

-- Cases ---------------------------------------------------------------------
CREATE TABLE cases (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind               text NOT NULL,          -- support, complaint, incident, engineering, eng_proposal, finance_exception, compliance, campaign, lead, product, executive, security
  source             text NOT NULL,
  source_external_id text NOT NULL,
  fingerprint        text,                   -- dedupe across open AND closed work (rejected/done never repeat)
  department         text NOT NULL REFERENCES departments(id),
  owner              text NOT NULL,          -- role id
  status             text NOT NULL DEFAULT 'open',
  severity           text NOT NULL DEFAULT 'P3' CHECK (severity IN ('P0','P1','P2','P3')),
  sensitivity        text NOT NULL DEFAULT 'internal' CHECK (sensitivity IN ('public','internal','restricted')),
  title              text NOT NULL,
  summary            text NOT NULL DEFAULT '',
  data               jsonb NOT NULL DEFAULT '{}',
  next_action        text,
  deadline           timestamptz,
  parent_id          uuid REFERENCES cases(id),
  hop_count          integer NOT NULL DEFAULT 0 CHECK (hop_count <= 5),
  demo               boolean NOT NULL DEFAULT false,
  version            integer NOT NULL DEFAULT 1,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  closed_at          timestamptz,
  UNIQUE (source, source_external_id)
);
CREATE UNIQUE INDEX cases_fingerprint ON cases (fingerprint) WHERE fingerprint IS NOT NULL;
CREATE INDEX cases_dept_status ON cases (department, status);

CREATE TABLE case_events (
  id       bigserial PRIMARY KEY,
  case_id  uuid NOT NULL REFERENCES cases(id),
  at       timestamptz NOT NULL DEFAULT now(),
  actor    text NOT NULL,
  kind     text NOT NULL,
  body     jsonb NOT NULL DEFAULT '{}'
);
CREATE INDEX case_events_case ON case_events (case_id, at);

-- Events / outbox -----------------------------------------------------------
CREATE TABLE outbox (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  type            text NOT NULL,
  schema_version  integer NOT NULL DEFAULT 1,
  case_id         uuid REFERENCES cases(id),
  payload         jsonb NOT NULL DEFAULT '{}',
  occurred_at     timestamptz NOT NULL DEFAULT now(),
  state           text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','delivered','dead')),
  attempts        integer NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  last_error      text,
  delivered_at    timestamptz
);
CREATE INDEX outbox_pending ON outbox (next_attempt_at) WHERE state = 'pending';

CREATE TABLE event_receipts (
  consumer  text NOT NULL,
  event_id  uuid NOT NULL,
  at        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (consumer, event_id)
);

-- Handoffs ------------------------------------------------------------------
CREATE TABLE handoffs (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  parent_case   uuid NOT NULL REFERENCES cases(id),
  child_case    uuid REFERENCES cases(id),
  from_dept     text NOT NULL REFERENCES departments(id),
  to_dept       text NOT NULL REFERENCES departments(id),
  kind          text NOT NULL,
  status        text NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed','accepted','rejected','completed')),
  reason        text,
  request       jsonb NOT NULL DEFAULT '{}',
  result        jsonb,
  deadline      timestamptz NOT NULL,
  escalated_at  timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  decided_at    timestamptz
);

-- Work orders, runs, leases -------------------------------------------------
CREATE TABLE work_orders (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  idem_key         text NOT NULL UNIQUE,
  case_id          uuid REFERENCES cases(id),
  parent_id        uuid REFERENCES work_orders(id),
  department       text NOT NULL REFERENCES departments(id),
  kind             text NOT NULL,           -- handler name, e.g. support.triage, eng.implement
  role             text NOT NULL REFERENCES roles(id),
  tier             text NOT NULL,
  risk             text NOT NULL DEFAULT 'low' CHECK (risk IN ('low','medium','high','critical')),
  mission          text NOT NULL DEFAULT '',
  scope            jsonb NOT NULL DEFAULT '{}', -- owned files/resources, repo, base commit
  acceptance       jsonb NOT NULL DEFAULT '[]',
  input            jsonb NOT NULL DEFAULT '{}',
  policy_version   text,
  budget_cents     integer NOT NULL DEFAULT 0 CHECK (budget_cents >= 0),
  priority         integer NOT NULL DEFAULT 50, -- lower runs first
  status           text NOT NULL DEFAULT 'queued'
                   CHECK (status IN ('queued','leased','succeeded','failed','cancelled','waiting','blocked')),
  wait_reason      text,
  attempts         integer NOT NULL DEFAULT 0,
  max_attempts     integer NOT NULL DEFAULT 3,
  not_before       timestamptz NOT NULL DEFAULT now(),
  deadline         timestamptz,
  lease_owner      text,
  lease_expires_at timestamptz,
  fencing_token    bigint NOT NULL DEFAULT 0,
  cancel_requested boolean NOT NULL DEFAULT false,
  progress         jsonb NOT NULL DEFAULT '{}',
  result           jsonb,
  last_error       text,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  finished_at      timestamptz
);
CREATE INDEX work_orders_ready ON work_orders (priority, created_at) WHERE status = 'queued';
CREATE INDEX work_orders_case ON work_orders (case_id);

CREATE TABLE runs (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  work_order_id  uuid NOT NULL REFERENCES work_orders(id),
  worker_id      text NOT NULL,
  fencing_token  bigint NOT NULL,
  attempt        integer NOT NULL,
  provider       text,
  model          text,
  started_at     timestamptz NOT NULL DEFAULT now(),
  ended_at       timestamptz,
  outcome        text,                       -- succeeded, failed, retry, provider_limited, lease_lost, cancelled, invalid_output
  tokens_in      integer NOT NULL DEFAULT 0,
  tokens_out     integer NOT NULL DEFAULT 0,
  cost_cents     integer NOT NULL DEFAULT 0,
  evidence       jsonb NOT NULL DEFAULT '[]',
  error          text
);
CREATE INDEX runs_wo ON runs (work_order_id);

CREATE TABLE workers (
  id              text PRIMARY KEY,
  kind            text NOT NULL,             -- department | coding
  host            text NOT NULL,
  pid             integer,
  status          text NOT NULL DEFAULT 'idle', -- idle, working, stopping, gone
  current_work_order uuid,
  started_at      timestamptz NOT NULL DEFAULT now(),
  last_heartbeat  timestamptz NOT NULL DEFAULT now(),
  detail          jsonb NOT NULL DEFAULT '{}'
);

CREATE TABLE file_reservations (
  path_prefix    text NOT NULL,
  repo           text NOT NULL,
  work_order_id  uuid NOT NULL REFERENCES work_orders(id),
  created_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (repo, path_prefix)
);

-- Idempotent external effects ----------------------------------------------
CREATE TABLE actions (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  idempotency_key  text NOT NULL UNIQUE,
  work_order_id    uuid REFERENCES work_orders(id),
  case_id          uuid REFERENCES cases(id),
  kind             text NOT NULL,
  target           text NOT NULL,
  payload_hash     text NOT NULL,
  payload          jsonb NOT NULL DEFAULT '{}',
  state            text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','ambiguous','confirmed','failed','denied')),
  provider_ref     text,
  reconciliation   text,
  attempts         integer NOT NULL DEFAULT 0,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);

-- Policies and founder decisions ------------------------------------------
CREATE TABLE policies (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name           text NOT NULL,
  version        integer NOT NULL,
  owner          text NOT NULL,
  status         text NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed','active','retired','rejected')),
  autonomy       text NOT NULL CHECK (autonomy IN ('observe','draft','execute','exception')),
  departments    text[] NOT NULL,
  tools          text[] NOT NULL,
  environments   text[] NOT NULL DEFAULT '{staging}',
  resource_scope jsonb NOT NULL DEFAULT '{}',
  limits         jsonb NOT NULL DEFAULT '{}',
  required_evidence text[] NOT NULL DEFAULT '{}',
  escalation     jsonb NOT NULL DEFAULT '{}',
  rationale      text NOT NULL DEFAULT '',
  effective_from timestamptz,
  expires_at     timestamptz,
  approved_by    text,
  approval_evidence text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (name, version)
);

CREATE TABLE decisions (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind            text NOT NULL,             -- policy_activation, production_release, refund, legal, spend, merge
  title           text NOT NULL,
  proposed_action jsonb NOT NULL,
  action_digest   text NOT NULL,
  impact          text NOT NULL,
  evidence        jsonb NOT NULL DEFAULT '[]',
  owner           text NOT NULL DEFAULT 'founder',
  case_id         uuid REFERENCES cases(id),
  work_order_id   uuid REFERENCES work_orders(id),
  requested_by    text NOT NULL,
  status          text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','expired')),
  expires_at      timestamptz NOT NULL,
  decided_by      text,
  decided_at      timestamptz,
  note            text,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX decisions_one_pending ON decisions (action_digest) WHERE status = 'pending';

-- Audit (append-only) -------------------------------------------------------
CREATE TABLE audit (
  id              bigserial PRIMARY KEY,
  at              timestamptz NOT NULL DEFAULT now(),
  actor           text NOT NULL,
  action          text NOT NULL,
  case_id         uuid,
  work_order_id   uuid,
  policy          text,
  resource        text,
  result          text NOT NULL,
  evidence_digest text,
  detail          jsonb NOT NULL DEFAULT '{}'
);
CREATE INDEX audit_at ON audit (at DESC);
CREATE FUNCTION audit_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'audit is append-only'; END $$;
CREATE TRIGGER audit_no_update BEFORE UPDATE OR DELETE ON audit FOR EACH ROW EXECUTE FUNCTION audit_immutable();

-- Integrations, artifacts, knowledge ---------------------------------------
CREATE TABLE integrations (
  id              text PRIMARY KEY,
  provider        text NOT NULL,
  account_owner   text NOT NULL,
  environment     text NOT NULL,
  scopes          text[] NOT NULL DEFAULT '{}',
  secret_ref      text,                      -- env var NAME only, never the value
  webhook_url     text,
  status          text NOT NULL DEFAULT 'not_configured', -- not_configured, ok, failing, paused
  paused          boolean NOT NULL DEFAULT false,
  last_success_at timestamptz,
  last_error      text,
  renewal_date    date,
  failure_owner   text NOT NULL DEFAULT 'founder',
  cursor          jsonb NOT NULL DEFAULT '{}',
  next_action     text
);

CREATE TABLE artifacts (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  case_id        uuid REFERENCES cases(id),
  work_order_id  uuid REFERENCES work_orders(id),
  kind           text NOT NULL,
  classification text NOT NULL DEFAULT 'internal',
  location       text NOT NULL,
  sha256         text NOT NULL,
  bytes          integer NOT NULL,
  retention_days integer NOT NULL DEFAULT 365,
  created_at     timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE knowledge (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug            text NOT NULL,
  version         integer NOT NULL,
  title           text NOT NULL,
  body            text NOT NULL,
  kind            text NOT NULL DEFAULT 'article', -- article, policy, template, source
  source          text NOT NULL,
  classification  text NOT NULL DEFAULT 'internal',
  status          text NOT NULL DEFAULT 'approved' CHECK (status IN ('draft','approved','retired')),
  approved_by     text,
  effective_from  timestamptz NOT NULL DEFAULT now(),
  checked_at      timestamptz NOT NULL DEFAULT now(),
  review_days     integer NOT NULL DEFAULT 90,
  UNIQUE (slug, version)
);

-- Schedules -----------------------------------------------------------------
CREATE TABLE schedules (
  id            text PRIMARY KEY,
  department    text NOT NULL REFERENCES departments(id),
  workflow      text NOT NULL,               -- work order kind to enqueue
  cadence       text NOT NULL,               -- 'every:60' | 'daily:07:00' | 'weekly:1:08:00' | 'monthly:3:09:00' | 'quarterly:1:09:00'
  timezone      text NOT NULL DEFAULT 'Australia/Sydney',
  enabled       boolean NOT NULL DEFAULT true,
  overlap       text NOT NULL DEFAULT 'skip' CHECK (overlap IN ('skip','queue')),
  next_run_at   timestamptz,
  last_run_at   timestamptz,
  last_period   text,
  last_result   text
);
CREATE TABLE schedule_runs (
  schedule_id   text NOT NULL REFERENCES schedules(id),
  period_key    text NOT NULL,               -- business period, e.g. 2026-11-13 or 2026-W46
  work_order_id uuid REFERENCES work_orders(id),
  at            timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (schedule_id, period_key)
);

-- Budgets -------------------------------------------------------------------
CREATE TABLE budgets (
  department  text NOT NULL REFERENCES departments(id),
  period      text NOT NULL,                 -- YYYY-MM (Australia/Sydney)
  cap_cents   integer NOT NULL CHECK (cap_cents >= 0),
  PRIMARY KEY (department, period)
);
CREATE TABLE reservations (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  department     text NOT NULL REFERENCES departments(id),
  period         text NOT NULL,
  work_order_id  uuid REFERENCES work_orders(id),
  run_id         uuid,
  amount_cents   integer NOT NULL CHECK (amount_cents >= 0),
  actual_cents   integer,
  state          text NOT NULL DEFAULT 'reserved' CHECK (state IN ('reserved','settled','released')),
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX reservations_dept ON reservations (department, period);

-- Heartbeats, settings, provider health ------------------------------------
CREATE TABLE heartbeats (
  component   text PRIMARY KEY,
  department  text,
  at          timestamptz NOT NULL DEFAULT now(),
  status      text NOT NULL,
  detail      jsonb NOT NULL DEFAULT '{}'
);
CREATE TABLE settings (
  key    text PRIMARY KEY,
  value  jsonb NOT NULL,
  updated_by text NOT NULL DEFAULT 'system',
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE provider_health (
  provider      text PRIMARY KEY,
  status        text NOT NULL DEFAULT 'ok' CHECK (status IN ('ok','limited','down','disabled')),
  until         timestamptz,
  last_error    text,
  last_ok_at    timestamptz,
  updated_at    timestamptz NOT NULL DEFAULT now()
);

-- Growth / sales ------------------------------------------------------------
CREATE TABLE contacts (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind            text NOT NULL DEFAULT 'salon', -- salon, customer
  name            text NOT NULL,
  email           text,
  consent_basis   text,                       -- express, inferred, none
  consent_source  text,
  suppressed      boolean NOT NULL DEFAULT false,
  suppressed_reason text,
  stage           text NOT NULL DEFAULT 'lead', -- lead, contacted, qualified, onboarding, live, lost
  fit             integer,
  owner           text NOT NULL DEFAULT 'sales.lead',
  last_touch_at   timestamptz,
  next_action     text,
  source          text NOT NULL,
  demo            boolean NOT NULL DEFAULT false,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX contacts_email ON contacts (lower(email)) WHERE email IS NOT NULL;

CREATE TABLE campaigns (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name           text NOT NULL,
  channel        text NOT NULL,              -- social, email
  status         text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','approved','running','paused','done')),
  approved_policy text,
  weekly_post_cap integer NOT NULL DEFAULT 3,
  weekly_spend_cap_cents integer NOT NULL DEFAULT 0,
  spend_cents    integer NOT NULL DEFAULT 0,
  goal           text NOT NULL DEFAULT '',
  demo           boolean NOT NULL DEFAULT false,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE campaign_items (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  campaign_id   uuid NOT NULL REFERENCES campaigns(id),
  contact_id    uuid REFERENCES contacts(id),
  scheduled_for timestamptz NOT NULL,
  content       text NOT NULL,
  claims_checked boolean NOT NULL DEFAULT false,
  state         text NOT NULL DEFAULT 'scheduled', -- scheduled, sent, rejected, ambiguous, failed
  action_id     uuid REFERENCES actions(id),
  reject_reason text
);

-- Finance -------------------------------------------------------------------
CREATE TABLE fin_imports (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source      text NOT NULL,                 -- ledger, stripe, bank
  period      text NOT NULL,
  checksum    text NOT NULL,
  rows        integer NOT NULL,
  demo        boolean NOT NULL DEFAULT false,
  imported_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (source, checksum)
);
CREATE TABLE fin_lines (
  id          bigserial PRIMARY KEY,
  import_id   uuid NOT NULL REFERENCES fin_imports(id),
  source      text NOT NULL,
  ref         text NOT NULL,                 -- stable provider id (payment intent / payout / bank ref)
  kind        text NOT NULL,                 -- charge, refund, dispute, payout, fee, settlement
  amount_cents bigint NOT NULL,
  currency    text NOT NULL DEFAULT 'AUD',
  occurred_on date NOT NULL,
  UNIQUE (import_id, source, ref, kind)
);
CREATE TABLE financial_snapshots (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind              text NOT NULL,           -- reconciliation, forecast13w, forecast12m, valuation
  source_period     text NOT NULL,
  as_of             timestamptz NOT NULL DEFAULT now(),
  recon_status      text,                    -- matched, exceptions
  assumption_version integer,
  body              jsonb NOT NULL,
  demo              boolean NOT NULL DEFAULT false,
  UNIQUE (kind, source_period, assumption_version)
);
CREATE TABLE forecast_assumptions (
  version     integer PRIMARY KEY,
  body        jsonb NOT NULL,
  note        text NOT NULL DEFAULT '',
  created_by  text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE expenses (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  vendor      text NOT NULL,
  category    text NOT NULL,
  amount_cents integer NOT NULL,
  incurred_on date NOT NULL,
  source      text NOT NULL,
  demo        boolean NOT NULL DEFAULT false
);

-- Compliance ----------------------------------------------------------------
CREATE TABLE obligations (
  id              text PRIMARY KEY,
  title           text NOT NULL,
  jurisdiction    text NOT NULL DEFAULT 'AU',
  source_url      text,
  applicability   text NOT NULL DEFAULT 'undetermined', -- undetermined, applies, does_not_apply
  responsible     text NOT NULL,             -- named professional/founder owner
  deadline        date,
  evidence        text,
  next_review     date,
  status          text NOT NULL DEFAULT 'open',
  studio_ref      text                       -- e.g. Studio ai/BLOCKERS.md B6
);
CREATE TABLE source_snapshots (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source_url  text NOT NULL,
  fetched_at  timestamptz NOT NULL DEFAULT now(),
  sha256      text NOT NULL,
  bytes       integer NOT NULL,
  changed     boolean NOT NULL,
  artifact_id uuid REFERENCES artifacts(id)
);

-- Executive -------------------------------------------------------------------
CREATE TABLE objectives (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title       text NOT NULL,
  detail      text NOT NULL DEFAULT '',
  status      text NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed','approved','done','dropped')),
  owner_dept  text REFERENCES departments(id),
  approved_by text,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE chat_messages (
  id          bigserial PRIMARY KEY,
  department  text NOT NULL REFERENCES departments(id),
  author      text NOT NULL,                 -- founder user id, or advisor role
  body        text NOT NULL,
  refs        jsonb NOT NULL DEFAULT '[]',
  command     jsonb,                         -- structured command + effect preview
  at          timestamptz NOT NULL DEFAULT now()
);

-- Dashboard users -------------------------------------------------------------
CREATE TABLE users (
  id            text PRIMARY KEY,
  role          text NOT NULL CHECK (role IN ('founder','accountant','legal','viewer')),
  password_hash text NOT NULL,
  totp_secret   text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE sessions (
  id          text PRIMARY KEY,               -- sha256 of the cookie token
  user_id     text NOT NULL REFERENCES users(id),
  csrf        text NOT NULL,
  expires_at  timestamptz NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);

-- Releases --------------------------------------------------------------------
CREATE TABLE releases (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  case_id       uuid REFERENCES cases(id),
  work_order_id uuid REFERENCES work_orders(id),
  repo          text NOT NULL,
  commit_sha    text NOT NULL,
  environment   text NOT NULL CHECK (environment IN ('staging','production')),
  target        text NOT NULL DEFAULT 'api', -- api, customer-app, business-app
  build_number  text,
  runtime_version text,
  artifact_digest text,
  status        text NOT NULL DEFAULT 'pending', -- pending, deployed, smoke_passed, smoke_failed, held, rolled_back
  compat        jsonb NOT NULL DEFAULT '{}',
  smoke         jsonb NOT NULL DEFAULT '{}',
  rollback_to   uuid REFERENCES releases(id),
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX releases_work_order ON releases (work_order_id);

-- Outbound journal: where effects go while the real provider is not configured.
-- Shown on the dashboard as "recorded, not delivered". Supports lookup by key,
-- so reconciliation behaves as it will with the real provider.
CREATE TABLE outbound_journal (
  idempotency_key text PRIMARY KEY,
  channel         text NOT NULL,
  ref             text NOT NULL,
  payload         jsonb NOT NULL,
  delivered       boolean NOT NULL DEFAULT false,
  at              timestamptz NOT NULL DEFAULT now()
);
