import { z } from 'zod';

const idem = z.string().min(8).max(120).optional();
export const ExperimentCreate = z.object({
  key: z.string().regex(/^[a-z0-9][a-z0-9-]{1,62}$/), title: z.string().trim().min(1).max(200), hypothesis: z.string().trim().min(1).max(1000),
  primaryMetric: z.string().trim().min(1).max(120), minEffect: z.number().gt(0).lt(1), plannedSamplePerVariant: z.number().int().min(1),
  variants: z.array(z.object({ key: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,30}$/), name: z.string().trim().min(1).max(120), isControl: z.boolean().default(false) })).min(2).max(6),
}).strict().superRefine((v, ctx) => {
  if (v.variants.filter((x) => x.isControl).length !== 1) ctx.addIssue({ code: 'custom', message: 'Exactly one variant must be the control' });
  if (new Set(v.variants.map((x) => x.key)).size !== v.variants.length) ctx.addIssue({ code: 'custom', message: 'Variant keys must be unique' });
});
export const ExperimentResultRecord = z.object({ variantKey: z.string(), sampleSize: z.number().int().min(0), conversions: z.number().int().min(0), source: z.string().trim().min(1).max(200), idempotencyKey: idem }).strict()
  .refine((v) => v.conversions <= v.sampleSize, 'Conversions cannot exceed the sample size');
export const ExperimentConclude = z.object({ conclusion: z.enum(['conclusive_win', 'conclusive_loss', 'inconclusive']), note: z.string().trim().min(1).max(1000) }).strict();
export const DesignAssetCreate = z.object({
  name: z.string().trim().min(1).max(200), kind: z.enum(['design', 'spec', 'prototype', 'asset', 'brand']), location: z.string().max(500).optional(),
  sha256: z.string().regex(/^[0-9a-f]{64}$/).optional(), classification: z.enum(['public', 'internal', 'restricted']).default('internal'),
}).strict();
export const DesignReviewRequest = z.object({ designAssetId: z.string().uuid(), reviewer: z.string().trim().min(1).max(80), idempotencyKey: idem }).strict();
export const DesignReviewDecision = z.object({ state: z.enum(['approved', 'changes_requested', 'rejected']), note: z.string().trim().min(1).max(1000) }).strict();

/** Derived, never stored: `sufficient` is true only when every variant reached the planned sample. */
export const ExperimentAssessment = z.object({
  sufficient: z.boolean(), plannedSamplePerVariant: z.number(), minEffect: z.number(),
  variants: z.array(z.object({ key: z.string(), isControl: z.boolean(), sampleSize: z.number().nullable(), conversions: z.number().nullable(), rate: z.number().nullable(), liftVsControl: z.number().nullable() })),
  verdict: z.enum(['no_data', 'insufficient_sample', 'sufficient_below_threshold', 'sufficient_win', 'sufficient_loss']),
});
export type ExperimentCreate = z.infer<typeof ExperimentCreate>;
export type ExperimentResultRecord = z.infer<typeof ExperimentResultRecord>;
export type ExperimentConclude = z.infer<typeof ExperimentConclude>;
export type DesignAssetCreate = z.infer<typeof DesignAssetCreate>;
export type DesignReviewRequest = z.infer<typeof DesignReviewRequest>;
export type DesignReviewDecision = z.infer<typeof DesignReviewDecision>;
export type ExperimentAssessment = z.infer<typeof ExperimentAssessment>;
