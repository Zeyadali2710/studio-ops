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
  // Org chart pan and zoom: an enhancement over the plain tree. Without this script the tree scrolls and every control stays hidden.
  // Zoom floor is 0.9 so text never drops below about 11px; the List view toggle is the text alternative at any size.
  const Z_MIN = 0.9, Z_MAX = 2.5;
  const reduce = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  const initZoom = (vp) => {
    if (vp.dataset.zoomInit) return; vp.dataset.zoomInit = '1';
    const stage = vp.querySelector('[data-ctr-stage]'); const wrap = vp.closest('.ctr-orgwrap');
    const tools = wrap.querySelector('[data-ctr-tools]'); const hint = wrap.querySelector('[data-ctr-hint]'); const list = wrap.querySelector('[data-ctr-list]');
    const label = tools.querySelector('[data-ctr-zoomlabel]'); const listBtn = tools.querySelector('[data-ctr-act="list"]');
    const st = { z: 1, x: 0, y: 0 };
    vp.classList.add('is-enhanced'); vp.tabIndex = 0; vp.setAttribute('role', 'group'); vp.setAttribute('aria-label', 'Organisation chart, pannable and zoomable'); vp.setAttribute('aria-describedby', 'ctr-orghint');
    tools.hidden = false; hint.hidden = false;
    const clampPan = () => { // keep at least 120px of the chart on screen
      const w = stage.offsetWidth * st.z, h = stage.offsetHeight * st.z, vw = vp.clientWidth, vh = vp.clientHeight;
      st.x = Math.min(vw - 120, Math.max(120 - w, st.x)); st.y = Math.min(vh - 120, Math.max(120 - h, st.y));
    };
    const apply = (anim = true) => {
      clampPan(); stage.classList.toggle('is-anim', anim && !reduce());
      stage.style.transform = `translate(${st.x}px, ${st.y}px) scale(${st.z})`;
      label.textContent = `Zoom ${Math.round(st.z * 100)}%`;
      vp.classList.toggle('is-zoomed', st.z !== 1 || st.x !== 0 || st.y !== 0);
    };
    const zoomAt = (f, cx = vp.clientWidth / 2, cy = vp.clientHeight / 2, anim = true) => {
      const nz = Math.min(Z_MAX, Math.max(Z_MIN, st.z * f)); const r = nz / st.z; st.x = cx - (cx - st.x) * r; st.y = cy - (cy - st.y) * r; st.z = nz; apply(anim);
    };
    const reset = () => { st.z = 1; st.x = 0; st.y = 0; apply(); };
    const pan = (dx, dy) => { st.x += dx; st.y += dy; apply(); };
    const setList = (on) => {
      list.hidden = !on; vp.hidden = on; hint.hidden = on; listBtn.setAttribute('aria-pressed', String(on)); listBtn.textContent = on ? 'Chart view' : 'List view';
      for (const b of tools.querySelectorAll('[data-ctr-act="in"],[data-ctr-act="out"],[data-ctr-act="reset"]')) b.disabled = on;
      try { localStorage.setItem('ctr-org-list', on ? '1' : '0'); } catch { /* storage unavailable: preference not kept */ }
    };
    tools.addEventListener('click', (e) => {
      const b = e.target instanceof Element ? e.target.closest('[data-ctr-act]') : null; if (!b) return;
      const a = b.dataset.ctrAct;
      if (a === 'in') zoomAt(1.25); else if (a === 'out') zoomAt(0.8); else if (a === 'reset') reset(); else if (a === 'list') setList(list.hidden);
    });
    // Ctrl or Cmd with the wheel (trackpad pinch arrives the same way) zooms at the pointer; a plain wheel still scrolls the page.
    vp.addEventListener('wheel', (e) => { if (!(e.ctrlKey || e.metaKey)) return; e.preventDefault(); const r = vp.getBoundingClientRect(); zoomAt(Math.exp(-e.deltaY * 0.0025), e.clientX - r.left, e.clientY - r.top, false); }, { passive: false });
    // Pointer drag on the background pans; two pointers pinch. Nodes are links, so a drag that starts on one is left alone.
    const ptrs = new Map(); let last = 0;
    vp.addEventListener('pointerdown', (e) => {
      if (e.target instanceof Element && e.target.closest('a, button')) return;
      ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY }); vp.setPointerCapture(e.pointerId); vp.classList.add('is-drag');
      if (ptrs.size === 2) { const [a, b] = [...ptrs.values()]; last = Math.hypot(a.x - b.x, a.y - b.y); }
    });
    vp.addEventListener('pointermove', (e) => {
      const p = ptrs.get(e.pointerId); if (!p) return;
      if (ptrs.size === 2) {
        ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY }); const [a, b] = [...ptrs.values()]; const d = Math.hypot(a.x - b.x, a.y - b.y);
        const r = vp.getBoundingClientRect(); if (last) zoomAt(d / last, (a.x + b.x) / 2 - r.left, (a.y + b.y) / 2 - r.top, false); last = d; return;
      }
      st.x += e.clientX - p.x; st.y += e.clientY - p.y; ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY }); apply(false);
    });
    const up = (e) => { ptrs.delete(e.pointerId); last = 0; if (!ptrs.size) vp.classList.remove('is-drag'); };
    vp.addEventListener('pointerup', up); vp.addEventListener('pointercancel', up);
    // Keyboard. + - 0 anywhere in the chart; arrows pan only when the chart frame itself has focus (on a person they move between people); Shift+arrows always pan.
    vp.addEventListener('keydown', (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const k = e.key; const onFrame = e.target === vp; const STEP = 80;
      if (k === '+' || k === '=') zoomAt(1.25); else if (k === '-' || k === '_') zoomAt(0.8); else if (k === '0') reset();
      else if (k.startsWith('Arrow') && (e.shiftKey || onFrame)) pan(k === 'ArrowLeft' ? STEP : k === 'ArrowRight' ? -STEP : 0, k === 'ArrowUp' ? STEP : k === 'ArrowDown' ? -STEP : 0);
      else return;
      e.preventDefault();
    });
    // A person that takes focus is panned into view (the frame itself never scrolls).
    vp.addEventListener('focusin', (e) => {
      const n = e.target instanceof Element ? e.target.closest('a.ctr-node, .ctr-founder') : null; if (!n) return;
      const v = vp.getBoundingClientRect(), r = n.getBoundingClientRect(); const m = 24;
      if (r.left < v.left + m) st.x += v.left + m - r.left; else if (r.right > v.right - m) st.x -= r.right - (v.right - m);
      if (r.top < v.top + m) st.y += v.top + m - r.top; else if (r.bottom > v.bottom - m) st.y -= r.bottom - (v.bottom - m);
      apply(false);
    });
    try { if (localStorage.getItem('ctr-org-list') === '1') setList(true); } catch { /* default to the chart */ }
    apply(false);
  };
  const initZooms = () => document.querySelectorAll('[data-ctr-viewport]').forEach(initZoom);
  initZooms(); document.addEventListener('DOMContentLoaded', initZooms);
  new MutationObserver(initZooms).observe(document.documentElement, { childList: true, subtree: true }); // partial page swaps

  document.addEventListener('keydown', (e) => {
    const t = e.target; if (!(t instanceof Element)) return;
    const root = t.closest('[data-ctr-org]');
    if (root && t.matches('a.ctr-node, .ctr-founder')) {
      if (e.shiftKey && e.key.startsWith('Arrow')) return; // Shift+arrows pan the chart (handled on the viewport)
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
