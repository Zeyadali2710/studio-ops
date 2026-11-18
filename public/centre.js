/* Command Centre behaviour. Every page works without this file; it adds keyboard movement, collapsing and live elapsed time. Delegated, so it survives partial page swaps. */
(() => {
  if (window.__ctr) return; window.__ctr = true;

  // Elapsed counters tick from their data-since timestamp.
  const fmt = (ms) => { const s = Math.max(0, Math.floor(ms / 1000)); return s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`; };
  setInterval(() => { if (document.hidden) return; for (const el of document.querySelectorAll('.ctr-elapsed[data-since]')) { const t = Date.parse(el.dataset.since); if (!Number.isNaN(t)) el.textContent = fmt(Date.now() - t); } }, 1000);

  // Org chart: arrow keys move between people, Home/End jump, +/- or Enter on the toggle collapse a team. Enter on a person opens the drawer (native link, data-inspect).
  const visible = (root) => [...root.querySelectorAll('a.ctr-node, .ctr-founder')].filter((n) => !n.closest('.is-collapsed .ctr-org-team'));
  const rove = (root, to) => { for (const n of root.querySelectorAll('a.ctr-node, .ctr-founder')) n.tabIndex = -1; to.tabIndex = 0; to.focus(); };
  document.addEventListener('focusin', (e) => { const root = e.target.closest?.('[data-ctr-org]'); if (root && e.target.matches('a.ctr-node, .ctr-founder')) { for (const n of root.querySelectorAll('a.ctr-node, .ctr-founder')) n.tabIndex = -1; e.target.tabIndex = 0; } });
  const initOrg = () => { for (const root of document.querySelectorAll('[data-ctr-org]')) { const all = root.querySelectorAll('a.ctr-node, .ctr-founder'); all.forEach((n, i) => { n.tabIndex = i === 0 ? 0 : -1; }); } };
  initOrg(); document.addEventListener('DOMContentLoaded', initOrg);
  document.addEventListener('keydown', (e) => {
    const t = e.target; if (!(t instanceof Element)) return;
    const root = t.closest('[data-ctr-org]');
    if (root && t.matches('a.ctr-node, .ctr-founder')) {
      const nodes = visible(root); const i = nodes.indexOf(t); let n = null;
      if (e.key === 'ArrowDown' || e.key === 'ArrowRight') n = nodes[Math.min(nodes.length - 1, i + 1)];
      else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') n = nodes[Math.max(0, i - 1)];
      else if (e.key === 'Home') n = nodes[0]; else if (e.key === 'End') n = nodes[nodes.length - 1];
      if (n) { e.preventDefault(); rove(root, n); }
      return;
    }
    // Attention queue: up and down move between items; Enter follows the link (native).
    const q = t.closest('[data-ctr-queue]');
    if (q && t.matches('a.ctr-q-item') && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      const items = [...q.querySelectorAll('a.ctr-q-item')]; const n = items[items.indexOf(t) + (e.key === 'ArrowDown' ? 1 : -1)];
      if (n) { e.preventDefault(); n.focus(); }
    }
  });
  document.addEventListener('click', (e) => {
    const b = e.target instanceof Element ? e.target.closest('[data-ctr-toggle]') : null; if (!b) return;
    const dept = b.closest('.ctr-org-dept'); const open = dept.classList.toggle('is-collapsed') === false;
    b.setAttribute('aria-expanded', String(open)); dept.setAttribute('aria-expanded', String(open));
    b.setAttribute('aria-label', `${open ? 'Collapse' : 'Expand'} ${dept.querySelector('h3')?.textContent ?? ''} team`);
  });
})();
