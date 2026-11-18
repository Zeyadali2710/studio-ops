/* Settings: the old ?tab=controls page split into Budgets & Limits and Emergency Controls. Anchors still land on the right tab. */
(() => {
  const p = new URLSearchParams(location.search);
  if (p.get('tab') !== 'controls') return;
  const h = location.hash;
  location.replace('/settings?tab=' + (h === '#emergency' ? 'emergency' : 'budgets') + h);
})();
