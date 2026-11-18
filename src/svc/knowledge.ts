import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Sql } from '../db.ts';
import { audit, sha256 } from '../db.ts';
import { SvcError, notFound, type Actor, type Mutation } from './common.ts';
import { runEvaluation, type EvalCase } from '../eval.ts';
import type { KnowledgeTag, EvaluationRunRequest, EvaluationRunView } from '../contracts/knowledge.ts';

/** Knowledge backend: department tags and the evaluation run history. The evaluation is the deterministic routing check; it costs nothing and sends nothing. */
const DATASET = 'test/eval/cases.json';
const datasetPath = join(import.meta.dirname, '..', '..', DATASET);

export async function tagKnowledge(sql: Sql, a: Actor, t: KnowledgeTag): Promise<Mutation> {
  return sql.begin(async (tx) => {
    const [k] = await tx`SELECT 1 FROM knowledge WHERE slug = ${t.slug} LIMIT 1`; if (!k) throw notFound('Knowledge slug');
    const [d] = await tx`SELECT 1 FROM departments WHERE id = ${t.departmentId}`; if (!d) throw notFound('Department');
    const [r] = await tx`INSERT INTO knowledge_department_tags (slug, department_id, tagged_by) VALUES (${t.slug}, ${t.departmentId}, ${a.userId}) ON CONFLICT DO NOTHING RETURNING slug`;
    if (!r) return { ok: true, changed: false, id: t.slug } as const;
    await audit(tx, { actor: a.userId, action: 'knowledge.tagged', result: 'ok', resource: t.slug, detail: { department: t.departmentId } });
    return { ok: true, changed: true, id: t.slug } as const;
  });
}
export async function untagKnowledge(sql: Sql, a: Actor, t: KnowledgeTag): Promise<Mutation> {
  return sql.begin(async (tx) => {
    const r = await tx`DELETE FROM knowledge_department_tags WHERE slug = ${t.slug} AND department_id = ${t.departmentId} RETURNING slug`;
    if (!r.length) return { ok: true, changed: false, id: t.slug } as const;
    await audit(tx, { actor: a.userId, action: 'knowledge.untagged', result: 'ok', resource: t.slug, detail: { department: t.departmentId } });
    return { ok: true, changed: true, id: t.slug } as const;
  });
}
/** slug -> tagged department ids. A slug with no tag falls back to the slug-prefix rule in the department module. */
export async function knowledgeTags(sql: Sql): Promise<Map<string, string[]>> {
  const rows = await sql<{ slug: string; department_id: string }[]>`SELECT slug, department_id FROM knowledge_department_tags ORDER BY slug, department_id`;
  const m = new Map<string, string[]>(); for (const r of rows) m.set(r.slug, [...(m.get(r.slug) ?? []), r.department_id]);
  return m;
}

/** Run the deterministic routing evaluation now and keep the result. An idempotency key makes a retried or scheduled run record once. */
export async function runAndRecordEvaluation(sql: Sql, a: Actor, r: EvaluationRunRequest, trigger: 'manual' | 'weekly' | 'api' = r.trigger): Promise<Mutation> {
  if (r.idempotencyKey) { const [e] = await sql<{ id: string }[]>`SELECT id FROM evaluation_runs WHERE idem_key = ${r.idempotencyKey}`; if (e) return { ok: true, changed: false, id: e.id }; }
  let text: string; try { text = readFileSync(datasetPath, 'utf8'); } catch { throw new SvcError('dataset_missing', 'The evaluation dataset could not be read.', 503); }
  const cases = JSON.parse(text) as EvalCase[];
  const ev = await runEvaluation(cases);
  const preds = new Map(ev.predictions.map((p) => [p.id, p.routing]));
  const failed = cases.filter((c) => { const p = preds.get(c.id); return !p || p.department !== c.expected.department || p.severityBand !== c.expected.severityBand; }).map((c) => c.id);
  return sql.begin(async (tx) => {
    const [row] = await tx<{ id: string }[]>`INSERT INTO evaluation_runs (trigger, dataset, dataset_digest, total, routing_accuracy, false_escalation_rate, missed_escalation_rate, failed_case_ids, run_by, idem_key)
      VALUES (${trigger}, ${DATASET}, ${sha256(text)}, ${ev.scores.total}, ${ev.scores.routingAccuracy}, ${ev.scores.falseEscalationRate}, ${ev.scores.missedEscalationRate}, ${failed}, ${a.userId}, ${r.idempotencyKey ?? null})
      ON CONFLICT (idem_key) DO NOTHING RETURNING id`;
    if (!row) { const [e] = await tx<{ id: string }[]>`SELECT id FROM evaluation_runs WHERE idem_key = ${r.idempotencyKey ?? null}`; return { ok: true, changed: false, id: e!.id } as const; }
    await audit(tx, { actor: a.userId, action: 'knowledge.evaluation.run', result: 'ok', resource: row.id, detail: { total: ev.scores.total, failed: failed.length } });
    return { ok: true, changed: true, id: row.id } as const;
  });
}

export async function evaluationHistory(sql: Sql, limit = 30): Promise<EvaluationRunView[]> {
  const rows = await sql<{ id: string; ran_at: Date; trigger: string; dataset: string; total: number; routing_accuracy: string; false_escalation_rate: string; missed_escalation_rate: string; failed_case_ids: string[] }[]>`
    SELECT id, ran_at, trigger, dataset, total, routing_accuracy::text, false_escalation_rate::text, missed_escalation_rate::text, failed_case_ids FROM evaluation_runs ORDER BY ran_at DESC LIMIT ${limit}`;
  return rows.map((r) => ({ id: r.id, ranAt: r.ran_at.toISOString(), trigger: r.trigger, dataset: r.dataset, total: r.total, routingAccuracy: Number(r.routing_accuracy), falseEscalationRate: Number(r.false_escalation_rate), missedEscalationRate: Number(r.missed_escalation_rate), failedCaseIds: r.failed_case_ids }));
}
