import type { Sql, Tx } from '../db.ts';
import { demoEnabled } from '../demo-adapter/index.ts';
import { audit } from '../db.ts';
import { SvcError, notFound, type Actor, type Mutation } from './common.ts';
import type { AssetCreate, AssetDecision, AudienceCreate, AttributionCreate, ChannelMetricRecord, ChannelView } from '../contracts/growth.ts';

/**
 * Marketing backend. Nothing here publishes, sends or posts: approving an asset only records a decision. Publishing still goes through
 * campaign_items, the social-posting policy and the action gateway, which check consent and suppression at send time.
 */

export async function createAsset(sql: Sql, a: Actor, i: AssetCreate): Promise<Mutation> {
  return sql.begin(async (tx) => {
    if (i.idempotencyKey) { const [e] = await tx<{ id: string }[]>`SELECT id FROM creative_assets WHERE idem_key = ${i.idempotencyKey}`; if (e) return { ok: true, changed: false, id: e.id } as const; }
    if (i.campaignId) { const [c] = await tx`SELECT 1 FROM campaigns WHERE id = ${i.campaignId}`; if (!c) throw notFound('Campaign'); }
    const [r] = await tx<{ id: string }[]>`INSERT INTO creative_assets (campaign_id, name, kind, location, sha256, bytes, submitted_by, idem_key)
      VALUES (${i.campaignId ?? null}, ${i.name}, ${i.kind}, ${i.location ?? null}, ${i.sha256 ?? null}, ${i.bytes ?? null}, ${a.userId}, ${i.idempotencyKey ?? null}) RETURNING id`;
    await audit(tx, { actor: a.userId, action: 'growth.asset.created', result: 'ok', resource: r!.id, detail: { kind: i.kind } });
    return { ok: true, changed: true, id: r!.id } as const;
  });
}

async function lockAsset(tx: Tx, id: string) {
  const [x] = await tx<{ id: string; approval_state: string; claims_checked: boolean }[]>`SELECT id, approval_state, claims_checked FROM creative_assets WHERE id = ${id} FOR UPDATE`;
  if (!x) throw notFound('Creative asset');
  return x;
}

/** draft -> in_review. Already in review is a no-op. */
export async function submitAsset(sql: Sql, a: Actor, id: string): Promise<Mutation> {
  return sql.begin(async (tx) => {
    const x = await lockAsset(tx, id);
    if (x.approval_state === 'in_review') return { ok: true, changed: false, id } as const;
    if (x.approval_state !== 'draft') throw new SvcError('bad_state', `A ${x.approval_state} asset cannot be submitted.`);
    await tx`UPDATE creative_assets SET approval_state = 'in_review' WHERE id = ${id}`;
    await audit(tx, { actor: a.userId, action: 'growth.asset.submitted', result: 'ok', resource: id });
    return { ok: true, changed: true, id } as const;
  });
}

/** in_review -> approved | rejected. Repeating the same decision is a no-op; reversing a decision is refused. */
export async function decideAsset(sql: Sql, a: Actor, id: string, d: AssetDecision): Promise<Mutation> {
  return sql.begin(async (tx) => {
    const x = await lockAsset(tx, id);
    if (x.approval_state === d.decision) return { ok: true, changed: false, id } as const;
    if (x.approval_state !== 'in_review') throw new SvcError('bad_state', `Only an asset in review can be decided; this one is ${x.approval_state}.`);
    if (d.decision === 'approved' && !(x.claims_checked || d.claimsChecked)) throw new SvcError('claims_unchecked', 'Confirm the claims in this asset were checked before approving it.', 422);
    await tx`UPDATE creative_assets SET approval_state = ${d.decision}, decided_by = ${a.userId}, decided_at = now(), decision_note = ${d.note}, claims_checked = claims_checked OR ${d.claimsChecked === true} WHERE id = ${id}`;
    await audit(tx, { actor: a.userId, action: 'growth.asset.decided', result: d.decision, resource: id });
    return { ok: true, changed: true, id } as const;
  });
}

export const listAssets = (sql: Sql, campaignId?: string) => sql`SELECT a.id, a.name, a.kind, a.approval_state, a.claims_checked, a.location, a.bytes, a.submitted_by, a.decided_by, a.decided_at, a.campaign_id, c.name AS campaign, a.demo, a.created_at
  FROM creative_assets a LEFT JOIN campaigns c ON c.id = a.campaign_id ${campaignId ? sql`WHERE a.campaign_id = ${campaignId}` : sql``} ORDER BY a.created_at DESC LIMIT 200`;

