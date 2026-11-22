/**
 * Settings (E16, redesign-03). Tabs: General | Permissions | AI Models | Integrations | Budgets & Limits | Policies | Schedules | Emergency Controls.
 * Reads live state only; anything the system does not record is an explicit "Awaiting backend" state.
 * Every write keeps its existing route (server.ts): this file only renders the forms (POST, csrf hidden first, confirm text).
 * Model routing and tool edits stay in the workforce editors (src/centre/workforce.ts); nothing here duplicates a write path.
 */
import { randomUUID } from 'node:crypto';
import type { Sql } from '../db.ts';
import { getSetting } from '../db.ts';
import type { Session, Role } from '../auth.ts';
import { canOpen } from '../auth.ts';
import type { PageOut } from '../dashboard.ts';
import {
  html, raw, section, badge, time, sydney, humanize, plural, icon, statePill, deptName, deptDot, emptyState, callout, form, meter, miniBars, money, dollars, table, tabs, idChip,
  panelState, roleTitle, SETTINGS_TABS, type Raw,
} from '../ui.ts';
import { DEPARTMENTS, ROLES, SCHEDULES } from '../org.ts';
import { DEFAULT_ROUTING, TIER_ESTIMATE_CENTS } from '../agents.ts';
import { budgetStatus, LIMIT_OVERRIDES, LIMIT_WINDOWS } from '../policy.ts';
import { spendByDay } from '../office.ts';
import { restrictions, recentChanges } from './workforce-routes.ts';
import { schedDigest } from './workforce-controls.ts';
import { changesTable, outcome } from './workforce.ts';
import { retireButton } from '../approvals.ts';

type Q = Record<string, string | undefined>;
/** Old ?tab= values (and the old landing) keep working. `controls` held budgets and the emergency stop; settings.js sends #emergency to its own tab. */
export const TAB_ALIASES: Record<string, string> = { overview: 'general', controls: 'budgets', routing: 'ai-models', models: 'ai-models', people: 'permissions' };
export const settingsTabOf = (t: string | undefined) => { const v = TAB_ALIASES[t ?? ''] ?? t ?? ''; return SETTINGS_TABS.some(([id]) => id === v) ? v : 'general'; };

const label = (id: string) => humanize(id.replace(/-/g, ' '));
const workflowName = (w: string) => humanize(w.split('.').slice(1).join(' ') || w);
const cadence = (c: string) => {
  let m = c.match(/^daily:(\d\d:\d\d)$/); if (m) return `Daily at ${m[1]}`;
  m = c.match(/^weekly:(\d):(\d\d:\d\d)$/); if (m) return `Weekly, ${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][Number(m[1]) % 7]} ${m[2]}`;
  m = c.match(/^every:(\d+)$/); if (m) { const n = Number(m[1]); return n % 3600 === 0 ? `Every ${n / 3600} h` : `Every ${Math.round(n / 60)} min`; }
  m = c.match(/^monthly:(\d+):(\d\d:\d\d)$/); if (m) return `Monthly, day ${m[1]} at ${m[2]}`;
  m = c.match(/^quarterly:(\d+):(\d\d:\d\d)$/); if (m) return `Quarterly, day ${m[1]} at ${m[2]}`;
  return c;
};
const tone = (t: string, text: string) => html`<span class="pill t-${t}">${text}</span>`;
const awaiting = (title: string, detail: string) => panelState('awaiting_backend', { title, detail });
const manage = (founder: boolean, href: string, text: string) => founder ? html`<a class="btn btn-sm" href="${href}">${text}</a>` : html`<span class="dim">Founder only</span>`;
const pageWrap = (...parts: unknown[]) => html`<link rel="stylesheet" href="/assets/settings.css"><script src="/assets/settings.js" defer></script><div class="settings-page">${parts}</div>`;

interface Integ { id: string; provider: string; account_owner: string; environment: string; scopes: string[]; secret_ref: string | null; status: string; paused: boolean; last_success_at: Date | null; last_error: string | null; renewal_date: Date | null; failure_owner: string; next_action: string | null; cursor: { founderConfirmation?: { note: string; at: string } } }
interface Sched { id: string; department: string; cadence: string; workflow: string; enabled: boolean; paused: boolean; overridden: boolean; next_run_at: Date | null; last_run_at: Date | null; last_result: string | null; overlap: string }
interface Pol { id: string; name: string; version: number; status: string; autonomy: string; departments: string[]; tools: string[]; environments: string[]; limits: Record<string, unknown>; required_evidence: string[]; rationale: string; approved_by: string | null; effective_from: Date | null; created_at: Date }

const loadIntegrations = (sql: Sql) => sql<Integ[]>`SELECT id, provider, account_owner, environment, scopes, secret_ref, status, paused, last_success_at, last_error, renewal_date, failure_owner, next_action, cursor FROM integrations ORDER BY (status = 'failing') DESC, (status = 'ok') DESC, id`;
const loadSchedules = (sql: Sql) => sql<Sched[]>`SELECT id, department, workflow, COALESCE(cadence_override, cadence) AS cadence, enabled, paused, cadence_override IS NOT NULL AS overridden, next_run_at, last_run_at, last_result, overlap FROM schedules ORDER BY next_run_at NULLS LAST`;
const loadPolicies = (sql: Sql) => sql<Pol[]>`SELECT id, name, version, status, autonomy, departments, tools, environments, limits, required_evidence, rationale, approved_by, effective_from, created_at FROM policies ORDER BY name, version DESC`;
const intState = (i: Integ): 'connected' | 'failing' | 'paused' | 'not_configured' => i.paused ? 'paused' : i.status === 'failing' ? 'failing' : i.status === 'ok' ? 'connected' : 'not_configured';

/** Shared reads for the overview and the budgets tab. */
async function budgetFacts(sql: Sql) {
  const total = await getSetting<number>(sql, 'budget.monthly_total_cents', 30000);
  const concurrency = await getSetting<number>(sql, 'coding_concurrency', 1);
  const budgets = await Promise.all(DEPARTMENTS.map((d) => budgetStatus(sql, d.id)));
  const spent = budgets.reduce((a, b) => a + b.actualCents + b.reservedCents, 0);
  return { total, concurrency, budgets, spent };
}

// ---------------------------------------------------------------- General

