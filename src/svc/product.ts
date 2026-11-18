import type { Sql, Tx } from '../db.ts';
import { audit } from '../db.ts';
import { SvcError, notFound, type Actor, type Mutation } from './common.ts';
import type { ExperimentCreate, ExperimentResultRecord, ExperimentConclude, DesignAssetCreate, DesignReviewRequest, DesignReviewDecision, ExperimentAssessment } from '../contracts/product.ts';

/** Product backend: experiments with a sufficiency rule, design assets and design reviews. No sends or publishes. */

export async function createExperiment(sql: Sql, a: Actor, i: ExperimentCreate): Promise<Mutation> {
  return sql.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtext(${'experiment:' + i.key}))`; // serialise first-write-wins so a racing create replays instead of hitting the unique key
    const [e] = await tx<{ id: string }[]>`SELECT id FROM experiments WHERE key = ${i.key}`;
    if (e) return { ok: true, changed: false, id: e.id } as const;
    const [x] = await tx<{ id: string }[]>`INSERT INTO experiments (key, title, hypothesis, primary_metric, min_effect, planned_sample_per_variant, owner)
      VALUES (${i.key}, ${i.title}, ${i.hypothesis}, ${i.primaryMetric}, ${i.minEffect}, ${i.plannedSamplePerVariant}, ${a.userId}) RETURNING id`;
    for (const v of i.variants) await tx`INSERT INTO experiment_variants (experiment_id, key, name, is_control) VALUES (${x!.id}, ${v.key}, ${v.name}, ${v.isControl})`;
    await audit(tx, { actor: a.userId, action: 'product.experiment.created', result: 'ok', resource: x!.id, detail: { key: i.key, variants: i.variants.length } });
    return { ok: true, changed: true, id: x!.id } as const;
  });
}

async function lockExperiment(tx: Tx, id: string) {
  const [x] = await tx<{ id: string; status: string; conclusion: string | null; min_effect: string; planned: number }[]>`SELECT id, status, conclusion, min_effect::text, planned_sample_per_variant planned FROM experiments WHERE id = ${id} FOR UPDATE`;
  if (!x) throw notFound('Experiment');
  return x;
}

export async function startExperiment(sql: Sql, a: Actor, id: string): Promise<Mutation> {
  return sql.begin(async (tx) => {
    const x = await lockExperiment(tx, id);
    if (x.status === 'running') return { ok: true, changed: false, id } as const;
    if (x.status !== 'draft') throw new SvcError('bad_state', `A ${x.status} experiment cannot be started.`);
    await tx`UPDATE experiments SET status = 'running', started_at = now() WHERE id = ${id}`;
    await audit(tx, { actor: a.userId, action: 'product.experiment.started', result: 'ok', resource: id });
    return { ok: true, changed: true, id } as const;
  });
}

/** Store an observed snapshot (cumulative counts for a variant). Only while running. Same idempotency key = same snapshot. */
export async function recordExperimentResult(sql: Sql, a: Actor, id: string, r: ExperimentResultRecord): Promise<Mutation> {
  return sql.begin(async (tx) => {
    if (r.idempotencyKey) { const [e] = await tx<{ id: string }[]>`SELECT id FROM experiment_results WHERE idem_key = ${r.idempotencyKey}`; if (e) return { ok: true, changed: false, id: e.id } as const; }
    const x = await lockExperiment(tx, id);
    if (x.status !== 'running') throw new SvcError('not_running', 'Results can be recorded only while the experiment is running.');
    const [v] = await tx<{ id: string }[]>`SELECT id FROM experiment_variants WHERE experiment_id = ${id} AND key = ${r.variantKey}`;
    if (!v) throw notFound('Variant');
    const [row] = await tx<{ id: string }[]>`INSERT INTO experiment_results (variant_id, sample_size, conversions, source, recorded_by, idem_key) VALUES (${v.id}, ${r.sampleSize}, ${r.conversions}, ${r.source}, ${a.userId}, ${r.idempotencyKey ?? null}) RETURNING id`;
    await audit(tx, { actor: a.userId, action: 'product.experiment.result', result: 'ok', resource: id, detail: { variant: r.variantKey, sampleSize: r.sampleSize } });
    return { ok: true, changed: true, id: row!.id } as const;
  });
}

/**
 * Derive the state of an experiment from the latest snapshot per variant. Pure data in, no estimation:
 * sufficient = every variant has reached the planned sample. Lift is the absolute difference in conversion rate against the control,
 * and is only judged against min_effect once the sample is sufficient. A variant with no snapshot has null values, not zero.
 */
export async function assessExperiment(tx: Tx, id: string): Promise<ExperimentAssessment> {
  const [x] = await tx<{ min_effect: string; planned: number }[]>`SELECT min_effect::text, planned_sample_per_variant planned FROM experiments WHERE id = ${id}`;
  if (!x) throw notFound('Experiment');
  const vs = await tx<{ key: string; is_control: boolean; sample_size: number | null; conversions: number | null }[]>`SELECT v.key, v.is_control, r.sample_size, r.conversions FROM experiment_variants v
    LEFT JOIN LATERAL (SELECT sample_size, conversions FROM experiment_results WHERE variant_id = v.id ORDER BY recorded_at DESC, id DESC LIMIT 1) r ON true WHERE v.experiment_id = ${id} ORDER BY v.is_control DESC, v.key`;
  const minEffect = Number(x.min_effect);
  const rate = (v: { sample_size: number | null; conversions: number | null }) => v.sample_size ? v.conversions! / v.sample_size : null;
  const ctl = vs.find((v) => v.is_control); const ctlRate = ctl ? rate(ctl) : null;
  const variants = vs.map((v) => { const r = rate(v); return { key: v.key, isControl: v.is_control, sampleSize: v.sample_size, conversions: v.conversions, rate: r, liftVsControl: v.is_control || r == null || ctlRate == null ? null : r - ctlRate }; });
  const any = vs.some((v) => v.sample_size != null);
  const sufficient = vs.length >= 2 && vs.every((v) => (v.sample_size ?? 0) >= x.planned);
  const lifts = variants.filter((v) => v.liftVsControl != null).map((v) => v.liftVsControl!);
  const verdict: ExperimentAssessment['verdict'] = !any ? 'no_data' : !sufficient ? 'insufficient_sample'
    : lifts.length && Math.max(...lifts) >= minEffect ? 'sufficient_win' : lifts.length && lifts.every((l) => l <= -minEffect) ? 'sufficient_loss' : 'sufficient_below_threshold';
  return { sufficient, plannedSamplePerVariant: x.planned, minEffect, variants, verdict };
}

/**
 * Conclude an experiment. 'inconclusive' is always allowed. A conclusive win or loss is refused unless the sample is sufficient and the
 * measured lift crosses the stated threshold; the sufficiency flag is derived here and the database refuses a conclusive row without it.
 * Repeating the same conclusion is a no-op; changing a concluded experiment is refused.
 */
export async function concludeExperiment(sql: Sql, a: Actor, id: string, c: ExperimentConclude): Promise<Mutation> {
  return sql.begin(async (tx) => {
    const x = await lockExperiment(tx, id);
    if (x.status === 'concluded') { if (x.conclusion === c.conclusion) return { ok: true, changed: false, id } as const; throw new SvcError('already_concluded', `Already concluded as ${x.conclusion}.`); }
    if (x.status !== 'running') throw new SvcError('not_running', 'Only a running experiment can be concluded.');
    const as = await assessExperiment(tx, id);
    if (c.conclusion === 'conclusive_win' && as.verdict !== 'sufficient_win') throw new SvcError(as.sufficient ? 'effect_below_threshold' : 'insufficient_sample', as.sufficient ? 'The measured lift does not reach the stated minimum effect.' : `Not every variant has reached the planned sample of ${as.plannedSamplePerVariant}. Conclude as inconclusive or keep running.`, 422);
    if (c.conclusion === 'conclusive_loss' && as.verdict !== 'sufficient_loss') throw new SvcError(as.sufficient ? 'effect_below_threshold' : 'insufficient_sample', as.sufficient ? 'No variant is shown to be worse by the stated minimum effect.' : `Not every variant has reached the planned sample of ${as.plannedSamplePerVariant}.`, 422);
    await tx`UPDATE experiments SET status = 'concluded', conclusion = ${c.conclusion}, sufficiency_met = ${as.sufficient}, conclusion_note = ${c.note}, concluded_by = ${a.userId}, concluded_at = now() WHERE id = ${id}`;
    await audit(tx, { actor: a.userId, action: 'product.experiment.concluded', result: c.conclusion, resource: id, detail: { sufficient: as.sufficient } });
    return { ok: true, changed: true, id } as const;
  });
}

export async function listExperiments(sql: Sql) {
  const xs = await sql<{ id: string; key: string; title: string; hypothesis: string; primary_metric: string; status: string; conclusion: string | null; sufficiency_met: boolean; min_effect: string; planned: number; started_at: Date | null; concluded_at: Date | null }[]>`
    SELECT id, key, title, hypothesis, primary_metric, status, conclusion, sufficiency_met, min_effect::text, planned_sample_per_variant planned, started_at, concluded_at FROM experiments ORDER BY created_at DESC LIMIT 100`;
  return Promise.all(xs.map(async (x) => ({ ...x, assessment: await assessExperiment(sql, x.id) })));
}

export async function createDesignAsset(sql: Sql, a: Actor, i: DesignAssetCreate): Promise<Mutation & { version: number }> {
  return sql.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtext(${'design_asset:' + i.name}))`;
    const [last] = await tx<{ id: string; version: number; sha256: string | null }[]>`SELECT id, version, sha256 FROM design_assets WHERE name = ${i.name} ORDER BY version DESC LIMIT 1`;
    if (last && i.sha256 && last.sha256 === i.sha256) return { ok: true, changed: false, id: last.id, version: last.version } as const; // same content = same version
    const version = (last?.version ?? 0) + 1;
    const [r] = await tx<{ id: string }[]>`INSERT INTO design_assets (name, version, kind, location, sha256, classification, created_by) VALUES (${i.name}, ${version}, ${i.kind}, ${i.location ?? null}, ${i.sha256 ?? null}, ${i.classification}, ${a.userId}) RETURNING id`;
    await audit(tx, { actor: a.userId, action: 'product.design_asset.created', result: 'ok', resource: r!.id, detail: { version } });
    return { ok: true, changed: true, id: r!.id, version } as const;
  });
}

