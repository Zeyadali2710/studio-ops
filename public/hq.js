// Headquarters: a department tile filters the Company floor to that department. Works from ?dept=<id> too, shows a clearable chip, and degrades to the tile's plain link without JavaScript.
(function () {
  var floor = document.querySelector('[data-region="floor"]'); var chip = document.querySelector('[data-hq-filter]');
  if (!floor || !chip) return;
  var tiles = Array.prototype.slice.call(document.querySelectorAll('[data-dept-filter]'));
  var ids = tiles.map(function (t) { return t.getAttribute('data-dept-filter'); });
  function apply(id, scroll) {
    var on = id && ids.indexOf(id) >= 0;
    Array.prototype.forEach.call(floor.querySelectorAll('[data-room]'), function (el) { if (on && el.getAttribute('data-room') !== id) el.setAttribute('data-hq-hide', ''); else el.removeAttribute('data-hq-hide'); });
    Array.prototype.forEach.call(floor.querySelectorAll('[data-depts]'), function (el) { if (on && (' ' + el.getAttribute('data-depts') + ' ').indexOf(' ' + id + ' ') < 0) el.setAttribute('data-hq-hide', ''); else el.removeAttribute('data-hq-hide'); });
    tiles.forEach(function (t) { t.setAttribute('aria-pressed', String(!!on && t.getAttribute('data-dept-filter') === id)); });
    chip.textContent = '';
    if (!on) { chip.hidden = true; return; }
    var name = (document.querySelector('[data-dept-filter="' + id + '"] .hq-dept-name') || {}).textContent || id;
    var label = document.createElement('span'); label.textContent = 'Company floor filtered to ' + name.trim() + '. ';
    var open = document.querySelector('a.hq-dept[data-dept-filter="' + id + '"]');
    chip.appendChild(label);
    if (open && open.getAttribute('href')) { var a = document.createElement('a'); a.href = open.getAttribute('href'); a.textContent = 'Open department'; chip.appendChild(a); chip.appendChild(document.createTextNode(' ')); }
    var b = document.createElement('button'); b.type = 'button'; b.className = 'btn btn-sm'; b.textContent = 'Clear filter'; b.setAttribute('data-hq-clear', ''); chip.appendChild(b);
    chip.hidden = false;
    if (scroll) { chip.scrollIntoView({ block: 'start' }); }
  }
  function set(id, scroll) { var u = new URL(location.href); if (id) u.searchParams.set('dept', id); else u.searchParams.delete('dept'); history.replaceState(null, '', u.pathname + u.search + u.hash); apply(id, scroll); }
  document.addEventListener('click', function (e) {
    var t = e.target.closest && e.target.closest('[data-dept-filter]');
    if (t && !e.metaKey && !e.ctrlKey && !e.shiftKey && e.button === 0) { e.preventDefault(); var id = t.getAttribute('data-dept-filter'); set(new URL(location.href).searchParams.get('dept') === id ? '' : id, true); return; }
    if (e.target.closest && e.target.closest('[data-hq-clear]')) { set('', false); var first = tiles[0]; if (first) first.focus(); }
  });
  // The live refresh may redraw the floor: re-apply the filter to whatever is there now.
  new MutationObserver(function () { var id = new URL(location.href).searchParams.get('dept'); if (id) apply(id, false); }).observe(floor, { childList: true, subtree: true });
  apply(new URL(location.href).searchParams.get('dept'), false);
})();
