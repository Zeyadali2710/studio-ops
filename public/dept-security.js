// Heatmap cell selection filters the item list; without JS every item stays listed.
(() => {
  const cells = document.querySelectorAll('.heat-cell'); const items = document.querySelectorAll('[data-heat-items] li'); const st = document.querySelector('[data-heat-status]');
  if (!cells.length) return;
  const apply = (cell) => {
    const on = cell.getAttribute('aria-pressed') !== 'true';
    cells.forEach((c) => c.setAttribute('aria-pressed', String(on && c === cell)));
    let n = 0; items.forEach((li) => { const show = !on || (li.dataset.area === cell.dataset.area && li.dataset.sev === cell.dataset.sev); li.hidden = !show; if (show) n++; });
    if (st) st.textContent = on ? `Showing ${n} for ${cell.dataset.area}, ${cell.dataset.sev}. Select again to show all.` : `Showing all ${n} unresolved findings.`;
  };
  cells.forEach((c) => c.addEventListener('click', () => apply(c)));
})();
