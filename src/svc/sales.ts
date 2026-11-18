import type { Sql, Tx } from '../db.ts';
import { audit } from '../db.ts';
import { SvcError, notFound, type Actor, type Mutation } from './common.ts';
import { DEAL_STAGES, DEFAULT_ONBOARDING, type DealCreate, type DealQuote, type DealMove, type InteractionCreate, type ChecklistCreate, type ChecklistItemUpdate } from '../contracts/sales.ts';

/**
 * Sales backend. Recording a deal, a stage move or an interaction never contacts anyone. Outreach stays in campaign_items behind the
 * outreach policy and the consent/suppression check at send time; nothing here can bypass it.
 */

async function salon(tx: Tx, id: string) {
  const [c] = await tx<{ id: string }[]>`SELECT id FROM contacts WHERE id = ${id} AND kind = 'salon'`;
  if (!c) throw notFound('Salon contact');
}

export async function createDeal(sql: Sql, a: Actor, i: DealCreate): Promise<Mutation> {
  return sql.begin(async (tx) => {
    if (i.idempotencyKey) { const [e] = await tx<{ id: string }[]>`SELECT id FROM deals WHERE idem_key = ${i.idempotencyKey}`; if (e) return { ok: true, changed: false, id: e.id } as const; }
    await salon(tx, i.contactId);
    const [d] = await tx<{ id: string }[]>`INSERT INTO deals (contact_id, title, value_cents, expected_close, stage, created_by, idem_key)
      VALUES (${i.contactId}, ${i.title}, ${i.valueCents ?? null}, ${i.expectedClose ?? null}, ${i.stage}, ${a.userId}, ${i.idempotencyKey ?? null}) RETURNING id`;
    await tx`INSERT INTO deal_stage_history (deal_id, from_stage, to_stage, actor) VALUES (${d!.id}, NULL, ${i.stage}, ${a.userId})`;
    await audit(tx, { actor: a.userId, action: 'sales.deal.created', result: 'ok', resource: d!.id, detail: { stage: i.stage, hasValue: i.valueCents != null } });
    return { ok: true, changed: true, id: d!.id } as const;
  });
}

/** Set or clear the quoted value and expected close. Null clears; undefined leaves unchanged. */
export async function updateDealQuote(sql: Sql, a: Actor, id: string, q: DealQuote): Promise<Mutation> {
  return sql.begin(async (tx) => {
    const [d] = await tx<{ value_cents: string | null; expected_close: string | null; stage: string }[]>`SELECT value_cents::text, expected_close::text, stage FROM deals WHERE id = ${id} FOR UPDATE`;
    if (!d) throw notFound('Deal');
    if (d.stage === 'won' || d.stage === 'lost') throw new SvcError('deal_closed', 'A closed deal cannot be re-quoted.');
    const value = q.valueCents === undefined ? d.value_cents : q.valueCents == null ? null : String(q.valueCents);
    const close = q.expectedClose === undefined ? d.expected_close : q.expectedClose;
    if (value === d.value_cents && close === d.expected_close) return { ok: true, changed: false, id } as const;
    await tx`UPDATE deals SET value_cents = ${value}, expected_close = ${close}, updated_at = now() WHERE id = ${id}`;
    await audit(tx, { actor: a.userId, action: 'sales.deal.quoted', result: 'ok', resource: id });
    return { ok: true, changed: true, id } as const;
  });
}

/**
 * Move a deal to any open stage, or close it won/lost. Same stage = no-op. A repeated idempotency key replays the first result.
 * Closed deals stay closed; lost needs a reason. Each real move writes an append-only history row and an audit row.
 */
