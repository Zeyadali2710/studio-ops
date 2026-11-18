import type { Sql, Tx } from '../db.ts';
import { audit } from '../db.ts';
import { AcknowledgeInput, CategoriseInput, LinkDisputeInput, StripeDispute } from '../contracts/complaints.ts';
import { type Actor, SvcError, need, parse, mapPg } from './shared-b.ts';
import type { StripeFetcher } from '../stripe.ts';

/** Complaints backend. Complaint text is customer text, so mutations are founder only; the dispute sync is founder or accountant. */
const FOUNDER: Actor['role'][] = ['founder'];

async function complaintCase(tx: Tx, id: string) {
  const [c] = await tx<{ id: string; kind: string }[]>`SELECT id, kind FROM cases WHERE id = ${id} FOR UPDATE`; // row lock serialises first-write commands on a case that has no complaint_state yet
  if (!c || c.kind !== 'complaint') throw new SvcError('not_found', 'not a complaint');
}

/** Records acknowledgement once. Replays change nothing (no second event, no second audit row). No customer message is sent here. */
export async function acknowledgeComplaint(sql: Sql, a: Actor, raw: unknown) {
  need(a, FOUNDER); const i = parse(AcknowledgeInput, raw);
  try {
    return await sql.begin(async (tx) => {
      await complaintCase(tx, i.caseId);
      const [cur] = await tx<{ acknowledged_at: Date | null }[]>`SELECT acknowledged_at FROM complaint_state WHERE case_id = ${i.caseId} FOR UPDATE`;
      if (cur?.acknowledged_at) return { id: i.caseId, changed: false };
      await tx`INSERT INTO complaint_state (case_id, acknowledged_at, acknowledged_by) VALUES (${i.caseId}, now(), ${a.userId})
        ON CONFLICT (case_id) DO UPDATE SET acknowledged_at = now(), acknowledged_by = ${a.userId}, updated_at = now()`;
      await tx`INSERT INTO case_events (case_id, actor, kind, body) VALUES (${i.caseId}, ${a.userId}, 'complaint.acknowledged', ${tx.json({ by: a.userId } as never)})`;
      await audit(tx, { actor: a.userId, action: 'complaints.acknowledged', result: 'ok', caseId: i.caseId, detail: { role: a.role } });
      return { id: i.caseId, changed: true };
    }) as { id: string; changed: boolean };
  } catch (e) { return mapPg(e); }
}

export async function categoriseComplaint(sql: Sql, a: Actor, raw: unknown) {
  need(a, FOUNDER); const i = parse(CategoriseInput, raw);
  try {
    return await sql.begin(async (tx) => {
      await complaintCase(tx, i.caseId);
      const [cur] = await tx<{ category: string | null }[]>`SELECT category FROM complaint_state WHERE case_id = ${i.caseId} FOR UPDATE`;
      if (cur?.category === i.category) return { id: i.caseId, changed: false };
      await tx`INSERT INTO complaint_state (case_id, category, categorised_by) VALUES (${i.caseId}, ${i.category}, ${a.userId})
        ON CONFLICT (case_id) DO UPDATE SET category = ${i.category}, categorised_by = ${a.userId}, updated_at = now()`;
      await audit(tx, { actor: a.userId, action: 'complaints.categorised', result: 'ok', caseId: i.caseId, detail: { before: cur?.category ?? null, after: i.category, role: a.role } });
      return { id: i.caseId, changed: true };
    }) as { id: string; changed: boolean };
  } catch (e) { return mapPg(e); }
}

export async function complaintStates(sql: Sql, ids: string[]) {
  if (!ids.length) return new Map<string, { acknowledgedAt: Date | null; acknowledgedBy: string | null; category: string | null }>();
  const r = await sql<{ case_id: string; acknowledged_at: Date | null; acknowledged_by: string | null; category: string | null }[]>`SELECT case_id, acknowledged_at, acknowledged_by, category FROM complaint_state WHERE case_id = ANY(${ids})`;
  return new Map(r.map((x) => [x.case_id, { acknowledgedAt: x.acknowledged_at, acknowledgedBy: x.acknowledged_by, category: x.category }]));
}

// ------------------------------------------------------------------ disputes
export async function linkDispute(sql: Sql, a: Actor, raw: unknown) {
  need(a, FOUNDER); const i = parse(LinkDisputeInput, raw);
  try {
    return await sql.begin(async (tx) => {
      await complaintCase(tx, i.caseId);
      const [d] = await tx<{ case_id: string | null }[]>`SELECT case_id FROM complaint_disputes WHERE dispute_ref = ${i.disputeRef} FOR UPDATE`;
      if (!d) throw new SvcError('not_found', 'no such dispute (sync disputes first)');
      if (d.case_id === i.caseId) return { id: i.disputeRef, changed: false };
      await tx`UPDATE complaint_disputes SET case_id = ${i.caseId} WHERE dispute_ref = ${i.disputeRef}`;
      await audit(tx, { actor: a.userId, action: 'complaints.dispute_linked', result: 'ok', caseId: i.caseId, resource: i.disputeRef, detail: { before: d.case_id, role: a.role } });
      return { id: i.disputeRef, changed: true };
    }) as { id: string; changed: boolean };
  } catch (e) { return mapPg(e); }
}

