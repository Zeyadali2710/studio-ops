/**
 * Reporting tree. `roles.reports_to` (migration 056) records who a role reports to. Where it is empty the line falls back to department
 * membership: a worker reports to the department lead, a lead to the executive advisor, the executive advisor to the founder.
 * Pure helpers (parentOf, wouldCycle) are shared with the write route in src/ui-gaps-routes.ts and tested without a database.
 */
import type { Floor } from '../office.ts';
import type { Session } from '../auth.ts';
import { ROLES, DEPARTMENTS } from '../org.ts';
import { html, avatar, roleTitle, deptName, statePill, icon, callout, type Raw } from '../ui.ts';

export type ReportsTo = Record<string, string>;
const TOP = 'exec.ceo_advisor';

/** Department-membership parent of a role (null = reports to the founder). */
export function defaultParent(id: string): string | null {
  const r = ROLES.find((x) => x.id === id); if (!r || id === TOP) return null;
  const lead = DEPARTMENTS.find((d) => d.id === r.dept)?.lead;
  return lead && lead !== id ? lead : TOP;
}
/** Effective parent: the recorded one, else the department fallback. */
export const parentOf = (id: string, rt: ReportsTo): { id: string | null; recorded: boolean } => rt[id] ? { id: rt[id]!, recorded: true } : { id: defaultParent(id), recorded: false };

/** True if making `parent` the manager of `role` would put `role` above itself (checked on effective lines, fallbacks included). */
export function wouldCycle(rt: ReportsTo, role: string, parent: string | null): boolean {
  const seen = new Set<string>();
  for (let cur = parent; cur; cur = parentOf(cur, { ...rt, [role]: parent ?? '' }).id) {
    if (cur === role) return true;
    if (seen.has(cur)) return true; seen.add(cur);
  }
  return false;
}

const NOTICE: Record<string, [string, 'good' | 'warn' | 'bad']> = {
  done: ['Reporting line saved.', 'good'], unchanged: ['Nothing changed: that line was already recorded.', 'warn'],
  not_found: ['That role no longer exists.', 'bad'], conflict: ['Refused: that would make a role report, directly or indirectly, to itself.', 'bad'], invalid: ['That was rejected: choose a known role.', 'bad'],
};

/** The reporting tree plus, for the founder, the form that records a line. Always rendered, so the first line can be set. */
export function reportingTree(f: Floor, s: Session, q: Record<string, string | undefined> = {}): Raw {
  const rt = f.reportsTo ?? {}; const recorded = Object.keys(rt).length;
  const by = new Map(f.agents.map((a) => [a.id, a]));
  const kids = (id: string | null) => ROLES.filter((r) => parentOf(r.id, rt).id === id);
  const seen = new Set<string>();
  const node = (id: string): Raw => {
    if (seen.has(id)) return html``; seen.add(id);
    const a = by.get(id); const p = parentOf(id, rt); const rec = p.recorded && p.id ? ROLES.find((r) => r.id === p.id) : null; const kin = kids(id);
    return html`<li role="treeitem" aria-expanded="true" data-role="${id}"><span class="ot-node s-${a?.state ?? 'idle'}"><a href="/agents/${id}" data-inspect>${avatar(id, 26)}<span class="ot-name">${roleTitle(id)}</span></a>${a ? statePill(a.state, f.stale, true) : ''}
      <span class="ot-meta">${deptName(ROLES.find((r) => r.id === id)!.dept)}${rec ? html` · <span class="pill t-good" title="Recorded by the founder">Recorded</span> reports to ${roleTitle(rec.id)}` : ''}</span></span>
      ${kin.length ? html`<ul role="group">${kin.map((k) => node(k.id))}</ul>` : ''}</li>`;
  };
  const b = q.b ? NOTICE[q.b] : undefined;
  const groups = html`${DEPARTMENTS.map((d) => html`<optgroup label="${d.name}">${ROLES.filter((r) => r.dept === d.id).map((r) => html`<option value="${r.id}">${r.title}</option>`)}</optgroup>`)}`;
  const formUi = s.role === 'founder' ? html`<details class="ot-form"><summary>${icon('chevronRight')}Set who a role reports to</summary>
    <form method="post" action="/org/reports-to" class="stack form-narrow"><input type="hidden" name="csrf" value="${s.csrf}">
      <label class="field"><span>Role</span><select name="role" required><option value="" disabled selected>Choose a role</option>${groups}</select></label>
      <label class="field"><span>Reports to</span><select name="reportsTo"><option value="">Department default (lead, or executive advisor)</option>${groups}</select></label>
      <p class="hint">A loop is refused. Choosing the default removes the recorded line. Every change is audited.</p><div><button class="btn btn-sm">Save reporting line</button></div></form></details>` : '';
  return html`<link rel="stylesheet" href="/assets/org-tree.css"><section class="panel" id="reporting" aria-labelledby="h-reporting"><header class="panel-head"><h2 id="h-reporting">Reporting lines</h2></header>
    ${b ? callout(html`<p>${b[0]}</p>`, b[1], b[1] === 'good' ? 'check' : 'info') : ''}
    <p class="hint">${recorded ? `${recorded} reporting ${recorded === 1 ? 'line is' : 'lines are'} recorded by the founder; every other line is department membership (worker to department lead, lead to executive advisor).` : 'No reporting lines are recorded yet, so every line below is department membership (worker to department lead, lead to executive advisor).'}</p>
    <div class="ot-wrap"><p class="ot-founder"><span class="ot-node">${avatar('founder:' + s.userId, 26)}<span class="ot-name">Founder</span></span></p>
    <ul class="ot" role="tree" aria-label="Reporting lines, founder at the top">${kids(null).map((r) => node(r.id))}</ul></div>${formUi}</section>`;
}
