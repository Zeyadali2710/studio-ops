import { z } from 'zod';
import { IdemKey, IsoDate, uuid } from '../svc/shared-b.ts';

/** Typed contracts for the executive backend (Backend B): objective dates, milestones, dependencies and stored briefings. */
export const SetObjectivePlanInput = z.object({
  objectiveId: uuid, targetDate: IsoDate.nullable().optional(), progressPct: z.number().int().min(0).max(100).nullable().optional(), progressNote: z.string().max(500).optional(),
}).refine((v) => v.targetDate !== undefined || v.progressPct !== undefined || v.progressNote !== undefined, 'nothing to change');

export const AddMilestoneInput = z.object({ objectiveId: uuid, title: z.string().trim().min(1).max(200), dueOn: IsoDate, ownerDept: z.string().min(1).max(40).optional(), idempotencyKey: IdemKey });
export const SetMilestoneStatusInput = z.object({ id: uuid, status: z.enum(['planned', 'in_progress', 'done', 'missed']) });
export const DependencyInput = z.object({ objectiveId: uuid, dependsOnObjectiveId: uuid, note: z.string().max(300).default('') });
export const BriefingInput = z.object({ kind: z.enum(['daily', 'weekly']) });

export const BriefingBody = z.object({
  date: IsoDate, kind: z.enum(['daily', 'weekly']),
  decisionsPending: z.object({ count: z.number(), oldestExpiresAt: z.string().nullable() }),
  incidentsOpen: z.number(), overdueCases: z.record(z.string(), z.number()),
  objectives: z.object({ proposed: z.number(), approved: z.number(), overdue: z.number(), dueSoon: z.number() }),
  milestones: z.object({ overdue: z.number(), dueSoon: z.number() }),
  windowDays: z.number(),
});
export type BriefingBody = z.infer<typeof BriefingBody>;
