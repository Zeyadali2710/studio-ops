// Delivery timeline enhancement: select, keyboard move, dependency feedback. Posts to the same typed endpoint the real service will use.
(function () {
  var root = document.querySelector('[data-gantt]'); if (!root) return;
  var detail = root.querySelector('[data-gantt-detail]'); var demo = root.dataset.demo === '1';
  var cs = getComputedStyle(root); var min = Number(cs.getPropertyValue('--min')); var span = Number(cs.getPropertyValue('--span'));
  var DAY = 86400000; var iso = function (ms) { return new Date(ms).toISOString().slice(0, 10); };
  var add = function (d, n) { return iso(Date.parse(d + 'T00:00:00Z') + n * DAY); };
  function say(t) { detail.textContent = t; }
  function show(bar) { say(bar.dataset.title + ': ' + bar.dataset.start + ' to ' + bar.dataset.end + (bar.dataset.reason ? '. Blocked: ' + bar.dataset.reason : '') + (demo ? ' (demonstration data)' : '')); }
  function place(bar) {
    var s = Date.parse(bar.dataset.start + 'T00:00:00Z'); var e = Date.parse(bar.dataset.end + 'T00:00:00Z');
    bar.style.left = ((s - min) / span * 100).toFixed(2) + '%'; bar.style.width = ((e - s) / span * 100).toFixed(2) + '%';
  }
  root.addEventListener('click', function (e) { var b = e.target.closest('.gantt-bar'); if (b) show(b); });
  root.addEventListener('keydown', function (e) {
    var b = e.target.closest('.gantt-bar'); if (!b || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) return;
    e.preventDefault(); var d = e.key === 'ArrowRight' ? 1 : -1;
    var start = e.altKey ? b.dataset.start : add(b.dataset.start, d); var end = add(b.dataset.end, d);
    var key = crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random();
    fetch('/api/v1/engineering/gantt/move', { method: 'POST', headers: { 'content-type': 'application/json' }, credentials: 'same-origin',
      body: JSON.stringify({ csrf: root.dataset.csrf, id: b.dataset.id, start: start, end: end, idempotencyKey: key }) })
      .then(function (r) { return r.json(); }).then(function (res) {
        if (res.ok) { b.dataset.start = res.task.start; b.dataset.end = res.task.end; place(b); say('Simulated: ' + b.dataset.title + ' now ' + res.task.start + ' to ' + res.task.end + '. Nothing was changed in the live system.'); }
        else say('Not moved: ' + (res.detail || res.error));
      }).catch(function () { say('Not moved: the request failed. Try again.'); });
  });
})();
