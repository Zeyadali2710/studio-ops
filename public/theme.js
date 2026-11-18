// Runs before first paint: applies the saved theme, rail and office view so none of them flash. Storage can be unavailable; defaults then apply.
(function () {
  var d = document.documentElement;
  d.classList.add('js');
  try {
    var t = localStorage.getItem('ops-theme'); if (t === 'light' || t === 'dark') d.dataset.theme = t; else if (t !== 'system') d.dataset.theme = 'dark';
    var v = localStorage.getItem('ops-view'); if (v === 'directory' || v === 'departments' || v === 'organisation' || v === 'handoffs') d.dataset.view = v;
    if (localStorage.getItem('ops-rail') === 'mini') d.dataset.rail = 'mini';
  } catch (e) { d.dataset.theme = 'dark'; /* private mode: dark, full rail, office view */ }
})();
