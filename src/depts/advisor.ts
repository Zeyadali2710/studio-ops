/**
 * Advisor tab (every department): the persistent department conversation, suggested questions built from live state,
 * the records the advisor can cite, and recent proposed actions. Real rows only; restricted case titles are masked for
 * non-founders. Individual agents take no direct messages: conversation goes to the department advisor.
 */
import type { Sql } from '../db.ts';
import type { Session } from '../auth.ts';
import { html, section, table, badge, time, humanize, emptyState, type Raw } from '../ui.ts';
import { DEPARTMENTS } from '../org.ts';
import { chatPanel } from '../dashboard.ts';
import { parseRef, recordFacts } from '../advisor.ts';

type CaseRow = { id: string; title: string; kind: string; sensitivity: string; status?: string; closed_at?: Date | null };

export async function renderAdvisor(sql: Sql, s: Session, deptId: string, q: Record<string, string | undefined> = {}): Promise<Raw> {
  const d = DEPARTMENTS.find((x) => x.id === deptId)!;
  const mask = (c: CaseRow) => c.sensitivity === 'restricted' && s.role !== 'founder' ? `Restricted ${humanize(c.kind).toLowerCase()} case` : c.title;
  const blockers = await sql<CaseRow[]>`SELECT id, title, kind, sensitivity, status FROM cases WHERE department = ${deptId} AND closed_at IS NULL AND status IN ('blocked','escalated','needs_scope','release_held') ORDER BY created_at LIMIT 5`;
  const openWork = await sql<CaseRow[]>`SELECT id, title, kind, sensitivity, status FROM cases WHERE department = ${deptId} AND closed_at IS NULL AND status NOT IN ('blocked','escalated','needs_scope','release_held') ORDER BY created_at DESC LIMIT 5`;
  const decisions = await sql<{ id: string; title: string }[]>`SELECT d.id, d.title FROM decisions d LEFT JOIN cases c ON c.id = d.case_id WHERE d.status = 'pending' AND (c.department = ${deptId} OR (c.id IS NULL AND ${deptId} = 'executive')) ORDER BY d.created_at LIMIT 5`;
  const outcomes = await sql<CaseRow[]>`SELECT id, title, kind, sensitivity, closed_at FROM cases WHERE department = ${deptId} AND closed_at IS NOT NULL ORDER BY closed_at DESC LIMIT 5`;
  const [spend] = await sql<{ n: number }[]>`SELECT count(*)::int n FROM runs r JOIN work_orders w ON w.id = r.work_order_id WHERE w.department = ${deptId} AND r.started_at > now() - interval '14 days' AND r.cost_cents > 0`;
  const proposals = await sql<{ id: string; at: Date; command: { op: string; target: string; effect: string; state: string } }[]>`SELECT id, at, command FROM chat_messages WHERE department = ${deptId} AND command IS NOT NULL ORDER BY id DESC LIMIT 8`;

  const questions = [
    ...blockers.slice(0, 2).map((b) => `What is blocking ${mask(b)}?`),
    ...decisions.slice(0, 2).map((x) => `What happens if I approve "${x.title}"?`),
    ...(spend?.n ? ['What changed in spend this week?'] : []),
    ...(blockers.length || decisions.length ? ['What are the priorities for next week?'] : []),
  ].slice(0, 5);

  const ref = parseRef(q.ref);
  const refFacts = ref ? await recordFacts(sql, ref, s.role) : null;
  const panel = await chatPanel(sql, s, d, html`<a class="meta" href="/conversations?d=${deptId}">All conversations</a>`, { ref: refFacts ? `${ref!.kind}:${ref!.id}` : undefined, prefill: q.q?.slice(0, 300) });
  const link = (c: CaseRow) => html`<a href="/work/${c.id}" data-inspect>${mask(c)}</a>`;

  return html`<div data-region="advisor" class="stack-4">
    ${refFacts ? html`<p class="callout" role="note"><strong>Asking about this record.</strong> ${refFacts}</p>` : ''}
    ${panel}
    ${section('Suggested questions', questions.length ? html`<ul class="plain">${questions.map((t) => html`<li><a href="/departments/${deptId}?tab=advisor&q=${encodeURIComponent(t)}#composer">${t}</a></li>`)}</ul>` : emptyState('Nothing open to ask about yet.', 'Ask anything, or type a command like “pause ' + deptId + '”.'), 'Built from current records', { cls: questions.length ? '' : 'compact-empty' })}
    ${section('What I can reference', html`<dl class="facts">
      <div><dt>Open blockers</dt><dd>${blockers.length ? html`<ul class="plain">${blockers.map((c) => html`<li>${link(c)} ${badge(c.status!)}</li>`)}</ul>` : 'None'}</dd></div>
      <div><dt>Open work</dt><dd>${openWork.length ? html`<ul class="plain">${openWork.map((c) => html`<li>${link(c)} ${badge(c.status!)}</li>`)}</ul>` : 'None'}</dd></div>
      <div><dt>Pending decisions</dt><dd>${decisions.length ? html`<ul class="plain">${decisions.map((x) => html`<li><a href="/decisions#${x.id}">${x.title}</a></li>`)}</ul>` : 'None'}</dd></div>
      <div><dt>Recent outcomes</dt><dd>${outcomes.length ? html`<ul class="plain">${outcomes.map((c) => html`<li>${link(c)} <span class="dim">${time(c.closed_at!)}</span></li>`)}</ul>` : 'None yet'}</dd></div></dl>`, 'Live records only')}
    ${section('Recent proposals', table(proposals, [['Proposed', (p) => time(p.at)], ['Action', (p) => html`<strong>${humanize(p.command.op)} ${p.command.target}</strong><div class="dim">${p.command.effect}</div>`], ['State', (p) => badge(p.command.state)]], 'No proposed actions yet. Commands you type become previews you confirm.'), 'Confirm in the conversation')}
  </div>`;
}
