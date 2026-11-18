-- Demo fixtures (fin_imports.demo) must not feed production money figures. Same columns as 020; only the source set changes.
CREATE OR REPLACE VIEW v_money_monthly AS
WITH l AS (
  SELECT DISTINCT ON (f.source, f.ref, f.kind) f.source, f.ref, f.kind, f.amount_cents, f.occurred_on
  FROM fin_lines f JOIN fin_imports i ON i.id = f.import_id WHERE NOT i.demo
  ORDER BY f.source, f.ref, f.kind, f.id
)
SELECT to_char(occurred_on, 'YYYY-MM') AS period,
  COALESCE(sum(amount_cents) FILTER (WHERE source = 'ledger' AND kind = 'charge'), 0)::bigint AS booking_value_cents,
  COALESCE(sum(abs(amount_cents)) FILTER (WHERE source = 'ledger' AND kind = 'refund'), 0)::bigint AS refunds_cents,
  COALESCE(sum(abs(amount_cents)) FILTER (WHERE source = 'ledger' AND kind = 'dispute'), 0)::bigint AS disputes_cents,
  COALESCE(sum(abs(amount_cents)) FILTER (WHERE source = 'stripe' AND kind = 'fee'), 0)::bigint AS processor_fees_cents,
  COALESCE(sum(abs(amount_cents)) FILTER (WHERE source = 'stripe' AND kind = 'payout'), 0)::bigint AS payouts_cents,
  count(*)::int AS lines
FROM l GROUP BY 1;
