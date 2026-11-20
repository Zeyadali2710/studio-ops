import type { DeptModule } from './types.ts';
import type { Sql } from '../db.ts';
import { listAssets, channelOverview, attributionSummary, listAudiences } from '../svc/growth.ts';
import { html, raw, section, kpi, stats, table, badge, emptyState, callout, meter, miniBars, humanize, time, plural, money, dollars, form, icon, ASSET_VERSION, inlineState, safePanel, shared, panelState } from '../ui.ts';

/**
 * Marketing workspace. Real data: campaigns, campaign_items (the content queue), integrations (channels), contacts (consent, lead source).
 * Also: creative_assets (approval state), audiences (size computed with consent and suppression), campaign_attribution (evidence-backed outcomes),
 * channel_connections/channel_metrics (provider-measured only; null until a provider is connected, never zero).
 */
const BASE = '/departments/growth';
const assets = html`<link rel="stylesheet" href="/assets/dept-growth.css?v=${ASSET_VERSION}">`;
const awaiting = (what: string) => inlineState('awaiting_backend', what);
const notConnected = (what: string) => inlineState('not_connected', what);

interface Camp { id: string; name: string; channel: string; status: string; approved_policy: string | null; weekly_post_cap: number; weekly_spend_cap_cents: number; spend_cents: number; goal: string; demo: boolean }
interface Item { id: string; campaign_id: string; scheduled_for: Date; content: string; claims_checked: boolean; state: string; reject_reason: string | null; cname: string; channel: string; cstatus: string }

/** Map the stored item state onto the editorial statuses. The mapping is derived, and the legend says how. */
type PS = 'draft' | 'pending' | 'scheduled' | 'published' | 'failed';
const PS_META: Record<PS, { label: string; tone: string; glyph: string; how: string }> = {
  draft: { label: 'Draft', tone: 'muted', glyph: 'list', how: 'scheduled, claims not yet checked' },
  pending: { label: 'Pending approval', tone: 'warn', glyph: 'hourglass', how: 'claims checked, campaign not yet approved, or flagged ambiguous' },
  scheduled: { label: 'Scheduled', tone: 'info', glyph: 'clock', how: 'claims checked and campaign approved or running' },
  published: { label: 'Published', tone: 'good', glyph: 'check', how: 'sent' },
  failed: { label: 'Failed', tone: 'bad', glyph: 'alert', how: 'failed or rejected by policy' },
};
function postStatus(i: Item): PS {
  if (i.state === 'sent') return 'published';
  if (i.state === 'failed' || i.state === 'rejected') return 'failed';
  if (i.state === 'ambiguous') return 'pending';
  if (!i.claims_checked) return 'draft';
  return ['approved', 'running'].includes(i.cstatus) ? 'scheduled' : 'pending';
}
const psPill = (p: PS) => html`<span class="pill t-${PS_META[p].tone}">${icon(PS_META[p].glyph)}${PS_META[p].label}</span>`;
const legend = () => html`<ul class="mk-legend" aria-label="Status legend">${(Object.keys(PS_META) as PS[]).map((p) => html`<li title="${PS_META[p].how}">${psPill(p)}</li>`)}</ul>`;

