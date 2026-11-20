-- UI gap closure: real start date on objectives (target_date, progress_pct exist since 021). Additive, nullable: no backfill, undated rows keep the honest fallback.
ALTER TABLE objectives ADD COLUMN IF NOT EXISTS start_date date;
ALTER TABLE objectives ADD CONSTRAINT objectives_start_before_target CHECK (start_date IS NULL OR target_date IS NULL OR start_date <= target_date);
