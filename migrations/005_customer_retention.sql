-- OPS-PRIV-01: make the daily closed-case retention scan bounded.
CREATE INDEX cases_closed_retention ON cases (closed_at) WHERE closed_at IS NOT NULL;