async function general(sql: Sql): Promise<Raw> {
  const [integrations, scheds, policies, routing, users, paused] = await Promise.all([loadIntegrations(sql), loadSchedules(sql), loadPolicies(sql),
    getSetting<Record<string, unknown[]>>(sql, 'routing', DEFAULT_ROUTING as never), sql<{ id: string; role: string }[]>`SELECT id, role FROM users`, getSetting(sql, 'pause.global', false)]);
  const { total, concurrency, budgets, spent } = await budgetFacts(sql);
  const [run] = await sql<{ running: number; cancelling: number }[]>`SELECT count(*) FILTER (WHERE status = 'leased')::int running, count(*) FILTER (WHERE status = 'leased' AND cancel_requested)::int cancelling FROM work_orders`;
  const pausedDepts = await sql<{ id: string }[]>`SELECT id FROM departments WHERE paused`;
  const active = policies.filter((p) => p.status === 'active'); const proposed = policies.filter((p) => p.status === 'proposed');
  const failing = integrations.filter((i) => intState(i) === 'failing'); const connected = integrations.filter((i) => intState(i) === 'connected');
  const nextRun = scheds.find((x) => x.enabled && x.next_run_at);
  const level = budgets.find((b) => b.level !== 'ok')?.level;
  const noRoute = ['local', 'fast', 'strong', 'critical'].filter((t) => !(routing[t] ?? []).length);
  const health = (t: 'good' | 'warn' | 'bad' | 'muted', text: string) => html`<span class="pill t-${t}">${text}</span>`;
  const card = (id: string, tabId: string, title: string, ic: string, state: unknown, healthPill: unknown, detail: unknown, cls = '') => html`<article id="${id}" class="setting-card ${cls}"><span class="setting-icon">${icon(ic)}</span><div class="setting-card-main"><h2>${title}</h2><div class="setting-card-state">${state} ${healthPill}</div><p>${detail}</p></div><a href="/settings?tab=${tabId}" class="setting-manage">Manage ${icon('arrowRight')}</a></article>`;

  const warnings: Raw[] = [];
  if (paused) warnings.push(callout(html`<p><strong>Everything is paused.</strong> No new work is claimed. <a href="/settings?tab=emergency">Emergency controls</a></p>`, 'bad', 'pause'));
  for (const i of failing) warnings.push(callout(html`<p><strong>${label(i.id)} is failing.</strong> ${i.next_action ?? i.last_error ?? ''} <a href="/settings?tab=integrations#int-${i.id}">Open</a></p>`, 'bad', 'alert'));
  if (level) warnings.push(callout(html`<p><strong>A department budget is at its ${level === 'paused' ? 'stop' : level === 'reduce' ? 'defer' : 'warning'} level.</strong> <a href="/settings?tab=budgets">Budgets and limits</a></p>`, level === 'paused' ? 'bad' : 'warn', 'alert'));
  if (noRoute.length) warnings.push(callout(html`<p><strong>No model route for ${noRoute.map(humanize).join(', ')}.</strong> Roles on ${noRoute.length === 1 ? 'that tier' : 'those tiers'} cannot run. <a href="/settings?tab=ai-models">AI models</a></p>`, 'bad', 'alert'));
  if (proposed.length) warnings.push(callout(html`<p><strong>${plural(new Set(proposed.map((p) => p.name)).size, 'policy proposal')} waiting for approval.</strong> <a href="/attention?tab=approvals">Review</a></p>`, 'warn', 'info'));
  for (const x of scheds.filter((x) => x.enabled && !x.paused && !x.next_run_at)) warnings.push(callout(html`<p><strong>${workflowName(x.workflow)} is enabled but has no next run planned.</strong> <a href="/settings?tab=schedules">Schedules</a></p>`, 'warn', 'clock'));
  const notSet = integrations.filter((i) => intState(i) === 'not_configured');
  if (notSet.length) warnings.push(callout(html`<p><strong>${plural(notSet.length, 'integration')} not set up:</strong> ${notSet.map((i) => label(i.id)).join(', ')}. <a href="/settings?tab=integrations">Integrations</a></p>`, 'info', 'plug'));

  const audited = await sql<{ at: Date; actor: string; action: string; resource: string | null }[]>`SELECT at, actor, action, resource FROM audit WHERE action IN ('budget.changed','pause.global','resume.global','integration.pause','integration.resume','integration.confirm','finance.materiality_changed','department.pause','department.resume','role.pause','role.resume') ORDER BY id DESC LIMIT 8`;
  const wf = await recentChanges(sql, ['routing', 'tools'], 8);
  const changed = [...audited.map((a) => ({ at: a.at, actor: a.actor, what: `${humanize(a.action)}${a.resource ? `: ${label(a.resource)}` : ''}` })), ...wf.map((c) => ({ at: c.at, actor: c.actor, what: `${humanize(c.kind)} change: ${c.target}` }))].sort((a, b) => +b.at - +a.at).slice(0, 8);
  const ran = scheds.filter((x) => x.last_run_at).sort((a, b) => +b.last_run_at! - +a.last_run_at!).slice(0, 6);

  return pageWrap(
    card('emergency', 'emergency', 'Autonomous operations status', 'pause', statePill(paused ? 'paused' : 'working'),
      pausedDepts.length ? health('warn', `${plural(pausedDepts.length, 'department')} paused`) : health(paused ? 'bad' : 'good', paused ? 'Stopped' : 'Running'),
      html`${paused ? 'Everything is paused; monitoring and the emergency channel remain on.' : 'The company is running.'} ${plural(run?.running ?? 0, 'work order')} running${run?.cancelling ? `, ${run.cancelling} cancelling` : ''}. Open the emergency controls to pause new work, stop running work or disable an integration.`, 'setting-emergency'),
    html`<div class="settings-grid">
      ${card('routing', 'ai-models', 'AI Models', 'cpu', plural(Object.keys(routing).length, 'tier'), noRoute.length ? health('bad', `${noRoute.length} unrouted`) : health('good', 'All tiers routed'), 'Models each agent tier tries, in order, with token cost and task success')}
      ${card('integrations', 'integrations', 'Integrations', 'plug', failing.length ? badge('failing') : html`<span class="pill t-good">${connected.length} connected</span>`, failing.length ? health('bad', `${failing.length} failing`) : notSet.length ? health('warn', `${notSet.length} not set up`) : health('good', 'Healthy'), failing.length ? `${failing.map((i) => label(i.id)).join(', ')} ${failing.length === 1 ? 'needs' : 'need'} attention` : `${connected.length} of ${integrations.length} connected`)}
      ${card('budgets', 'budgets', 'Budgets & Limits', 'finance', html`${meter(total ? spent / Number(total) : 0, 'Monthly budget used')} ${total ? Math.round(spent / Number(total) * 100) : 0}% used`, level ? health(level === 'paused' ? 'bad' : 'warn', humanize(level)) : health('good', 'Within limits'), `${dollars(spent)} of ${dollars(total)} this month · ${plural(concurrency, 'coding task')} at once`)}
      ${card('policies', 'policies', 'Policies', 'compliance', `${active.length} active`, proposed.length ? health('warn', `${proposed.length} proposed`) : health('good', 'None waiting'), 'What agents may do without asking, with scope and revision history')}
      ${card('schedules', 'schedules', 'Schedules', 'calendar', `${scheds.filter((x) => x.enabled).length} enabled`, scheds.some((x) => x.last_result === 'failed') ? health('warn', 'A last run failed') : health('good', 'On track'), nextRun ? html`Next: ${workflowName(nextRun.workflow)} ${time(nextRun.next_run_at)}` : 'Nothing planned yet')}
      ${card('people', 'permissions', 'Permissions', 'team', plural(users.length, 'account'), health('muted', `${ROLES.length} agent roles`), 'Who can open what, and which tools each agent may use')}
    </div>`,
    warnings.length ? section('Configuration warnings', html`<div class="stack">${warnings}</div>`, plural(warnings.length, 'item'), { id: 'warnings' }) : section('Configuration warnings', panelState('clear', { detail: 'No configuration problems were found.' }), '', { id: 'warnings' }),
    html`<div class="st-two">${section('Recently changed settings', changed.length ? html`<ul class="st-list">${changed.map((c) => html`<li><span class="strong">${c.what}</span> <span class="dim">by ${roleTitle(c.actor)} · ${time(c.at)}</span></li>`)}</ul>` : panelState('empty', { detail: 'No setting has been changed from this screen yet.' }), html`<a href="/audit">Audit history</a>`, { id: 'changed' })}
      ${section('Scheduled automation activity', ran.length ? html`<ul class="st-list">${ran.map((x) => html`<li><span class="strong">${workflowName(x.workflow)}</span> <span class="dim">${deptName(x.department)} · ran ${time(x.last_run_at)}</span> ${x.last_result ? badge(x.last_result) : ''}</li>`)}</ul>` : panelState('empty', { detail: 'No scheduled job has run yet.' }), html`<a href="/settings?tab=schedules">All schedules</a>`, { id: 'activity' })}</div>`);
}

