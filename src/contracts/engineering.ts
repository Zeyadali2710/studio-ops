import { z } from 'zod';

const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
/** Create a dated plan item. Dependencies must already exist and must end on or before this item starts. */
export const CreatePlanItem = z.object({
  title: z.string().min(1).max(200), group: z.string().min(1).max(80).default('General'),
  start: Day, end: Day, agent: z.string().nullable().default(null), caseId: z.string().uuid().nullable().default(null),
  dependsOn: z.array(z.string().uuid()).max(20).default([]), idempotencyKey: z.string().min(8),
});
export type CreatePlanItem = z.infer<typeof CreatePlanItem>;

export const BuildRunRow = z.object({
  id: z.string(), repo: z.string(), commitSha: z.string(), kind: z.enum(['build', 'test', 'lint', 'typecheck', 'smoke']),
  status: z.enum(['running', 'passed', 'failed', 'skipped']), testsTotal: z.number().nullable(), testsPassed: z.number().nullable(), testsFailed: z.number().nullable(),
  durationMs: z.number().nullable(), source: z.string(), startedAt: z.string(), caseId: z.string().nullable(),
});
export type BuildRunRow = z.infer<typeof BuildRunRow>;

export const CodeChangeRow = z.object({
  id: z.string(), repo: z.string(), branch: z.string().nullable(), prNumber: z.number().nullable(), prUrl: z.string().nullable(), title: z.string(),
  status: z.enum(['open', 'merged', 'closed']), filesChanged: z.number(), additions: z.number(), deletions: z.number(), caseId: z.string().nullable(), createdAt: z.string(),
});
export type CodeChangeRow = z.infer<typeof CodeChangeRow>;

export const MilestoneRow = z.object({ id: z.string(), title: z.string(), date: Day, releaseId: z.string().nullable(), releaseStatus: z.string().nullable() });
export type MilestoneRow = z.infer<typeof MilestoneRow>;
