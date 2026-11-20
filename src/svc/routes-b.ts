import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Sql } from '../db.ts';
import type { Session } from '../auth.ts';
import * as fin from './finance.ts';
import * as exe from './executive.ts';
import * as sup from './support.ts';
import * as com from './complaints.ts';
import { SvcError, HTTP, type Actor } from './shared-b.ts';

/**
 * Backend B routes: /api/v1/<area>/<action>. POST accepts JSON (typed) or a form (strings, converted below); both need the session CSRF token.
 * JSON callers get {ok, changed, id}; form callers are redirected back with ?b=<code> (a fixed word, never request text).
 * Role is checked in the service (the service is the authority); a refused role looks like a missing page.
 */
type Body = Record<string, any>;
const cents = (v: unknown) => v === '' || v == null ? undefined : Math.round(Number(v) * 100);
const int = (v: unknown) => v === '' || v == null ? undefined : Number(v);
const opt = (v: unknown) => v === '' || v == null ? undefined : v;
const same = (b: Body) => b;

interface Action { build: (b: Body) => unknown; run: (sql: Sql, a: Actor, input: any) => Promise<unknown> }
const POSTS: Record<string, Action> = {
  'finance/bank-balance': { build: (b) => ({ accountLabel: b.accountLabel, source: b.source ?? 'manual_statement', asOf: b.asOf, amountCents: cents(b.amount), note: b.note ?? '', idempotencyKey: b.idempotencyKey }), run: fin.recordBankBalance },
  'finance/bank-balance/verify': { build: (b) => ({ id: b.id }), run: fin.verifyBankBalance },
  'finance/bank-import': { build: (b) => ({ text: b.statement, account: opt(b.accountLabel) }), run: fin.importBankStatement },
  'finance/revenue': { build: (b) => ({ period: b.period, platformRevenueCents: cents(b.amount), basis: b.basis, source: b.source, evidenceRef: opt(b.evidenceRef), idempotencyKey: b.idempotencyKey }), run: fin.recordRevenue },
  'finance/liability': { build: (b) => ({ kind: b.kind, counterparty: b.counterparty, amountCents: cents(b.amount), dueOn: opt(b.dueOn), basis: b.basis ?? 'actual', idempotencyKey: b.idempotencyKey }), run: fin.recordLiability },
  'finance/liability/settle': { build: (b) => ({ id: b.id }), run: fin.settleLiability },
  'finance/scheduled-expense': { build: (b) => ({ vendor: b.vendor, category: b.category, amountCents: cents(b.amount), dueOn: b.dueOn, recurrence: b.recurrence ?? 'once', idempotencyKey: b.idempotencyKey }), run: fin.scheduleExpense },
  'finance/scheduled-expense/cancel': { build: (b) => ({ id: b.id }), run: fin.cancelScheduledExpense },
  'finance/scenario': { build: (b) => ({ name: b.name, assumptionVersion: int(b.assumptionVersion), overrides: {}, startMonth: b.startMonth, note: b.note ?? '', idempotencyKey: b.idempotencyKey }), run: fin.createScenario },
  'finance/valuation': { build: (b) => ({ scenarioId: opt(b.scenarioId), asOf: b.asOf, idempotencyKey: b.idempotencyKey }), run: fin.recordValuation },
  'finance/exception/assign': { build: (b) => ({ caseId: b.caseId, assignee: b.assignee, dueOn: opt(b.dueOn), note: b.note ?? '', idempotencyKey: b.idempotencyKey }), run: fin.assignException },
  'finance/exception/evidence': { build: (b) => ({ caseId: b.caseId, kind: b.kind, description: b.description, ref: opt(b.ref), content: opt(b.content) }), run: fin.addExceptionEvidence },
  'finance/export': { build: (b) => ({ report: b.report, from: opt(b.from), to: opt(b.to), idempotencyKey: b.idempotencyKey }), run: fin.exportReport },
  'executive/objective-plan': { build: (b) => ({ objectiveId: b.objectiveId, targetDate: b.targetDate === '' ? null : opt(b.targetDate), progressPct: b.progressPct === '' ? null : int(b.progressPct), progressNote: opt(b.progressNote) }), run: exe.setObjectivePlan },
  'executive/milestone': { build: (b) => ({ objectiveId: b.objectiveId, title: b.title, dueOn: b.dueOn, ownerDept: opt(b.ownerDept), idempotencyKey: b.idempotencyKey }), run: exe.addMilestone },
  'executive/milestone/status': { build: (b) => ({ id: b.id, status: b.status }), run: exe.setMilestoneStatus },
  'executive/dependency': { build: (b) => ({ objectiveId: b.objectiveId, dependsOnObjectiveId: b.dependsOnObjectiveId, note: b.note ?? '' }), run: exe.addDependency },
  'executive/dependency/remove': { build: (b) => ({ objectiveId: b.objectiveId, dependsOnObjectiveId: b.dependsOnObjectiveId }), run: exe.removeDependency },
  'executive/briefing': { build: (b) => ({ kind: b.kind ?? 'daily' }), run: (s, a, i) => exe.generateBriefing(s, a, i) },
  'support/sla-policy': { build: (b) => ({ severity: b.severity, firstResponseMinutes: int(b.firstResponseMinutes), resolutionMinutes: int(b.resolutionMinutes) }), run: sup.setSlaPolicy },
  'support/csat': { build: (b) => ({ caseId: b.caseId, score: int(b.score), comment: b.comment ?? '' }), run: sup.recordCsat },
  'support/article-stats': { build: (b) => ({ slug: b.slug, day: b.day, views: int(b.views), helpful: int(b.helpful), unhelpful: int(b.unhelpful), deflections: int(b.deflections) }), run: sup.recordArticleStats },
  'complaints/acknowledge': { build: (b) => ({ caseId: b.caseId }), run: com.acknowledgeComplaint },
  'complaints/categorise': { build: (b) => ({ caseId: b.caseId, category: b.category }), run: com.categoriseComplaint },
  'complaints/link-dispute': { build: (b) => ({ disputeRef: b.disputeRef, caseId: b.caseId }), run: com.linkDispute },
  'complaints/sync-disputes': { build: same, run: async (s, a) => (await com.syncDisputes(s, a)) ?? { error: 'not_connected' } },
};

