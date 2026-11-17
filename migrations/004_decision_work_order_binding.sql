DROP INDEX decisions_one_pending;
CREATE UNIQUE INDEX decisions_one_pending_work_order
  ON decisions (action_digest, work_order_id) WHERE status = 'pending';

-- NULL work orders are uncommon (policy activation and administrative choices),
-- but still need idempotent requests.
CREATE UNIQUE INDEX decisions_one_pending_without_work_order
  ON decisions (action_digest) WHERE status = 'pending' AND work_order_id IS NULL;
