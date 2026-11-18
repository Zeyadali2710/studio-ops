-- Backend B (finance). Additive only. Money: integer AUD cents. Basis words are explicit: actual (recorded fact), estimate (derived/assumed).
-- GMV (booking value) is customer money flowing to salons; it is NEVER platform revenue. Platform revenue = Studio commission only.

-- Bank balance records. A balance is only "verified" once a named person confirmed it against a statement; bank CSVs carry movements only.
CREATE TABLE bank_balances (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_label text NOT NULL CHECK (length(account_label) BETWEEN 1 AND 80),
  source        text NOT NULL CHECK (source IN ('manual_statement','csv_statement','bank_feed')),
  as_of         date NOT NULL,
  amount_cents  bigint NOT NULL,
  currency      text NOT NULL DEFAULT 'AUD' CHECK (currency = 'AUD'),
  verified      boolean NOT NULL DEFAULT false,
  verified_by   text,
  verified_at   timestamptz,
  evidence_artifact_id uuid REFERENCES artifacts(id),
  note          text NOT NULL DEFAULT '',
  recorded_by   text NOT NULL,
  idem_key      text NOT NULL UNIQUE,
  created_at    timestamptz NOT NULL DEFAULT now(),
  CHECK (verified = (verified_by IS NOT NULL AND verified_at IS NOT NULL)),
  UNIQUE (account_label, as_of, source)
);
CREATE INDEX bank_balances_asof ON bank_balances (as_of DESC);

