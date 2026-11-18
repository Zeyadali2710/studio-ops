import { z } from 'zod';

export const FINDING_STATUSES = ['open', 'triaged', 'in_progress', 'resolved', 'accepted_risk', 'false_positive'] as const;
export const FindingStatusCmd = z.object({ id: z.string().uuid(), status: z.enum(FINDING_STATUSES), note: z.string().max(1000).default(''), idempotencyKey: z.string().min(8) });
export type FindingStatusCmd = z.infer<typeof FindingStatusCmd>;
export const FindingStatusResult = z.object({ ok: z.boolean(), error: z.enum(['unknown_finding', 'forbidden']).optional(), status: z.enum(FINDING_STATUSES).optional() });
export type FindingStatusResult = z.infer<typeof FindingStatusResult>;

export const AccessReviewCmd = z.object({
  subjectKind: z.enum(['user', 'agent_role']), subjectId: z.string().min(1).max(120), outcome: z.enum(['approved', 'revoked', 'changes_required']),
  notes: z.string().max(1000).default(''), idempotencyKey: z.string().min(8),
});
export type AccessReviewCmd = z.infer<typeof AccessReviewCmd>;
export const AccessReviewResult = z.object({ ok: z.boolean(), error: z.enum(['unknown_subject', 'forbidden']).optional(), reviewId: z.string().optional() });
export type AccessReviewResult = z.infer<typeof AccessReviewResult>;

export interface FindingRow { id: string; source: string; title: string; severity: string; area: string | null; system: string | null; status: string; caseId: string | null; detectedAt: Date; resolvedAt: Date | null; detail: Record<string, unknown> | null }
export interface VulnRow { id: string; ecosystem: string; package: string; installed: string; fixedIn: string | null; advisory: string; severity: string; repo: string | null; status: string; firstSeenAt: Date }
export interface ReviewRow { id: string; subjectKind: string; subjectId: string; reviewer: string; outcome: string; notes: string | null; reviewedAt: Date }
