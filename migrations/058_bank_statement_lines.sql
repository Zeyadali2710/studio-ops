-- Bank statement lines imported from a CSV or OFX file (no bank-feed provider). Idempotent by line hash: re-importing the same file,
-- or an overlapping statement, adds nothing. Each new line also lands in fin_lines (source 'bank') so reconciliation uses it.
CREATE TABLE bank_statement_lines (
  line_hash    text PRIMARY KEY,
  account      text NOT NULL CHECK (length(account) BETWEEN 1 AND 80),
  occurred_on  date NOT NULL,
  amount_cents bigint NOT NULL,
  description  text NOT NULL DEFAULT '' CHECK (length(description) <= 300),
  reference    text,
  fin_line_id  bigint REFERENCES fin_lines(id),
  import_id    uuid REFERENCES fin_imports(id),
  imported_by  text NOT NULL,
  imported_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX bank_statement_lines_day ON bank_statement_lines (occurred_on);
