-- Backend C / Product and design. Additive.

CREATE TABLE experiments (
  id                          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  key                         text NOT NULL UNIQUE CHECK (key ~ '^[a-z0-9][a-z0-9-]{1,62}$'),
  title                       text NOT NULL,
  hypothesis                  text NOT NULL CHECK (length(trim(hypothesis)) > 0),
  primary_metric              text NOT NULL,
  min_effect                  numeric NOT NULL CHECK (min_effect > 0 AND min_effect < 1), -- absolute change in conversion rate that counts
  planned_sample_per_variant  integer NOT NULL CHECK (planned_sample_per_variant > 0),
  status                      text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','running','concluded','abandoned')),
  conclusion                  text CHECK (conclusion IN ('conclusive_win','conclusive_loss','inconclusive')),
  sufficiency_met             boolean NOT NULL DEFAULT false,
  conclusion_note             text,
  concluded_by                text,
  concluded_at                timestamptz,
  owner                       text NOT NULL,
  started_at                  timestamptz,
  created_at                  timestamptz NOT NULL DEFAULT now(),
  -- Never conclusive without the sufficiency flag; a conclusion needs a concluded experiment and a named person.
  CONSTRAINT experiment_conclusive_needs_sufficiency CHECK (conclusion IS NULL OR conclusion = 'inconclusive' OR sufficiency_met),
  CONSTRAINT experiment_conclusion_consistent CHECK ((conclusion IS NULL) = (status <> 'concluded') AND (conclusion IS NULL OR (concluded_by IS NOT NULL AND concluded_at IS NOT NULL)))
);
CREATE TABLE experiment_variants (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  experiment_id uuid NOT NULL REFERENCES experiments(id),
  key           text NOT NULL CHECK (key ~ '^[a-z0-9][a-z0-9_-]{0,30}$'),
  name          text NOT NULL,
  is_control    boolean NOT NULL DEFAULT false,
  UNIQUE (experiment_id, key)
);
CREATE UNIQUE INDEX experiment_one_control ON experiment_variants (experiment_id) WHERE is_control;
-- Observed counts, as snapshots. Sample sizes are stored so sufficiency can always be re-derived.
CREATE TABLE experiment_results (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  variant_id  uuid NOT NULL REFERENCES experiment_variants(id),
  sample_size integer NOT NULL CHECK (sample_size >= 0),
  conversions integer NOT NULL CHECK (conversions >= 0),
  source      text NOT NULL CHECK (length(trim(source)) > 0),
  recorded_by text NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  idem_key    text UNIQUE,
  CHECK (conversions <= sample_size)
);
CREATE INDEX experiment_results_variant ON experiment_results (variant_id, recorded_at DESC);

CREATE TABLE design_assets (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name            text NOT NULL,
  version         integer NOT NULL CHECK (version >= 1),
  kind            text NOT NULL CHECK (kind IN ('design','spec','prototype','asset','brand')),
  location        text,
  sha256          text,
  artifact_id     uuid REFERENCES artifacts(id),
  classification  text NOT NULL DEFAULT 'internal' CHECK (classification IN ('public','internal','restricted')),
  status          text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','in_review','approved','retired')),
  approved_by     text,
  approved_at     timestamptz,
  created_by      text NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (name, version),
  CONSTRAINT design_asset_approved_named CHECK (status <> 'approved' OR (approved_by IS NOT NULL AND approved_at IS NOT NULL))
);
CREATE TABLE design_reviews (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  design_asset_id uuid NOT NULL REFERENCES design_assets(id),
  requested_by    text NOT NULL,
  reviewer        text NOT NULL,
  state           text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','approved','changes_requested','rejected')),
  decision_note   text,
  decided_by      text,
  decided_at      timestamptz,
  idem_key        text UNIQUE,
  created_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT design_review_decided_named CHECK ((state = 'pending') = (decided_by IS NULL))
);
CREATE INDEX design_reviews_asset ON design_reviews (design_asset_id);