const GETS: Record<string, (sql: Sql, a: Actor, q: Record<string, string>) => Promise<unknown>> = {
  'finance/overview': (s, a) => fin.moneyOverview(s, a),
  'finance/scenarios': (s, a) => fin.listScenarios(s, a),
  'finance/upcoming': (s, a, q) => fin.upcomingExpenses(s, a, { days: q.days ? Math.min(365, Math.max(1, Number(q.days) | 0)) : 30 }),
  'finance/valuations': (s, a) => fin.listValuations(s, a),
  'finance/exports': (s, a) => fin.listExports(s, a),
  'executive/plan': (s, a) => exe.objectivePlan(s, a),
  'executive/briefings': (s, a) => exe.listBriefings(s, a),
  'support/sla': (s, a) => sup.slaReport(s, a),
  'support/csat': (s, a) => sup.csatSummary(s, a),
  'support/article-stats': (s, a) => sup.articleStats(s, a),
  'complaints/disputes': (s, a) => com.listDisputes(s, a),
};

export function registerBackendB(app: FastifyInstance, sql: Sql) {
  const actor = (req: FastifyRequest): Actor | null => { const s: Session | null = req.session; return s ? { userId: s.userId, role: s.role } : null; };
  const fail = (reply: FastifyReply, e: unknown, form: boolean, back: string) => {
    if (!(e instanceof SvcError)) throw e;
    if (form) return reply.redirect(`${back}${back.includes('?') ? '&' : '?'}b=${e.code}`, 303);
    return reply.code(HTTP[e.code]).send({ ok: false, error: e.code, detail: e.code === 'forbidden' ? undefined : e.message });
  };
  sup.registerSurvey(app, sql); // public, no session: signed single-use CSAT rating links
  const backPath = (req: FastifyRequest) => { try { const u = new URL(req.headers.referer ?? '', 'http://ops.local'); u.searchParams.delete('b'); return u.origin === 'http://ops.local' ? u.pathname + u.search : '/overview'; } catch { return '/overview'; } };

  for (const [path, act] of Object.entries(POSTS)) {
    app.post(`/api/v1/${path}`, async (req, reply) => {
      const a = actor(req); if (!a) return reply.code(404).send('Not found');
      const body = (req.body ?? {}) as Body; const form = !String(req.headers['content-type'] ?? '').includes('json');
      if (!body.csrf || body.csrf !== req.session!.csrf) return reply.code(403).send(form ? 'CSRF token missing or wrong' : { ok: false, error: 'csrf' });
      const { csrf: _c, ...rest } = body;
      try {
        const r = await act.run(sql, a, form ? act.build(rest) : rest) as { row?: { id: string }; created?: boolean; changed?: boolean; id?: string; error?: string };
        if (r?.error === 'not_connected') return form ? reply.redirect(`${backPath(req)}${backPath(req).includes('?') ? '&' : '?'}b=not_connected`, 303) : reply.code(409).send({ ok: false, error: 'not_connected' });
        const out = { ok: true, changed: r?.changed ?? r?.created ?? true, id: r?.row?.id ?? r?.id, ...((r as { counts?: object })?.counts ? { counts: (r as { counts: object }).counts } : {}) };
        return form ? reply.redirect(`${backPath(req)}${backPath(req).includes('?') ? '&' : '?'}b=${out.changed ? 'done' : 'unchanged'}`, 303) : reply.send(out);
      } catch (e) { return fail(reply, e, form, backPath(req)); }
    });
  }
  for (const [path, get] of Object.entries(GETS)) {
    app.get(`/api/v1/${path}`, async (req, reply) => {
      const a = actor(req); if (!a) return reply.code(404).send('Not found');
      try { return reply.header('Cache-Control', 'no-store').send(await get(sql, a, req.query as Record<string, string>)); } catch (e) { return fail(reply, e, false, ''); }
    });
  }
}
