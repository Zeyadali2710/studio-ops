-- AI Workforce management changes (G-WF-1). Additive. One row per founder change to model routing,
-- role tool restrictions or case / work-order ownership: idempotency key, before and after, and the revert link.
CREATE TABLE workforce_changes (
  id          bigserial PRIMARY KEY,
  idem_key    text NOT NULL UNIQUE,
  kind        text NOT NULL CHECK (kind IN ('routing','tools','reassign_case','reassign_wo','revert')),
  target      text NOT NULL,                 -- tier, role id, case id or work order id
  before      jsonb NOT NULL,
  after       jsonb NOT NULL,
  actor       text NOT NULL,
  at          timestamptz NOT NULL DEFAULT now(),
  reverted_by bigint REFERENCES workforce_changes(id)
);
CREATE INDEX workforce_changes_at ON workforce_changes (at DESC);
