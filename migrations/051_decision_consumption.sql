-- One-time approvals are consumed on first use (policy.useTool). Standing policy_activation decisions never match a tool call, so the columns are inert for them.
ALTER TABLE decisions
  ADD COLUMN uses_granted   integer NOT NULL DEFAULT 1 CHECK (uses_granted >= 0),
  ADD COLUMN uses_remaining integer NOT NULL DEFAULT 1 CHECK (uses_remaining >= 0),
  ADD COLUMN consumed_at    timestamptz,
  ADD COLUMN consumed_key   text,   -- idempotency key of the call that consumed the use
  ADD COLUMN use_result     jsonb;  -- stored result of that call, returned to an identical retry

-- Existing approved rows: already used per the audit trail (tool allowed under decision:<id>) => 0 remaining.
UPDATE decisions d SET uses_remaining = 0,
  consumed_at = (SELECT min(a.at) FROM audit a WHERE a.policy = 'decision:' || d.id::text AND a.result = 'allowed')
 WHERE d.status = 'approved' AND EXISTS (SELECT 1 FROM audit a WHERE a.policy = 'decision:' || d.id::text AND a.result = 'allowed');
UPDATE decisions SET uses_granted = 0, uses_remaining = 0 WHERE kind = 'policy_activation';
