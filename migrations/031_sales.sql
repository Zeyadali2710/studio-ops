-- Backend C / Sales and partnerships. Additive. Money is integer minor units (AUD cents).

CREATE TABLE deals (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  contact_id     uuid NOT NULL REFERENCES contacts(id),
  title          text NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
  value_cents    bigint CHECK (value_cents IS NULL OR value_cents >= 0), -- null until a quote exists; never defaulted to 0
  currency       text NOT NULL DEFAULT 'AUD' CHECK (currency = 'AUD'),
  stage          text NOT NULL DEFAULT 'lead' CHECK (stage IN ('lead','contacted','qualified','proposal','negotiation','won','lost')),
  expected_close date,
  owner          text NOT NULL DEFAULT 'sales.lead',
  lost_reason    text,
  closed_at      timestamptz,
  idem_key       text UNIQUE,
  created_by     text NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT deal_closed_consistent CHECK ((stage IN ('won','lost')) = (closed_at IS NOT NULL)),
  CONSTRAINT deal_lost_needs_reason CHECK (stage <> 'lost' OR length(trim(coalesce(lost_reason, ''))) > 0)
);
CREATE INDEX deals_contact ON deals (contact_id);
CREATE INDEX deals_stage ON deals (stage);

CREATE TABLE deal_stage_history (
  id         bigserial PRIMARY KEY,
  deal_id    uuid NOT NULL REFERENCES deals(id),
  from_stage text,
  to_stage   text NOT NULL,
  at         timestamptz NOT NULL DEFAULT now(),
  actor      text NOT NULL,
  note       text,
  idem_key   text UNIQUE
);
CREATE INDEX deal_stage_history_deal ON deal_stage_history (deal_id, at);
CREATE FUNCTION sales_history_immutable() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION '% is append-only', TG_TABLE_NAME; END $$;
CREATE TRIGGER deal_stage_history_no_change BEFORE UPDATE OR DELETE ON deal_stage_history FOR EACH ROW EXECUTE FUNCTION sales_history_immutable();

CREATE TABLE onboarding_checklists (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  contact_id uuid NOT NULL UNIQUE REFERENCES contacts(id),
  deal_id    uuid REFERENCES deals(id),
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE onboarding_items (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  checklist_id   uuid NOT NULL REFERENCES onboarding_checklists(id),
  position       integer NOT NULL CHECK (position >= 0),
  label          text NOT NULL CHECK (length(label) BETWEEN 1 AND 200),
  done           boolean NOT NULL DEFAULT false,
  done_by        text,
  done_at        timestamptz,
  blocked_reason text,
  UNIQUE (checklist_id, position),
  CONSTRAINT onboarding_done_attributed CHECK (NOT done OR (done_by IS NOT NULL AND done_at IS NOT NULL)),
  CONSTRAINT onboarding_done_not_blocked CHECK (NOT done OR blocked_reason IS NULL)
);

-- Log of what happened with an account. Recording an interaction never sends anything.
CREATE TABLE account_interactions (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  contact_id  uuid NOT NULL REFERENCES contacts(id),
  kind        text NOT NULL CHECK (kind IN ('call','email','meeting','note','support')),
  direction   text NOT NULL CHECK (direction IN ('inbound','outbound','internal')),
  summary     text NOT NULL CHECK (length(trim(summary)) > 0),
  occurred_at timestamptz NOT NULL DEFAULT now(),
  recorded_by text NOT NULL,
  idem_key    text UNIQUE,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX account_interactions_contact ON account_interactions (contact_id, occurred_at DESC);
