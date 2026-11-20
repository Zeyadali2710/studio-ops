-- Approval grants: one use (default, existing behaviour) or time-boxed (the same exact action may repeat until expires_at).
-- The founder picks the mode on a pending decision; decide() reads it when approving. Only policy_exception decisions can be time-boxed.
ALTER TABLE decisions
  ADD COLUMN grant_mode  text NOT NULL DEFAULT 'one_use' CHECK (grant_mode IN ('one_use','timed')),
  ADD COLUMN grant_hours integer CHECK (grant_hours IS NULL OR grant_hours BETWEEN 1 AND 168);
