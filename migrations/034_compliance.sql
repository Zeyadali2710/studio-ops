-- Backend C / Legal and compliance. Additive.

-- A review is prepared (possibly by an AI role); only a named human decides it. Decisions are append-only.
CREATE TABLE compliance_reviews (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  subject_kind   text NOT NULL CHECK (subject_kind IN ('obligation','document','source_change','policy')),
  subject_ref    text NOT NULL,
  title          text NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
  prepared_by    text NOT NULL,
  prepared_by_ai boolean NOT NULL DEFAULT false,
  summary        text NOT NULL DEFAULT '',
  idem_key       text UNIQUE,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE compliance_review_decisions (
  id           bigserial PRIMARY KEY,
  review_id    uuid NOT NULL REFERENCES compliance_reviews(id),
  decision     text NOT NULL CHECK (decision IN ('confirmed','declined','needs_more')),
  decided_by   text NOT NULL,
  decided_role text NOT NULL CHECK (decided_role IN ('founder','legal')),
  note         text NOT NULL CHECK (length(trim(note)) > 0),
  at           timestamptz NOT NULL DEFAULT now(),
  idem_key     text UNIQUE
);
CREATE INDEX compliance_review_decisions_review ON compliance_review_decisions (review_id, at DESC);

-- Privacy case log. RESTRICTED: founder only; never surfaced in titles, counts or search to other roles.
CREATE TABLE privacy_case_log (
  id       bigserial PRIMARY KEY,
  case_id  uuid NOT NULL REFERENCES cases(id),
  at       timestamptz NOT NULL DEFAULT now(),
  actor    text NOT NULL,
  kind     text NOT NULL CHECK (kind IN ('opened','identity_verified','deadline_extended','disclosed','erased','closed','note')),
  note     text NOT NULL DEFAULT '' CHECK (length(note) <= 2000),
  idem_key text UNIQUE
);
CREATE INDEX privacy_case_log_case ON privacy_case_log (case_id, at);

CREATE TABLE document_register (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ref             text NOT NULL UNIQUE CHECK (ref ~ '^[a-z0-9][a-z0-9._-]{1,80}$'),
  title           text NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
  owner           text NOT NULL,
  access_class    text NOT NULL DEFAULT 'internal' CHECK (access_class IN ('public','internal','legal_only','founder_only')),
  current_version integer NOT NULL DEFAULT 0 CHECK (current_version >= 0),
  retired_at      timestamptz,
  created_by      text NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE document_versions (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  document_id uuid NOT NULL REFERENCES document_register(id),
  version     integer NOT NULL CHECK (version >= 1),
  location    text NOT NULL,                -- artifact or knowledge pointer; the body is not stored here
  sha256      text NOT NULL,
  change_note text NOT NULL DEFAULT '',
  changed_by  text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (document_id, version)
);
CREATE FUNCTION compliance_append_only() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION '% is append-only', TG_TABLE_NAME; END $$;
CREATE TRIGGER compliance_review_decisions_no_change BEFORE UPDATE OR DELETE ON compliance_review_decisions FOR EACH ROW EXECUTE FUNCTION compliance_append_only();
CREATE TRIGGER privacy_case_log_no_change BEFORE UPDATE OR DELETE ON privacy_case_log FOR EACH ROW EXECUTE FUNCTION compliance_append_only();
CREATE TRIGGER document_versions_no_change BEFORE UPDATE OR DELETE ON document_versions FOR EACH ROW EXECUTE FUNCTION compliance_append_only();
