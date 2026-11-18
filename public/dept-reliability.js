// Service health map: selecting a node (click, Enter or Space on the button) fills the status line. Works without JS via the list view.
document.querySelectorAll('[data-svcmap]').forEach((map) => {
  const out = map.querySelector('[data-svc-detail]');
  map.addEventListener('click', (e) => {
    const b = e.target.closest('[data-svc]'); if (!b || !out) return;
    map.querySelectorAll('[data-svc]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    const d = b.dataset;
    out.textContent = `${d.name}: ${d.state}. ${d.detail} Source: ${d.source}.${d.deps ? ` Depends on ${d.deps}.` : ''}`;
  });
});
