import { z } from 'zod';
import { uuid } from '../svc/shared-b.ts';

/** Typed contracts for the complaints backend (Backend B): acknowledged state, category, processor disputes. */
export const COMPLAINT_CATEGORIES = ['service_quality', 'payment', 'booking', 'safety', 'privacy', 'staff_conduct', 'app_defect', 'other'] as const;
export const ComplaintCategory = z.enum(COMPLAINT_CATEGORIES);

/** Acknowledging records the state and a case event. It never sends anything to the customer; any message goes through the reply policy and queue. */
export const AcknowledgeInput = z.object({ caseId: uuid });
export const CategoriseInput = z.object({ caseId: uuid, category: ComplaintCategory });
export const LinkDisputeInput = z.object({ disputeRef: z.string().regex(/^dp_[A-Za-z0-9]+$/), caseId: uuid });

/** The fields read from a Stripe dispute object; anything else is ignored. */
export const StripeDispute = z.object({
  id: z.string().regex(/^dp_[A-Za-z0-9]+$/), amount: z.number().int().nonnegative(), currency: z.string(), reason: z.string().default(''), status: z.string(),
  payment_intent: z.string().nullable().optional(), charge: z.string().nullable().optional(),
  evidence_details: z.object({ due_by: z.number().nullable().optional() }).nullable().optional(),
});
export type StripeDispute = z.infer<typeof StripeDispute>;
