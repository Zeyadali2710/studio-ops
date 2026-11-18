import { z } from 'zod';

const idem = z.string().min(8).max(120).optional();
export const AssetCreate = z.object({
  name: z.string().trim().min(1).max(200), kind: z.enum(['image', 'video', 'copy', 'brand_file', 'other']),
  campaignId: z.string().uuid().optional(), location: z.string().max(500).optional(), sha256: z.string().regex(/^[0-9a-f]{64}$/).optional(), bytes: z.number().int().min(0).optional(),
  idempotencyKey: idem,
}).strict();
/** Approving needs the approver to confirm the claims in the asset were checked. This never publishes anything. */
export const AssetDecision = z.object({ decision: z.enum(['approved', 'rejected']), note: z.string().trim().min(1).max(1000), claimsChecked: z.boolean().optional() }).strict();
export const AudienceCreate = z.object({
  name: z.string().trim().min(1).max(120), description: z.string().max(500).default(''), channel: z.enum(['email', 'social']),
  definition: z.object({ stages: z.array(z.string()).max(10).optional(), sources: z.array(z.string().max(80)).max(20).optional(), minFit: z.number().int().min(0).max(100).optional() }).strict().default({}),
}).strict();
export const CampaignAudience = z.object({ audienceId: z.string().uuid().nullable() }).strict();
export const AttributionCreate = z.object({
  campaignId: z.string().uuid(), contactId: z.string().uuid().optional(), outcome: z.enum(['lead', 'booking', 'signup', 'revenue']),
  method: z.enum(['tracked_link', 'promo_code', 'utm', 'self_reported']), valueCents: z.number().int().min(0).optional(),
  evidence: z.string().trim().min(1).max(500), occurredAt: z.string().datetime(), idempotencyKey: idem,
}).strict();
export const ChannelMetricRecord = z.object({
  metric: z.enum(['reach', 'impressions', 'views', 'engagement', 'clicks', 'followers']),
  periodStart: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), periodEnd: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), value: z.number().int().min(0),
}).strict();

/** Channel state: `not_connected` carries exactly what a human must supply. Metric values are null until measured. */
export const ChannelView = z.object({
  channel: z.enum(['social', 'email', 'search']), provider: z.string(), state: z.enum(['not_connected', 'connected', 'error']),
  requiredCredential: z.string(), integrationStatus: z.string().nullable(),
  metrics: z.array(z.object({ metric: z.string(), periodStart: z.string(), periodEnd: z.string(), value: z.number().nullable() })),
});
export type AssetCreate = z.infer<typeof AssetCreate>;
export type AssetDecision = z.infer<typeof AssetDecision>;
export type AudienceCreate = z.infer<typeof AudienceCreate>;
export type AttributionCreate = z.infer<typeof AttributionCreate>;
export type ChannelMetricRecord = z.infer<typeof ChannelMetricRecord>;
export type ChannelView = z.infer<typeof ChannelView>;