/** Channel state with the latest measured values. Values stay null (never zero) until a provider is connected and reports. */
export async function channelOverview(sql: Sql): Promise<ChannelView[]> {
  const cs = await sql<{ id: string; channel: ChannelView['channel']; provider: string; state: ChannelView['state']; required_credential: string; integration_status: string | null }[]>`
    SELECT c.id, c.channel, c.provider, c.state, c.required_credential, i.status AS integration_status FROM channel_connections c LEFT JOIN integrations i ON i.id = c.integration_id ORDER BY c.channel`;
  const ms = await sql<{ connection_id: string; metric: string; period_start: string; period_end: string; value: string | null }[]>`
    SELECT DISTINCT ON (connection_id, metric) connection_id, metric, period_start::text, period_end::text, value::text FROM channel_metrics ORDER BY connection_id, metric, period_end DESC`;
  return cs.map((c) => ({ channel: c.channel, provider: c.provider, state: c.state, requiredCredential: c.required_credential, integrationStatus: c.integration_status,
    metrics: ms.filter((m) => m.connection_id === c.id).map((m) => ({ metric: m.metric, periodStart: m.period_start, periodEnd: m.period_end, value: m.value == null ? null : Number(m.value) })) }));
}

/** A founder marks a channel connected only when its integration is configured and healthy. Metrics can be stored only after this. */
export async function markChannelConnected(sql: Sql, a: Actor, channel: ChannelView['channel']): Promise<Mutation> {
  return sql.begin(async (tx) => {
    const [c] = await tx<{ id: string; state: string; integration_id: string | null; required_credential: string }[]>`SELECT id, state, integration_id, required_credential FROM channel_connections WHERE channel = ${channel} FOR UPDATE`;
    if (!c) throw notFound('Channel');
    if (c.state === 'connected') return { ok: true, changed: false, id: c.id } as const;
    const [i] = c.integration_id ? await tx<{ status: string; paused: boolean }[]>`SELECT status, paused FROM integrations WHERE id = ${c.integration_id}` : [];
    if (!i || i.status !== 'ok' || i.paused) throw new SvcError('not_connected', `Not connected. Needed: ${c.required_credential}`, 409);
    await tx`UPDATE channel_connections SET state = 'connected', connected_at = now(), last_error = NULL WHERE id = ${c.id}`;
    await audit(tx, { actor: a.userId, action: 'growth.channel.connected', result: 'ok', resource: channel });
    return { ok: true, changed: true, id: c.id } as const;
  });
}

/** Store a provider-reported value (called by a sync job once a provider is connected). Refused while not connected. Upserts the same period. */
export async function recordChannelMetric(sql: Sql, a: Actor, channel: ChannelView['channel'], m: ChannelMetricRecord): Promise<Mutation> {
  return sql.begin(async (tx) => {
    const [c] = await tx<{ id: string; state: string; required_credential: string }[]>`SELECT id, state, required_credential FROM channel_connections WHERE channel = ${channel}`;
    if (!c) throw notFound('Channel');
    if (c.state !== 'connected') throw new SvcError('not_connected', `Not connected. Needed: ${c.required_credential}`, 409);
    if (m.periodEnd < m.periodStart) throw new SvcError('invalid_period', 'Period end is before its start.', 422);
    const [prev] = await tx<{ value: string | null }[]>`SELECT value::text FROM channel_metrics WHERE connection_id = ${c.id} AND metric = ${m.metric} AND period_start = ${m.periodStart} AND period_end = ${m.periodEnd}`;
    if (prev && Number(prev.value) === m.value) return { ok: true, changed: false, id: c.id } as const;
    await tx`INSERT INTO channel_metrics (connection_id, metric, period_start, period_end, value, fetched_at) VALUES (${c.id}, ${m.metric}, ${m.periodStart}, ${m.periodEnd}, ${m.value}, now())
      ON CONFLICT (connection_id, metric, period_start, period_end) DO UPDATE SET value = EXCLUDED.value, fetched_at = EXCLUDED.fetched_at`;
    await audit(tx, { actor: a.userId, action: 'growth.channel.metric', result: 'ok', resource: channel, detail: { metric: m.metric } });
    return { ok: true, changed: true, id: c.id } as const;
  });
}

