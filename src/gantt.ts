/** Delivery timeline: server-rendered so it works without JavaScript, enhanced by public/gantt.js (keyboard move, selection). */
import { html, icon, section, humanize, roleTitle, type Raw } from './ui.ts';
import type { GanttResponse } from './contracts/gantt.ts';

const DAY = 86400000;
const ms = (d: string) => Date.parse(d + 'T00:00:00Z');

export function ganttView(g: GanttResponse, csrf: string): Raw {
  if (g.state === 'awaiting_backend') return section('Delivery timeline', html`<div class="empty" data-state="awaiting_backend"><p><span class="pill t-muted">Awaiting backend</span></p><p>Dated delivery plans are not recorded yet, so no timeline is shown.</p></div>`);
  const all = [...g.tasks.flatMap((t) => [ms(t.start), ms(t.end)]), ...g.milestones.map((m) => ms(m.date)), ms(g.today)];
  const min = Math.min(...all) - 2 * DAY; const max = Math.max(...all) + 2 * DAY; const span = max - min;
  const pct = (d: string) => ((ms(d) - min) / span * 100).toFixed(2);
  const days = Math.round(span / DAY);
  const step = Math.max(1, Math.ceil(days / 8));
  const ticks = Array.from({ length: days + 1 }, (_, i) => min + i * DAY).filter((_, i) => i % step === 0);
  const groups = [...new Set(g.tasks.map((t) => t.group))];
  const demo = g.source === 'demo';
  const body = html`<div class="gantt" data-gantt data-csrf="${csrf}" data-demo="${demo ? 1 : 0}" style="--min:${min};--span:${span};--gw:${Math.max(520, days * 22)}px">
    <div class="gantt-axis" aria-hidden="true">${ticks.map((t) => html`<span style="left:${((t - min) / span * 100).toFixed(2)}%">${new Date(t).toLocaleDateString('en-AU', { day: 'numeric', month: 'short', timeZone: 'UTC' })}</span>`)}</div>
    <div class="gantt-body"><div class="gantt-today" style="left:${pct(g.today)}%" title="Today"><span>Today</span></div>
    ${g.milestones.map((m) => html`<div class="gantt-milestone" style="left:${pct(m.date)}%" title="${m.title}, ${m.date}"><span>${m.title}</span></div>`)}
    ${groups.map((grp) => html`<div class="gantt-group"><h3>${grp}</h3>${g.tasks.filter((t) => t.group === grp).map((t) => html`
      <div class="gantt-row"><span class="gantt-label">${t.title}</span><div class="gantt-lane">
        <button type="button" class="gantt-bar s-${t.status}" data-id="${t.id}" data-start="${t.start}" data-end="${t.end}" data-title="${t.title}" data-reason="${t.blockedReason ?? ''}" data-depends="${t.dependsOn.join(',')}"
          style="left:${pct(t.start)}%;width:${(Number(pct(t.end)) - Number(pct(t.start))).toFixed(2)}%" aria-label="${t.title}, ${humanize(t.status)}, ${t.progress}% done, ${t.start} to ${t.end}${t.agent ? `, ${roleTitle(t.agent)}` : ''}${t.blockedReason ? `, blocked: ${t.blockedReason}` : ''}. Left and right arrows move it a day, Alt with arrows changes its end.">
          <span class="gantt-fill" style="width:${t.progress}%"></span><span class="gantt-text">${t.status === 'blocked' ? icon('alert') : ''}${t.title}</span></button></div></div>`)}</div>`)}
    </div>
    <p class="gantt-detail" data-gantt-detail role="status" aria-live="polite">Select a bar to see its detail. ${demo ? 'Moves are simulated.' : ''}</p>
    <details class="source"><summary>${icon('chevronRight')}List view</summary><div class="tablewrap"><table><thead><tr><th scope="col">Task</th><th scope="col">Group</th><th scope="col">Start</th><th scope="col">End</th><th scope="col">Status</th><th scope="col">Progress</th></tr></thead><tbody>${g.tasks.map((t) => html`<tr><td>${t.title}</td><td>${t.group}</td><td>${t.start}</td><td>${t.end}</td><td>${humanize(t.status)}</td><td>${t.progress}%</td></tr>`)}</tbody></table></div></details>
    <script src="/assets/gantt.js" defer></script></div>`;
  return section('Delivery timeline', body, demo ? html`<span class="pill t-warn demo-badge">Demonstration data</span>` : '', { region: 'gantt' });
}
