import { z } from 'zod';

export const RunbookRequest = z.object({ runbookId: z.string().uuid(), reason: z.string().max(1000).default(''), caseId: z.string().uuid().nullable().default(null), idempotencyKey: z.string().min(8) });
export type RunbookRequest = z.infer<typeof RunbookRequest>;
export const RunbookRequestResult = z.object({ ok: z.boolean(), error: z.enum(['unknown_runbook', 'forbidden']).optional(), executionId: z.string().optional(), decisionId: z.string().optional() });
export type RunbookRequestResult = z.infer<typeof RunbookRequestResult>;

export const ProbeSample = z.object({ up: z.boolean(), latencyMs: z.number().int().min(0).nullable().default(null), statusCode: z.number().int().nullable().default(null), error: z.string().max(500).nullable().default(null) });
export type ProbeSample = z.infer<typeof ProbeSample>;

export interface ProbeSummary { probeId: string; serviceId: string; name: string; kind: string; intervalS: number; enabled: boolean; lastAt: Date | null; lastUp: boolean | null; samples24h: number; uptimePct24h: number | null; avgLatencyMs24h: number | null }
export interface BackupSummary { system: string; takenAt: Date; status: string; sizeBytes: number | null; location: string; retainUntil: Date | null; rtoMinutes: number | null; rpoMinutes: number | null; ageMinutes: number }
