/**
 * Ops API and dashboard (spec §14). Authorization is server-side on every
 * route and on the live stream; hidden UI controls are never relied on.
 * POSTs require the session's CSRF token. Inbound webhooks are HMAC-verified.
 */
import { handbookPage, handbookStandalone } from './handbook.ts';
import Fastify, { type FastifyReply, type FastifyRequest } from 'fastify';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { readFileSync, existsSync } from 'node:fs';
import { demoEnabled, demoGantt, demoMove, unavailableGantt } from './demo-adapter/index.ts';
import { MoveRequest } from './contracts/gantt.ts';
import { getPlan, hasPlan, movePlanItem } from './svc/engineering.ts';
import { requestRunbookExecution } from './svc/reliability.ts';
import { setFindingStatus, recordAccessReview } from './svc/security.ts';
import { join, normalize, sep } from 'node:path';
import type { Sql } from './db.ts';
import { audit, getSetting, setSetting, sha256 } from './db.ts';
import { login, logout, sessionFor, canOpen, type Session } from './auth.ts';
import { layout, html, pageHead, icon, panelState, raw, type LayoutOpts } from './ui.ts';
import { hq, agentPage } from './office.ts';
import * as R from './records.ts';
import * as P from './dashboard.ts';
import { decide, activatePolicy, simulatePolicy, retirePolicy, releaseBlocked, saveLimitOverrides, LIMIT_WINDOWS } from './policy.ts';
import { retireButton } from './approvals.ts';
import { enqueue, requestCancel, resume } from './queue.ts';
import { mutateCase, note } from './cases.ts';
import { intakeSupport } from './departments.ts';
import { DEPARTMENTS, ROLES } from './org.ts';
import { clearIntegrationFounderConfirmation, confirmIntegrationByFounder, touchIntegration } from './integrations.ts';
import { forecast13w, forecast12m, parseAssumptions, parseBankCsv } from './finance.ts';
import { zonedParts } from './scheduler.ts';
import { syncStripe } from './stripe.ts';
import { purgeCustomerContent } from './retention.ts';
import { registerBackendC } from './svc/c-routes.ts';
import { registerBackendB } from './svc/routes-b.ts';
import { registerWorkforce } from './centre/workforce-routes.ts';
import { registerUiGaps } from './ui-gaps-routes.ts';
import { verifyGithubSignature, scheduleGithubSync, SYNC_EVENTS } from './svc/github-hook.ts';

/** Confirmations shown once after a founder action (see act()). Keys only; the text never comes from the request. */
const FLASH: Record<string, string> = {
  policy_retired: 'Policy retired. New tool calls no longer use it; running work is unaffected.',
  approved: 'Decision approved. The waiting work resumes.', rejected: 'Decision rejected. The waiting work was cancelled.', policy: 'Policy approved. Matching routine work now runs without asking.',
  paused_all: 'Everything is paused. Monitoring stays on.', resumed_all: 'Everything resumed. Workers are claiming work again.',
  dept_paused: 'Department paused. Queued work is kept.', dept_resumed: 'Department resumed.', role_paused: 'Role paused. Its queued work is kept.', role_resumed: 'Role resumed.',
  int_paused: 'Integration paused.', int_resumed: 'Integration resumed.', int_confirmed: 'Integration marked as set up.', int_cleared: 'Founder confirmation cleared.', retried: 'Task requeued with a fresh attempt budget.', cancelled: 'Cancellation requested.',
  assigned: 'Case reassigned.', case_rejected: 'Proposal rejected; its work was cancelled.', case_approved: 'Approved. The planner will schedule it.', approved_all: 'All dependency requests approved.',
  case_retry: 'Retry requested. The planner will schedule a fresh attempt.', case_closed: 'Engineering case closed and its file reservations released.',
  linked: 'Cases linked.', planner: 'Planner queued.', budget: 'Monthly budget updated; work held by the budget carries on.', limits: 'Limits saved; work held by a limit carries on.', concurrency: 'Coding concurrency updated.', intake: 'Support case opened.',
  erased: 'Customer content erased. Identifiers and the audit trail were retained.',
  materiality: 'Materiality threshold saved.', assumptions: 'Forecast assumptions saved and forecasts recomputed.', imported: 'Bank file imported.', stripe_synced: 'Stripe transactions synced.', command: 'Command confirmed and run.',
  command_expired: 'Command not run: the proposal expired or no longer matches current records. Nothing was changed.', command_changed: 'Command not run: it changed since the preview. Nothing was changed.',
  command_failed: 'Command did not complete. Nothing was reported as done; see the department chat.', command_duplicate: 'No pending command: it was already confirmed or is no longer waiting.',
};

declare module 'fastify' { interface FastifyRequest { session: Session | null; token?: string } }

/** Same-origin path only; anything else (//host, /\host, absolute URLs, junk) goes to the overview. */
export function safePath(p: string | undefined, fallback = '/overview'): string {
  try { const u = new URL(String(p ?? ''), 'http://ops.local'); return u.origin === 'http://ops.local' ? u.pathname + u.search : fallback; } catch { return fallback; }
}

export function verifyWebhookSignature(rawBody: string, headers: Record<string, string | string[] | undefined>, secret: string | undefined, now = Date.now()): boolean {
  const sig = String(headers['x-ops-signature'] ?? '');
  if (!secret || !sig) return false;
  const ts = Number(headers['x-ops-timestamp']);
  if (!Number.isFinite(ts) || Math.abs(now / 1000 - ts) > 300) return false;
  const want = Buffer.from(createHmac('sha256', secret).update(`${ts}.${rawBody}`).digest('hex'));
  const got = Buffer.from(sig.replace(/^sha256=/, ''));
  return want.length === got.length && timingSafeEqual(want, got);
}
const cookies = (h?: string) => Object.fromEntries((h ?? '').split(';').map((c) => c.trim().split('=')).filter((p) => p.length === 2).map(([k, v]) => [k, decodeURIComponent(v!)]));

