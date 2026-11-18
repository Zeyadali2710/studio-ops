import { z } from 'zod';

const idem = z.string().min(8).max(120).optional();
export const DEAL_STAGES = ['lead', 'contacted', 'qualified', 'proposal', 'negotiation', 'won', 'lost'] as const;
export const DealStage = z.enum(DEAL_STAGES);
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
export const DealCreate = z.object({
  contactId: z.string().uuid(), title: z.string().trim().min(1).max(200), valueCents: z.number().int().min(0).optional(),
  expectedClose: date.optional(), stage: DealStage.exclude(['won', 'lost']).default('lead'), idempotencyKey: idem,
}).strict();
export const DealQuote = z.object({ valueCents: z.number().int().min(0).nullable().optional(), expectedClose: date.nullable().optional() }).strict();
export const DealMove = z.object({ stage: DealStage, note: z.string().max(500).optional(), lostReason: z.string().trim().min(1).max(500).optional(), idempotencyKey: idem }).strict();
export const InteractionCreate = z.object({
  contactId: z.string().uuid(), kind: z.enum(['call', 'email', 'meeting', 'note', 'support']), direction: z.enum(['inbound', 'outbound', 'internal']),
  summary: z.string().trim().min(1).max(1000), occurredAt: z.string().datetime().optional(), idempotencyKey: idem,
}).strict();
export const ChecklistCreate = z.object({ contactId: z.string().uuid(), dealId: z.string().uuid().optional(), items: z.array(z.string().trim().min(1).max(200)).min(1).max(30).optional() }).strict();
export const ChecklistItemUpdate = z.object({ done: z.boolean().optional(), blockedReason: z.string().trim().min(1).max(300).nullable().optional() }).strict()
  .refine((v) => v.done !== undefined || v.blockedReason !== undefined, 'Nothing to change');
export const DEFAULT_ONBOARDING = ['Confirm salon details and owner contact', 'Agree plan and pricing', 'Create the salon account in Studio', 'Import services and staff', 'Connect payments', 'First booking test', 'Go-live check with owner'];
export type DealCreate = z.infer<typeof DealCreate>;
export type DealQuote = z.infer<typeof DealQuote>;
export type DealMove = z.infer<typeof DealMove>;
export type InteractionCreate = z.infer<typeof InteractionCreate>;
export type ChecklistCreate = z.infer<typeof ChecklistCreate>;
export type ChecklistItemUpdate = z.infer<typeof ChecklistItemUpdate>;
