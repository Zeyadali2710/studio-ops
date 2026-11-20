/* Settings: the old ?tab=controls page split into Budgets & Limits and Emergency Controls. Anchors still land on the right tab. */
(() => {
  const p = new URLSearchParams(location.search);
  if (p.get('tab') !== 'controls') return;
  const h = location.hash;
  location.replace('/settings?tab=' + (h === '#emergency' ? 'emergency' : 'budgets') + h);
})();

/* Reschedule form: show only the fields the chosen cadence uses (all stay visible without JS). */
document.querySelectorAll('.st-resched form').forEach((f) => {
  const kind = f.querySelector('select[name=kind]');
  if (!kind) return;
  const field = (n) => { const e = f.querySelector('[name=' + n + ']'); return e && e.closest('label'); };
  const sync = () => {
    const k = kind.value;
    const show = { minutes: k === 'every', day: k === 'weekly', dom: k === 'monthly' || k === 'quarterly', time: k !== 'every' };
    Object.keys(show).forEach((n) => { const l = field(n); if (l) l.hidden = !show[n]; });
  };
  kind.addEventListener('change', sync);
  sync();
});