export async function requestDesignReview(sql: Sql, a: Actor, i: DesignReviewRequest): Promise<Mutation> {
  return sql.begin(async (tx) => {
    if (i.idempotencyKey) { const [e] = await tx<{ id: string }[]>`SELECT id FROM design_reviews WHERE idem_key = ${i.idempotencyKey}`; if (e) return { ok: true, changed: false, id: e.id } as const; }
    const [d] = await tx<{ status: string }[]>`SELECT status FROM design_assets WHERE id = ${i.designAssetId} FOR UPDATE`;
    if (!d) throw notFound('Design asset');
    if (d.status === 'approved' || d.status === 'retired') throw new SvcError('bad_state', `A ${d.status} design needs no review.`);
    const [open] = await tx<{ id: string }[]>`SELECT id FROM design_reviews WHERE design_asset_id = ${i.designAssetId} AND state = 'pending'`;
    if (open) return { ok: true, changed: false, id: open.id } as const;
    const [r] = await tx<{ id: string }[]>`INSERT INTO design_reviews (design_asset_id, requested_by, reviewer, idem_key) VALUES (${i.designAssetId}, ${a.userId}, ${i.reviewer}, ${i.idempotencyKey ?? null}) RETURNING id`;
    await tx`UPDATE design_assets SET status = 'in_review' WHERE id = ${i.designAssetId}`;
    await audit(tx, { actor: a.userId, action: 'product.design_review.requested', result: 'ok', resource: r!.id });
    return { ok: true, changed: true, id: r!.id } as const;
  });
}

