-- Backend C / Marketing. Additive. Measured data only: nothing here is estimated.

CREATE TABLE creative_assets (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  campaign_id    uuid REFERENCES campaigns(id),
  name           text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  kind           text NOT NULL CHECK (kind IN ('image','video','copy','brand_file','other')),
  location       text,                          -- pointer into the asset store; null until a file is stored
  sha256         text,
  bytes          bigint CHECK (bytes IS NULL OR bytes >= 0),
  claims_checked boolean NOT NULL DEFAULT false,
  approval_state text NOT NULL DEFAULT 'draft' CHECK (approval_state IN ('draft','in_review','approved','rejected','retired')),
  submitted_by   text NOT NULL,
  decided_by     text,
  decided_at     timestamptz,
  decision_note  text,
  idem_key       text UNIQUE,
  demo           boolean NOT NULL DEFAULT false,
  created_at     timestamptz NOT NULL DEFAULT now(),
  -- Approval needs a named decider and checked claims.
  CONSTRAINT creative_asset_approved_needs_decider CHECK (approval_state <> 'approved' OR (decided_by IS NOT NULL AND decided_at IS NOT NULL AND claims_checked))
);
CREATE INDEX creative_assets_campaign ON creative_assets (campaign_id);

-- One row per marketing channel. state stays 'not_connected' until a real provider account and credential exist.
-- integration_id is a soft reference: integrations rows are seeded after migrations run.
CREATE TABLE channel_connections (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  channel             text NOT NULL UNIQUE CHECK (channel IN ('social','email','search')),
  provider            text NOT NULL,
  integration_id      text,
  state               text NOT NULL DEFAULT 'not_connected' CHECK (state IN ('not_connected','connected','error')),
  required_credential text NOT NULL,            -- what a human must supply; a variable NAME or an account, never a value
  connected_at        timestamptz,
  last_error          text,
  CONSTRAINT channel_connected_has_time CHECK (state <> 'connected' OR connected_at IS NOT NULL)
);
INSERT INTO channel_connections (channel, provider, integration_id, required_credential) VALUES
  ('social', 'Social channel analytics', 'social-channel', 'A connected business account on the chosen posting platform, plus its analytics read token in SOCIAL_TOKEN'),
  ('email', 'Resend', 'resend', 'RESEND_API_KEY for the studio sending domain, with delivery, open and click events enabled'),
  ('search', 'Google Search Console', 'search-console', 'A verified Search Console property and a read-only service account in GSC_SERVICE_ACCOUNT');

-- Provider-measured values only. value is null until the provider reports it; a non-null value needs a connected channel.
CREATE TABLE channel_metrics (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  connection_id uuid NOT NULL REFERENCES channel_connections(id),
  metric        text NOT NULL CHECK (metric IN ('reach','impressions','views','engagement','clicks','followers')),
  period_start  date NOT NULL,
  period_end    date NOT NULL,
  value         bigint CHECK (value IS NULL OR value >= 0),
  fetched_at    timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (connection_id, metric, period_start, period_end),
  CHECK (period_end >= period_start),
  CHECK (value IS NULL OR fetched_at IS NOT NULL)
);
CREATE FUNCTION channel_metric_needs_connection() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.value IS NOT NULL AND (SELECT state FROM channel_connections WHERE id = NEW.connection_id) <> 'connected' THEN
    RAISE EXCEPTION 'channel metrics need a connected provider';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER channel_metric_connected BEFORE INSERT OR UPDATE ON channel_metrics FOR EACH ROW EXECUTE FUNCTION channel_metric_needs_connection();

-- Attributed outcomes need a stated method and evidence; a lead-source label alone is not attribution.
CREATE TABLE campaign_attribution (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  campaign_id uuid NOT NULL REFERENCES campaigns(id),
  contact_id  uuid REFERENCES contacts(id),
  outcome     text NOT NULL CHECK (outcome IN ('lead','booking','signup','revenue')),
  method      text NOT NULL CHECK (method IN ('tracked_link','promo_code','utm','self_reported')),
  value_cents bigint CHECK (value_cents IS NULL OR value_cents >= 0),
  evidence    text NOT NULL CHECK (length(trim(evidence)) > 0),
  occurred_at timestamptz NOT NULL,
  recorded_by text NOT NULL,
  idem_key    text UNIQUE,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX campaign_attribution_campaign ON campaign_attribution (campaign_id, occurred_at);

-- Audience definitions. Size is computed at read time from contacts honouring consent and suppression; it is never stored.
CREATE TABLE audiences (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name        text NOT NULL UNIQUE CHECK (length(name) BETWEEN 1 AND 120),
  description text NOT NULL DEFAULT '',
  channel     text NOT NULL CHECK (channel IN ('email','social')),
  definition  jsonb NOT NULL DEFAULT '{}',      -- { stages?: string[], sources?: string[], minFit?: number }
  created_by  text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE campaigns ADD COLUMN audience_id uuid REFERENCES audiences(id);