export function buildServer(sql: Sql, o: { secureCookies?: boolean } = {}) {
  const app = Fastify({ logger: false, bodyLimit: 2_000_000, trustProxy: true });
  app.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string' }, (_r, body, done) => done(null, Object.fromEntries(new URLSearchParams(body as string))));
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (req, body, done) => { (req as any).rawBody = body; try { done(null, JSON.parse(body as string || '{}')); } catch (e) { done(e as Error); } });

  app.addHook('onRequest', async (req) => {
    req.token = cookies(req.headers.cookie).ops_sid;
    req.session = await sessionFor(sql, req.token);
  });
  app.setErrorHandler((err: any, req, reply) => {
    if (err?.code === '22P02') return reply.code(404).send('Not found');
    console.error('[http]', err?.message);
    // Authenticated page loads get the shell with a labelled error state (no stack or SQL); JSON, partials and forms keep the plain text.
    if (req.session && req.method === 'GET' && (!err?.statusCode || err.statusCode >= 500) && req.headers['x-partial'] !== '1' && String(req.headers.accept ?? '').includes('text/html')) {
      const path = req.url.split('?')[0]!;
      return reply.code(500).type('text/html').send(layout('Could not load this page', req.session, path, panelState('error', { title: 'Page', detail: 'Something went wrong while building this page. Nothing was changed.', action: raw('<a class="btn btn-sm" href="" data-retry>Retry</a> <a class="btn btn-sm" href="/overview">Back to headquarters</a>') })));
    }
    return reply.code(err?.statusCode ?? 500).send(err?.statusCode && err.statusCode < 500 ? err.message : 'Internal error');
  });
  app.addHook('onSend', async (_req, reply) => {
    reply.header('X-Content-Type-Options', 'nosniff'); reply.header('Referrer-Policy', 'same-origin'); reply.header('X-Frame-Options', 'DENY');
    // Scripts come only from /assets (no inline script); style attributes stay allowed for computed widths and hues.
    reply.header('Content-Security-Policy', "default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'");
  });

  const notFound = (s: Session, url: string) => layout('Not found', s, url, html`<div class="empty empty-page">${icon('search')}<p>There is nothing here, or your role cannot open it.</p><p><a class="btn" href="/overview">Back to headquarters</a></p></div>`);
  /**
   * A dashboard page. `X-Partial: 1` (the inspector drawer and live refresh) returns only the page header and body,
   * after the same session and role checks as the full page.
   */
  const page = (title: string | ((req: FastifyRequest) => string), fn: (req: FastifyRequest) => Promise<P.PageOut | null>, live = false) => async (req: FastifyRequest, reply: FastifyReply) => {
    const s = req.session;
    if (!s) return reply.redirect(`/login?next=${encodeURIComponent(req.url)}`);
    const path = req.url.split('?')[0]!;
    const partial = req.headers['x-partial'] === '1';
    reply.header('Vary', 'X-Partial');
    if (!canOpen(s.role, path)) return reply.code(404).type('text/html').send(partial ? '' : notFound(s, req.url));
    const out = await fn(req);
    if (out === null) return reply.code(404).type('text/html').send(partial ? '' : notFound(s, req.url));
    const { body, ...o } = 'body' in out ? out : { body: out } as LayoutOpts & { body: unknown };
    const name = o.title ?? (typeof title === 'function' ? title(req) : title);
    if (partial) return reply.type('text/html').header('Cache-Control', 'no-store').send(html`<div data-partial data-title="${name}" data-kind="${path.split('/')[1] ?? ''}">${pageHead(name, o)}${body}</div>`.s);
    // What needs the founder, counted once per page: shown on the attention button, the Work entry and its Decisions and Incidents tabs.
    const need = await R.attentionCounts(sql, s);
    const flash = FLASH[cookies(req.headers.cookie).ops_flash ?? ''] ?? null;
    if (flash) reply.header('Set-Cookie', 'ops_flash=; Path=/; Max-Age=0; SameSite=Strict');
    return reply.type('text/html').send(layout(name, s, path, body, { ...o, live, flash, attention: need.decisions + need.incidents + need.blocked + need.failing, badges: { '/decisions': need.decisions, '/incidents': need.incidents } }));
  };

  /** Founder-only mutations with CSRF; every one is audited. */
  const act = (fn: (req: FastifyRequest, s: Session) => Promise<string | void>, roles: Session['role'][] = ['founder'], done?: string | ((req: FastifyRequest, back: string | void) => string | undefined)) => async (req: FastifyRequest, reply: FastifyReply) => {
    const s = req.session;
    const body = (req.body ?? {}) as Record<string, string>;
    if (!s || !roles.includes(s.role)) return reply.code(404).send('Not found');
    if (!body.csrf || body.csrf !== s.csrf) return reply.code(403).send('CSRF token missing or wrong');
    const back = await fn(req, s);
    // One-shot confirmation shown on the next page; a fixed key, never user text, and never in the URL.
    const key = typeof done === 'function' ? done(req, back) : done;
    if (key && FLASH[key]) reply.header('Set-Cookie', `ops_flash=${key}; Path=/; Max-Age=60; SameSite=Strict; HttpOnly`);
    return reply.redirect(back ?? safePath(req.headers.referer ? (() => { try { const u = new URL(req.headers.referer!); u.searchParams.delete('inspect'); return u.pathname + u.search; } catch { return undefined; } })() : undefined), 303);
  };

  app.get('/health', async () => ({ status: 'ok' }));
  app.get('/ready', async (_r, reply) => {
    try { await sql`SELECT 1`; const [hb] = await sql<{ at: Date }[]>`SELECT at FROM heartbeats WHERE component = 'supervisor'`; return { status: 'ready', supervisorHeartbeat: hb?.at ?? null }; }
    catch { return reply.code(503).send({ status: 'not-ready' }); }
  });

  app.get('/', async (_r, reply) => reply.redirect('/overview'));
  // Static UI assets (CSS, JS, fonts, icon). A fixed allow-list of file types under public/; versioned URLs are cached for a year.
  const PUBLIC = join(import.meta.dirname, '..', 'public');
  const TYPES: Record<string, string> = { css: 'text/css; charset=utf-8', js: 'text/javascript; charset=utf-8', woff2: 'font/woff2', svg: 'image/svg+xml' };
  app.get('/assets/*', async (req, reply) => {
    const rel = normalize(String((req.params as any)['*'] ?? '')).replace(/^(\.\.(\/|\\|$))+/, '');
    const file = join(PUBLIC, rel);
    const type = TYPES[rel.split('.').pop() ?? ''];
    if (!type || !file.startsWith(PUBLIC + sep) || !existsSync(file)) return reply.code(404).send('Not found');
    reply.header('Cache-Control', (req.query as any).v ? 'public, max-age=31536000, immutable' : 'no-cache');
    return reply.type(type).send(readFileSync(file));
  });
  const loginPage = (next: string, error = false) => layout('Sign in', null, '/login', html`<div class="login">
    <div class="login-card"><div class="brand"><span class="brand-mark" aria-hidden="true"></span><span>Studio Ops</span></div>
    <h1>Sign in</h1><p class="dim">Headquarters for Studio's AI company. Founder, accountant, legal and viewer accounts.</p>
    ${error ? html`<div class="callout t-bad" role="alert">${icon('alert')}<div>Those details did not match. Check the user, password and a fresh authenticator code.</div></div>` : ''}
    <form method="post" action="/login" class="stack"><input type="hidden" name="next" value="${next}">
    <label class="field"><span>User</span><input name="id" autocomplete="username" required autofocus></label><label class="field"><span>Password</span><input name="password" type="password" autocomplete="current-password" required></label>
    <label class="field"><span>Authenticator code</span><input name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" placeholder="6 digits" required></label><label class="check"><input type="checkbox" name="remember" value="1"> <span>Keep me signed in for 30 days on this device</span></label><button type="submit" class="btn btn-primary btn-block">Sign in</button></form></div></div>`);
  app.get('/login', async (req, reply) => reply.type('text/html').send(loginPage(String((req.query as any).next ?? '/overview'))));
  app.post('/login', async (req, reply) => {
    const b = req.body as Record<string, string>;
    const r = await login(sql, String(b.id ?? ''), String(b.password ?? ''), String(b.code ?? ''), req.ip, b.remember === '1');
    if (!r) return reply.code(401).type('text/html').send(loginPage(safePath(b.next), true));
    reply.header('Set-Cookie', `ops_sid=${r.token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${r.maxAge}${o.secureCookies ? '; Secure' : ''}`);
    return reply.redirect(safePath(b.next), 303);
  });
  app.post('/logout', act(async (req) => { if (req.token) await logout(sql, req.token); return '/login'; }, ['founder', 'accountant', 'legal', 'viewer']));

  app.get('/overview', page('Headquarters', (req) => hq(sql, req.session!), true));
  app.get('/attention', page('Needs your attention', (req) => P.attention(sql, req.session!, req.query as any), true));
  app.get('/workforce', page('AI Workforce', (req) => P.workforce(sql, req.session!, req.query as any), true));
  app.get('/departments', page('Departments', () => P.departments(sql), true));
  app.get('/departments/:id', page((req) => DEPARTMENTS.find((d) => d.id === (req.params as any).id)?.name ?? 'Department', (req) => P.department(sql, req.session!, (req.params as any).id, req.query as any), true));
  app.get('/work', page('Work', (req) => P.work(sql, req.query as any, req.session!)));
  app.get('/work/:id', page('Case', (req) => P.caseDetail(sql, req.session!, (req.params as any).id), true));
  app.get('/conversations', page('Conversations', (req) => P.conversations(sql, req.session!, req.query as any), true));
  app.get('/agents', page('Team', (req) => P.agents(sql, req.session!, req.query as any), true));
  app.get('/agents/:id', page((req) => ROLES.find((r) => r.id === (req.params as any).id)?.title ?? 'Agent', (req) => agentPage(sql, req.session!, (req.params as any).id), true));
  // Command-menu search: the same role gate as /work, so other roles learn nothing about cases.
  app.get('/search.json', async (req, reply) => {
    const s = req.session;
    if (!s || !canOpen(s.role, '/work')) return reply.code(404).send('Not found');
    const query = req.query as any; const q = String(query.q ?? '');
    // ?grouped=1 returns {groups:[{label,items:[{label,href,hint}]}]}; without it the old flat array is kept for older clients.
    return reply.header('Cache-Control', 'no-store').send(query.grouped === '1' ? { groups: await R.searchGrouped(sql, s, q) } : await R.searchAll(sql, s, q));
  });
  app.get('/engineering', page('Engineering', (req) => P.engineering(sql, req.session!, req.query as any), true));
  app.get('/releases', page('Releases', () => P.releases(sql)));
  app.get('/incidents', page('Incidents', () => P.incidents(sql), true));
  app.get('/support', page('Support', (req) => P.support(sql, req.session!, req.query as any), true));
  app.get('/finance', page('Finance', (req) => P.finance(sql, req.session!, req.query as any)));
  app.get('/compliance', page('Compliance', (req) => P.compliance(sql, req.query as any)));
  app.get('/growth', page('Growth & sales', (req) => P.growth(sql, req.query as any)));
  app.get('/knowledge', page('Knowledge', () => P.knowledge(sql)));
  // Universal record routes (five-pane pattern in src/records.ts); page() gates them by role and a partial is what the drawer loads.
  app.get('/attention.json', async (req, reply) => { const s = req.session; const r = s && await R.attentionItems(sql, s); return r ? reply.header('Cache-Control', 'no-store').send(r) : reply.code(404).send('Not found'); });
  app.get('/decisions/:id', page('Decision', (req) => R.decisionRecord(sql, req.session!, (req.params as any).id), true));
  app.get('/records/department/:id', page('Department', (req) => R.departmentRecord(sql, req.session!, (req.params as any).id), true));
  app.get('/records/policy/:id', page('Policy', (req) => R.policyRecord(sql, req.session!, (req.params as any).id), true));
  app.get('/records/chart', page('Chart record', (req) => R.chartRecord(sql, req.session!, req.query as any), true));
  app.get('/decisions', page('Decisions', (req) => P.decisionsPage(sql, req.session!), true));
  app.get('/handbook', page('Handbook', async () => handbookPage()));
  app.get('/handbook/download', async (req, reply) => {
    const s = req.session;
    if (!s) return reply.redirect('/login?next=/handbook');
    return reply.type('text/html; charset=utf-8').header('Content-Disposition', 'attachment; filename="Studio_Ops_Handbook.html"').send(handbookStandalone());
  });
  app.get('/audit', page('Audit', (req) => P.audit(sql, req.query as any, req.session!.role)));
  app.get('/settings', page('Settings', (req) => P.settings(sql, req.session!, req.query as any)));
  app.get('/policies/:id/simulate', page('Policy simulation', async (req) => {
    const r = await simulatePolicy(sql, (req.params as any).id);
    const [pol] = await sql<{ id: string; name: string; version: number; status: string; departments: string[]; tools: string[]; environments: string[] }[]>`SELECT id, name, version, status, departments, tools, environments FROM policies WHERE id = ${(req.params as any).id}`;
    return { crumbs: [['Settings', '/settings'], ['Policies', '/settings?tab=policies'], ['Policy simulation']] as [string, string?][], subtitle: 'Replays the last 2,000 recorded tool calls against this policy.', body: html`<dl class="stats"><div class="stat"><dt>Would be allowed</dt><dd class="stat-value">${r.wouldAllow}</dd></div><div class="stat"><dt>Would be denied</dt><dd class="stat-value">${r.wouldDeny}</dd></div></dl>
      ${pol ? retireButton(req.session!, pol) : ''}<section class="panel"><header class="panel-head"><h2>Samples</h2><span class="meta">${r.samples.length} of the replayed calls</span></header><pre class="code">${JSON.stringify(r.samples, null, 2)}</pre></section>` };
  }));
  app.get('/artifacts/:id', async (req, reply) => {
    const s = req.session;
    if (!s) return reply.redirect('/login');
    const [a] = await sql<{ location: string; classification: string; case_id: string | null }[]>`SELECT location, classification, case_id FROM artifacts WHERE id = ${(req.params as any).id}`;
    if (!a || (a.classification === 'restricted' && s.role !== 'founder') || s.role === 'viewer') return reply.code(404).send('Not found');
    await audit(sql, { actor: s.userId, action: 'artifact.downloaded', result: 'ok', caseId: a.case_id, resource: (req.params as any).id });
    return reply.type('text/plain; charset=utf-8').send(readFileSync(a.location, 'utf8'));
  });
  app.get('/audit.csv', async (req, reply) => {
    const s = req.session;
    if (!s || !canOpen(s.role, '/audit')) return reply.code(404).send('Not found');
    const q = req.query as Record<string, string>;
    const rows = await sql<Record<string, unknown>[]>`SELECT id, at, actor, action, result, policy, resource, case_id, work_order_id, evidence_digest FROM audit
      WHERE (${q.actor ?? null}::text IS NULL OR actor ILIKE ${'%' + (q.actor ?? '') + '%'}) AND (${q.action ?? null}::text IS NULL OR action ILIKE ${'%' + (q.action ?? '') + '%'})
        AND (${q.result || null}::text IS NULL OR result = ${q.result || null}) AND ${P.auditVisible(sql, s.role)} ORDER BY id DESC LIMIT 50000`;
    await audit(sql, { actor: s.userId, action: 'audit.exported', result: 'ok', detail: { rows: rows.length } });
    const cols = ['id', 'at', 'actor', 'action', 'result', 'policy', 'resource', 'case_id', 'work_order_id', 'evidence_digest'];
    const cell = (v: unknown) => { const t = v instanceof Date ? v.toISOString() : String(v ?? ''); return /[",\n]|^[=+\-@]/.test(t) ? `"${t.replace(/"/g, '""').replace(/^([=+\-@])/, "'$1")}"` : t; };
    return reply.type('text/csv').header('Content-Disposition', 'attachment; filename="audit.csv"').send([cols.join(','), ...rows.map((r) => cols.map((c) => cell(r[c])).join(','))].join('\n'));
  });

  // Typed delivery-timeline API (redesign-03). Founder only. Without OPS_DEMO_UI the service reports awaiting_backend and refuses moves; nothing is simulated in production.
  app.get('/api/v1/engineering/gantt', async (req, reply) => {
    const s = req.session; if (!s || s.role !== 'founder') return reply.code(404).send('Not found');
    // Real plan items first; the badged demo adapter only when nothing is planned and OPS_DEMO_UI=1; otherwise the unavailable state.
    const live = await getPlan(sql, s.role);
    return reply.header('Cache-Control', 'no-store').send(live.tasks.length ? live : demoEnabled() ? demoGantt(s.userId) : unavailableGantt());
  });
  app.post('/api/v1/engineering/gantt/move', async (req, reply) => {
    const s = req.session; if (!s || s.role !== 'founder') return reply.code(404).send('Not found');
    const body = (req.body ?? {}) as Record<string, unknown>;
    if (!body.csrf || body.csrf !== s.csrf) return reply.code(403).send({ ok: false, error: 'csrf' });
    const parsed = MoveRequest.safeParse(body); if (!parsed.success) return reply.code(400).send({ ok: false, simulated: false, error: 'invalid_range', detail: 'Malformed request.' });
    if (!(await hasPlan(sql))) {
      if (!demoEnabled()) return reply.code(409).send({ ok: false, simulated: false, error: 'demo_disabled', detail: 'No delivery plan is recorded yet, so there is nothing to move.' });
      const d = demoMove(s.userId, parsed.data);
      return reply.code(d.ok ? 200 : 422).send(d);
    }
    const r = await movePlanItem(sql, s.userId, s.role, parsed.data);
    return reply.code(r.ok ? 200 : 422).send(r);
  });

  // Idempotent JSON commands (Backend A). Founder only, CSRF in the body, audited in the service; none performs an external effect.
  const cmd = (fn: (s: Session, body: Record<string, unknown>, req: FastifyRequest) => Promise<{ ok: boolean }>) => async (req: FastifyRequest, reply: FastifyReply) => {
    const s = req.session; if (!s || s.role !== 'founder') return reply.code(404).send('Not found');
    const body = (req.body ?? {}) as Record<string, unknown>;
    if (!body.csrf || body.csrf !== s.csrf) return reply.code(403).send({ ok: false, error: 'csrf' });
    try { const r = await fn(s, body, req); return reply.code(r.ok ? 200 : 422).send(r); }
    catch (e) { if ((e as { name?: string }).name === 'ZodError') return reply.code(400).send({ ok: false, error: 'invalid_request' }); throw e; }
  };
  app.post('/api/v1/reliability/runbooks/:id/request', cmd((s, b, req) => requestRunbookExecution(sql, s.userId, s.role, { ...b, runbookId: (req.params as { id: string }).id })));
  app.post('/api/v1/security/findings/:id/status', cmd((s, b, req) => setFindingStatus(sql, s.userId, s.role, { ...b, id: (req.params as { id: string }).id })));
  app.post('/api/v1/security/access-reviews', cmd((s, b) => recordAccessReview(sql, s.userId, s.role, b)));

  // Backend C typed APIs: marketing, sales, product, knowledge, compliance (src/svc/c-routes.ts).
  registerBackendC(app, sql);
  // Backend B typed APIs: finance, executive, support, complaints (src/svc/routes-b.ts).
  registerBackendB(app, sql);
  // AI Workforce management writes: routing, role tool restrictions, reassignment, revert (src/centre/workforce-routes.ts).
  registerWorkforce(app, sql);
  registerUiGaps(app, sql);

  // Live stream: redacted audit events, resumable with Last-Event-ID.
  app.get('/events/stream', async (req, reply) => {
    const s = req.session;
    if (!s) return reply.code(401).send();
    reply.hijack();
    reply.raw.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    let last = Number(req.headers['last-event-id'] ?? 0);
    if (!last) last = Number((await sql<{ m: string | null }[]>`SELECT max(id) m FROM audit`)[0]!.m ?? 0);
    reply.raw.write('retry: 3000\n\n');
    const timer = setInterval(async () => {
      try {
        const rows = await sql<{ id: string; at: Date; actor: string; action: string; result: string; case_id: string | null }[]>`SELECT id, at, actor, action, result, case_id FROM audit WHERE id > ${last} AND ${P.auditVisible(sql, s.role)} ORDER BY id LIMIT 50`;
        for (const r of rows) { last = Number(r.id); reply.raw.write(`id: ${r.id}\nevent: activity\ndata: ${JSON.stringify({ at: r.at, actor: r.action.startsWith('auth.') ? 'auth' : r.actor, action: r.action, result: r.result, case: s.role === 'founder' ? r.case_id : null })}\n\n`); }
        const [{ w }] = await sql<{ w: number }[]>`SELECT count(*)::int w FROM workers WHERE last_heartbeat > now() - interval '2 minutes' AND status <> 'gone'`;
        reply.raw.write(`event: ping
data: ${JSON.stringify({ workers: w })}

`); // lets the page tell "connected but quiet" from "stale"; workers=0 means data cannot be changing
      } catch { /* the next tick retries */ }
    }, 2000);
    req.raw.on('close', () => clearInterval(timer));
  });

  // ---- founder actions
  app.post('/decisions/:id/approve', act(async (req, s) => { await decide(sql, (req.params as any).id, s.userId, true, (req.body as any).note ?? ''); }, ['founder'], 'approved'));
  app.post('/decisions/:id/reject', act(async (req, s) => { await decide(sql, (req.params as any).id, s.userId, false, (req.body as any).note ?? ''); }, ['founder'], 'rejected'));
  app.post('/policies/:id/retire', act(async (req, s) => { await retirePolicy(sql, (req.params as any).id, s.userId); }, ['founder'], 'policy_retired'));
  app.post('/policies/:id/activate', act(async (req, s) => { await sql.begin((tx) => activatePolicy(tx, (req.params as any).id, s.userId, `dashboard approval by ${s.userId}`)); await resumeWaitingFor(sql, s.userId); }, ['founder'], 'policy'));
  app.post('/pause/global/:state', act(async (req, s) => {
    const on = (req.params as any).state === 'on';
    await setSetting(sql, 'pause.global', on, s.userId);
    if (on) await sql`UPDATE work_orders SET cancel_requested = true WHERE status = 'leased'`;
    await audit(sql, { actor: s.userId, action: on ? 'pause.global' : 'resume.global', result: 'ok' });
  }, ['founder'], (req) => (req.params as any).state === 'on' ? 'paused_all' : 'resumed_all'));
  app.post('/departments/:id/:op', act(async (req, s) => {
    const { id, op } = req.params as { id: string; op: string };
    if (!DEPARTMENTS.some((d) => d.id === id)) return;
    if (op === 'pause' || op === 'resume') {
      await sql`UPDATE departments SET paused = ${op === 'pause'}, pause_reason = ${op === 'pause' ? `by ${s.userId}` : null} WHERE id = ${id}`;
      if (op === 'pause') await sql`UPDATE work_orders SET cancel_requested = true WHERE status = 'leased' AND department = ${id}`;
      await audit(sql, { actor: s.userId, action: `department.${op}`, result: 'ok', resource: id });
    } else if (op === 'chat') {
      const body = String((req.body as any).body ?? '').slice(0, 4000);
      if (!body.trim()) return;
      const { parseRef } = await import('./advisor.ts');
      const ref = parseRef((req.body as any).ref);
      const [m] = await sql<{ id: string }[]>`INSERT INTO chat_messages (department, author, body, context) VALUES (${id}, ${s.userId}, ${body}, ${ref ? sql.json(ref as never) : null}) RETURNING id`;
      const lead = DEPARTMENTS.find((d) => d.id === id)!.lead;
      await enqueue(sql, { idemKey: `advisor:${m!.id}`, department: id, kind: 'advisor.answer', role: lead, priority: 5, input: { messageId: m!.id, question: body, asker: s.userId, ...(ref ? { context: ref } : {}) } });
    }
  }, ['founder'], (req) => (req.params as any).op === 'pause' ? 'dept_paused' : (req.params as any).op === 'resume' ? 'dept_resumed' : undefined));
  app.post('/chat/:id/confirm', act(async (req, s) => { const { runCommand } = await import('./advisor.ts'); (req as any).cmdOutcome = await runCommand(sql, (req.params as any).id, s.userId, String((req.body as any)?.digest ?? '') || undefined); },
    ['founder'], (req) => ({ executed: 'command', expired: 'command_expired', 'command changed since preview': 'command_changed', failed: 'command_failed' } as Record<string, string>)[(req as any).cmdOutcome] ?? 'command_duplicate'));
  app.post('/roles/:id/:op', act(async (req, s) => {
    const { id, op } = req.params as { id: string; op: string };
    await sql`UPDATE roles SET paused = ${op === 'pause'} WHERE id = ${id}`;
    await audit(sql, { actor: s.userId, action: `role.${op}`, result: 'ok', resource: id });
  }, ['founder'], (req) => (req.params as any).op === 'pause' ? 'role_paused' : 'role_resumed'));
  app.post('/integrations/:id/:op', act(async (req, s) => {
    const { id, op } = req.params as { id: string; op: string };
    if (op === 'confirm') { await confirmIntegrationByFounder(sql, id, String((req.body as any).note ?? ''), s.userId); return; }
    if (op === 'clear') { await clearIntegrationFounderConfirmation(sql, id, s.userId); return; }
    await sql`UPDATE integrations SET paused = ${op === 'pause'} WHERE id = ${id}`;
    await audit(sql, { actor: s.userId, action: `integration.${op}`, result: 'ok', resource: id });
  }, ['founder'], (req) => (req.params as any).op === 'confirm' ? 'int_confirmed' : (req.params as any).op === 'clear' ? 'int_cleared' : (req.params as any).op === 'pause' ? 'int_paused' : 'int_resumed'));
  app.post('/work-orders/:id/retry', act(async (req, s) => {
    const [w] = await sql`UPDATE work_orders SET attempts = 0 WHERE id = ${(req.params as any).id} AND status IN ('failed','blocked','waiting') RETURNING 1`;
    if (w) await resume(sql, (req.params as any).id, s.userId);
  }, ['founder'], 'retried'));
  app.post('/work-orders/:id/cancel', act(async (req, s) => { await requestCancel(sql, (req.params as any).id, s.userId); }, ['founder'], 'cancelled'));
  app.post('/cases/:id/assign', act(async (req, s) => { await mutateCase(sql, (req.params as any).id, async () => ({ owner: String((req.body as any).owner).slice(0, 64) }), s.userId, 'assigned by founder'); }, ['founder'], 'assigned'));
  app.post('/cases/:id/reject', act(async (req, s) => {
    const id = (req.params as any).id;
    await mutateCase(sql, id, async () => ({ status: 'rejected', next_action: null }), s.userId, `rejected: ${(req.body as any).reason}`);
    await sql`UPDATE work_orders SET cancel_requested = true, status = CASE WHEN status IN ('queued','waiting','blocked') THEN 'cancelled' ELSE status END WHERE case_id = ${id} AND status NOT IN ('succeeded','failed','cancelled')`;
    await sql`DELETE FROM file_reservations WHERE work_order_id IN (SELECT id FROM work_orders WHERE case_id = ${id})`;
  }, ['founder'], 'case_rejected'));
  app.post('/cases/:id/approve', act(async (req, s) => {
    await mutateCase(sql, (req.params as any).id, async (c) => ['eng_proposal', 'engineering'].includes(c.kind) && c.department === 'engineering' ? { data: { approvedBy: s.userId } } : null, s.userId, 'approved by founder');
    await enqueue(sql, { idemKey: `approve-plan:${(req.params as any).id}`, department: 'engineering', kind: 'eng.plan', role: 'eng.cto', priority: 5, input: { trigger: 'founder approval' } });
  }, ['founder'], 'case_approved'));
  app.post('/cases/:id/retry', act(async (req, s) => {
    const id = (req.params as any).id;
    let shouldPlan = false;
    await mutateCase(sql, id, async (c, tx) => {
      if (!['engineering', 'eng_proposal'].includes(c.kind) || c.department !== 'engineering' || c.status !== 'blocked') return null;
      await tx`UPDATE work_orders SET lease_owner = NULL, lease_expires_at = NULL, cancel_requested = false
        WHERE case_id = ${id} AND status = 'failed'`;
      await audit(tx, { actor: s.userId, action: 'case.retry_requested', result: 'ok', caseId: id });
      shouldPlan = true;
      return { status: 'open', next_action: 'Retry requested by founder' };
    }, s.userId, 'retry requested by founder');
    if (shouldPlan) await enqueue(sql, { idemKey: `retry-plan:${id}:${Date.now()}`, department: 'engineering', kind: 'eng.plan', role: 'eng.cto', priority: 5, input: { trigger: 'founder retry', caseId: id } });
  }, ['founder'], 'case_retry'));
  app.post('/cases/:id/close', act(async (req, s) => {
    const id = (req.params as any).id;
    const reason = String((req.body as any).reason ?? '').trim().slice(0, 500);
    if (!reason) return;
    await mutateCase(sql, id, async (c, tx) => {
      if (!['engineering', 'eng_proposal'].includes(c.kind) || c.department !== 'engineering' || c.status !== 'blocked') return null;
      await tx`DELETE FROM file_reservations WHERE work_order_id IN (SELECT id FROM work_orders WHERE case_id = ${id})`;
      await audit(tx, { actor: s.userId, action: 'case.closed_by_founder', result: 'ok', caseId: id, detail: { reason } });
      await note(tx, id, s.userId, 'closed', { reason });
      return { status: 'done', next_action: null, data: { outcome: `closed by founder: ${reason}` } };
    }, s.userId, `closed by founder: ${reason}`);
  }, ['founder'], 'case_closed'));
  app.post('/engineering/approve-all-dependency', act(async (_req, s) => {
    const rows = await sql<{ id: string }[]>`SELECT id FROM cases WHERE kind = 'engineering' AND status IN ('open','waiting_files') AND jsonb_array_length(COALESCE(data->'tools','[]')) > 0 AND NOT data ? 'approvedBy'`;
    for (const r of rows) await mutateCase(sql, r.id, async () => ({ data: { approvedBy: s.userId } }), s.userId, 'approved by founder (approve all)');
    await audit(sql, { actor: s.userId, action: 'engineering.approve_all', result: 'ok', detail: { count: rows.length } });
    await enqueue(sql, { idemKey: `approve-plan:all:${Date.now()}`, department: 'engineering', kind: 'eng.plan', role: 'eng.cto', priority: 5, input: { trigger: 'founder approval' } });
  }, ['founder'], 'approved_all'));
  app.post('/cases/:id/link', act(async (req, s) => {
    const other = String((req.body as any).other ?? '');
    const [o] = await sql<{ id: string }[]>`SELECT id FROM cases WHERE id::text LIKE ${other + '%'} LIMIT 1`;
    if (o) { await note(sql, (req.params as any).id, s.userId, 'linked', { case: o.id }); await note(sql, o.id, s.userId, 'linked', { case: (req.params as any).id }); }
  }, ['founder'], 'linked'));
  app.post('/cases/:id/erase', act(async (req, s) => {
    const reason = String((req.body as any).reason ?? '').trim().slice(0, 500);
    if (!reason) return;
    await purgeCustomerContent(sql, { reason: 'erasure', caseIds: [(req.params as any).id], actor: s.userId, requestReason: reason });
  }, ['founder'], 'erased'));
  app.post('/engineering/plan', act(async (_req, s) => { await enqueue(sql, { idemKey: `manual-plan:${Date.now()}`, department: 'engineering', kind: 'eng.plan', role: 'eng.cto', priority: 5, input: { discover: true, by: s.userId } }); }, ['founder'], 'planner'));
  app.post('/settings/budget', act(async (req, s) => { await setSetting(sql, 'budget.monthly_total_cents', Math.max(0, ((req.body as any).dollars != null ? Math.round(Number((req.body as any).dollars) * 100) : Number((req.body as any).cents)) | 0), s.userId); await audit(sql, { actor: s.userId, action: 'budget.changed', result: 'ok', detail: { cents: (req.body as any).cents } }); await releaseBlocked(sql, s.userId); }, ['founder'], 'budget'));
  // Rate limits (per hour / day / week) of each standing policy. Field names are `lim|<policy>|<window>`; blank means use the policy's own number.
  app.post('/settings/limits', act(async (req, s) => {
    const rows = await sql<{ name: string; limits: Record<string, number> }[]>`SELECT DISTINCT ON (name) name, limits FROM policies WHERE status IN ('active','proposed') ORDER BY name, version DESC`;
    const next: Record<string, Record<string, number>> = {};
    for (const p of rows) for (const [k] of LIMIT_WINDOWS) {
      const raw = String((req.body as any)[`lim|${p.name}|${k}`] ?? '').trim();
      const n = Math.floor(Number(raw));
      if (raw !== '' && p.limits?.[k] != null && n >= 1 && n <= 100000 && n !== p.limits[k]) (next[p.name] ??= {})[k] = n;
    }
    await saveLimitOverrides(sql, s.userId, next);
  }, ['founder'], 'limits'));
  app.post('/settings/concurrency', act(async (req, s) => { await setSetting(sql, 'coding_concurrency', Math.min(4, Math.max(1, Number((req.body as any).n) | 0)), s.userId); }, ['founder'], 'concurrency'));
  app.post('/support/intake', act(async (req, s) => {
    const b = req.body as Record<string, string>;
    await intakeSupport(sql, { externalId: `manual:${sha256(b.message + Date.now()).slice(0, 16)}`, source: 'dashboard', app: b.app, topic: b.topic, message: String(b.message).slice(0, 4000) });
    await audit(sql, { actor: s.userId, action: 'support.manual_intake', result: 'ok' });
    return '/support';
  }, ['founder'], 'intake'));
  // Accountant-approved threshold; blank clears it, so every reconciliation difference escalates again.
  app.post('/finance/materiality', act(async (req, s) => {
    const raw = String((req.body as any).dollars ?? '').trim();
    const cents = raw === '' ? null : Math.round(Number(raw) * 100);
    if (cents !== null && !(Number.isSafeInteger(cents) && cents >= 0)) return '/finance?materiality=rejected';
    await sql.begin(async (tx) => {
      await tx`SELECT pg_advisory_xact_lock(hashtext('finance.materiality_cents'))`; // serialises changes so the audited "before" is exact
      const before = await getSetting<number | null>(tx, 'finance.materiality_cents', null);
      if (cents === null) await tx`DELETE FROM settings WHERE key = 'finance.materiality_cents'`;
      else await setSetting(tx, 'finance.materiality_cents', cents, s.userId);
      await audit(tx, { actor: s.userId, action: 'finance.materiality_changed', result: 'ok', detail: { before, after: cents, role: s.role } });
    });
  }, ['founder', 'accountant'], (_req, back) => back ? undefined : 'materiality'));
  app.post('/finance/assumptions', act(async (req, s) => {
    const parsed = parseAssumptions(req.body as Record<string, string>);
    if (!parsed.ok) {
      await audit(sql, { actor: s.userId, action: 'finance.assumptions_changed', result: 'rejected', detail: { error: parsed.error } });
      return '/finance?tab=forecast&assumptions=rejected';
    }
    await sql.begin(async (tx) => {
      await tx`SELECT pg_advisory_xact_lock(hashtext('forecast_assumptions'))`;
      const [latest] = await tx<{ version: number }[]>`SELECT version FROM forecast_assumptions ORDER BY version DESC LIMIT 1`;
      const version = (latest?.version ?? 0) + 1;
      const note = String((req.body as any).note ?? '').trim().slice(0, 300);
      await tx`INSERT INTO forecast_assumptions (version, body, note, created_by) VALUES (${version}, ${tx.json(parsed.value as never)}, ${note}, ${s.userId})`;
      const p = zonedParts(new Date(), 'Australia/Sydney');
      const monday = new Date(Date.UTC(p.y, p.m - 1, p.d + ((8 - p.isoDay) % 7 || 7))).toISOString().slice(0, 10);
      const month = `${p.m === 12 ? p.y + 1 : p.y}-${String(p.m === 12 ? 1 : p.m + 1).padStart(2, '0')}`;
      await tx`INSERT INTO financial_snapshots (kind, source_period, assumption_version, body) VALUES ('forecast13w', ${monday}, ${version}, ${tx.json(forecast13w(parsed.value, monday) as never)})`;
      await tx`INSERT INTO financial_snapshots (kind, source_period, assumption_version, body) VALUES ('forecast12m', ${month}, ${version}, ${tx.json(forecast12m(parsed.value, month) as never)})`;
      await audit(tx, { actor: s.userId, action: 'finance.assumptions_changed', result: 'ok', detail: { beforeVersion: latest?.version ?? null, afterVersion: version, role: s.role } });
    });
    return '/finance?tab=forecast';
  }, ['founder', 'accountant'], (_req, back) => back?.includes('rejected') ? undefined : 'assumptions'));
  app.post('/finance/import', act(async (req, s) => {
    const b = req.body as Record<string, string>;
    const { lines, errors } = parseBankCsv(String(b.csv ?? ''));
    if (errors.length) { await audit(sql, { actor: s.userId, action: 'finance.import', result: 'rejected', detail: { errors: errors.slice(0, 10) } }); return '/finance?tab=reconciliation&import=rejected'; }
    await sql.begin(async (tx) => {
      const [imp] = await tx<{ id: string }[]>`INSERT INTO fin_imports (source, period, checksum, rows) VALUES ('bank', ${String(b.period).slice(0, 7)}, ${sha256(String(b.csv))}, ${lines.length}) ON CONFLICT (source, checksum) DO NOTHING RETURNING id`;
      if (!imp) return;
      for (const l of lines) await tx`INSERT INTO fin_lines (import_id, source, ref, kind, amount_cents, occurred_on) VALUES (${imp.id}, 'bank', ${l.ref}, ${l.kind}, ${l.amountCents}, ${l.occurredOn}) ON CONFLICT DO NOTHING`;
      await audit(tx, { actor: s.userId, action: 'finance.import', result: 'ok', detail: { rows: lines.length } });
    });
    return '/finance?tab=reconciliation';
  }, ['founder', 'accountant'], (_req, back) => back === '/finance?tab=reconciliation' ? 'imported' : undefined));
  app.post('/finance/stripe/sync', act(async (_req, s) => {
    const result = await syncStripe(sql, { actor: s.userId });
    return result ? '/finance?tab=reconciliation' : '/finance?tab=reconciliation&stripe=not-configured';
  }, ['founder', 'accountant'], (_req, back) => back?.includes('not-configured') ? undefined : 'stripe_synced'));

  // ---- signed inbound webhooks (spec §5.6, §9)
  const verified = (req: FastifyRequest, secretEnv: string, header: string) => {
    const secret = process.env[secretEnv];
    const headers = { ...req.headers, 'x-ops-signature': req.headers[header] };
    return verifyWebhookSignature((req as any).rawBody ?? '', headers, secret);
  };
  app.post('/hooks/inbound-email', async (req, reply) => {
    if (!verified(req, 'INBOUND_WEBHOOK_SECRET', 'x-ops-signature')) return reply.code(401).send();
    await touchIntegration(sql, 'support-inbox', true);
    const b = req.body as { messageId: string; inReplyTo?: string; from?: string; text: string; subject?: string };
    // Cloudflare supplies the SMTP envelope sender. Accept one plain mailbox only;
    // display-name and multi-recipient syntax are deliberately ignored.
    const from = typeof b.from === 'string' && /^[^\s<>,@]+@[^\s<>,@]+\.[^\s<>,@]+$/.test(b.from) ? b.from : undefined;
    // Replies to an existing thread attach to the same case via the provider thread reference.
    const [thread] = b.inReplyTo ? await sql<{ case_id: string }[]>`SELECT case_id FROM actions WHERE provider_ref = ${b.inReplyTo}` : [];
    if (thread) {
      const [seen] = await sql`SELECT 1 FROM case_events WHERE case_id = ${thread.case_id} AND kind = 'customer.reply' AND body->>'messageId' = ${b.messageId}`;
      if (!seen) await note(sql, thread.case_id, 'customer', 'customer.reply', { messageId: b.messageId, text: String(b.text).slice(0, 4000) });
      return { attached: thread.case_id, duplicate: !!seen };
    }
    await intakeSupport(sql, { externalId: b.messageId, source: 'email', topic: 'other', message: `${b.subject ?? ''}\n${b.text}`.slice(0, 4000), from });
    return { ok: true };
  });
  app.post('/hooks/erasure', async (req, reply) => {
    if (!verified(req, 'ERASURE_WEBHOOK_SECRET', 'x-ops-signature')) return reply.code(401).send();
    const raw = (req.body as { references?: unknown }).references;
    if (!Array.isArray(raw)) return reply.code(400).send({ error: 'references must be an array' });
    const references = [...new Set(raw.filter((r): r is string => typeof r === 'string').map((r) => r.trim()).filter(Boolean).slice(0, 100))];
    const ids = new Set<string>();
    for (const ref of references) {
      const prefix = /^[0-9a-f-]{8,36}$/i.test(ref) ? `${ref.toLowerCase()}%` : '';
      const matches = await sql<{ id: string }[]>`SELECT id FROM cases WHERE (source = 'studio.support_requests' AND source_external_id = ${ref}) OR (${!!prefix} AND id::text LIKE ${prefix}) LIMIT 2`;
      if (matches.length === 1) ids.add(matches[0]!.id); // an ambiguous short prefix is ignored rather than broadening erasure
    }
    const counts = await purgeCustomerContent(sql, { reason: 'erasure', caseIds: [...ids], actor: 'hook.erasure', requestReason: 'signed Studio erasure request' });
    return { references: references.length, matched: ids.size, counts };
  });
  app.post('/hooks/github', async (req, reply) => {
    if (!verifyGithubSignature((req as any).rawBody ?? '', req.headers['x-hub-signature-256'], process.env.GITHUB_WEBHOOK_SECRET)) return reply.code(401).send();
    const ev = String(req.headers['x-github-event'] ?? '');
    if (ev === 'ping') return { ok: true };
    if (!SYNC_EVENTS.has(ev)) return { ignored: true };
    scheduleGithubSync(sql);
    return reply.code(202).send({ queued: true });
  });
  app.post('/hooks/sentry', async (req, reply) => {
    if (!verified(req, 'SENTRY_WEBHOOK_SECRET', 'sentry-hook-signature')) return reply.code(401).send();
    await touchIntegration(sql, 'sentry', true);
    const b = req.body as { action?: string; data?: { issue?: { id: string; title: string; status?: string; project?: { slug: string }; level?: string } } };
    const issue = b.data?.issue;
    if (!issue) return { ignored: true };
    if (b.action === 'assigned' || b.action === 'archived') return { ignored: true };
    const { recordSignal } = await import('./departments.ts');
    const resolved = b.action === 'resolved';
    await recordSignal(sql, `sentry:${issue.project?.slug ?? 'unknown'}`, `issue:${issue.id}`, resolved,
      resolved ? { resolvedBy: issue.status, title: issue.title } : { title: issue.title, level: issue.level }, issue.level === 'fatal' ? 'P1' : 'P2');
    return { ok: true };
  });

  return app;
}

/** After a policy is approved, work that was waiting only on that policy can run. */
async function resumeWaitingFor(sql: Sql, by: string) {
  const rows = await sql<{ id: string }[]>`SELECT id FROM work_orders WHERE status = 'waiting' AND wait_reason LIKE '%is proposed, not approved%'`;
  // Only resume: authorize() passes where the new policy covers the action; anything else re-parks on its own pending decision.
  for (const r of rows) await resume(sql, r.id, by);
}
