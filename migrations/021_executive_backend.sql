-- Backend B (executive). Additive: dates/progress on objectives, milestones, dependencies, stored briefings.
ALTER TABLE objectives ADD COLUMN target_date date;
ALTER TABLE objectives ADD COLUMN progress_pct integer CHECK (progress_pct BETWEEN 0 AND 100);
ALTER TABLE objectives ADD COLUMN progress_note text NOT NULL DEFAULT '';

CREATE TABLE objective_milestones (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  objective_id uuid NOT NULL REFERENCES objectives(id) ON DELETE CASCADE,
  title        text NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
  due_on       date NOT NULL,
  status       text NOT NULL DEFAULT 'planned' CHECK (status IN ('planned','in_progress','done','missed')),
  owner_dept   text REFERENCES departments(id),
  completed_at timestamptz,
  created_by   text NOT NULL,
  idem_key     text NOT NULL UNIQUE,
  created_at   timestamptz NOT NULL DEFAULT now(),
  CHECK ((status = 'done') = (completed_at IS NOT NULL))
);
CREATE INDEX objective_milestones_due ON objective_milestones (due_on);

CREATE TABLE objective_dependencies (
  objective_id            uuid NOT NULL REFERENCES objectives(id) ON DELETE CASCADE,
  depends_on_objective_id uuid NOT NULL REFERENCES objectives(id) ON DELETE CASCADE,
  note        text NOT NULL DEFAULT '',
  created_by  text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (objective_id, depends_on_objective_id),
  CHECK (objective_id <> depends_on_objective_id)
);

-- Stored briefings: deterministic digest of recorded state for a date. One per kind and date; regenerating returns the stored row.
CREATE TABLE briefings (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind         text NOT NULL CHECK (kind IN ('daily','weekly')),
  brief_date   date NOT NULL,
  headline     text NOT NULL,
  body         jsonb NOT NULL,
  source_digest text NOT NULL,
  generated_by text NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (kind, brief_date)
);
