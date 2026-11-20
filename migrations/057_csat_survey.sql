-- CSAT survey sends. One row per support case that was offered (or deliberately not offered) a survey.
-- The id is the public handle inside a signed rating link; the link is single use (used_at), expires, and carries no customer data.
CREATE TABLE csat_survey_sends (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  case_id       uuid NOT NULL UNIQUE REFERENCES cases(id),
  work_order_id uuid REFERENCES work_orders(id),       -- the support.reply work order that sends the email through the policy gate
  skip_reason   text,                                   -- set when no email was requested (suppressed, no consent, bad address)
  expires_at    timestamptz NOT NULL,
  used_at       timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  CHECK (skip_reason IS NULL OR (used_at IS NULL AND work_order_id IS NULL))
);

-- The survey email is a normal support reply template. It is created as a DRAFT: the founder approves it in Knowledge
-- (slug support-csat) before any survey is requested. Placeholders l1..l5 are the signed rating links.
INSERT INTO knowledge (slug, version, title, body, kind, source, status)
VALUES ('support-csat', 1, 'Satisfaction survey',
  E'Your Studio support request (reference {{ref}}) has been marked resolved. One click tells us how we did.\n\nVery satisfied (5): {{l5}}\n4: {{l4}}\n3: {{l3}}\n2: {{l2}}\nVery dissatisfied (1): {{l1}}\n\nEach link works once. If the problem is not fixed, reply to this email instead.',
  'template', 'Ops CSAT survey sender (migration 057); needs founder approval before use', 'draft')
ON CONFLICT (slug, version) DO NOTHING;