// ---------------------------------------------------------------- Permissions

const SEG = (items: [string, string][], cur: string) => html`<div class="st-seg" role="group" aria-label="Inspect permissions by">${items.map(([v, l]) => html`<a class="st-seg-btn" href="/settings?tab=permissions&amp;view=${v}" ${cur === v ? raw('aria-current="true"') : ''}>${l}</a>`)}</div>`;
const AREAS: [string, string, string][] = [['Headquarters and your own account', '/overview', 'overview'], ['Needs Your Attention', '/attention', 'attention'], ['AI workforce', '/workforce', 'workforce'], ['Departments', '/departments/engineering', 'departments'], ['Cases and work', '/work', 'work'], ['Finance', '/finance', 'finance'], ['Compliance', '/compliance', 'compliance'], ['Knowledge', '/knowledge', 'knowledge'], ['Decisions', '/decisions', 'decisions'], ['Audit history', '/audit', 'audit'], ['Settings and emergency controls', '/settings', 'settings']];
const HUMAN_ROLES: Role[] = ['founder', 'accountant', 'legal', 'viewer'];
const FOUNDER_ONLY_ACTIONS: [string, string][] = [['Pause or resume the company, a department, a role or an integration', 'Founder'], ['Change budgets, coding concurrency or routing', 'Founder'], ['Remove a role\'s tools', 'Founder'], ['Approve or reject decisions and policies', 'Founder'], ['Read privacy, security and CSAT audit entries', 'Founder'], ['Set the finance materiality threshold', 'Founder and accountant']];

async function permissions(sql: Sql, s: Session, q: Q): Promise<Raw> {
  const view = ['humans', 'agents', 'integrations'].includes(q.view ?? '') ? q.view! : 'humans';
  const founder = s.role === 'founder';
  const users = await sql<{ id: string; role: string; created_at: Date }[]>`SELECT id, role, created_at FROM users ORDER BY created_at`;
  let body: Raw;
  if (view === 'agents') {
    const removed = await restrictions(sql);
    const pol = await sql<{ name: string; version: number; departments: string[]; tools: string[] }[]>`SELECT name, version, departments, tools FROM policies WHERE status = 'active'`;
    const match = (p: string, t: string) => p === t || (p.endsWith('.*') && t.startsWith(p.slice(0, -1)));
    const covered = (dept: string, t: string) => pol.find((p) => (p.departments.includes('*') || p.departments.includes(dept)) && p.tools.some((x) => match(x, t)));
    const who = ROLES.find((r) => r.id === q.who);
    const detail = who ? section(`${who.title}: tool access`, html`<ul class="st-list">${who.tools.map((t) => { const off = removed[who.id]?.includes(t); const p = covered(who.dept, t); return html`<li><code class="tag">${t}</code> ${off ? tone('bad', 'Removed by founder') : t.startsWith('read.') ? tone('muted', 'Read only') : p ? html`<span class="pill t-good">Policy: ${label(p.name)} v${p.version}</span>` : tone('warn', 'Needs your decision each time')}</li>`; })}</ul>`, html`${deptName(who.dept)} · ${humanize(who.tier)} tier`, { id: 'inspect' }) : '';
    body = html`${detail}${DEPARTMENTS.map((d) => section(d.name, table(ROLES.filter((r) => r.dept === d.id), [
      ['Agent', (r) => html`<a href="/settings?tab=permissions&amp;view=agents&amp;who=${r.id}#inspect">${r.title}</a>`], ['Tier', (r) => humanize(r.tier)],
      ['Tools', (r) => r.tools.length], ['Can change data', (r) => r.tools.filter((t) => !t.startsWith('read.')).length], ['Removed by founder', (r) => removed[r.id]?.length ? tone('bad', String(removed[r.id]!.length)) : html`<span class="dim">None</span>`],
      ['Open', (r) => html`<a href="/agents/${r.id}" data-inspect>Agent</a>${founder ? html` · <a href="/workforce?tab=models-and-permissions&amp;edit=role:${r.id}#editor">Edit tools</a>` : ''}`]], 'No agents.'), html`${deptDot(d.id)} ${plural(ROLES.filter((r) => r.dept === d.id).length, 'agent')}`, { id: `perm-${d.id}` }))}`;
  } else if (view === 'integrations') {
    const ints = await loadIntegrations(sql);
    body = section('Integration access', table(ints, [['Integration', (i) => html`<span class="strong">${label(i.id)}</span> <span class="dim">${i.provider}</span>`], ['State', (i) => badge(i.paused ? 'paused' : i.status)], ['Granted scopes', (i) => i.scopes.length ? html`<span class="tags">${i.scopes.map((x) => html`<code class="tag">${x}</code>`)}</span>` : html`<span class="dim">No scopes recorded</span>`],
      ['Environment', (i) => i.environment], ['Account owner', (i) => i.account_owner], ['Secret', (i) => i.secret_ref ? html`<code>${i.secret_ref}</code>` : html`<span class="dim">None</span>`]], 'No integrations.'), html`Which agents may call each one is decided per tool by <a href="/settings?tab=policies">policies</a>`, { id: 'inspect' });
  } else {
    body = html`${section('Who can open what', html`<div class="tablewrap"><table class="st-matrix"><caption class="sr-only">Access by human role</caption><thead><tr><th scope="col">Area</th>${HUMAN_ROLES.map((r) => html`<th scope="col">${humanize(r)}</th>`)}</tr></thead><tbody>${AREAS.map(([name, path]) => html`<tr><th scope="row">${name}</th>${HUMAN_ROLES.map((r) => html`<td data-label="${humanize(r)}">${canOpen(r, path) ? tone('good', 'Can open') : tone('muted', 'No access')}</td>`)}</tr>`)}</tbody></table></div>`, 'Read from the access rules the server enforces', { id: 'matrix' })}
      ${section('Sensitive actions', table(FOUNDER_ONLY_ACTIONS, [['Action', ([a]) => a], ['Who can do it', ([, w]) => tone('warn', w)]]), 'Every action is CSRF-checked and audited', { id: 'sensitive' })}
      ${section('Accounts', html`${table(users, [['User', (u) => u.id], ['Role', (u) => humanize(u.role)], ['Since', (u) => time(u.created_at)]], 'No accounts.')}<p class="hint">Accounts are added from the server: <code>node src/main.ts user:add &lt;id&gt; &lt;role&gt;</code></p>`, plural(users.length, 'account'), { id: 'people' })}`;
  }
  return pageWrap(html`<div class="st-bar">${SEG([['humans', 'People'], ['agents', 'Agents'], ['integrations', 'Integrations']], view)}</div>`, body);
}