export async function recordAttribution(sql: Sql, a: Actor, i: AttributionCreate): Promise<Mutation> {
  return sql.begin(async (tx) => {
    if (i.idempotencyKey) { const [e] = await tx<{ id: string }[]>`SELECT id FROM campaign_attribution WHERE idem_key = ${i.idempotencyKey}`; if (e) return { ok: true, changed: false, id: e.id } as const; }
    const [c] = await tx`SELECT 1 FROM campaigns WHERE id = ${i.campaignId}`; if (!c) throw notFound('Campaign');
    if (i.contactId) { const [k] = await tx`SELECT 1 FROM contacts WHERE id = ${i.contactId}`; if (!k) throw notFound('Contact'); }
    const [r] = await tx<{ id: string }[]>`INSERT INTO campaign_attribution (campaign_id, contact_id, outcome, method, value_cents, evidence, occurred_at, recorded_by, idem_key)
      VALUES (${i.campaignId}, ${i.contactId ?? null}, ${i.outcome}, ${i.method}, ${i.valueCents ?? null}, ${i.evidence}, ${i.occurredAt}, ${a.userId}, ${i.idempotencyKey ?? null}) RETURNING id`;
    await audit(tx, { actor: a.userId, action: 'growth.attribution.recorded', result: 'ok', resource: r!.id, detail: { outcome: i.outcome, method: i.method } });
    return { ok: true, changed: true, id: r!.id } as const;
  });
}

/** Per campaign: outcomes by method. `self_reported` is counted apart from tracked evidence so it is never presented as measured. */
export const attributionSummary = (sql: Sql) => sql<{ campaign_id: string; campaign: string; outcome: string; method: string; n: number; value_cents: string | null }[]>`
  SELECT a.campaign_id, c.name AS campaign, a.outcome, a.method, count(*)::int AS n, sum(a.value_cents)::text AS value_cents
  FROM campaign_attribution a JOIN campaigns c ON c.id = a.campaign_id GROUP BY 1, 2, 3, 4 ORDER BY c.name, a.outcome`;

export async function createAudience(sql: Sql, a: Actor, i: AudienceCreate): Promise<Mutation> {
  return sql.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtext(${'audience:' + i.name}))`;
    const [e] = await tx<{ id: string }[]>`SELECT id FROM audiences WHERE name = ${i.name}`;
    if (e) return { ok: true, changed: false, id: e.id } as const; // same name = same audience; edits are a new name
    const [r] = await tx<{ id: string }[]>`INSERT INTO audiences (name, description, channel, definition, created_by) VALUES (${i.name}, ${i.description}, ${i.channel}, ${tx.json(i.definition as never)}, ${a.userId}) RETURNING id`;
    await audit(tx, { actor: a.userId, action: 'growth.audience.created', result: 'ok', resource: r!.id });
    return { ok: true, changed: true, id: r!.id } as const;
  });
}

/**
 * Audiences with a computed size. Email audiences count only contacts who can lawfully be emailed now: address present, not suppressed,
 * express or inferred consent. Social audiences have no contact-level identity, so size is null (unknown), never zero.
 */
export async function listAudiences(sql: Sql) {
  const rows = await sql<{ id: string; name: string; description: string; channel: 'email' | 'social'; definition: { stages?: string[]; sources?: string[]; minFit?: number } }[]>`SELECT id, name, description, channel, definition FROM audiences ORDER BY name`;
  return Promise.all(rows.map(async (r) => {
    if (r.channel !== 'email') return { ...r, reachable: null as number | null, matching: null as number | null };
    const d = r.definition ?? {};
    const [c] = await sql<{ matching: number; reachable: number }[]>`SELECT count(*)::int AS matching, count(*) FILTER (WHERE email IS NOT NULL AND NOT suppressed AND consent_basis IN ('express','inferred'))::int AS reachable
      FROM contacts WHERE kind = 'salon' AND (${demoEnabled()} OR NOT demo) AND (${d.stages?.length ? sql`stage = ANY(${d.stages})` : sql`true`}) AND (${d.sources?.length ? sql`source = ANY(${d.sources})` : sql`true`}) AND (${d.minFit != null ? sql`coalesce(fit, -1) >= ${d.minFit}` : sql`true`})`;
    return { ...r, reachable: c!.reachable as number | null, matching: c!.matching as number | null };
  }));
}

/** Attach (or clear, with null) the audience a campaign targets. Only records the definition; sending still checks each contact's consent and suppression. */
export async function setCampaignAudience(sql: Sql, a: Actor, campaignId: string, audienceId: string | null): Promise<Mutation> {
  return sql.begin(async (tx) => {
    const [c] = await tx<{ audience_id: string | null }[]>`SELECT audience_id FROM campaigns WHERE id = ${campaignId} FOR UPDATE`;
    if (!c) throw notFound('Campaign');
    if (audienceId) { const [x] = await tx`SELECT 1 FROM audiences WHERE id = ${audienceId}`; if (!x) throw notFound('Audience'); }
    if (c.audience_id === audienceId) return { ok: true, changed: false, id: campaignId } as const;
    await tx`UPDATE campaigns SET audience_id = ${audienceId} WHERE id = ${campaignId}`;
    await audit(tx, { actor: a.userId, action: 'growth.campaign.audience_set', result: 'ok', resource: campaignId });
    return { ok: true, changed: true, id: campaignId } as const;
  });
}