const dayKey = (d: Date | string) => new Date(d).toLocaleDateString('en-CA', { timeZone: 'Australia/Sydney' });
const addDays = (k: string, n: number) => new Date(Date.parse(k + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);
const mondayOf = (k: string) => addDays(k, -((new Date(k + 'T00:00:00Z').getUTCDay() + 6) % 7));
const hhmm = (d: Date) => new Date(d).toLocaleTimeString('en-AU', { timeZone: 'Australia/Sydney', hour: '2-digit', minute: '2-digit' });
const dlabel = (k: string, o: Intl.DateTimeFormatOptions) => new Date(k + 'T12:00:00Z').toLocaleDateString('en-AU', { timeZone: 'UTC', ...o });
const trunc = (s: string, n = 80) => s.length > n ? s.slice(0, n - 1) + '…' : s;

const loadCampaigns = (sql: Sql) => sql<Camp[]>`SELECT id, name, channel, status, approved_policy, weekly_post_cap, weekly_spend_cap_cents, spend_cents, goal, demo FROM campaigns ORDER BY created_at DESC`;
const loadItems = (sql: Sql, from?: string, to?: string) => sql<Item[]>`SELECT i.id, i.campaign_id, i.scheduled_for, i.content, i.claims_checked, i.state, i.reject_reason, c.name cname, c.channel, c.status cstatus
  FROM campaign_items i JOIN campaigns c ON c.id = i.campaign_id
  ${from && to ? sql`WHERE i.scheduled_for >= ${from}::date - 1 AND i.scheduled_for < ${to}::date + 2` : sql``} ORDER BY i.scheduled_for ASC LIMIT 400`;

const card = (i: Item) => { const p = postStatus(i); return html`<li class="mk-post mk-${p}"><span class="mk-post-top"><span class="mk-time">${hhmm(i.scheduled_for)}</span> ${psPill(p)}</span>
  <span class="mk-post-body">${trunc(i.content)}</span><span class="mk-post-meta"><span class="chip">${humanize(i.channel)}</span> <span class="dim">${trunc(i.cname, 28)}</span></span></li>`; };

/** Editorial calendar plus a list alternative. `compact` is the overview variant (current week, no controls). */
async function calendar(sql: Sql, q: Record<string, string | undefined>, compact: boolean, camps: Camp[]) {
  const month = !compact && q.view === 'month';
  const off = compact ? 0 : Math.max(-52, Math.min(52, parseInt(q.o ?? '0', 10) || 0));
  const camp = camps.find((c) => c.id === q.campaign)?.id;
  const today = dayKey(new Date());
  let days: string[]; let title: string;
  if (month) {
    const first = new Date(today + 'T00:00:00Z'); first.setUTCMonth(first.getUTCMonth() + off, 1);
    const fk = first.toISOString().slice(0, 10); const start = mondayOf(fk);
    days = Array.from({ length: 42 }, (_, n) => addDays(start, n)); title = dlabel(fk, { month: 'long', year: 'numeric' });
  } else { const start = addDays(mondayOf(today), off * 7); days = Array.from({ length: 7 }, (_, n) => addDays(start, n)); title = `${dlabel(days[0]!, { day: 'numeric', month: 'short' })} to ${dlabel(days[6]!, { day: 'numeric', month: 'short', year: 'numeric' })}`; }
  const items = (await loadItems(sql, days[0]!, days[days.length - 1]!)).filter((i) => (!camp || i.campaign_id === camp) && days.includes(dayKey(i.scheduled_for)));
  const url = (o: Record<string, string | number | undefined>) => `${BASE}?tab=calendar` + Object.entries({ view: month ? 'month' : 'week', o: off, campaign: camp, ...o }).filter(([, v]) => v !== undefined && v !== '' && v !== 0 || false).map(([k, v]) => `&${k}=${encodeURIComponent(String(v))}`).join('');
  const controls = compact ? '' : html`<div class="mk-controls">
    <nav class="seg" aria-label="Calendar range"><a href="${url({ o: off - 1 })}" aria-label="Previous ${month ? 'month' : 'week'}">${icon('arrowLeft')}</a><a href="${url({ o: undefined })}">Today</a><a href="${url({ o: off + 1 })}" aria-label="Next ${month ? 'month' : 'week'}">${icon('arrowRight')}</a></nav>
    <nav class="seg" aria-label="Calendar view"><a href="${url({ view: 'week', o: undefined })}" ${!month ? raw('aria-current="page"') : ''}>Week</a><a href="${url({ view: 'month', o: undefined })}" ${month ? raw('aria-current="page"') : ''}>Month</a></nav>
    <nav class="seg" aria-label="Campaign filter"><a href="${url({ campaign: undefined })}" ${!camp ? raw('aria-current="page"') : ''}>All campaigns</a>${camps.slice(0, 6).map((c) => html`<a href="${url({ campaign: c.id })}" ${camp === c.id ? raw('aria-current="page"') : ''}>${trunc(c.name, 22)}</a>`)}</nav></div>`;
  const grid = html`<ol class="mk-cal ${month ? 'is-month' : 'is-week'}" aria-label="Content calendar, ${title}">${days.map((k) => {
    const d = items.filter((i) => dayKey(i.scheduled_for) === k);
    return html`<li class="mk-day ${k === today ? 'is-today' : ''}" ${month && !k.startsWith(days[10]!.slice(0, 7)) ? raw('data-out="1"') : ''}><h3 class="mk-day-h"><span>${dlabel(k, { weekday: 'short' })}</span> <span class="num">${dlabel(k, { day: 'numeric' })}</span>${k === today ? html` <span class="sr">today</span>` : ''}</h3>
      ${d.length ? html`<ul class="mk-posts">${d.slice(0, month ? 2 : 6).map(card)}</ul>${d.length > (month ? 2 : 6) ? html`<p class="dim mk-more">+${d.length - (month ? 2 : 6)} more in list</p>` : ''}` : html`<p class="mk-none sr">No posts</p>`}</li>`; })}</ol>`;
  const list = items.length ? table(items, [['When', (i) => time(i.scheduled_for)], ['Status', (i) => psPill(postStatus(i))], ['Channel', (i) => humanize(i.channel)], ['Campaign', (i) => i.cname], ['Content', (i) => trunc(i.content, 120)]], 'No posts.') : '';
  return html`${controls}<p class="mk-range"><strong>${title}</strong> <span class="dim">· ${plural(items.length, 'post')} · Sydney time</span></p>
    ${items.length ? '' : emptyState('No content is scheduled in this range.', 'Content enters the queue when a marketing agent drafts it under an approved campaign.')}${grid}${legend()}
    ${list ? html`<details class="mk-list"><summary>${icon('chevronRight')}List view of the same ${plural(items.length, 'post')}</summary>${list}</details>` : ''}`;
}

const attention = (items: Item[]) => items.filter((i) => ['failed', 'pending', 'draft'].includes(postStatus(i)) && i.state !== 'sent').sort((a, b) => (postStatus(a) === 'failed' ? 0 : 1) - (postStatus(b) === 'failed' ? 0 : 1) || +a.scheduled_for - +b.scheduled_for);

async function pendingDecisions(sql: Sql) {
  return sql<{ id: string; title: string; expires_at: Date }[]>`SELECT id, title, expires_at FROM decisions WHERE status = 'pending' AND (title ILIKE '%campaign%' OR title ILIKE '%social%' OR title ILIKE '%post%' OR title ILIKE '%marketing%' OR kind = 'spend') ORDER BY expires_at LIMIT 6`;
}

async function overview(sql: Sql) {
  const campsQ = shared(() => loadCampaigns(sql)); const allQ = shared(() => loadItems(sql)); const decQ = shared(() => pendingDecisions(sql));
  const [tiles, cal, approvalP, progress, next] = await Promise.all([
    safePanel('Key figures', async () => { const [camps, all, dec] = await Promise.all([campsQ(), allQ(), decQ()]); const approval = all.filter((i) => postStatus(i) === 'pending');
      return stats(kpi('Campaigns live', camps.filter((c) => ['running', 'approved'].includes(c.status)).length, `${camps.length} in total`), kpi('Awaiting approval', approval.length + dec.length, 'Posts and decisions'), kpi('Published', all.filter((i) => i.state === 'sent').length, 'Posts sent, all time'), kpi('Failed or rejected', all.filter((i) => postStatus(i) === 'failed').length, 'Needs a look', all.some((i) => postStatus(i) === 'failed') ? 'bad' : '')); }, { id: 'mk-tiles' }),
    safePanel('Content calendar', async () => section('Content calendar', await calendar(sql, {}, true, await campsQ()), html`<a href="${BASE}?tab=calendar">Open calendar</a>`, { id: 'mk-cal', cls: 'mk-main' }), { id: 'mk-cal' }),
    // Decisions come from one table and queued posts from another: if the posts cannot be read, the decisions still show with a partial-data notice.
    safePanel('Approval queue', async () => { const dec = await decQ(); let approval: Item[] | null = null; try { approval = (await allQ()).filter((i) => postStatus(i) === 'pending'); } catch { /* shown as partial */ }
      return section('Approval queue', html`${dec.length ? html`<ul class="mk-q">${dec.map((d) => html`<li><a href="/decisions#${d.id}">${d.title}</a> <span class="dim">expires ${time(d.expires_at)}</span></li>`)}</ul>` : ''}
      ${approval === null ? panelState('partial', { detail: 'Queued posts could not be read, so only decisions are listed.' }) : ''}
      ${approval?.length ? html`<ul class="mk-q">${approval.slice(0, 5).map((i) => html`<li>${psPill('pending')} ${trunc(i.content, 60)} <span class="dim">${trunc(i.cname, 24)}</span></li>`)}</ul>` : ''}
      ${!dec.length && approval !== null && !approval.length ? emptyState('Nothing waits for approval.') : ''}`, `${dec.length + (approval?.length ?? 0)} waiting`, { id: 'mk-approval' }); }, { id: 'mk-approval' }),
    safePanel('Campaign progress', async () => { const [camps, all] = await Promise.all([campsQ(), allQ()]); const prog = camps.map((c) => { const it = all.filter((i) => i.campaign_id === c.id); return { c, total: it.length, sent: it.filter((i) => i.state === 'sent').length }; });
      return section('Campaign progress', prog.length ? html`<ul class="mk-q">${prog.slice(0, 5).map(({ c, total, sent }) => html`<li><span class="strong">${c.name}</span> ${badge(c.status)}<br>${meter(total ? sent / total : 0, `${c.name}: ${sent} of ${total} posts published`)} <span class="num dim">${sent} of ${plural(total, 'post')} published</span></li>`)}</ul>` : emptyState('No campaigns yet.'), '', { id: 'mk-progress' }); }, { id: 'mk-progress' }),
    safePanel('Needs attention next', async () => { const q = attention(await allQ());
      return section('Needs attention next', q.length ? html`<ul class="mk-q">${q.slice(0, 4).map((i) => html`<li>${psPill(postStatus(i))} ${trunc(i.content, 70)}<br><span class="dim">${trunc(i.cname, 26)} · ${time(i.scheduled_for)}${i.reject_reason ? ` · ${i.reject_reason}` : ''}</span></li>`)}</ul>` : emptyState('No content needs attention.'), '', { id: 'mk-next' }); }, { id: 'mk-next' }),
  ]);
  return html`${assets}
    ${tiles}
    <div class="mk-layout">${cal}<div class="mk-rail">
    ${approvalP}
    ${progress}
    ${next}</div></div>`;
}

const campaignsTab = async (sql: Sql) => html`${assets}${await safePanel('Campaigns', async () => {
  let partial = false; const soft = async <T>(p: PromiseLike<T>, d: unknown): Promise<T> => { try { return await p; } catch { partial = true; return d as T; } };
  const camps = await loadCampaigns(sql); const all = await loadItems(sql);
  const aud = new Map((await soft(sql<{ id: string; audience_id: string | null }[]>`SELECT id, audience_id FROM campaigns`, [])).map((r) => [r.id, r.audience_id])); const auds = await soft(listAudiences(sql), []); const attr = await soft(attributionSummary(sql), []);
  return section('Campaigns', html`${partial ? panelState('partial', { detail: 'Audience or outcome records could not be read, so those columns may be incomplete.' }) : ''}${table(camps, [
    ['Campaign', (c) => html`<span class="strong">${c.name}</span> ${c.demo ? html`<span class="chip chip-demo">Demo</span>` : ''}<br>${badge(c.status)}`],
    ['Objective', (c) => c.goal || html`<span class="dim">Not set</span>`],
    ['Audience', (c) => { const a = auds.find((x) => x.id === aud.get(c.id)); return a ? html`<span class="strong">${a.name}</span><br><span class="dim">${a.reachable == null ? `${humanize(a.channel)}: size unknown, no contact-level identity` : `${a.reachable} reachable of ${a.matching} matching (consent and opt-outs applied)`}</span>` : html`${humanize(c.channel)}<br><span class="dim">No audience defined</span>`; }],
    ['Budget', (c) => html`${meter(c.weekly_spend_cap_cents ? c.spend_cents / c.weekly_spend_cap_cents : 0, `${c.name}: spend against weekly cap`)} <span class="num">${money(c.spend_cents)}</span> <span class="dim">of ${dollars(c.weekly_spend_cap_cents)} weekly cap</span><br><span class="dim">${plural(c.weekly_post_cap, 'post')} per week cap</span>`],
    ['Outcomes', (c) => { const it = all.filter((i) => i.campaign_id === c.id); return html`<span class="num">${it.filter((i) => i.state === 'sent').length}</span> published · <span class="num">${it.filter((i) => postStatus(i) === 'failed').length}</span> failed<br>${(() => { const rows = attr.filter((r) => r.campaign_id === c.id); return rows.length ? html`${rows.map((r) => html`<span class="chip">${humanize(r.outcome)}: ${r.n}${r.method === 'self_reported' ? ' (self-reported)' : ''}</span> `)}` : html`<span class="dim">No attributed outcomes recorded</span>`; })()}`; }],
    ['Policy', (c) => c.approved_policy ? html`${icon('check')} ${humanize(c.approved_policy)}` : html`<span class="dim">No approved policy</span>`],
  ], 'No campaigns yet.')}`, 'Posting needs an approved campaign and the social-posting policy');
}, { id: 'mk-campaigns' })}`;

const studioTab = async (sql: Sql) => {
  const itemsQ = shared(() => loadItems(sql));
  const preview = (i: Item) => i.channel === 'email'
    ? html`<div class="mk-prev mk-prev-email" role="group" aria-label="Email preview"><p class="dim">Email · from the studio sender</p><p>${trunc(i.content, 220)}</p></div>`
    : html`<div class="mk-prev mk-prev-social" role="group" aria-label="${humanize(i.channel)} post preview"><p>${trunc(i.content, 220)}</p></div>`;
  return html`${assets}${callout('Drafts are created only under an approved campaign and integration policy. Nothing here publishes by itself.', 'info', 'info')}
    <div class="mk-two">${await safePanel('Drafts and review state', async () => { const items = await itemsQ(); const rows = [...items].reverse().slice(0, 24);
      return section('Drafts and review state', rows.length ? html`<ul class="mk-studio">${rows.map((i) => { const p = postStatus(i); return html`<li class="mk-studio-item">${preview(i)}<div class="mk-studio-side">${psPill(p)}<span class="chip">${humanize(i.channel)}</span><span class="dim">${trunc(i.cname, 30)}</span>
      <span class="dim">${i.claims_checked ? html`${icon('check')} Claims checked` : html`${icon('alert')} Claims not checked`}</span>${i.reject_reason ? html`<span class="dim">Reason: ${i.reject_reason}</span>` : ''}<span class="dim">${time(i.scheduled_for)}</span></div></li>`; })}</ul>` : emptyState('No drafts yet.', 'Marketing agents draft here once a campaign is approved.'), `${items.length} total`); }, { id: 'mk-drafts' })}
    ${await safePanel('Assets', async () => { const assetsList = await listAssets(sql);
      return section('Assets', assetsList.length ? table(assetsList, [['Asset', (a) => html`<span class="strong">${a.name}</span>${a.demo ? html` <span class="chip chip-demo">Demo</span>` : ''}<div class="dim">${humanize(a.kind)}${a.campaign ? ` · ${a.campaign}` : ''}</div>`], ['Approval', (a) => badge(a.approval_state)], ['Claims', (a) => a.claims_checked ? html`${icon('check')} Checked` : html`<span class="dim">Not checked</span>`], ['Decided by', (a) => a.decided_by ?? '—'], ['Stored', (a) => a.location ? html`<code>${a.location}</code>` : html`<span class="dim">No file stored yet</span>`]], 'No assets.') : emptyState('No creative assets recorded.', 'Approval records an editorial decision only; publishing still needs an approved campaign.'), plural(assetsList.length, 'asset')); }, { id: 'mk-assets' })}</div>`;
};

const channelsTab = async (sql: Sql, s: Parameters<typeof form>[0]) => {
  return html`${assets}${await safePanel('Channel connections', async () => {
  const ch = await sql<{ id: string; provider: string; environment: string; scopes: string[]; secret_ref: string | null; status: string; paused: boolean; last_success_at: Date | null; last_error: string | null; next_action: string | null }[]>`SELECT id, provider, environment, scopes, secret_ref, status, paused, last_success_at, last_error, next_action FROM integrations WHERE id IN ('social-channel','resend','search-console') ORDER BY id`;
  let analyticsFailed = false; const meas = await channelOverview(sql).catch(() => { analyticsFailed = true; return [] as Awaited<ReturnType<typeof channelOverview>>; });
  return section('Channel connections', html`${analyticsFailed ? panelState('partial', { detail: 'Channel analytics records could not be read; connection status below is from the integrations table.' }) : ''}<div class="mk-channels">${ch.map((c) => { const ok = c.status === 'ok' && !c.paused; const st = c.paused ? 'paused' : c.status;
    return html`<article class="mk-channel" aria-label="${c.provider}"><header><h3>${c.provider}</h3>${badge(st)}</header>
      <dl class="mk-dl"><dt>Environment</dt><dd>${humanize(c.environment)}</dd><dt>Permissions</dt><dd>${c.scopes.join(', ') || '—'}</dd><dt>Credential</dt><dd>${c.secret_ref ? html`<code>${c.secret_ref}</code> ${ok ? '' : html`<span class="dim">(environment variable name)</span>`}` : 'None needed'}</dd><dt>Last success</dt><dd>${time(c.last_success_at)}</dd></dl>
      ${c.last_error ? callout(c.last_error, 'bad', 'alert') : ''}${c.status === 'not_configured' ? html`<p>${notConnected(c.next_action ?? `Integration ${c.id}: connect the account and set ${c.secret_ref ?? 'the credential'}.`)}</p>` : c.next_action ? html`<p class="dim">${c.next_action}</p>` : ''}
      ${(() => { const m = meas.find((x) => x.channel === (c.id === 'resend' ? 'email' : c.id === 'search-console' ? 'search' : 'social')); return m && m.state !== 'connected' ? html`<p class="dim">Analytics: not connected. Needed: ${m.requiredCredential}</p>` : m ? html`<p class="dim">Analytics connected${m.metrics.length ? '' : ', nothing reported yet'}.</p>` : ''; })()}${c.status === 'not_configured' ? '' : form(s, `/integrations/${c.id}/${c.paused ? 'resume' : 'pause'}`, '', c.paused ? 'Resume' : 'Pause', '', { icon: c.paused ? 'play' : 'pause' })}</article>`; })}</div>${ch.length ? '' : emptyState('No marketing channels registered.')}`); }, { id: 'mk-channels' })}
    ${await safePanel('Email reach by consent', async () => { const [{ email_ok, email_blocked }] = await sql<{ email_ok: number; email_blocked: number }[]>`SELECT count(*) FILTER (WHERE NOT suppressed AND consent_basis IN ('express','inferred'))::int email_ok, count(*) FILTER (WHERE suppressed OR consent_basis IS NULL OR consent_basis = 'none')::int email_blocked FROM contacts`;
      return section('Email reach by consent', html`<p><span class="num strong">${email_ok}</span> contacts can receive email (express or inferred consent, not suppressed). <span class="num strong">${email_blocked}</span> cannot (no consent recorded, or suppressed). Channel-specific posting limits (format, length, rate) are ${awaiting('not recorded per channel')}</p>`); }, { id: 'mk-email-reach' })}`;
};

const analyticsTab = async (sql: Sql) => {
  const itemsQ = shared(() => loadItems(sql));
  const metric = (ch: Awaited<ReturnType<typeof channelOverview>>, l: string, key: string, what: string) => { const vals = ch.filter((c) => c.state === 'connected').flatMap((c) => c.metrics.filter((m) => m.metric === key && m.value != null)); const v = vals.length ? vals.reduce((a, m) => a + (m.value ?? 0), 0) : null; return kpi(l, v == null ? notConnected(what) : v.toLocaleString('en-AU'), v == null ? '' : 'Latest reported period per channel, as the provider measured it'); };
  return html`${assets}${callout('Reach, impressions, views and engagement are different measures and are never added together or shown as equivalents. A measure with no connected provider shows Not connected, never zero.', 'info', 'info')}
    ${await safePanel('Key figures', async () => { const [all, ch, attr] = await Promise.all([itemsQ(), channelOverview(sql), attributionSummary(sql)]); const sent = all.filter((i) => i.state === 'sent'); const attrN = attr.reduce((a, r) => a + r.n, 0); const attrTracked = attr.filter((r) => r.method !== 'self_reported').reduce((a, r) => a + r.n, 0);
      return stats(kpi('Posts published', sent.length, 'Counted by the system when sent'), metric(ch, 'Reach', 'reach', 'Needs a connected channel analytics account (see Channels). Unique accounts.'), metric(ch, 'Impressions', 'impressions', 'Needs a connected channel analytics account. Times shown.'), metric(ch, 'Engagement', 'engagement', 'Needs a connected channel analytics account. Likes, replies, clicks.'), kpi('Attributed outcomes', attrN ? attrN : html`<span class="pill t-muted">None recorded</span>`, attrN ? `${attrTracked} with tracked evidence, ${attrN - attrTracked} self-reported` : 'Recorded with a method and evidence; none yet')); }, { id: 'mk-an-tiles' })}
    ${await safePanel('Posts published per week', async () => { const sent = (await itemsQ()).filter((i) => i.state === 'sent');
      const weeks = Array.from({ length: 6 }, (_, n) => { const k = addDays(mondayOf(dayKey(new Date())), (n - 5) * 7); return { label: `Week of ${dlabel(k, { day: 'numeric', month: 'short' })}`, value: sent.filter((i) => { const d = dayKey(i.scheduled_for); return d >= k && d < addDays(k, 7); }).length }; });
      return section('Posts published per week', miniBars(weeks, String, 'Posts published per week') || emptyState('Not enough published posts to show a trend.'), 'Measured by this system; not audience reach'); }, { id: 'mk-an-weekly' })}
    ${await safePanel('Salon leads by recorded source', async () => { const src = await sql<{ source: string; n: number }[]>`SELECT source, count(*)::int n FROM contacts WHERE kind = 'salon' GROUP BY source ORDER BY n DESC LIMIT 8`;
      return section('Salon leads by recorded source', src.length ? table(src, [['Source', (r) => humanize(r.source)], ['Salons', (r) => r.n]]) : emptyState('No salon leads yet.'), 'Source as entered on the contact; not campaign attribution'); }, { id: 'mk-an-leads' })}
    ${section('Limitations', html`<ul class="mk-lim"><li>Lead source is a free-text label, not proof a campaign caused the lead.</li><li>Spend comes from the campaign record, not from the ad platform.</li><li>Only Search Console (clicks and impressions) can report measured values, and only once its key works; other channels are unavailable rather than zero.</li></ul>`)}`;
};

export const dept: DeptModule = {
  overview: async (sql) => overview(sql),
  tab: async (sql, s, slug, q) => {
    switch (slug) {
      case 'calendar': return html`${assets}${await safePanel('Content calendar', async () => section('Content calendar', await calendar(sql, q, false, await loadCampaigns(sql)), 'Governed by campaign approval', { id: 'mk-cal', cls: 'mk-main' }), { id: 'mk-cal' })}`;
      case 'campaigns': return campaignsTab(sql);
      case 'content-studio': return studioTab(sql);
      case 'channels': return channelsTab(sql, s);
      case 'analytics': return analyticsTab(sql);
      default: return null;
    }
  },
};
