-- Workforce write paths that had no route: schedule pause / reschedule, role restricted mode, per-role daily cost cap, tool additions, stop.
-- Additive. `enabled` (disable) already existed; `paused` is separate so a pause never loses the disabled/enabled choice.
-- cadence_override keeps a founder reschedule out of reach of seedOrg, which rewrites `cadence` from code on every start.
ALTER TABLE schedules
  ADD COLUMN paused boolean NOT NULL DEFAULT false,
  ADD COLUMN cadence_override text;

-- restricted: the tool gate (policy.authorize) keeps only read.* tools. daily_cap_cents: NULL = no cap; checked in policy.reserve.
ALTER TABLE roles
  ADD COLUMN restricted boolean NOT NULL DEFAULT false,
  ADD COLUMN daily_cap_cents integer CHECK (daily_cap_cents IS NULL OR daily_cap_cents >= 0);

ALTER TABLE workforce_changes DROP CONSTRAINT workforce_changes_kind_check;
ALTER TABLE workforce_changes ADD CONSTRAINT workforce_changes_kind_check
  CHECK (kind IN ('routing','tools','reassign_case','reassign_wo','revert','schedule','restricted','cap','tools_add','stop'));
