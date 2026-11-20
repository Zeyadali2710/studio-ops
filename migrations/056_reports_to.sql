-- UI gap closure: who a role reports to. Nullable self-reference; NULL means "department membership" (the lead, or for a lead the executive advisor).
-- Cycles are refused by the application (src/ui-gaps-routes.ts); the constraint only stops the trivial self-reference.
ALTER TABLE roles ADD COLUMN IF NOT EXISTS reports_to text REFERENCES roles(id) ON DELETE SET NULL;
ALTER TABLE roles ADD CONSTRAINT roles_not_own_manager CHECK (reports_to IS NULL OR reports_to <> id);