// ---------------------------------------------------------------- AI Models

async function aiModels(sql: Sql, s: Session): Promise<Raw> {
  const routing = await getSetting<Record<string, { provider: string; model: string }[]>>(sql, 'routing', DEFAULT_ROUTING as never);
  const health = new Map((await sql<{ provider: string; status: string }[]>`SELECT provider, status FROM provider_health`).map((h) => [h.provider, h.status]));
  const usage = await sql<{ provider: string | null; model: string | null; runs: number; ok: number; tin: number; tout: number; cents: number }[]>`SELECT provider, model, count(*)::int runs, count(*) FILTER (WHERE outcome = 'succeeded')::int ok, COALESCE(sum(tokens_in), 0)::int tin, COALESCE(sum(tokens_out), 0)::int tout, COALESCE(sum(cost_cents), 0)::int cents FROM runs WHERE started_at > now() - interval '30 days' AND ended_at IS NOT NULL GROUP BY provider, model ORDER BY cents DESC, runs DESC`;
  const tiers = ['rules', 'local', 'fast', 'strong', 'critical'];
  const founder = s.role === 'founder';
  const n = (v: number) => v.toLocaleString('en-AU');
  return pageWrap(
    callout(html`<p>Routing and tool edits are made in the <a href="/workforce?tab=models-and-permissions">AI workforce editors</a>, with before and after, confirmation, audit and revert. This page is the read-only summary.</p>`, 'info', 'info'),
    section('Tier routing and fallback', html`<div class="tablewrap"><table><thead><tr><th scope="col">Tier</th><th scope="col">Models, tried in order (fallback goes down the list)</th><th scope="col">Agents</th><th scope="col">Reserved per call</th><th scope="col">Change</th></tr></thead><tbody>${tiers.map((t) => html`<tr><td data-label="Tier"><span class="strong">${humanize(t)}</span></td>
      <td data-label="Models">${t === 'rules' ? html`<span class="dim">No model: deterministic rules only</span>` : (routing[t] ?? []).length ? html`<ol class="st-route">${routing[t]!.map((c, i) => html`<li><span class="dim">${i === 0 ? 'First' : `Fallback ${i}`}</span> <code class="tag">${c.provider}/${c.model}</code> ${health.has(c.provider) ? badge(health.get(c.provider)!) : tone('muted', 'Health unknown')}</li>`)}</ol>` : tone('bad', 'No route configured')}</td>
      <td data-label="Agents">${ROLES.filter((r) => r.tier === t).length}</td><td data-label="Reserved per call">${money(TIER_ESTIMATE_CENTS[t] ?? 0)}</td>
      <td data-label="Change">${t === 'rules' ? html`<span class="dim">Fixed</span>` : manage(founder, `/workforce?tab=models-and-permissions&edit=tier:${t}#editor`, 'Change routing')}</td></tr>`)}</tbody></table></div>`, 'Order is risk first, then availability, then cost', { id: 'routing' }),
    section('Token cost and task success', usage.length ? table(usage, [['Model', (u) => html`<code class="tag">${u.provider ?? 'unknown'}/${u.model ?? 'unknown'}</code>`], ['Runs', (u) => n(u.runs)], ['Task success', (u) => html`${meter(u.runs ? u.ok / u.runs : 0, 'Runs that succeeded')} ${Math.round(u.ok / Math.max(1, u.runs) * 100)}% <span class="dim">(${u.ok} of ${u.runs})</span>`], ['Tokens in', (u) => n(u.tin)], ['Tokens out', (u) => n(u.tout)], ['Cost', (u) => money(u.cents)], ['Per run', (u) => money(Math.round(u.cents / Math.max(1, u.runs)))]], '', 'num') : panelState('empty', { detail: 'No finished model run in the last 30 days.' }), 'Last 30 days, from recorded runs', { id: 'usage' }),
    section('Provider health', html`<p class="dim">Live provider status and worker capacity are on <a href="/workforce?tab=capacity">AI workforce: Capacity</a>.</p>`, '', { id: 'health' }));
}