-- Platform revenue (commission) per month. 'actual' needs a named source; 'estimate' is never displayed as actual.
CREATE TABLE revenue_recognition (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  period      text NOT NULL CHECK (period ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  platform_revenue_cents bigint NOT NULL CHECK (platform_revenue_cents >= 0),
  basis       text NOT NULL CHECK (basis IN ('actual','estimate')),
  source      text NOT NULL CHECK (source IN ('stripe_application_fee','manual_statement','ledger_commission','forecast')),
  evidence_ref text,
  recorded_by text NOT NULL,
  idem_key    text NOT NULL UNIQUE,
  created_at  timestamptz NOT NULL DEFAULT now(),
  CHECK (basis = 'estimate' OR source <> 'forecast'),
  UNIQUE (period, source)
);

-- Liabilities: money Studio owes or holds for others. Separate from revenue; never netted into it.
CREATE TABLE liabilities (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind         text NOT NULL CHECK (kind IN ('salon_payable','refund_payable','tax','supplier','other')),
  counterparty text NOT NULL CHECK (length(counterparty) BETWEEN 1 AND 120),
  amount_cents bigint NOT NULL CHECK (amount_cents > 0),
  due_on       date,
  status       text NOT NULL DEFAULT 'open' CHECK (status IN ('open','settled','cancelled')),
  basis        text NOT NULL DEFAULT 'actual' CHECK (basis IN ('actual','estimate')),
  settled_at   timestamptz,
  recorded_by  text NOT NULL,
  idem_key     text NOT NULL UNIQUE,
  created_at   timestamptz NOT NULL DEFAULT now()
);

-- Monthly money flows from imported lines, de-duplicated by provider identity (overlapping imports never double count).
-- Columns are kept apart on purpose: booking value (GMV) is not revenue; refunds/disputes are reductions; fees and payouts are cash.
CREATE VIEW v_money_monthly AS
WITH l AS (
  SELECT DISTINCT ON (source, ref, kind) source, ref, kind, amount_cents, occurred_on
  FROM fin_lines ORDER BY source, ref, kind, id
)
SELECT to_char(occurred_on, 'YYYY-MM') AS period,
  COALESCE(sum(amount_cents) FILTER (WHERE source = 'ledger' AND kind = 'charge'), 0)::bigint AS booking_value_cents,
  COALESCE(sum(abs(amount_cents)) FILTER (WHERE source = 'ledger' AND kind = 'refund'), 0)::bigint AS refunds_cents,
  COALESCE(sum(abs(amount_cents)) FILTER (WHERE source = 'ledger' AND kind = 'dispute'), 0)::bigint AS disputes_cents,
  COALESCE(sum(abs(amount_cents)) FILTER (WHERE source = 'stripe' AND kind = 'fee'), 0)::bigint AS processor_fees_cents,
  COALESCE(sum(abs(amount_cents)) FILTER (WHERE source = 'stripe' AND kind = 'payout'), 0)::bigint AS payouts_cents,
  count(*)::int AS lines
FROM l GROUP BY 1;

CREATE TABLE scheduled_expenses (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  vendor       text NOT NULL CHECK (length(vendor) BETWEEN 1 AND 120),
  category     text NOT NULL CHECK (length(category) BETWEEN 1 AND 60),
  amount_cents integer NOT NULL CHECK (amount_cents > 0),
  due_on       date NOT NULL,
  recurrence   text NOT NULL DEFAULT 'once' CHECK (recurrence IN ('once','weekly','monthly','quarterly','annual')),
  status       text NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled','paid','cancelled')),
  paid_expense_id uuid REFERENCES expenses(id),
  created_by   text NOT NULL,
  idem_key     text NOT NULL UNIQUE,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX scheduled_expenses_due ON scheduled_expenses (due_on) WHERE status = 'scheduled';

-- Named forecast scenarios. Each row freezes the resolved assumptions and the computed result so it is reproducible and diffable.
CREATE TABLE forecast_scenarios (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name               text NOT NULL CHECK (name IN ('base','conservative','optimistic')),
  version            integer NOT NULL CHECK (version >= 1),
  assumption_version integer NOT NULL REFERENCES forecast_assumptions(version),
  overrides          jsonb NOT NULL DEFAULT '{}',   -- only the fields that differ from the referenced assumption version
  assumptions        jsonb NOT NULL,                -- resolved snapshot actually used
  start_month        text NOT NULL CHECK (start_month ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  result             jsonb NOT NULL,                -- forecast12m output at creation
  result_digest      text NOT NULL,
  note               text NOT NULL DEFAULT '',
  created_by         text NOT NULL,
  idem_key           text NOT NULL UNIQUE,
  created_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (name, version)
);

CREATE TABLE valuation_history (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  as_of         date NOT NULL,
  scenario_id   uuid REFERENCES forecast_scenarios(id),
  method        text NOT NULL CHECK (method IN ('revenue_multiple','dcf')),
  low_cents     bigint NOT NULL,
  mid_cents     bigint NOT NULL,
  high_cents    bigint NOT NULL,
  data_quality  text NOT NULL CHECK (data_quality IN ('low','medium','high')),
  missing_evidence jsonb NOT NULL DEFAULT '[]',
  inputs        jsonb NOT NULL,
  created_by    text NOT NULL,
  idem_key      text NOT NULL UNIQUE,
  created_at    timestamptz NOT NULL DEFAULT now(),
  CHECK (low_cents <= mid_cents AND mid_cents <= high_cents)
);

-- Reconciliation exception ownership and evidence (exceptions are cases of kind finance_exception).
CREATE TABLE exception_assignments (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  case_id      uuid NOT NULL REFERENCES cases(id),
  assignee     text NOT NULL CHECK (length(assignee) BETWEEN 1 AND 80),
  due_on       date,
  note         text NOT NULL DEFAULT '',
  assigned_by  text NOT NULL,
  is_current   boolean NOT NULL DEFAULT true,
  idem_key     text NOT NULL UNIQUE,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX exception_assignments_current ON exception_assignments (case_id) WHERE is_current;
CREATE TABLE exception_evidence (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  case_id      uuid NOT NULL REFERENCES cases(id),
  kind         text NOT NULL CHECK (kind IN ('statement','receipt','email','note','link')),
  description  text NOT NULL CHECK (length(description) BETWEEN 1 AND 2000),
  ref          text,
  artifact_id  uuid REFERENCES artifacts(id),
  added_by     text NOT NULL,
  digest       text NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (case_id, digest)
);

-- Report export jobs. The CSV is written to the artifact store; the row records what was exported and its digest.
CREATE TABLE report_exports (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  report       text NOT NULL CHECK (report IN ('money_monthly','bank_balances','scheduled_expenses','expenses','reconciliation_exceptions','scenarios')),
  params       jsonb NOT NULL DEFAULT '{}',
  status       text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','done','failed')),
  artifact_id  uuid REFERENCES artifacts(id),
  row_count    integer,
  sha256       text,
  error        text,
  requested_by text NOT NULL,
  idem_key     text NOT NULL UNIQUE,
  created_at   timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  CHECK ((status = 'done') = (artifact_id IS NOT NULL))
);
