-- A Stripe provider object is imported at most once even when sync windows overlap.
CREATE UNIQUE INDEX fin_lines_stripe_provider_identity
  ON fin_lines (source, ref, kind)
  WHERE source = 'stripe';