// ---------------------------------------------------------------- Integrations

async function integrationsTab(sql: Sql, s: Session): Promise<Raw> {
  const ints = await loadIntegrations(sql); const founder = s.role === 'founder';
  const card = (i: Integ) => html`<li class="int-card" id="int-${i.id}"><div class="int-main"><p><span class="strong">${label(i.id)}</span> ${badge(i.paused ? 'paused' : i.status)} <span class="dim">${i.provider} · ${i.environment}</span></p>
      ${i.status === 'failing' && i.last_error ? html`<p class="int-error">${icon('alert')}${i.last_error}</p>` : ''}
      ${i.next_action && !i.cursor.founderConfirmation ? html`<p class="int-next">${icon('arrowRight')}${i.next_action}</p>` : ''}
      <dl class="facts"><div><dt>Last sync</dt><dd>${i.cursor.founderConfirmation ? html`Confirmed by founder: ${i.cursor.founderConfirmation.note}` : i.last_success_at ? html`${time(i.last_success_at)}` : 'Never succeeded'}</dd></div>
        <div><dt>Supplies</dt><dd>${i.scopes.length ? html`<span class="tags">${i.scopes.map((x) => html`<code class="tag">${x}</code>`)}</span>` : html`<span class="dim">No scopes recorded for this integration</span>`}</dd></div>
        <div><dt>Owner</dt><dd>${humanize(i.failure_owner)}</dd></div></dl>
      <details class="source"><summary>${icon('chevronRight')}Technical details</summary><dl class="facts"><div><dt>Id</dt><dd>${idChip(i.id, i.id)}</dd></div><div><dt>Secret</dt><dd>${i.secret_ref ? html`<code>${i.secret_ref}</code> (name only; the value never appears here)` : 'None'}</dd></div>${i.renewal_date ? html`<div><dt>Renews</dt><dd>${new Date(i.renewal_date).toISOString().slice(0, 10)}</dd></div>` : ''}</dl></details></div>
      ${founder ? html`<div class="action-row">${(['uptime-monitor', 'trigger-dev', 'hosted-worker'].includes(i.id)) ? (i.cursor.founderConfirmation
        ? form(s, `/integrations/${i.id}/clear`, '', 'Clear', 'btn-sm', { confirm: `Clear the founder confirmation for ${i.id}?` })
        : form(s, `/integrations/${i.id}/confirm`, html`<label class="field"><span>Set-up note</span><input name="note" required maxlength="300" placeholder="Uptime Kuma watches /ready"></label>`, 'Mark as set up', 'btn-sm')) : ''}
        ${form(s, `/integrations/${i.id}/${i.paused ? 'resume' : 'pause'}`, '', i.paused ? 'Resume' : 'Pause', 'btn-sm', { confirm: i.paused ? `Resume ${i.id}?` : `Pause ${i.id}? Ops stops calling it until resumed.` })}</div>` : ''}</li>`;
  const groups: [string, string, Integ[]][] = [['Needs attention', 'failing', ints.filter((i) => intState(i) === 'failing')], ['Connected', 'connected', ints.filter((i) => intState(i) === 'connected')], ['Paused', 'paused', ints.filter((i) => intState(i) === 'paused')], ['Not configured', 'not_configured', ints.filter((i) => intState(i) === 'not_configured')]];
  return pageWrap(
    stateStrip(groups.map(([n, , g]) => [n, g.length])),
    section('Integrations', html`${groups.filter(([, , g]) => g.length).map(([name, , g]) => html`<div class="group"><h3 class="group-head">${name} <span class="n">${g.length}</span></h3><ul class="plain st-cards">${g.map(card)}</ul></div>`)}
      <p class="hint">Permission-limited: <span class="dim">Awaiting backend. The system records scopes, not whether a granted scope is narrower than needed.</span></p>`, `${groups[1]![2].length} of ${ints.length} connected${groups[0]![2].length ? ` · ${groups[0]![2].length} failing` : ''}`, { id: 'integrations' }));
}
const stateStrip = (items: [string, number][]) => html`<ul class="st-strip">${items.map(([n, v]) => html`<li><span class="st-strip-n">${v}</span><span class="dim">${n}</span></li>`)}</ul>`;

// ---------------------------------------------------------------- Budgets & Limits

const WINDOW_LABEL: Record<string, string> = { perHour: 'Per hour', perDay: 'Per day', perWeek: 'Per week' };
function limitsBody(s: Session, pols: { name: string; status: string; limits: Record<string, number>; tools: string[] }[], ov: Record<string, Record<string, number>>, founder: boolean): Raw {
  if (!pols.length) return html`<p class="dim">No policy carries a rate limit.</p>`;
  const inputs = pols.map((p) => html`<tr><td><strong>${humanize(p.name.replace(/-/g, ' '))}</strong>${p.status === 'proposed' ? html` <span class="pill t-muted">Not yet approved</span>` : ''}<br><span class="dim">${p.tools.join(', ')}</span></td>
    ${LIMIT_WINDOWS.map(([k]) => html`<td>${p.limits[k] == null ? html`<span class="dim">—</span>` : founder ? html`<input name="lim|${p.name}|${k}" type="number" min="1" max="100000" value="${ov[p.name]?.[k] ?? p.limits[k]}" aria-label="${humanize(p.name.replace(/-/g, ' '))} ${WINDOW_LABEL[k]}">${ov[p.name]?.[k] != null ? html`<div class="dim">Policy default ${p.limits[k]}</div>` : ''}` : html`${ov[p.name]?.[k] ?? p.limits[k]}`}</td>`)}</tr>`);
  const grid = html`<table class="tbl"><thead><tr><th>Action</th>${LIMIT_WINDOWS.map(([k]) => html`<th>${WINDOW_LABEL[k]}</th>`)}</tr></thead><tbody>${inputs}</tbody></table>`;
  return html`<p>When an action reaches its limit, the task waits. Raise the number and save: tasks held by a limit start again straight away, with no redeploy. Set a number back to the policy default to undo.</p>
    ${founder ? form(s, '/settings/limits', grid, 'Save limits', 'primary', { confirm: 'Save these limits? Held tasks restart now.' }) : grid}`;
}