export async function moveDealStage(sql: Sql, a: Actor, id: string, m: DealMove): Promise<Mutation & { from: string; to: string }> {
  return sql.begin(async (tx) => {
    const [d] = await tx<{ stage: string }[]>`SELECT stage FROM deals WHERE id = ${id} FOR UPDATE`;
    if (!d) throw notFound('Deal');
    if (m.idempotencyKey) { const [h] = await tx<{ from_stage: string | null; to_stage: string; deal_id: string }[]>`SELECT from_stage, to_stage, deal_id FROM deal_stage_history WHERE idem_key = ${m.idempotencyKey}`;
      if (h) { if (h.deal_id !== id) throw new SvcError('idempotency_conflict', 'That idempotency key belongs to another deal.'); return { ok: true, changed: false, id, from: h.from_stage ?? h.to_stage, to: h.to_stage } as const; } }
    if (d.stage === m.stage) return { ok: true, changed: false, id, from: d.stage, to: d.stage } as const;
    if (d.stage === 'won' || d.stage === 'lost') throw new SvcError('deal_closed', `A ${d.stage} deal cannot be reopened. Create a new deal.`);
    if (m.stage === 'lost' && !m.lostReason) throw new SvcError('lost_reason_required', 'Say why the deal was lost.', 422);
    const closed = m.stage === 'won' || m.stage === 'lost';
    await tx`UPDATE deals SET stage = ${m.stage}, closed_at = ${closed ? new Date() : null}, lost_reason = ${m.stage === 'lost' ? m.lostReason! : null}, updated_at = now() WHERE id = ${id}`;
    await tx`INSERT INTO deal_stage_history (deal_id, from_stage, to_stage, actor, note, idem_key) VALUES (${id}, ${d.stage}, ${m.stage}, ${a.userId}, ${m.note ?? null}, ${m.idempotencyKey ?? null})`;
    await audit(tx, { actor: a.userId, action: 'sales.deal.stage_moved', result: 'ok', resource: id, detail: { from: d.stage, to: m.stage } });
    return { ok: true, changed: true, id, from: d.stage, to: m.stage } as const;
  });
}

export const listDeals = (sql: Sql) => sql<{ id: string; contact_id: string; contact: string; title: string; stage: string; value_cents: string | null; expected_close: string | null; owner: string; created_at: Date }[]>`
  SELECT d.id, d.contact_id, c.name AS contact, d.title, d.stage, d.value_cents::text, d.expected_close::text, d.owner, d.created_at FROM deals d JOIN contacts c ON c.id = d.contact_id ORDER BY d.created_at DESC LIMIT 500`;
export const dealHistory = (sql: Sql, id: string) => sql<{ from_stage: string | null; to_stage: string; at: Date; actor: string; note: string | null }[]>`SELECT from_stage, to_stage, at, actor, note FROM deal_stage_history WHERE deal_id = ${id} ORDER BY id`;

/** Per stage: how many deals, how many carry a quoted value, and the sum of quoted values only. Unquoted deals are counted, never valued at zero. */
export async function pipelineSummary(sql: Sql) {
  const rows = await sql<{ stage: string; n: number; quoted: number; value_cents: string | null }[]>`SELECT stage, count(*)::int n, count(value_cents)::int quoted, sum(value_cents)::text value_cents FROM deals GROUP BY stage`;
  return DEAL_STAGES.map((stage) => { const r = rows.find((x) => x.stage === stage); return { stage, deals: r?.n ?? 0, quoted: r?.quoted ?? 0, unquoted: (r?.n ?? 0) - (r?.quoted ?? 0), quotedValueCents: r?.value_cents == null ? null : Number(r.value_cents) }; });
}

export async function logInteraction(sql: Sql, a: Actor, i: InteractionCreate): Promise<Mutation> {
  return sql.begin(async (tx) => {
    if (i.idempotencyKey) { const [e] = await tx<{ id: string }[]>`SELECT id FROM account_interactions WHERE idem_key = ${i.idempotencyKey}`; if (e) return { ok: true, changed: false, id: e.id } as const; }
    await salon(tx, i.contactId);
    const [r] = await tx<{ id: string }[]>`INSERT INTO account_interactions (contact_id, kind, direction, summary, occurred_at, recorded_by, idem_key)
      VALUES (${i.contactId}, ${i.kind}, ${i.direction}, ${i.summary}, ${i.occurredAt ?? new Date().toISOString()}, ${a.userId}, ${i.idempotencyKey ?? null}) RETURNING id`;
    await tx`UPDATE contacts SET last_touch_at = GREATEST(coalesce(last_touch_at, '-infinity'), ${i.occurredAt ?? new Date().toISOString()}) WHERE id = ${i.contactId} AND ${i.direction !== 'internal'}`;
    await audit(tx, { actor: a.userId, action: 'sales.interaction.logged', result: 'ok', resource: r!.id, detail: { kind: i.kind, direction: i.direction } });
    return { ok: true, changed: true, id: r!.id } as const;
  });
}
export const listInteractions = (sql: Sql, contactId: string) => sql<{ id: string; kind: string; direction: string; summary: string; occurred_at: Date; recorded_by: string }[]>`SELECT id, kind, direction, summary, occurred_at, recorded_by FROM account_interactions WHERE contact_id = ${contactId} ORDER BY occurred_at DESC LIMIT 200`;

