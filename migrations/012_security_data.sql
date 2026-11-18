-- Backend A: scanner/threat findings, dependency vulnerabilities and access reviews.
-- Empty until a scanner or reviewer records something. Absence of rows means "not assessed", never "secure".

CREATE TABLE security_findings (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source      text NOT NULL,                 -- scanner or reviewer name, e.g. 'manual', 'npm-audit'
  external_id text NOT NULL,
  title       text NOT NULL,
  severity    text NOT NULL CHECK (severity IN ('P0','P1','P2','P3')),
  area        text,
  system      text,
  status      text NOT NULL DEFAULT 'open' CHECK (status IN ('open','triaged','in_progress','resolved','accepted_risk','false_positive')),
  case_id     uuid REFERENCES cases(id),
  detail      jsonb NOT NULL DEFAULT '{}',
  detected_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz,
  version     integer NOT NULL DEFAULT 1,
  UNIQUE (source, external_id)
);
CREATE INDEX security_findings_status ON security_findings (status, severity);

CREATE TABLE vulnerabilities (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ecosystem     text NOT NULL,               -- npm, pip, ...
  package       text NOT NULL,
  installed     text NOT NULL,
  fixed_in      text,
  advisory      text NOT NULL,               -- CVE / GHSA id
  severity      text NOT NULL CHECK (severity IN ('P0','P1','P2','P3')),
  repo          text,
  status        text NOT NULL DEFAULT 'open' CHECK (status IN ('open','upgrade_planned','fixed','not_affected')),
  case_id       uuid REFERENCES cases(id),
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (ecosystem, package, installed, advisory)
);
CREATE INDEX vulnerabilities_status ON vulnerabilities (status, severity);

CREATE TABLE access_reviews (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  subject_kind text NOT NULL CHECK (subject_kind IN ('user','agent_role')),
  subject_id   text NOT NULL,
  reviewer     text NOT NULL,
  outcome      text NOT NULL CHECK (outcome IN ('approved','revoked','changes_required')),
  notes        text NOT NULL DEFAULT '',
  reviewed_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX access_reviews_subject ON access_reviews (subject_kind, subject_id, reviewed_at DESC);
