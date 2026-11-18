import { z } from 'zod';

const idem = z.string().min(8).max(120).optional();
export const ReviewCreate = z.object({
  subjectKind: z.enum(['obligation', 'document', 'source_change', 'policy']), subjectRef: z.string().trim().min(1).max(200), title: z.string().trim().min(1).max(200),
  summary: z.string().max(2000).default(''), preparedBy: z.string().trim().min(1).max(80), preparedByAi: z.boolean().default(false), idempotencyKey: idem,
}).strict();
/** Only a signed-in founder or legal user can decide. The decider comes from the session, never from this body. */
export const ReviewDecision = z.object({ decision: z.enum(['confirmed', 'declined', 'needs_more']), note: z.string().trim().min(1).max(1000), idempotencyKey: idem }).strict();
export const PrivacyLogEntry = z.object({
  caseId: z.string().uuid(), kind: z.enum(['opened', 'identity_verified', 'deadline_extended', 'disclosed', 'erased', 'closed', 'note']),
  note: z.string().max(2000).default(''), idempotencyKey: idem,
}).strict();
export const DocumentRegister = z.object({
  ref: z.string().regex(/^[a-z0-9][a-z0-9._-]{1,80}$/), title: z.string().trim().min(1).max(200), owner: z.string().trim().min(1).max(80),
  accessClass: z.enum(['public', 'internal', 'legal_only', 'founder_only']).default('internal'),
}).strict();
export const DocumentVersionAdd = z.object({ location: z.string().trim().min(1).max(500), sha256: z.string().regex(/^[0-9a-f]{64}$/), changeNote: z.string().max(500).default('') }).strict();
export type ReviewCreate = z.infer<typeof ReviewCreate>;
export type ReviewDecision = z.infer<typeof ReviewDecision>;
export type PrivacyLogEntry = z.infer<typeof PrivacyLogEntry>;
export type DocumentRegister = z.infer<typeof DocumentRegister>;
export type DocumentVersionAdd = z.infer<typeof DocumentVersionAdd>;