async function budgetsTab(sql: Sql, s: Session): Promise<Raw> {
  const founder = s.role === 'founder';
  const { total, concurrency, budgets, spent } = await budgetFacts(sql);
  const materiality = await getSetting<number | null>(sql, 'finance.materiality_cents', null);
  const [pol] = await sql<{ limits: Record<string, number> }[]>`SELECT limits FROM policies WHERE name = 'ai-budget' AND status = 'active' ORDER BY version DESC LIMIT 1`;
  const lim = pol?.limits ?? { warnAt: 0.7, reduceAt: 0.85, pauseAt: 1 };
  const perAgent = await sql<{ role: string; runs: number; cents: number }[]>`SELECT w.role, count(*)::int runs, COALESCE(sum(r.cost_cents), 0)::int cents FROM runs r JOIN work_orders w ON w.id = r.work_order_id WHERE r.started_at > now() - interval '30 days' GROUP BY w.role HAVING sum(r.cost_cents) > 0 ORDER BY cents DESC LIMIT 10`;
  const limitPolicies = await sql<{ name: string; status: string; limits: Record<string, number>; tools: string[] }[]>`SELECT DISTINCT ON (name) name, status, limits, tools FROM policies WHERE status IN ('active','proposed') AND (limits ? 'perHour' OR limits ? 'perDay' OR limits ? 'perWeek') ORDER BY name, version DESC`;
  const overrides = await getSetting<Record<string, Record<string, number>>>(sql, LIMIT_OVERRIDES, {});
  const trend = miniBars(await spendByDay(sql, 14), (v) => money(v), 'AI spend per day, last 14 days');
  const pct = (b: { actualCents: number; reservedCents: number; capCents: number }) => b.capCents ? (b.actualCents + b.reservedCents) / b.capCents : 0;
  return pageWrap(
    section('Company budget', html`<p>Monthly AI budget <strong>${money(total)}</strong>; ${money(spent)} used or reserved this month. ${meter(total ? spent / Number(total) : 0, 'Monthly budget used')} <span class="dim">Department caps scale with it; reliability, security and knowledge share a 10% reserve.</span></p>
      ${founder ? html`<div class="action-row">${form(s, '/settings/budget', html`<label class="field"><span>Monthly AI budget, AUD</span><input name="dollars" type="number" min="0" step="1" value="${Math.round(Number(total) / 100)}"></label>`, 'Save budget', '', { confirm: 'Change the monthly AI budget? Department caps scale with it.' })}</div>` : ''}`, budgets[0] ? `Period ${budgets[0].period}` : '', { id: 'budgets' }),
    section('Department allocation', table(budgets, [['Department', (b) => html`${deptDot(b.department)}${deptName(b.department)}`], ['Used', (b) => html`${meter(pct(b), `${deptName(b.department)} budget used`)} ${b.capCents ? `${Math.round(pct(b) * 100)}%` : '—'}`], ['Spent', (b) => money(b.actualCents)], ['Reserved', (b) => money(b.reservedCents)], ['Cap', (b) => money(b.capCents)], ['Level', (b) => b.level === 'ok' ? html`<span class="dim">Normal</span>` : badge(b.level)]], '', 'num budgets'), 'Cap is the department share of the monthly budget', { id: 'allocation' }),
    section('Action limits', limitsBody(s, limitPolicies, overrides, founder), 'How many times an action may run per hour, day or week', { id: 'action-limits' }),
    section('Per-agent cost limits', html`${awaiting('Per-agent limits', 'No per-agent cost limit is recorded or enforced; limits apply per department. Actual spend per agent is shown instead.')}
      ${perAgent.length ? table(perAgent, [['Agent', (r) => ROLES.find((x) => x.id === r.role)?.title ?? r.role], ['Runs', (r) => r.runs], ['Spent, last 30 days', (r) => money(r.cents)]], '', 'num') : ''}`, 'Top spenders, actual only', { id: 'per-agent' }),
    section('Usage trend', trend ? html`${trend}<p class="dim">Daily AI spend over 14 days, zero baseline.</p>` : panelState('empty', { detail: 'Fewer than two days with recorded spend, so no trend is drawn.' }), '', { id: 'trend' }),
    section('Approval thresholds and limits', html`<dl class="facts"><div><dt>Warn at</dt><dd>${Math.round((lim.warnAt ?? 0.7) * 100)}% of a department cap</dd></div><div><dt>Defer non-urgent scheduled work at</dt><dd>${Math.round((lim.reduceAt ?? 0.85) * 100)}%</dd></div><div><dt>Stop new spending at</dt><dd>${Math.round((lim.pauseAt ?? 1) * 100)}%</dd></div>
        <div><dt>Coding tasks at once</dt><dd>${concurrency}</dd></div><div><dt>Finance materiality</dt><dd>${materiality == null ? 'Not set: every reconciliation difference escalates' : `Differences under ${money(materiality)} do not escalate`}</dd></div></dl>
      ${founder ? html`<div class="action-row">${form(s, '/settings/concurrency', html`<label class="field"><span>Coding tasks at once (1 to 4)</span><input name="n" type="number" min="1" max="4" value="${concurrency}"></label>`, 'Save')}
        ${form(s, '/finance/materiality', html`<label class="field"><span>Materiality threshold, AUD (blank escalates every difference)</span><input name="dollars" type="number" min="0" step="0.01" value="${materiality == null ? '' : (materiality / 100).toFixed(2)}"></label>`, 'Save threshold')}</div>` : ''}
      <p class="hint">Thresholds come from the active <code>ai-budget</code> policy${pol ? '' : ' (none is active, so defaults apply)'}; changing them is a policy approval.</p>`, '', { id: 'materiality' }));
}

// ---------------------------------------------------------------- Policies