/** One checklist per salon. Creating it again returns the existing one. */
export async function createChecklist(sql: Sql, a: Actor, i: ChecklistCreate): Promise<Mutation> {
  return sql.begin(async (tx) => {
    await salon(tx, i.contactId);
    await tx`SELECT pg_advisory_xact_lock(hashtext(${'checklist:' + i.contactId}))`;
    const [e] = await tx<{ id: string }[]>`SELECT id FROM onboarding_checklists WHERE contact_id = ${i.contactId}`;
    if (e) return { ok: true, changed: false, id: e.id } as const;
    if (i.dealId) { const [d] = await tx`SELECT 1 FROM deals WHERE id = ${i.dealId} AND contact_id = ${i.contactId}`; if (!d) throw notFound('Deal for this salon'); }
    const [c] = await tx<{ id: string }[]>`INSERT INTO onboarding_checklists (contact_id, deal_id, created_by) VALUES (${i.contactId}, ${i.dealId ?? null}, ${a.userId}) RETURNING id`;
    const items = i.items ?? DEFAULT_ONBOARDING;
    for (const [n, label] of items.entries()) await tx`INSERT INTO onboarding_items (checklist_id, position, label) VALUES (${c!.id}, ${n}, ${label})`;
    await audit(tx, { actor: a.userId, action: 'sales.onboarding.created', result: 'ok', resource: c!.id, detail: { items: items.length } });
    return { ok: true, changed: true, id: c!.id } as const;
  });
}

/** Mark an item done or not done, or block/unblock it. Done and blocked are mutually exclusive. */
export async function updateChecklistItem(sql: Sql, a: Actor, itemId: string, u: ChecklistItemUpdate): Promise<Mutation> {
  return sql.begin(async (tx) => {
    const [x] = await tx<{ done: boolean; done_by: string | null; done_at: Date | null; blocked_reason: string | null }[]>`SELECT done, done_by, done_at, blocked_reason FROM onboarding_items WHERE id = ${itemId} FOR UPDATE`;
    if (!x) throw notFound('Checklist item');
    const done = u.done ?? x.done;
    const blocked = u.blockedReason === undefined ? x.blocked_reason : u.blockedReason;
    if (done && blocked) throw new SvcError('done_and_blocked', 'An item cannot be both done and blocked.', 422);
    if (done === x.done && blocked === x.blocked_reason) return { ok: true, changed: false, id: itemId } as const;
    const by = done ? (x.done ? x.done_by : a.userId) : null; const at = done ? (x.done ? x.done_at : new Date()) : null;
    await tx`UPDATE onboarding_items SET done = ${done}, done_by = ${by}, done_at = ${at}, blocked_reason = ${blocked} WHERE id = ${itemId}`;
    await audit(tx, { actor: a.userId, action: 'sales.onboarding.item', result: 'ok', resource: itemId, detail: { done, blocked: !!blocked } });
    return { ok: true, changed: true, id: itemId } as const;
  });
}

export const checklists = (sql: Sql) => sql<{ checklist_id: string; contact_id: string; contact: string; item_id: string; position: number; label: string; done: boolean; done_at: Date | null; blocked_reason: string | null }[]>`
  SELECT l.id checklist_id, l.contact_id, c.name contact, i.id item_id, i.position, i.label, i.done, i.done_at, i.blocked_reason
  FROM onboarding_checklists l JOIN contacts c ON c.id = l.contact_id JOIN onboarding_items i ON i.checklist_id = l.id ORDER BY l.created_at, i.position`;
