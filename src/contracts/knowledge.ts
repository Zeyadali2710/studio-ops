import { z } from 'zod';

export const KnowledgeTag = z.object({ slug: z.string().trim().min(1).max(120), departmentId: z.string().trim().min(1).max(40) }).strict();
export const EvaluationRunRequest = z.object({ trigger: z.enum(['manual', 'api']).default('manual'), idempotencyKey: z.string().min(8).max(120).optional() }).strict();
export const EvaluationRunView = z.object({
  id: z.string(), ranAt: z.string(), trigger: z.string(), dataset: z.string(), total: z.number(), routingAccuracy: z.number(),
  falseEscalationRate: z.number(), missedEscalationRate: z.number(), failedCaseIds: z.array(z.string()),
});
export type KnowledgeTag = z.infer<typeof KnowledgeTag>;
export type EvaluationRunRequest = z.infer<typeof EvaluationRunRequest>;
export type EvaluationRunView = z.infer<typeof EvaluationRunView>;
