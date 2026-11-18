-- Backend A: engineering delivery planning, code changes, build/test results, and the shared idempotent-command log.
-- Additive only. No fake seed rows: build_runs is derived from existing release smoke evidence.

-- One result per (scope, idempotency key): the same command replayed returns the stored result.
CREATE TABLE svc_commands (
  scope      text NOT NULL,
  idem_key   text NOT NULL CHECK (length(idem_key) >= 8),
  actor      text NOT NULL,
  result     jsonb NOT NULL,
  at         timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (scope, idem_key)
);

CREATE TABLE delivery_plan_items (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title          text NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
  grp            text NOT NULL DEFAULT 'General',
  start_date     date NOT NULL,
  end_date       date NOT NULL,
  status         text NOT NULL DEFAULT 'planned' CHECK (status IN ('planned','running','in_review','blocked','completed')),
  progress       integer NOT NULL DEFAULT 0 CHECK (progress BETWEEN 0 AND 100),
  agent          text REFERENCES roles(id),
  blocked_reason text,
  case_id        uuid REFERENCES cases(id),
  version        integer NOT NULL DEFAULT 1,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CHECK (end_date >= start_date)
);
CREATE INDEX delivery_plan_items_dates ON delivery_plan_items (start_date, end_date);
CREATE INDEX delivery_plan_items_case ON delivery_plan_items (case_id) WHERE case_id IS NOT NULL;

CREATE TABLE plan_dependencies (
  item_id       uuid NOT NULL REFERENCES delivery_plan_items(id) ON DELETE CASCADE,
  depends_on_id uuid NOT NULL REFERENCES delivery_plan_items(id) ON DELETE CASCADE,
  PRIMARY KEY (item_id, depends_on_id),
  CHECK (item_id <> depends_on_id)
);
CREATE INDEX plan_dependencies_dep ON plan_dependencies (depends_on_id);

CREATE TABLE plan_milestones (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title      text NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
  due_date   date NOT NULL,
  release_id uuid REFERENCES releases(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX plan_milestones_due ON plan_milestones (due_date);

-- Pull requests and diff statistics. The diff body itself is not stored: only counts, a digest and the provider link.
CREATE TABLE code_changes (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  case_id       uuid REFERENCES cases(id),
  work_order_id uuid REFERENCES work_orders(id),
  release_id    uuid REFERENCES releases(id),
  repo          text NOT NULL,
  branch        text,
  pr_number     integer,
  pr_url        text,
  title         text NOT NULL,
  status        text NOT NULL DEFAULT 'open' CHECK (status IN ('open','merged','closed')),
  files_changed integer NOT NULL DEFAULT 0 CHECK (files_changed >= 0),
  additions     integer NOT NULL DEFAULT 0 CHECK (additions >= 0),
  deletions     integer NOT NULL DEFAULT 0 CHECK (deletions >= 0),
  diff_digest   text,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX code_changes_pr ON code_changes (repo, pr_number) WHERE pr_number IS NOT NULL;
CREATE INDEX code_changes_case ON code_changes (case_id);

CREATE TABLE build_runs (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  release_id    uuid REFERENCES releases(id),
  case_id       uuid REFERENCES cases(id),
  work_order_id uuid REFERENCES work_orders(id),
  repo          text NOT NULL,
  commit_sha    text NOT NULL,
  kind          text NOT NULL CHECK (kind IN ('build','test','lint','typecheck','smoke')),
  status        text NOT NULL CHECK (status IN ('running','passed','failed','skipped')),
  tests_total   integer CHECK (tests_total >= 0),
  tests_passed  integer CHECK (tests_passed >= 0),
  tests_failed  integer CHECK (tests_failed >= 0),
  duration_ms   integer CHECK (duration_ms >= 0),
  source        text NOT NULL DEFAULT 'recorded',
  detail        jsonb NOT NULL DEFAULT '{}',
  started_at    timestamptz NOT NULL DEFAULT now(),
  CHECK (tests_total IS NULL OR (COALESCE(tests_passed,0) + COALESCE(tests_failed,0) <= tests_total))
);
CREATE INDEX build_runs_started ON build_runs (started_at DESC);
CREATE UNIQUE INDEX build_runs_release_kind ON build_runs (release_id, kind) WHERE release_id IS NOT NULL;

-- Derived from real release smoke results (status smoke_passed / smoke_failed). Nothing else is inferred.
INSERT INTO build_runs (release_id, case_id, work_order_id, repo, commit_sha, kind, status, source, detail, started_at)
SELECT r.id, r.case_id, r.work_order_id, r.repo, r.commit_sha, 'smoke',
       CASE WHEN r.status = 'smoke_passed' THEN 'passed' ELSE 'failed' END, 'release.smoke', r.smoke, r.created_at
  FROM releases r WHERE r.status IN ('smoke_passed','smoke_failed')
ON CONFLICT DO NOTHING;
