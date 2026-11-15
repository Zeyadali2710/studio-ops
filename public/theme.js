// Runs before first paint: applies the saved theme and office view so neither flashes. Storage can be unavailable; defaults then apply.
(function () {
  var d = document.documentElement;
  try {
    var t = localStorage.getItem('ops-theme'); if (t === 'light' || t === 'dark') d.dataset.theme = t;
    var v = localStorage.getItem('ops-view'); if (v === 'directory') d.dataset.view = v;
  } catch (e) { /* private mode: system theme, office view */ }
})();