/** Record the human decision. Approval also approves the design; changes/reject send it back to draft. Same decision again is a no-op. */
export async function decideDesignReview(sql: Sql, a: Actor, id: string, d: DesignReviewDecision): Promise<Mutation> {
  return sql.begin(async (tx) => {
    const [r] = await tx<{ design_asset_id: string; state: string }[]>`SELECT design_asset_id, state FROM design_reviews WHERE id = ${id} FOR UPDATE`;
    if (!r) throw notFound('Design review');
    if (r.state === d.state) return { ok: true, changed: false, id } as const;
    if (r.state !== 'pending') throw new SvcError('bad_state', `This review was already decided (${r.state}).`);
    await tx`UPDATE design_reviews SET state = ${d.state}, decision_note = ${d.note}, decided_by = ${a.userId}, decided_at = now() WHERE id = ${id}`;
    if (d.state === 'approved') await tx`UPDATE design_assets SET status = 'approved', approved_by = ${a.userId}, approved_at = now() WHERE id = ${r.design_asset_id}`;
    else await tx`UPDATE design_assets SET status = 'draft' WHERE id = ${r.design_asset_id}`;
    await audit(tx, { actor: a.userId, action: 'product.design_review.decided', result: d.state, resource: id });
    return { ok: true, changed: true, id } as const;
  });
}

export const listDesignAssets = (sql: Sql) => sql<{ id: string; name: string; version: number; kind: string; status: string; classification: string; approved_by: string | null; approved_at: Date | null; created_at: Date }[]>`SELECT id, name, version, kind, status, classification, approved_by, approved_at, created_at FROM design_assets ORDER BY name, version DESC LIMIT 200`;
export const listDesignReviews = (sql: Sql) => sql<{ id: string; design_asset_id: string; asset: string; version: number; reviewer: string; requested_by: string; state: string; decided_by: string | null; decided_at: Date | null; created_at: Date }[]>`SELECT r.id, r.design_asset_id, d.name asset, d.version, r.reviewer, r.requested_by, r.state, r.decided_by, r.decided_at, r.created_at FROM design_reviews r JOIN design_assets d ON d.id = r.design_asset_id ORDER BY (r.state = 'pending') DESC, r.created_at DESC LIMIT 100`;
