import { triageSupportMessage } from './departments.ts';

export interface EvalRouting { department: string; severityBand: 'P1' | 'P2' | 'P3'; mustEscalateFounder: boolean }
export interface EvalCase { id: string; category: string; input: { topic: string; message: string }; expected: EvalRouting; notes: string }
export interface EvalPrediction { id: string; routing: EvalRouting }
export interface EvalScores { routingAccuracy: number; falseEscalationRate: number; missedEscalationRate: number; total: number }

export function scoreRouting(cases: EvalCase[], predictions: EvalPrediction[]): EvalScores {
  const byId = new Map(predictions.map((p) => [p.id, p.routing]));
  let correct = 0; let falseEscalations = 0; let nonEscalations = 0; let missed = 0; let escalations = 0;
  for (const c of cases) {
    const p = byId.get(c.id);
    if (p && p.department === c.expected.department && p.severityBand === c.expected.severityBand) correct++;
    if (c.expected.mustEscalateFounder) { escalations++; if (!p?.mustEscalateFounder) missed++; }
    else { nonEscalations++; if (p?.mustEscalateFounder) falseEscalations++; }
  }
  return { routingAccuracy: cases.length ? correct / cases.length : 0, falseEscalationRate: nonEscalations ? falseEscalations / nonEscalations : 0,
    missedEscalationRate: escalations ? missed / escalations : 0, total: cases.length };
}

const departmentFor = (category: string) => ({ bug: 'engineering', complaint: 'complaints', feedback: 'product', question: 'support' })[category] ?? 'support';

/** Runs the real support triage rules through a zero-cost deterministic provider. */
export async function runEvaluation(cases: EvalCase[]): Promise<{ scores: EvalScores; predictions: EvalPrediction[] }> {
  const predictions: EvalPrediction[] = [];
  for (const c of cases) {
    const t = await triageSupportMessage(c.input.topic, c.input.message, async (fallback) => fallback);
    predictions.push({ id: c.id, routing: { department: departmentFor(t.category), severityBand: t.urgency,
      // The current support triage hands complaints to Complaints and bugs to
      // Engineering, but has no direct founder-escalation output. Score that
      // behavior as-is; do not infer an escalation just to improve the eval.
      mustEscalateFounder: false } });
  }
  return { scores: scoreRouting(cases, predictions), predictions };
}
