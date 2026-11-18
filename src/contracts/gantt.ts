import { z } from 'zod';

/** Typed contract for the delivery timeline. Pass A serves it from the demo adapter; Pass B serves the same shape from real planning records. */
export const GanttTask = z.object({
  id: z.string(), title: z.string(), group: z.string(),
  start: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), end: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  progress: z.number().min(0).max(100),
  status: z.enum(['planned', 'running', 'in_review', 'blocked', 'completed']),
  agent: z.string().nullable(), blockedReason: z.string().nullable(), dependsOn: z.array(z.string()),
});
export const GanttResponse = z.object({
  source: z.enum(['demo', 'live']),
  state: z.enum(['ready', 'awaiting_backend']),
  asOf: z.string(), today: z.string(),
  tasks: z.array(GanttTask), milestones: z.array(z.object({ id: z.string(), title: z.string(), date: z.string() })),
});
export const MoveRequest = z.object({ id: z.string(), start: z.string(), end: z.string(), idempotencyKey: z.string().min(8) });
export const MoveResult = z.object({
  ok: z.boolean(), simulated: z.boolean(),
  error: z.enum(['unknown_task', 'dependency_violation', 'invalid_range', 'task_completed', 'demo_disabled']).optional(),
  detail: z.string().optional(), task: GanttTask.optional(),
});
export type GanttTask = z.infer<typeof GanttTask>;
export type GanttResponse = z.infer<typeof GanttResponse>;
export type MoveResult = z.infer<typeof MoveResult>;