const KIND: Record<string, [string, string]> = { observe: ['Observe only', 'Agents may read and report, nothing more.'], draft: ['Draft for approval', 'Agents prepare work; a person approves before it takes effect.'], execute: ['Act on their own', 'Agents carry the action out without asking, within the limits.'], exception: ['Exceptions', 'One-off rules for a named situation.'] };
async function policiesTab(sql: Sql, s: Session): Promise<Raw> {
  const all = await loadPolicies(sql);
  const names = [...new Set(all.map((p) => p.name))];
  const current = names.map((n) => { const v = all.filter((p) => p.name === n); return v.find((p) => p.status === 'active') ?? v[0]!; });
  const card = (p: Pol) => { const hist = all.filter((x) => x.name === p.name);
    return html`<article class="st-policy" id="policy-${p.name}"><header><h3>${label(p.name)} <span class="dim">v${p.version}</span></h3>${badge(p.status)}</header>
      ${p.rationale ? html`<p class="dim">${p.rationale}</p>` : ''}
      <dl class="facts"><div><dt>Scope</dt><dd>${p.departments.map((d) => d === '*' ? 'Every department' : deptName(d)).join(', ')} · ${p.environments.join(', ')}</dd></div>
        <div><dt>Permitted</dt><dd>${p.tools.length ? html`<span class="tags">${p.tools.map((t) => html`<code class="tag">${t}</code>`)}</span>` : html`<span class="dim">No tools listed</span>`}</dd></div>
        <div><dt>Restrictions</dt><dd>${Object.keys(p.limits ?? {}).length || p.required_evidence.length ? html`${Object.entries(p.limits ?? {}).map(([k, v]) => html`<span class="pill t-muted">${humanize(k.replace(/([A-Z])/g, ' $1').toLowerCase())}: ${typeof v === 'object' ? JSON.stringify(v) : String(v)}</span> `)}${p.required_evidence.length ? html`<span class="pill t-info">Evidence: ${p.required_evidence.join(', ')}</span>` : ''}` : html`<span class="dim">None recorded</span>`}</dd></div>
        <div><dt>Approved</dt><dd>${p.approved_by ? html`${p.approved_by} · ${time(p.effective_from)}` : html`<span class="dim">Not approved</span>`}</dd></div></dl>
      <details class="source"><summary>${icon('chevronRight')}Revision history (${hist.length})</summary><ul class="st-list">${hist.map((h) => html`<li>v${h.version} ${badge(h.status)} <span class="dim">${h.approved_by ? `approved by ${h.approved_by} ` : 'proposed '}${time(h.effective_from ?? h.created_at)}</span></li>`)}</ul></details>
      <p><a href="/policies/${p.id}/simulate">Replay recent tool calls against this policy</a></p>${retireButton(s, p)}</article>`; };
  const groups = Object.keys(KIND).map((k) => [k, current.filter((p) => p.autonomy === k)] as const).filter(([, g]) => g.length);
  return pageWrap(groups.length ? groups.map(([k, g]) => section(KIND[k]![0], html`<p class="dim">${KIND[k]![1]}</p><div class="st-policies">${g.map(card)}</div>`, plural(g.length, 'policy', 'policies'), { id: k === 'observe' ? 'policies' : `policies-${k}` })) : section('Policies', emptyState('No policies recorded.'), '', { id: 'policies' }),
    callout(html`<p>Proposed policies are approved on <a href="/attention?tab=approvals">Approvals</a>. Open a policy to replay recent tool calls against it before activating.</p>`, 'info', 'info'));
}

// ---------------------------------------------------------------- Schedules

const hid = (o: Record<string, string>) => raw(Object.entries(o).map(([k, v]) => `<input type="hidden" name="${k}" value="${v.replace(/"/g, '&quot;')}">`).join(''));
const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

/** Pause, disable and reschedule per schedule (POST /workforce/schedule: founder, CSRF, idempotency key, audit, revert under Recent changes). */
async function schedulesTab(sql: Sql, s: Session, q: Q = {}): Promise<Raw> {
  const scheds = await loadSchedules(sql);
  const founder = s.role === 'founder';
  const changes = await recentChanges(sql, ['schedule']);
  const act = (x: Sched, op: string, label: string, confirm: string, danger = false) => form(s, '/workforce/schedule', hid({ id: x.id, op, base: schedDigest({ paused: x.paused, enabled: x.enabled, cadence: x.cadence }), idem: randomUUID() }), label, 'btn-sm', { danger, confirm });
  const resched = (x: Sched) => html`<details class="st-resched"><summary class="btn btn-sm">Reschedule</summary>${form(s, '/workforce/schedule', html`${hid({ id: x.id, op: 'reschedule', base: schedDigest({ paused: x.paused, enabled: x.enabled, cadence: x.cadence }), idem: randomUUID() })}
      <label class="field field-inline"><span>Runs</span><select name="kind"><option value="every">Every N minutes</option><option value="daily">Daily</option><option value="weekly">Weekly</option><option value="monthly">Monthly</option><option value="quarterly">Quarterly</option></select></label>
      <label class="field field-inline"><span>Minutes (every)</span><input name="minutes" inputmode="numeric" size="5" placeholder="15"></label>
      <label class="field field-inline"><span>Weekday (weekly)</span><select name="day">${WEEKDAYS.map((d, i) => html`<option value="${i + 1}">${d}</option>`)}</select></label>
      <label class="field field-inline"><span>Day of month (monthly, quarterly: 1 to 28)</span><input name="dom" inputmode="numeric" size="3" placeholder="3"></label>
      <label class="field field-inline"><span>Time (Sydney)</span><input name="time" type="time" value="09:00"></label>`, 'Reschedule', 'btn-sm', { confirm: `Change when ${workflowName(x.workflow)} runs (now: ${cadence(x.cadence)}, Sydney time)? It applies from the next scheduler tick. The default stays in code, and Revert under Recent changes restores this one.` })}</details>`;
  return pageWrap(section('Schedules', html`${outcome(q)}${table(scheds, [['Schedule', (x) => html`<span class="strong">${workflowName(x.workflow)}</span><div class="dim">${deptName(x.department)}</div>`], ['Runs', (x) => html`${cadence(x.cadence)}${x.overridden ? html` <span class="pill t-info">Rescheduled</span>` : ''}`],
      ['Next run', (x) => !x.enabled ? html`<span class="pill t-muted">Disabled</span>` : x.paused ? html`<span class="pill t-warn">${icon('pause')}Paused</span> <span class="dim">nothing runs until resumed</span>` : x.next_run_at ? html`${time(x.next_run_at)} <span class="dim">${sydney(x.next_run_at)}</span>` : html`<span class="dim">Not planned yet</span>`],
      ['Last outcome', (x) => x.last_run_at ? html`${x.last_result ? badge(x.last_result) : ''} ${time(x.last_run_at)}` : html`<span class="dim">Never run</span>`],
      ['If still running', (x) => x.overlap === 'skip' ? 'Skip this run' : humanize(x.overlap)],
      ['Control', (x) => founder ? html`<div class="row-actions">${x.enabled ? (x.paused ? act(x, 'resume', 'Resume', `Resume ${workflowName(x.workflow)}? It runs again from the next due time.`) : act(x, 'pause', 'Pause', `Pause ${workflowName(x.workflow)}? Nothing is enqueued while it is paused; the current period runs once after you resume. Work already running is not cancelled.`)) : ''}
        ${act(x, x.enabled ? 'disable' : 'enable', x.enabled ? 'Disable' : 'Enable', x.enabled ? `Disable ${workflowName(x.workflow)}? It stops running until you enable it again. Use Pause for a temporary stop.` : `Enable ${workflowName(x.workflow)}? It runs again from the next due time.`, x.enabled)}${resched(x)}</div>` : html`<span class="dim">Founder only</span>`]], 'No schedules.')}
    <p class="dim">Pause is temporary and keeps the schedule enabled; Disable is longer term. Both leave work already running alone. Everything at once is under Emergency Controls.</p>`, `${SCHEDULES.length} defined · Sydney time`, { id: 'schedules' }),
    founder ? section('Recent schedule changes', changesTable(s, changes, 'schedules'), 'Newest first', { id: 'schedule-changes' }) : '');
}


