// Cash analytics chart: series selector, period filter, labelled legend, point inspection, keyboard (arrows/Home/End). Data is server JSON.
(() => {
  const root = document.querySelector('[data-fin-chart]'); const el = document.getElementById('fin-chart-data');
  if (!root || !el) return;
  let series; try { series = JSON.parse(el.textContent || '[]'); } catch { return; }
  const $ = (s) => root.querySelector(s); const svg = $('[data-svg]'); const stage = $('[data-stage]');
  const NS = 'http://www.w3.org/2000/svg'; const DAY = 864e5;
  const k = (c) => (c < 0 ? '-' : '') + 'A$' + Math.round(Math.abs(c) / 100).toLocaleString('en-AU');
  const fmtD = (t) => new Date(t).toLocaleDateString('en-AU', { day: 'numeric', month: 'short', timeZone: 'UTC' });
  const ts = (iso) => Date.parse(iso.slice(0, 10) + 'T00:00:00Z');
  let sid = series[0].id, range = 365, idx = 0, cols = [];
  const mk = (n, a) => { const e = document.createElementNS(NS, n); for (const x in a) e.setAttribute(x, a[x]); svg.appendChild(e); return e; };
  const windowed = (s) => s.lines.map((l) => {
    const all = l.pts.map(([d, v]) => [ts(d), v]);
    if (range >= 365 || !all.length) return { ...l, pts: all };
    const first = all[0][0], last = all[all.length - 1][0];
    const fwd = l.kind === 'forecast'; // forecasts look forward from their first week, actuals look back from the latest point
    return { ...l, pts: all.filter(([t]) => fwd ? t <= first + range * DAY : t >= last - range * DAY) };
  });
  // Carry the selected period into the drawer record: actuals cannot be in the future and the record accepts at most 366 days.
  const iso = (t) => new Date(t).toISOString().slice(0, 10);
  function chartLink(xs) {
    const a = $('[data-chart-link]'); if (!a) return;
    const to = Math.min(xs[xs.length - 1], Date.now()), from = Math.max(Math.min(xs[0], to), to - 365 * DAY);
    a.setAttribute('href', '/records/chart?series=cash&from=' + iso(from) + '&to=' + iso(to) + '&dept=finance');
  }
  function draw() {
    const s = series.find((x) => x.id === sid); const lines = windowed(s);
    svg.replaceChildren(); const pts = lines.flatMap((l) => l.pts);
    $('[data-empty]').hidden = pts.length > 0; $('[data-note]').textContent = s.note;
    const leg = $('[data-legend]'); leg.replaceChildren();
    lines.forEach((l, i) => {
      const li = document.createElement('li');
      li.innerHTML = '<svg viewBox="0 0 28 10" aria-hidden="true"><path class="ln l' + i + (l.dash ? ' dash' : '') + '" d="M0 5H28"/></svg>';
      li.append(l.name + ' (' + (l.kind === 'actual' ? 'actual' : 'forecast') + ')'); leg.append(li);
    });
    root.querySelectorAll('[data-series-btn]').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.seriesBtn === sid)));
    root.querySelectorAll('[data-range-btn]').forEach((b) => b.setAttribute('aria-checked', String(+b.dataset.rangeBtn === range)));
    root.querySelectorAll('.fc-table').forEach((t) => { t.hidden = t.dataset.series !== sid; });
    if (!pts.length) { cols = []; $('[data-readout]').textContent = 'No data in this period.'; return; }
    const W = 760, H = 280, L = 62, R = 16, T = 14, B = 30;
    const xs = [...new Set(pts.map((p) => p[0]))].sort((a, b) => a - b); cols = xs;
    chartLink(xs);
    const useRes = s.reserve != null && sid === 'cash';
    const vals = pts.map((p) => p[1]).concat(useRes ? [s.reserve] : []);
    const hi = Math.max(0, ...vals), lo = Math.min(0, ...vals); const span = hi - lo || 1;
    const step = [1, 2, 2.5, 5, 10].map((m) => m * 10 ** Math.floor(Math.log10(span / 4))).find((st) => span / st <= 4.5) || span;
    const max = Math.ceil(hi / step) * step || 1, min = Math.floor(lo / step) * step;
    svg.setAttribute('viewBox', '0 0 ' + W + ' ' + H);
    svg.setAttribute('aria-label', s.label + ' chart, ' + lines.map((l) => l.name).join(', ') + '. Values are listed in the table alternative.');
    const x = (t) => L + (W - L - R) * (xs.length === 1 ? 0.5 : (t - xs[0]) / (xs[xs.length - 1] - xs[0]));
    const y = (v) => T + (H - T - B) * (1 - (v - min) / (max - min));
    for (let t = min; t <= max + 1; t += step) {
      mk('line', { class: 'grid' + (t === 0 ? ' zero' : ''), x1: L, x2: W - R, y1: y(t), y2: y(t) });
      mk('text', { class: 'axis', x: L - 8, y: y(t) + 4, 'text-anchor': 'end' }).textContent = k(t);
    }
    const every = Math.ceil(xs.length / 8);
    xs.forEach((t, i) => { if (i % every === 0) mk('text', { class: 'axis', x: x(t), y: H - 8, 'text-anchor': 'middle' }).textContent = fmtD(t); });
    if (useRes) {
      mk('line', { class: 'ref', x1: L, x2: W - R, y1: y(s.reserve), y2: y(s.reserve) });
      mk('text', { class: 'ref-t', x: W - R, y: y(s.reserve) - 6, 'text-anchor': 'end' }).textContent = 'Reserve ' + k(s.reserve);
    }
    lines.forEach((l, i) => {
      if (l.pts.length > 1) mk('path', { class: 'ln l' + i + (l.dash ? ' dash' : ''), d: l.pts.map((p, j) => (j ? 'L' : 'M') + x(p[0]).toFixed(1) + ' ' + y(p[1]).toFixed(1)).join('') });
      l.pts.forEach((p) => mk('circle', { class: 'dot d' + i, cx: x(p[0]), cy: y(p[1]), r: 3.5 }));
    });
    const cur = mk('line', { class: 'cursor', y1: T, y2: H - B, x1: -9, x2: -9 });
    const show = (i) => {
      idx = Math.max(0, Math.min(xs.length - 1, i)); const t = xs[idx];
      cur.setAttribute('x1', x(t)); cur.setAttribute('x2', x(t));
      $('[data-readout]').textContent = fmtD(t) + ': ' + lines.map((l) => { const p = l.pts.find((q) => q[0] === t); return p ? l.name + ' ' + k(p[1]) : null; }).filter(Boolean).join('; ');
    };
    xs.forEach((t, i) => {
      const w = (W - L - R) / xs.length; const r = mk('rect', { class: 'hit', x: x(t) - w / 2, y: T, width: w, height: H - T - B });
      r.addEventListener('pointerenter', () => show(i)); r.addEventListener('click', () => show(i));
    });
    show(idx);
  }
  root.querySelectorAll('[data-series-btn]').forEach((b) => b.addEventListener('click', () => { sid = b.dataset.seriesBtn; draw(); }));
  root.querySelectorAll('[data-range-btn]').forEach((b) => b.addEventListener('click', () => { range = +b.dataset.rangeBtn; draw(); }));
  stage.addEventListener('keydown', (e) => {
    if (!cols.length) return;
    const d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    if (d || e.key === 'Home' || e.key === 'End') {
      e.preventDefault();
      const i = e.key === 'Home' ? 0 : e.key === 'End' ? cols.length - 1 : idx + d;
      idx = Math.max(0, Math.min(cols.length - 1, i)); draw();
    }
  });
  draw();
})();