/**
 * Read-only sync of Stripe disputes (GET /v1/disputes). Returns null when no key is configured: the integration is simply not connected.
 * Links a dispute to a complaint when the complaint cites the dispute's payment intent or charge. Never contests, accepts or refunds anything.
 */
export async function syncDisputes(sql: Sql, a: Actor, o: { key?: string; fetcher?: StripeFetcher } = {}): Promise<{ seen: number; changed: number; linked: number; skipped: number } | null> {
  need(a, ['founder', 'accountant']);
  const key = o.key ?? process.env.STRIPE_RESTRICTED_KEY; if (!key) return null;
  const fetcher = o.fetcher ?? fetch;
  const found: StripeDispute[] = []; let skipped = 0; let after: string | undefined;
  for (let page = 0; page < 5; page++) {
    const q = new URLSearchParams({ limit: '100' }); if (after) q.set('starting_after', after);
    let res: Response;
    try { res = await fetcher(`https://api.stripe.com/v1/disputes?${q}`, { headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(15_000) }); }
    catch (e) { throw new SvcError('conflict', `Stripe request failed: ${String((e as Error).message ?? e).replaceAll(key, '[redacted]').slice(0, 200)}`); }
    if (!res.ok) throw new SvcError('conflict', `Stripe returned ${res.status} (the restricted key needs dispute read access)`);
    const body = await res.json() as { data?: unknown[]; has_more?: boolean };
    for (const raw of body.data ?? []) { const p = StripeDispute.safeParse(raw); if (p.success && p.data.currency.toLowerCase() === 'aud') found.push(p.data); else skipped++; }
    if (!body.has_more || !body.data?.length) break;
    after = (body.data.at(-1) as { id?: string }).id;
  }
  try {
    return await sql.begin(async (tx) => {
      let changed = 0, linked = 0;
      for (const d of found) {
        const pay = d.payment_intent ?? d.charge ?? null;
        const refs = [d.payment_intent, d.charge].filter((x): x is string => !!x);
        const [match] = refs.length ? await tx<{ id: string }[]>`SELECT id FROM cases WHERE kind = 'complaint' AND data->'refs' ?| ${tx.array(refs)}::text[] ORDER BY created_at LIMIT 1` : [];
        const due = d.evidence_details?.due_by ? new Date(d.evidence_details.due_by * 1000).toISOString().slice(0, 10) : null;
        const outcome = ['won', 'lost'].includes(d.status) ? d.status : null;
        const r = await tx`INSERT INTO complaint_disputes (dispute_ref, payment_ref, case_id, amount_cents, reason, status, evidence_due_on, outcome)
          VALUES (${d.id}, ${pay}, ${match?.id ?? null}, ${d.amount}, ${d.reason}, ${d.status}, ${due}, ${outcome})
          ON CONFLICT (processor, dispute_ref) DO UPDATE SET status = EXCLUDED.status, amount_cents = EXCLUDED.amount_cents, reason = EXCLUDED.reason, evidence_due_on = EXCLUDED.evidence_due_on, outcome = EXCLUDED.outcome,
            payment_ref = EXCLUDED.payment_ref, case_id = COALESCE(complaint_disputes.case_id, EXCLUDED.case_id), synced_at = now()
          WHERE (complaint_disputes.status, complaint_disputes.amount_cents, complaint_disputes.evidence_due_on, complaint_disputes.outcome, complaint_disputes.case_id) IS DISTINCT FROM (EXCLUDED.status, EXCLUDED.amount_cents, EXCLUDED.evidence_due_on, EXCLUDED.outcome, COALESCE(complaint_disputes.case_id, EXCLUDED.case_id))`;
        changed += r.count; if (match) linked++;
      }
      await audit(tx, { actor: a.userId, action: 'complaints.disputes_synced', result: 'ok', detail: { seen: found.length, changed, linked, skipped, role: a.role } });
      return { seen: found.length, changed, linked, skipped };
    }) as { seen: number; changed: number; linked: number; skipped: number };
  } catch (e) { return mapPg(e); }
}

export async function listDisputes(sql: Sql, a: Actor) {
  need(a, ['founder', 'accountant']);
  return sql<{ dispute_ref: string; payment_ref: string | null; case_id: string | null; amount_cents: string; reason: string; status: string; evidence_due_on: string | null; outcome: string | null; synced_at: Date }[]>`SELECT dispute_ref, payment_ref, case_id, amount_cents::text, reason, status, evidence_due_on::text, outcome, synced_at FROM complaint_disputes ORDER BY evidence_due_on NULLS LAST, synced_at DESC LIMIT 200`;
}