// ---------------------------------------------------------------- Emergency Controls

async function emergency(sql: Sql, s: Session): Promise<Raw> {
  const founder = s.role === 'founder';
  const restrictedRoles = (await sql<{ id: string }[]>`SELECT id FROM roles WHERE restricted ORDER BY id`).map((r) => r.id);
  const paused = await getSetting(sql, 'pause.global', false);
  const depts = new Map((await sql<{ id: string; paused: boolean }[]>`SELECT id, paused FROM departments`).map((d) => [d.id, d.paused]));
  const ints = await loadIntegrations(sql);
  const [run] = await sql<{ running: number; cancelling: number; queued: number }[]>`SELECT count(*) FILTER (WHERE status = 'leased')::int running, count(*) FILTER (WHERE status = 'leased' AND cancel_requested)::int cancelling, count(*) FILTER (WHERE status = 'queued')::int queued FROM work_orders`;
  const [pr] = await sql<{ n: number }[]>`SELECT count(*)::int n FROM roles WHERE paused`;
  return pageWrap(
    callout(html`<p>Four separate controls. Pausing stops new work and also asks running work to cancel; there is no stop-without-pause. Monitoring and the emergency channel always stay on.</p>`, 'info', 'info'),
    section('1. Pause new work', html`<div class="emergency ${paused ? 'is-paused' : ''}"><div><p>${statePill(paused ? 'paused' : 'working')} <strong>${paused ? 'Everything is paused.' : 'The company is running.'}</strong></p><p class="dim">Pausing stops new claims and blocks side effects; running work receives cancellation. ${plural(run?.queued ?? 0, 'work order')} queued stay kept.</p></div>
        ${founder ? form(s, paused ? '/pause/global/off' : '/pause/global/on', '', paused ? 'Resume everything' : 'Pause everything', paused ? 'primary' : '', { danger: !paused, icon: paused ? 'play' : 'pause', confirm: paused ? 'Resume every department? Workers start claiming work again.' : 'Pause the whole company? No new work is claimed, side effects are blocked and running work receives cancellation. Monitoring stays on.' }) : ''}</div>
      <h3 class="group-head">By department <span class="n">${[...depts.values()].filter(Boolean).length} paused</span></h3>
      ${table(DEPARTMENTS, [['Department', (d) => html`${deptDot(d.id)}${deptName(d.id)}`], ['State', (d) => statePill(depts.get(d.id) ? 'paused' : 'working')],
        ['Control', (d) => founder ? (depts.get(d.id) ? form(s, `/departments/${d.id}/resume`, '', 'Resume', 'btn-sm', { confirm: `Resume ${d.name}?` }) : form(s, `/departments/${d.id}/pause`, '', 'Pause', 'btn-sm', { danger: true, confirm: `Pause ${d.name}? Its queued work is kept and its running work receives cancellation.` })) : html`<span class="dim">Founder only</span>`]], '', 'dense')}
      <p class="hint">${plural(pr?.n ?? 0, 'role')} paused individually. Pause or resume one agent on <a href="/workforce?tab=models-and-permissions#permissions">AI workforce: Models & Permissions</a>.</p>`, '', { id: 'emergency' }),
    section('2. Stop active executions', html`<p>${plural(run?.running ?? 0, 'work order')} running now${run?.cancelling ? `, ${run.cancelling} already asked to cancel` : ''}.</p>${awaiting('Stop without pausing', 'Running work is cancelled only as part of a pause (company or department). A separate stop control is not built.')}`, '', { id: 'stop' }),
    section('3. Disable sensitive integrations', ints.length ? table(ints, [['Integration', (i) => html`<span class="strong">${label(i.id)}</span> <span class="dim">${i.provider}</span>`], ['State', (i) => badge(i.paused ? 'paused' : i.status)],
      ['Control', (i) => founder ? form(s, `/integrations/${i.id}/${i.paused ? 'resume' : 'pause'}`, '', i.paused ? 'Resume' : 'Pause', 'btn-sm', { danger: !i.paused, confirm: i.paused ? `Resume ${i.id}?` : `Pause ${i.id}? Ops stops calling it until resumed.` }) : html`<span class="dim">Founder only</span>`]], '', 'dense') : emptyState('No integrations.'), 'Pausing stops all calls to it', { id: 'disable-integrations' }),
    section('4. Restricted mode', html`${restrictedRoles.length ? html`<p>${plural(restrictedRoles.length, 'role')} in restricted (read-only) mode: ${restrictedRoles.map((r) => roleTitle(r)).join(', ')}.</p>` : html`<p class="dim">No role is in restricted mode.</p>`}<p class="dim">Restricted mode is per role: the tool gateway keeps read tools only and refuses every write, send or deploy tool whatever a policy says. <a href="/workforce?tab=models-and-permissions#controls">Turn it on or off in Workforce, Role controls</a>.</p>`, '', { id: 'restricted' }));
}

// ---------------------------------------------------------------- page

export async function settingsPage(sql: Sql, s: Session, q: Q = {}): Promise<PageOut> {
  const tab = settingsTabOf(q.tab);
  const head = tabs('/settings', tab, SETTINGS_TABS, 'Settings categories');
  const content = tab === 'permissions' ? await permissions(sql, s, q) : tab === 'ai-models' ? await aiModels(sql, s) : tab === 'integrations' ? await integrationsTab(sql, s)
    : tab === 'budgets' ? await budgetsTab(sql, s) : tab === 'policies' ? await policiesTab(sql, s) : tab === 'schedules' ? await schedulesTab(sql, s, q) : tab === 'emergency' ? await emergency(sql, s) : await general(sql);
  return { subtitle: 'Company-wide controls · every change is audited.', body: html`${head}${content}` };
}
