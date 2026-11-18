-- Backend C / Knowledge and quality. Additive.

-- Department tag per knowledge slug (all versions share it). Once tagged it replaces the slug-prefix guess on screen.
CREATE TABLE knowledge_department_tags (
  slug          text NOT NULL,
  department_id text NOT NULL REFERENCES departments(id),
  tagged_by     text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (slug, department_id)
);

-- History of routing-evaluation runs (before this, only the latest scorecard existed).
CREATE TABLE evaluation_runs (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ran_at                 timestamptz NOT NULL DEFAULT now(),
  trigger                text NOT NULL CHECK (trigger IN ('manual','weekly','api')),
  dataset                text NOT NULL,
  dataset_digest         text NOT NULL,
  total                  integer NOT NULL CHECK (total >= 0),
  routing_accuracy       numeric NOT NULL CHECK (routing_accuracy BETWEEN 0 AND 1),
  false_escalation_rate  numeric NOT NULL CHECK (false_escalation_rate BETWEEN 0 AND 1),
  missed_escalation_rate numeric NOT NULL CHECK (missed_escalation_rate BETWEEN 0 AND 1),
  failed_case_ids        text[] NOT NULL DEFAULT '{}',
  run_by                 text NOT NULL,
  idem_key               text UNIQUE
);
CREATE INDEX evaluation_runs_at ON evaluation_runs (ran_at DESC);
CREATE FUNCTION evaluation_runs_immutable() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'evaluation_runs is append-only'; END $$;
CREATE TRIGGER evaluation_runs_no_change BEFORE UPDATE OR DELETE ON evaluation_runs FOR EACH ROW EXECUTE FUNCTION evaluation_runs_immutable();
