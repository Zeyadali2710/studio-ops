-- Backend B (customer experience and complaints). Additive.

-- Ticket SLA policy per severity (founder-set; no defaults are invented). Minutes.
CREATE TABLE ticket_sla_policies (
  severity               text PRIMARY KEY CHECK (severity IN ('P0','P1','P2','P3')),
  first_response_minutes integer NOT NULL CHECK (first_response_minutes BETWEEN 1 AND 100000),
  resolution_minutes     integer NOT NULL CHECK (resolution_minutes BETWEEN 1 AND 1000000),
  updated_by             text NOT NULL,
  updated_at             timestamptz NOT NULL DEFAULT now(),
  CHECK (resolution_minutes >= first_response_minutes)
);

-- Customer satisfaction. One response per case. The comment is customer text: founder only when read.
CREATE TABLE csat_responses (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  case_id     uuid NOT NULL UNIQUE REFERENCES cases(id),
  score       smallint NOT NULL CHECK (score BETWEEN 1 AND 5),
  comment     text NOT NULL DEFAULT '' CHECK (length(comment) <= 2000),
  channel     text NOT NULL CHECK (channel IN ('manual','email_link')),
  recorded_by text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE help_article_stats (
  slug        text NOT NULL,
  day         date NOT NULL,
  views       integer NOT NULL DEFAULT 0 CHECK (views >= 0),
  helpful     integer NOT NULL DEFAULT 0 CHECK (helpful >= 0),
  unhelpful   integer NOT NULL DEFAULT 0 CHECK (unhelpful >= 0),
  deflections integer NOT NULL DEFAULT 0 CHECK (deflections >= 0),
  PRIMARY KEY (slug, day),
  CHECK (helpful + unhelpful <= views)
);

-- Complaint state: acknowledgement and category sit beside the case, not in its free-form status.
CREATE TABLE complaint_state (
  case_id         uuid PRIMARY KEY REFERENCES cases(id),
  acknowledged_at timestamptz,
  acknowledged_by text,
  category        text CHECK (category IN ('service_quality','payment','booking','safety','privacy','staff_conduct','app_defect','other')),
  categorised_by  text,
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CHECK ((acknowledged_at IS NULL) = (acknowledged_by IS NULL))
);

-- Processor disputes (chargebacks) synced read-only from the processor, linked to a complaint when a cited reference matches.
CREATE TABLE complaint_disputes (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  processor    text NOT NULL DEFAULT 'stripe' CHECK (processor IN ('stripe')),
  dispute_ref  text NOT NULL,
  payment_ref  text,
  case_id      uuid REFERENCES cases(id),
  amount_cents bigint NOT NULL CHECK (amount_cents >= 0),
  reason       text NOT NULL DEFAULT '',
  status       text NOT NULL,
  evidence_due_on date,
  outcome      text,
  source       text NOT NULL DEFAULT 'processor_sync' CHECK (source IN ('processor_sync','manual')),
  synced_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (processor, dispute_ref)
);
CREATE INDEX complaint_disputes_case ON complaint_disputes (case_id);
