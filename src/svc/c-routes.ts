import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { ZodType } from 'zod';
import type { Sql } from '../db.ts';
import type { Role } from '../auth.ts';
import { SvcError, type Actor } from './common.ts';
import * as G from './growth.ts';
import * as S from './sales.ts';
import * as P from './product.ts';
import * as K from './knowledge.ts';
import * as C from './compliance.ts';
import * as GC from '../contracts/growth.ts';
import * as SC from '../contracts/sales.ts';
import * as PC from '../contracts/product.ts';
import * as KC from '../contracts/knowledge.ts';
import * as CC from '../contracts/compliance.ts';

/**
 * Typed JSON API for marketing, sales, product, knowledge and compliance (Backend C). Same rules as the gantt API: session required, role
 * checked on the server (a wrong role gets 404, not 403), POSTs need the session CSRF token (body `csrf` or header `x-csrf-token`),
 * bodies are validated by the zod contracts, refusals come back as { ok:false, error, detail }. Nothing here sends or publishes.
 */
const FOUNDER: Role[] = ['founder'];
const LEGAL: Role[] = ['founder', 'legal'];

export function registerBackendC(app: FastifyInstance, sql: Sql): void {
  const run = async (req: FastifyRequest, reply: FastifyReply, roles: Role[], post: boolean, schema: ZodType | null, fn: (a: Actor, input: any, req: FastifyRequest) => Promise<unknown>) => {
    const s = req.session;
    if (!s || !roles.includes(s.role)) return reply.code(404).send('Not found');
    const a: Actor = { userId: s.userId, role: s.role };
    let input: unknown = undefined;
    if (post) {
      const { csrf, ...rest } = ((req.body ?? {}) as Record<string, unknown>);
      if (!(csrf ?? req.headers['x-csrf-token']) || (csrf ?? req.headers['x-csrf-token']) !== s.csrf) return reply.code(403).send({ ok: false, error: 'csrf' });
      if (schema) { const p = schema.safeParse(rest); if (!p.success) return reply.code(400).send({ ok: false, error: 'invalid', issues: p.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })) }); input = p.data; }
    }
    try { return reply.header('Cache-Control', 'no-store').send(await fn(a, input, req)); }
    catch (e: any) {
      if (e instanceof SvcError) return reply.code(e.status).send({ ok: false, error: e.code, detail: e.message });
      if (typeof e?.code === 'string' && /^23/.test(e.code)) return reply.code(422).send({ ok: false, error: 'constraint', detail: 'The change breaks a data rule.' });
      throw e;
    }
  };
  const get = (path: string, roles: Role[], fn: (a: Actor, req: FastifyRequest) => Promise<unknown>) => app.get(path, (req, reply) => run(req, reply, roles, false, null, (a, _i, r) => fn(a, r)));
  const post = (path: string, roles: Role[], schema: ZodType | null, fn: (a: Actor, input: any, req: FastifyRequest) => Promise<unknown>) => app.post(path, (req, reply) => run(req, reply, roles, true, schema, fn));
  const id = (req: FastifyRequest) => (req.params as { id: string }).id;
  const q = (req: FastifyRequest) => req.query as Record<string, string | undefined>;

  // Marketing
  get('/api/v1/growth/assets', FOUNDER, (_a, r) => G.listAssets(sql, q(r).campaign));
  post('/api/v1/growth/assets', FOUNDER, GC.AssetCreate, (a, i) => G.createAsset(sql, a, i));
  post('/api/v1/growth/assets/:id/submit', FOUNDER, null, (a, _i, r) => G.submitAsset(sql, a, id(r)));
  post('/api/v1/growth/assets/:id/decision', FOUNDER, GC.AssetDecision, (a, i, r) => G.decideAsset(sql, a, id(r), i));
  get('/api/v1/growth/channels', FOUNDER, () => G.channelOverview(sql));
  post('/api/v1/growth/channels/:id/connect', FOUNDER, null, (a, _i, r) => G.markChannelConnected(sql, a, id(r) as GC.ChannelView['channel']));
  get('/api/v1/growth/attribution', FOUNDER, () => G.attributionSummary(sql));
  post('/api/v1/growth/attribution', FOUNDER, GC.AttributionCreate, (a, i) => G.recordAttribution(sql, a, i));
  get('/api/v1/growth/audiences', FOUNDER, () => G.listAudiences(sql));
  post('/api/v1/growth/audiences', FOUNDER, GC.AudienceCreate, (a, i) => G.createAudience(sql, a, i));

  post('/api/v1/growth/campaigns/:id/audience', FOUNDER, GC.CampaignAudience, (a, i, r) => G.setCampaignAudience(sql, a, id(r), i.audienceId));

  // Sales
  get('/api/v1/sales/deals', FOUNDER, () => S.listDeals(sql));
  get('/api/v1/sales/pipeline', FOUNDER, () => S.pipelineSummary(sql));
  get('/api/v1/sales/deals/:id/history', FOUNDER, (_a, r) => S.dealHistory(sql, id(r)));
  post('/api/v1/sales/deals', FOUNDER, SC.DealCreate, (a, i) => S.createDeal(sql, a, i));
  post('/api/v1/sales/deals/:id/quote', FOUNDER, SC.DealQuote, (a, i, r) => S.updateDealQuote(sql, a, id(r), i));
  post('/api/v1/sales/deals/:id/stage', FOUNDER, SC.DealMove, (a, i, r) => S.moveDealStage(sql, a, id(r), i));
  get('/api/v1/sales/accounts/:id/interactions', FOUNDER, (_a, r) => S.listInteractions(sql, id(r)));
  post('/api/v1/sales/interactions', FOUNDER, SC.InteractionCreate, (a, i) => S.logInteraction(sql, a, i));
  get('/api/v1/sales/onboarding', FOUNDER, () => S.checklists(sql));
  post('/api/v1/sales/onboarding', FOUNDER, SC.ChecklistCreate, (a, i) => S.createChecklist(sql, a, i));
  post('/api/v1/sales/onboarding/items/:id', FOUNDER, SC.ChecklistItemUpdate, (a, i, r) => S.updateChecklistItem(sql, a, id(r), i));

  // Product
  get('/api/v1/product/experiments', FOUNDER, () => P.listExperiments(sql));
  post('/api/v1/product/experiments', FOUNDER, PC.ExperimentCreate, (a, i) => P.createExperiment(sql, a, i));
  post('/api/v1/product/experiments/:id/start', FOUNDER, null, (a, _i, r) => P.startExperiment(sql, a, id(r)));
  post('/api/v1/product/experiments/:id/results', FOUNDER, PC.ExperimentResultRecord, (a, i, r) => P.recordExperimentResult(sql, a, id(r), i));
  post('/api/v1/product/experiments/:id/conclude', FOUNDER, PC.ExperimentConclude, (a, i, r) => P.concludeExperiment(sql, a, id(r), i));
  get('/api/v1/product/design-assets', FOUNDER, () => P.listDesignAssets(sql));
  post('/api/v1/product/design-assets', FOUNDER, PC.DesignAssetCreate, (a, i) => P.createDesignAsset(sql, a, i));
  get('/api/v1/product/design-reviews', FOUNDER, () => P.listDesignReviews(sql));
  post('/api/v1/product/design-reviews', FOUNDER, PC.DesignReviewRequest, (a, i) => P.requestDesignReview(sql, a, i));
  post('/api/v1/product/design-reviews/:id/decision', FOUNDER, PC.DesignReviewDecision, (a, i, r) => P.decideDesignReview(sql, a, id(r), i));

  // Knowledge
  get('/api/v1/knowledge/tags', LEGAL, async () => Object.fromEntries(await K.knowledgeTags(sql)));
  post('/api/v1/knowledge/tags', FOUNDER, KC.KnowledgeTag, (a, i) => K.tagKnowledge(sql, a, i));
  post('/api/v1/knowledge/tags/remove', FOUNDER, KC.KnowledgeTag, (a, i) => K.untagKnowledge(sql, a, i));
  get('/api/v1/knowledge/evaluation-runs', LEGAL, () => K.evaluationHistory(sql));
  post('/api/v1/knowledge/evaluation-runs', FOUNDER, KC.EvaluationRunRequest, (a, i) => K.runAndRecordEvaluation(sql, a, i));

  // Compliance (reviews and documents: founder and legal; privacy log: founder only)
  get('/api/v1/compliance/reviews', LEGAL, () => C.listReviews(sql));
  post('/api/v1/compliance/reviews', LEGAL, CC.ReviewCreate, (a, i) => C.createReview(sql, a, i));
  post('/api/v1/compliance/reviews/:id/decision', LEGAL, CC.ReviewDecision, (a, i, r) => C.decideReview(sql, a, id(r), i));
  get('/api/v1/compliance/documents', LEGAL, (a, r) => C.listDocuments(sql, a, q(r).q ?? ''));
  get('/api/v1/compliance/documents/:id/versions', LEGAL, async (a, r) => (await C.documentVersions(sql, a, id(r))) ?? Promise.reject(new SvcError('not_found', 'Document not found.', 404)));
  post('/api/v1/compliance/documents', LEGAL, CC.DocumentRegister, (a, i) => C.registerDocument(sql, a, i));
  post('/api/v1/compliance/documents/:id/versions', LEGAL, CC.DocumentVersionAdd, (a, i, r) => C.addDocumentVersion(sql, a, id(r), i));
  get('/api/v1/compliance/privacy-cases/:id/log', FOUNDER, async (a, r) => (await C.privacyLog(sql, a, id(r))) ?? []);
  post('/api/v1/compliance/privacy-log', FOUNDER, CC.PrivacyLogEntry, (a, i) => C.appendPrivacyLog(sql, a, i));
}
