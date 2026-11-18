import { z } from 'zod';
import { IsoDate, uuid } from '../svc/shared-b.ts';

/** Typed contracts for the customer experience backend (Backend B): SLA policy, CSAT, help article analytics. */
export const Severity = z.enum(['P0', 'P1', 'P2', 'P3']);
export const SlaPolicyInput = z.object({
  severity: Severity, firstResponseMinutes: z.number().int().min(1).max(100_000), resolutionMinutes: z.number().int().min(1).max(1_000_000),
}).refine((v) => v.resolutionMinutes >= v.firstResponseMinutes, 'resolution target cannot be shorter than first response');

/** 'email_link' is reserved for the survey channel once an outbound sender and signed rating links exist; today only a person can record a rating. */
export const CsatInput = z.object({ caseId: uuid, score: z.number().int().min(1).max(5), comment: z.string().max(2000).default('') });

/** Absolute totals for one article-day (a replay sets the same numbers, so it is idempotent). */
export const ArticleStatsInput = z.object({
  slug: z.string().trim().min(1).max(120), day: IsoDate, views: z.number().int().min(0).max(10_000_000), helpful: z.number().int().min(0), unhelpful: z.number().int().min(0), deflections: z.number().int().min(0),
}).refine((v) => v.helpful + v.unhelpful <= v.views, 'ratings cannot exceed views').refine((v) => v.deflections <= v.views, 'deflections cannot exceed views');

export const SlaState = z.enum(['no_policy', 'on_track', 'at_risk', 'breached', 'met']);
export type SlaState = z.infer<typeof SlaState>;
