// Studio Ops progressive enhancement. Every link and form works without this file;
// it adds the inspector drawer, command menu, confirmations, chat sending, targeted
// live refresh, and office controls. No framework; one IIFE.
(() => {
  'use strict';
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const root = document.documentElement;
  const store = { get: (k) => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch { /* unavailable */ } } };
  const sess = { get: (k) => { try { return sessionStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { v == null ? sessionStorage.removeItem(k) : sessionStorage.setItem(k, v); } catch { /* unavailable */ } } };
  const session = JSON.parse($('#session-data')?.textContent || '{}');

  // ---------------------------------------------------------------- toasts
  const toasts = $('#toasts');
  const toast = (msg, tone) => {
    const el = document.createElement('div'); el.className = `toast${tone ? ` t-${tone}` : ''}`; el.textContent = msg;
    toasts.append(el); setTimeout(() => el.remove(), 4500);
  };
  $$('.toast', toasts).forEach((t) => setTimeout(() => t.remove(), 5000));

  // ---------------------------------------------------------------- theme
  const themeBtn = $('[data-theme-toggle]');
  const themeLabel = () => { const t = root.dataset.theme || 'system'; themeBtn?.setAttribute('aria-label', `Theme: ${t}. Change theme`); themeBtn?.setAttribute('title', `Theme: ${t}`); };
  themeBtn?.addEventListener('click', () => {
    const next = { dark: 'light', light: 'system', system: 'dark' }[root.dataset.theme || 'system'];
    if (next === 'system') delete root.dataset.theme; else root.dataset.theme = next;
    store.set('ops-theme', next); themeLabel(); toast(`Theme: ${next === 'system' ? 'match system' : next}`);
  });
  themeLabel();

  // ---------------------------------------------------------------- mobile navigation
  const rail = $('#rail'); const menuBtn = $('[data-menu]');
  const scrim = document.createElement('div'); scrim.className = 'scrim'; document.body.append(scrim);
  const closeMenu = () => { rail?.classList.remove('open'); menuBtn?.setAttribute('aria-expanded', 'false'); if (!drawerOpen() && !$('[data-context-rail].open')) scrim.classList.remove('on'); };
  menuBtn?.addEventListener('click', () => { const open = !rail.classList.contains('open'); rail.classList.toggle('open', open); menuBtn.setAttribute('aria-expanded', String(open)); scrim.classList.toggle('on', open); if (open) $('a', rail)?.focus(); });
  scrim.addEventListener('click', () => { const hadMenu = rail?.classList.contains('open'); closeMenu(); if (hadMenu) menuBtn?.focus(); closeContextRails(); if (drawerOpen()) closeDrawer(); });

  // ---------------------------------------------------------------- collapsible rail (the preference is applied before paint by theme.js)
  const railBtn = $('[data-rail-toggle]');
  const railLabel = () => { const mini = root.dataset.rail === 'mini'; railBtn?.setAttribute('aria-pressed', String(mini)); railBtn?.setAttribute('aria-label', mini ? 'Expand navigation' : 'Collapse navigation'); railBtn?.setAttribute('title', mini ? 'Expand navigation' : 'Collapse navigation'); };
  railBtn?.addEventListener('click', () => { const mini = root.dataset.rail !== 'mini'; if (mini) root.dataset.rail = 'mini'; else delete root.dataset.rail; store.set('ops-rail', mini ? 'mini' : null); railLabel(); });
  railLabel();
  // On narrow screens the section tabs scroll sideways; keep the current one in view.
  $('.section-tabs [aria-current]')?.scrollIntoView({ block: 'nearest', inline: 'center' });
  $$('.tabs [aria-current]').forEach((t) => { const bar = t.closest('.tabs'); if (bar.scrollWidth > bar.clientWidth) bar.scrollLeft = Math.max(0, t.offsetLeft - (bar.clientWidth - t.offsetWidth) / 2); }); // current view stays visible without moving the page

  // ---------------------------------------------------------------- filters: apply on change, remember the last view per page
  $$('form[data-autosubmit]').forEach((form) => {
    form.addEventListener('change', (e) => { if (e.target.matches('select')) form.requestSubmit(); });
    const key = form.dataset.persist && `ops-filters:${form.dataset.persist}`;
    if (!key) return;
    // A bare visit restores the saved filters once; any explicit query (including Clear) replaces them.
    if (location.search && location.search !== '?') store.set(key, location.search.replace(/([?&])inspect=[^&]*&?/, '$1').replace(/[?&]$/, '') || null);
    else { const saved = store.get(key); if (saved && !sess.get(key + ':skip')) { location.replace(location.pathname + saved); return; } }
    sess.set(key + ':skip', null);
  });
  document.addEventListener('click', (e) => { const c = e.target.closest('[data-clear-filters]'); if (c) { const key = `ops-filters:${c.dataset.clearFilters}`; store.set(key, null); sess.set(key + ':skip', '1'); } });

  // ---------------------------------------------------------------- settings: old anchors (/settings#integrations) open the matching category
  if (location.pathname === '/settings' && !location.search && location.hash) {
    const row = document.getElementById(location.hash.slice(1)); const link = row && $('.setting-link', row); if (link) location.replace(link.href);
  }

  // ---------------------------------------------------------------- confirmations and double-submit guard
  const dlg = $('#confirm');
  document.addEventListener('submit', (e) => {
    const form = e.target;
    if (!(form instanceof HTMLFormElement) || form.method.toLowerCase() !== 'post' || form.dataset.chat) return;
    if (form.dataset.confirm && form.dataset.confirmed !== '1') {
      e.preventDefault();
      const btn = e.submitter || $('button[type=submit], button:not([type])', form);
      $('#confirm-title').textContent = btn?.textContent.trim() || 'Confirm';
      $('#confirm-text').textContent = form.dataset.confirm;
      const ok = $('#confirm-ok'); ok.textContent = btn?.textContent.trim() || 'Confirm';
      ok.className = `btn ${btn?.classList.contains('btn-danger') ? 'btn-danger' : 'btn-primary'}`;
      dlg.returnValue = '';
      dlg.showModal(); $('button[value=cancel]', dlg).focus();
      dlg.addEventListener('close', () => { if (dlg.returnValue === 'ok') { form.dataset.confirmed = '1'; busy(btn); form.submit(); } else btn?.focus(); }, { once: true });
      return;
    }
    const btn = e.submitter || $('button[type=submit], button:not([type])', form);
    setTimeout(() => busy(btn), 0); // after the browser has captured the submission
  });
  const busy = (btn) => { if (!btn) return; btn.setAttribute('aria-busy', 'true'); btn.disabled = true; };

  // ---------------------------------------------------------------- copy
  document.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-copy]'); if (!b) return;
    try { await navigator.clipboard.writeText(b.dataset.copy); toast('Copied'); } catch { toast('Copy failed: select the id instead', 'bad'); }
  });

  // ---------------------------------------------------------------- inspector drawer (history-backed: Back closes it, links reopen it)
  const drawer = $('#inspector'); const dBody = $('.drawer-body', drawer); const dFull = $('[data-drawer-full]', drawer); const dTitle = $('#drawer-title');
  let opener = null; let lastOpener = null; let openerHref = null; let drawerUrl = null; let pushed = false; let drawerPoll = 0;
  // Reading mode: side width by default, about 900px (80vw at most) when expanded. The choice is remembered per browser.
  const dWide = $('[data-drawer-wide]', drawer);
  const setWide = (on, persist) => { drawer.classList.toggle('drawer-wide', on); dWide?.setAttribute('aria-pressed', String(on)); const l = on ? 'Back to side width' : 'Expand to reading width'; dWide?.setAttribute('aria-label', l); dWide?.setAttribute('title', l); if (persist) store.set('ops-drawer-wide', on ? '1' : null); };
  setWide(store.get('ops-drawer-wide') === '1');
  dWide?.addEventListener('click', () => setWide(!drawer.classList.contains('drawer-wide'), true));
  const drawerOpen = () => drawer && !drawer.hidden;
  // While the drawer is open the page behind it is inert: no focus, no clicks, hidden from assistive tech.
  const setInert = (on) => { const shell = $('.shell'); if (shell) shell.inert = on; };
  const sameOrigin = (href) => { try { const u = new URL(href, location.href); return u.origin === location.origin && u.pathname.startsWith('/') ? u : null; } catch { return null; } };
  async function openDrawer(url, push) {
    const u = sameOrigin(url); if (!u) return;
    drawerUrl = u.pathname + u.search; drawer.hidden = false; scrim.classList.add('on'); setInert(true);
    dFull.href = drawerUrl; dTitle.textContent = 'Loading…'; dBody.innerHTML = '<div class="loading" aria-hidden="true"></div>';
    if (push) { const p = new URL(location.href); p.searchParams.set('inspect', drawerUrl); if (pushed && history.state?.inspect) history.replaceState({ inspect: drawerUrl }, '', p); else { history.pushState({ inspect: drawerUrl }, '', p); pushed = true; } }
    try {
      const r = await fetch(drawerUrl, { headers: { 'X-Partial': '1' }, credentials: 'same-origin' });
      if (r.redirected && new URL(r.url).pathname === '/login') { location.href = r.url; return; }
      if (!r.ok) throw new Error(r.status === 404 ? 'This record does not exist or your role cannot open it.' : `Could not load (${r.status}).`);
      dBody.innerHTML = await r.text();
      const part = $('[data-partial]', dBody);
      dTitle.textContent = $('[data-record]', dBody)?.dataset.record || ({ agents: 'Agent', work: 'Case', departments: 'Department', decisions: 'Decision', policies: 'Policy', records: 'Record' })[part?.dataset.kind] || 'Details';
      pollDrawer(0);
      $$('h1', dBody).forEach((h) => { const h2 = document.createElement('h2'); h2.innerHTML = h.innerHTML; h2.className = 'drawer-h'; h.replaceWith(h2); });
      enhance(dBody); dBody.focus();
    } catch (err) { dTitle.textContent = 'Details'; dBody.innerHTML = ''; const p = document.createElement('div'); p.className = 'empty'; p.textContent = err.message; dBody.append(p); }
  }
  function closeDrawer(fromPop) {
    if (!drawerOpen()) return;
    clearTimeout(drawerPoll); drawer.hidden = true; scrim.classList.remove('on'); drawerUrl = null; setInert(false);
    if (!fromPop) { if (pushed && history.state?.inspect) history.back(); else { const p = new URL(location.href); p.searchParams.delete('inspect'); history.replaceState(null, '', p); } }
    pushed = false;
    // Focus returns to what opened the drawer; a live refresh may have replaced that element, so find it again by its link.
    const back = opener?.isConnected ? opener : (openerHref && $$('a[data-inspect]').find((x) => x.getAttribute('href') === openerHref)) || $('#main');
    back?.focus({ preventScroll: true }); opener = null;
  }
  document.addEventListener('click', (e) => {
    const a = e.target.closest('a[data-inspect]');
    if (!a || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault(); if (!drawerOpen()) { opener = lastOpener = a.closest('#notify') ? $('[data-notify]') : a; openerHref = a.getAttribute('href'); } openDrawer(a.getAttribute('href'), true);
  });
  $('[data-drawer-close]', drawer)?.addEventListener('click', () => closeDrawer());
  window.addEventListener('popstate', () => { const i = new URL(location.href).searchParams.get('inspect'); if (i) { if (!drawerOpen() && lastOpener?.isConnected) opener = lastOpener; openDrawer(i, false); } else closeDrawer(true); });
  { const i = new URL(location.href).searchParams.get('inspect'); if (i) openDrawer(i, false); }

  // Conversation tab inside a record: only the advisor thread is refreshed, never the whole drawer, so a draft, scroll position and selected tab survive.
  async function refreshDrawer() {
    if (!drawerOpen() || !drawerUrl) return;
    try {
      const r = await fetch(drawerUrl, { headers: { 'X-Partial': '1' }, credentials: 'same-origin' }); if (!r.ok) return;
      const doc = new DOMParser().parseFromString(await r.text(), 'text/html');
      const fresh = $('[data-drawer-thread]', doc); const cur = $('[data-drawer-thread]', dBody); if (!fresh || !cur) return;
      const bottom = cur.scrollHeight - cur.scrollTop - cur.clientHeight < 80; const n = $$('[data-msg]', cur).length;
      if (cur.innerHTML !== fresh.innerHTML) { cur.innerHTML = fresh.innerHTML; if (bottom) cur.scrollTop = cur.scrollHeight; else if ($$('[data-msg]', cur).length > n) { const nb = $('[data-new-msgs]', dBody); if (nb) nb.hidden = false; } }
    } catch { /* the next poll or send retries */ }
  }
  // While the advisor is still answering, check every 4 s (about 6 minutes at most).
  function pollDrawer(count) {
    clearTimeout(drawerPoll);
    if (!drawerOpen() || count > 90) return;
    drawerPoll = setTimeout(async () => { if ($('[data-drawer-thread] .typing', dBody) && !document.hidden) await refreshDrawer(); pollDrawer(count + 1); }, 4000);
  }
  // A proposed action is bound to its own message: the dialog repeats that exact preview, the server re-checks its digest, and success is only
  // reported when the refreshed thread shows the action as executed.
  dBody.addEventListener('submit', (e) => {
    const f = e.target; if (!(f instanceof HTMLFormElement)) return;
    const m = new URL(f.action).pathname.match(/^\/chat\/(\d+)\/confirm$/); if (!m) return;
    e.preventDefault(); e.stopPropagation();
    const btn = e.submitter || $('button', f); const effect = $('.cmd-effect', f.closest('.cmd'))?.textContent.trim() || 'Run this proposed action';
    $('#confirm-title').textContent = 'Run this action?'; $('#confirm-text').textContent = `${effect} It runs under the usual permission checks and is audited.`;
    const ok = $('#confirm-ok'); ok.textContent = 'Confirm and run'; ok.className = 'btn btn-primary'; dlg.returnValue = ''; dlg.showModal(); $('button[value=cancel]', dlg).focus();
    dlg.addEventListener('close', async () => {
      if (dlg.returnValue !== 'ok') { btn?.focus(); return; }
      busy(btn);
      try {
        const r = await fetch(f.action, { method: 'POST', body: new URLSearchParams(new FormData(f)), credentials: 'same-origin' });
        if (!r.ok || new URL(r.url).pathname === '/login') throw new Error(r.status === 403 ? 'Session check failed: reload and try again.' : `Not run (${r.status}).`);
        await refreshDrawer();
        const state = $(`[data-msg="${m[1]}"] .cmd`, dBody);
        if (state?.classList.contains('executed')) toast('Done: the action ran.'); else toast('Not confirmed: the action has not run. Check the thread and try again.', 'bad');
      } catch (err) { toast(`${err.message || 'Not run: connection lost.'} Nothing was marked as done.`, 'bad'); await refreshDrawer(); }
    }, { once: true });
  });

  // ---------------------------------------------------------------- notifications popover: the top attention items, each linking to its exact record
  const nBtn = $('[data-notify]'); const nPop = $('#notify');
  const closeN = (ret) => { if (!nPop || nPop.hidden) return; nPop.hidden = true; nBtn.setAttribute('aria-expanded', 'false'); if (ret) nBtn.focus(); };
  if (nBtn && nPop) {
    const note = (text) => Object.assign(document.createElement('p'), { className: 'popover-empty', textContent: text });
    const fill = async () => {
      const slot = () => $('[data-notify-body]', nPop);
      let data; try { const r = await fetch('/attention.json', { credentials: 'same-origin' }); if (!r.ok) throw new Error(); data = await r.json(); } catch { const p = note('Could not load. Open the full list instead.'); p.dataset.notifyBody = ''; slot().replaceWith(p); return; }
      if (!data.items.length) { const p = note('Nothing needs you right now.'); p.dataset.notifyBody = ''; slot().replaceWith(p); return; }
      const ul = document.createElement('ul'); ul.className = 'popover-list'; ul.dataset.notifyBody = '';
      for (const it of data.items) {
        const li = document.createElement('li'); const a = document.createElement('a'); a.href = it.href; if (it.inspect) a.setAttribute('data-inspect', ''); a.className = `popover-item t-${it.tone}`;
        const t = document.createElement('span'); t.className = 'popover-title'; t.textContent = it.label; const h = document.createElement('span'); h.className = 'popover-hint'; h.textContent = it.hint; a.append(t, h); li.append(a); ul.append(li);
      }
      if (data.total > data.items.length) { const li = document.createElement('li'); li.className = 'popover-more'; li.textContent = `${data.total - data.items.length} more in the full list`; ul.append(li); }
      slot().replaceWith(ul); $('a', ul)?.focus();
    };
    nBtn.addEventListener('click', (e) => {
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
      e.preventDefault();
      if (!nPop.hidden) { closeN(true); return; }
      nPop.hidden = false; nBtn.setAttribute('aria-expanded', 'true'); fill();
    });
    nPop.addEventListener('click', (e) => { if (e.target.closest('a')) closeN(); });
    nPop.addEventListener('keydown', (e) => { if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return; const links = $$('a', nPop); const i = links.indexOf(document.activeElement); const n = links[i + (e.key === 'ArrowDown' ? 1 : -1)]; if (n) { e.preventDefault(); n.focus(); } });
    document.addEventListener('click', (e) => { if (!nPop.hidden && !nPop.contains(e.target) && !nBtn.contains(e.target)) closeN(); });
  }

  // ---------------------------------------------------------------- context rails: below 1180px a rail marked data-context-rail="Label" becomes a side sheet with its own opener
  const narrow = matchMedia('(max-width: 1180px)');
  function closeContextRails(ret) {
    $$('[data-context-rail].open').forEach((r) => { r.classList.remove('open'); const b = $(`[data-context-open="${CSS.escape(r.id)}"]`); b?.setAttribute('aria-expanded', 'false'); if (ret) b?.focus(); });
    if (!drawerOpen() && !rail?.classList.contains('open')) scrim.classList.remove('on');
  }
  function contextRails(scope) {
    $$('[data-context-rail]', scope).forEach((r, i) => {
      if (r.dataset.ready) return; r.dataset.ready = '1'; r.id ||= `ctx-rail-${i}`;
      const label = r.dataset.contextRail || 'Details';
      const open = document.createElement('button'); open.type = 'button'; open.className = 'btn btn-sm context-open'; open.dataset.contextOpen = r.id; open.setAttribute('aria-expanded', 'false'); open.setAttribute('aria-controls', r.id); open.textContent = label;
      const close = document.createElement('button'); close.type = 'button'; close.className = 'icon-btn context-close'; close.setAttribute('aria-label', `Close ${label}`); close.textContent = '×';
      r.before(open); r.prepend(close); r.setAttribute('aria-label', label);
      open.addEventListener('click', () => { const on = !r.classList.contains('open'); closeContextRails(); r.classList.toggle('open', on); open.setAttribute('aria-expanded', String(on)); scrim.classList.toggle('on', on); if (on) close.focus(); });
      close.addEventListener('click', () => closeContextRails(true));
    });
  }
  narrow.addEventListener?.('change', (e) => { if (!e.matches) closeContextRails(); });

  // ---------------------------------------------------------------- command menu
  const cmdk = $('#cmdk'); const cInput = $('input', cmdk); const cList = $('#cmdk-list');
  const base = JSON.parse($('#cmdk-data')?.textContent || '[]');
  let items = []; let sel = 0; let searchTimer; let remote = []; let seq = 0; // remote: [{label, items:[{label, href, hint}]}]
  const cLive = document.createElement("p"); cLive.className = 'sr-only'; cLive.setAttribute("role", "status"); cLive.setAttribute("aria-live", "polite"); cList.before(cLive);
  const render = (announce) => {
    const q = cInput.value.trim().toLowerCase(); const words = q.split(/s+/).filter(Boolean);
    const local = base.filter((c) => words.every((w) => `${c.label} ${c.group} ${c.hint || ''}`.toLowerCase().includes(w)));
    const byLabel = new Map(); for (const c of (q ? local : local.filter((c) => c.group === 'Go to' || c.group === 'Controls'))) { if (!byLabel.has(c.group)) byLabel.set(c.group, []); byLabel.get(c.group).push(c); }
    const groups = [...remote.filter((g) => g.label === 'Suggested'), ...[...byLabel].map(([label, items]) => ({ label, items })), ...remote.filter((g) => g.label !== 'Suggested')];
    items = []; cList.innerHTML = '';
    groups.forEach((g, gi) => {
      const grp = document.createElement('li'); grp.setAttribute('role', 'group'); grp.setAttribute('aria-labelledby', `cmdg-${gi}`);
      const h = document.createElement('span'); h.id = `cmdg-${gi}`; h.className = 'grp'; h.style.display = 'block'; h.textContent = g.label;
      const ul = document.createElement('ul'); ul.setAttribute('role', 'presentation'); ul.style.cssText = 'list-style:none;margin:0;padding:0';
      for (const c of g.items) {
        if (items.length >= 60) break;
        const i = items.push(c) - 1;
        const li = document.createElement('li'); li.id = `cmd-${i}`; li.setAttribute('role', 'option'); li.setAttribute('aria-selected', 'false');
        const t = document.createElement('span'); t.textContent = c.label; li.append(t);
        if (c.hint) { const hn = document.createElement('span'); hn.className = 'hint'; hn.textContent = c.hint; li.append(hn); }
        li.addEventListener('click', () => go(i)); li.addEventListener('mousemove', () => { if (sel !== i) { sel = i; mark(); } });
        ul.append(li);
      }
      if (ul.children.length) { grp.append(h, ul); cList.append(grp); }
    });
    sel = Math.min(sel, Math.max(0, items.length - 1));
    if (!items.length) { const li = document.createElement('li'); li.className = 'none'; li.setAttribute('role', 'presentation'); li.textContent = q ? `Nothing matches “${cInput.value}”.` : 'Type to search.'; cList.append(li); cInput.removeAttribute('aria-activedescendant'); if (announce) cLive.textContent = q ? 'No results' : ''; return; }
    mark();
    if (announce) cLive.textContent = `${items.length} result${items.length === 1 ? '' : 's'} in ${cList.querySelectorAll('[role=group]').length} group${cList.querySelectorAll('[role=group]').length === 1 ? '' : 's'}`;
  };
  const mark = () => { $$('[role=option]', cList).forEach((li) => li.setAttribute('aria-selected', String(li.id === `cmd-${sel}`))); cInput.setAttribute('aria-activedescendant', `cmd-${sel}`); $(`#cmd-${sel}`)?.scrollIntoView({ block: 'nearest' }); };
  const go = (i) => { const c = items[i]; if (!c) return; cmdk.close(); location.href = c.href; };
  const openCmdk = () => { if (cmdk.open) return; cInput.value = ''; remote = []; sel = 0; cLive.textContent = ''; render(); cmdk.showModal(); cInput.focus(); if (session.search) fetchRemote(''); };
  const fetchRemote = (q) => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(async () => {
      const mine = ++seq; try { const r = await fetch(`/search.json?grouped=1&q=${encodeURIComponent(q)}`, { credentials: 'same-origin' }); if (r.ok && mine === seq && cInput.value.trim() === q) { remote = (await r.json()).groups || []; render(true); } } catch { /* offline: local entries still work */ }
    }, q ? 160 : 0);
  };
  cInput?.addEventListener('input', () => { sel = 0; remote = []; seq++; render(); if (session.search) fetchRemote(cInput.value.trim()); });
  cInput?.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); sel = Math.min(items.length - 1, sel + 1); mark(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); sel = Math.max(0, sel - 1); mark(); }
    else if (e.key === 'Enter') { e.preventDefault(); go(sel); }
  });
  cmdk?.addEventListener('click', (e) => { if (e.target === cmdk) cmdk.close(); });
  $$('[data-cmdk]').forEach((b) => b.addEventListener('click', openCmdk)); // rail search and the top-bar icon on narrow screens
  if (!/Mac|iPhone|iPad/.test(navigator.platform)) $$('.cmdk-btn kbd').forEach((k) => { k.textContent = 'Ctrl K'; });

  const typing = (el) => el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));
  document.addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); cmdk.open ? cmdk.close() : openCmdk(); return; }
    if (e.key === '/' && !typing(document.activeElement) && !cmdk.open) { e.preventDefault(); openCmdk(); return; }
    if (e.key === 'Escape') {
      if (cmdk.open || dlg.open) return; // dialogs close themselves
      if (nPop && !nPop.hidden) { e.preventDefault(); closeN(true); return; }
      if ($('[data-context-rail].open')) { e.preventDefault(); closeContextRails(true); return; }
      if (drawerOpen()) { e.preventDefault(); closeDrawer(); return; }
      if (rail?.classList.contains('open')) { closeMenu(); menuBtn.focus(); }
    }
  });

  // ---------------------------------------------------------------- focus trap: the mobile navigation and context side sheets behave like dialogs (the drawer makes the page inert instead)
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Tab') return;
    const box = $('[data-context-rail].open') || (rail?.classList.contains('open') ? rail : null); if (!box) return;
    const f = $$('a[href], button:not([disabled]), input:not([type=hidden]), select, textarea, summary, [tabindex]:not([tabindex="-1"])', box).filter((x) => x.getClientRects().length);
    if (!f.length) return; const first = f[0]; const last = f[f.length - 1];
    if (!box.contains(document.activeElement)) { e.preventDefault(); first.focus(); }
    else if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  });

  // ---------------------------------------------------------------- office: view, filter, keyboard
  let filter = sess.get('ops-filter') || 'all';
  function applyOffice() {
    const office = $('.office'); if (!office) return;
    office.dataset.filter = filter;
    $$('[data-filter-set]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.filterSet === filter)));
    $$('[data-view-set]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.viewSet === (root.dataset.view || 'office'))));
    observeOffice(office);
  }
  document.addEventListener('click', (e) => {
    const v = e.target.closest('[data-view-set]'); if (v) { const view = v.dataset.viewSet; if (view !== 'office') root.dataset.view = view; else delete root.dataset.view; store.set('ops-view', view !== 'office' ? view : null); applyOffice(); return; }
    const f = e.target.closest('[data-filter-set]'); if (f) { filter = f.dataset.filterSet; sess.set('ops-filter', filter); applyOffice(); }
  });
  // Arrow keys move seat to seat; up and down move between rooms.
  document.addEventListener('keydown', (e) => {
    const seat = e.target.closest?.('.office .seat'); if (!seat || !['ArrowRight', 'ArrowLeft', 'ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
    const visible = (el) => el.offsetParent !== null;
    const seats = $$('.office .seat').filter(visible);
    const i = seats.indexOf(seat); let next;
    if (e.key === 'ArrowRight') next = seats[i + 1]; else if (e.key === 'ArrowLeft') next = seats[i - 1];
    else if (e.key === 'Home') next = seats[0]; else if (e.key === 'End') next = seats.at(-1);
    else { const rooms = $$('.office .room').filter(visible); const ri = rooms.indexOf(seat.closest('.room')); const target = rooms[ri + (e.key === 'ArrowDown' ? 1 : -1)]; next = target && $$('.seat', target).find(visible); }
    if (next) { e.preventDefault(); next.focus(); }
  });
  // Decorative loops pause when the tab is hidden or the office is off-screen.
  let io;
  function observeOffice(office) {
    if (!('IntersectionObserver' in window) || office.dataset.observed) return;
    office.dataset.observed = '1'; io ??= new IntersectionObserver((es) => es.forEach((x) => x.target.classList.toggle('offscreen', !x.isIntersecting)));
    io.observe(office);
  }
  document.addEventListener('visibilitychange', () => { root.classList.toggle('anim-paused', document.hidden); if (!document.hidden && pending) refresh(); });

  // ---------------------------------------------------------------- chat
  function chat(scope) {
    const form = $('form[data-chat]', scope); const scroller = $('[data-thread]', scope); if (!scroller) return;
    const newBtn = $('[data-new-msgs]', scope);
    const nearBottom = () => scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 80;
    scroller.scrollTop = scroller.scrollHeight;
    scroller.addEventListener('scroll', () => { if (nearBottom() && newBtn) newBtn.hidden = true; });
    newBtn?.addEventListener('click', () => { scroller.scrollTop = scroller.scrollHeight; newBtn.hidden = true; });
    if (!form) return;
    const ta = $('textarea', form); const btn = $('button[type=submit]', form); const status = $('[data-chat-status]', form);
    const key = `ops-draft:${form.dataset.draft || form.dataset.chat}`; const inDrawer = drawer?.contains(form); const idle = status?.textContent;
    const grow = () => { ta.style.height = 'auto'; ta.style.height = `${Math.min(200, ta.scrollHeight + 2)}px`; };
    const saved = sess.get(key); if (saved && !ta.value) { ta.value = saved; grow(); }
    // The browser's own jump to #composer runs after this script and resets focus, so focus once loading has settled.
    if (location.hash === '#composer') { const f = () => requestAnimationFrame(() => ta.focus({ preventScroll: true })); document.readyState === 'complete' ? f() : addEventListener('load', f, { once: true }); }
    ta.addEventListener('input', () => { sess.set(key, ta.value || null); grow(); });
    ta.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); form.requestSubmit(); } });
    let sending = false;
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (sending || !ta.value.trim()) return;
      sending = true; btn.disabled = true; btn.setAttribute('aria-busy', 'true'); status.textContent = 'Sending…'; status.className = 'hint';
      try {
        const r = await fetch(form.action, { method: 'POST', body: new URLSearchParams(new FormData(form)), credentials: 'same-origin' });
        if (!r.ok || new URL(r.url).pathname === '/login') throw new Error(r.status === 403 ? 'Session check failed: reload the page and try again.' : `Not sent (${r.status}).`);
        ta.value = ''; sess.set(key, null); grow(); status.textContent = 'Sent. The advisor answers from current records.';
        await (inDrawer ? refreshDrawer() : refresh(true)); scroller.scrollTop = scroller.scrollHeight; if (inDrawer) pollDrawer(0);
        setTimeout(() => { if (status.textContent.startsWith('Sent')) status.textContent = idle; }, 4000);
      } catch (err) {
        status.textContent = `${err.message || 'Not sent: connection lost.'} Your message is kept; press Send to retry.`; status.className = 'hint t-bad';
      } finally { sending = false; btn.disabled = false; btn.removeAttribute('aria-busy'); }
    });
  }

  // ---------------------------------------------------------------- live: status, targeted region refresh, desk pings
  const live = $('#live'); const liveText = $('.live-text', live);
  let liveBase = null;
  const setLive = (state, text) => { if (!live) return; live.dataset.state = state; liveText.textContent = text; live.title = text; };
  let lastBeat = Date.now(); let pending = false; let lastRefresh = 0; let refreshTimer; let skipped = false;
  if (live && window.EventSource) {
    const es = new EventSource('/events/stream');
    let workers = null;
    const base = () => workers === null ? setLive('connecting', 'Connecting') : workers > 0 ? setLive('live', 'Live') : setLive('connected', 'Connected · no workers running, data may not change');
    liveBase = base;
    es.onopen = () => { lastBeat = Date.now(); base(); };
    es.onerror = () => setLive('reconnecting', 'Reconnecting…');
    es.addEventListener('ping', (e) => { lastBeat = Date.now(); try { workers = JSON.parse(e.data).workers; } catch { workers = null; } if (live.dataset.state !== 'updates') base(); });
    es.addEventListener('activity', (e) => {
      lastBeat = Date.now();
      let a; try { a = JSON.parse(e.data); } catch { return; }
      $$(`[data-agent="${CSS.escape(a.actor || '')}"]`).forEach((d) => { d.classList.remove('ping'); void d.offsetWidth; d.classList.add('ping'); });
      if (document.body.dataset.live) schedule();
    });
    setInterval(() => { if (Date.now() - lastBeat > 30_000) setLive('stale', `Offline: showing data from ${new Date(lastBeat).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`); }, 5000);
  }
  live?.addEventListener('click', () => { if (live.dataset.state === 'updates') { skipped = false; refresh(true); } });
  function schedule() {
    pending = true; clearTimeout(refreshTimer);
    const wait = Math.max(1500, 5000 - (Date.now() - lastRefresh)); // debounce bursts; at most one refresh per 5 s
    refreshTimer = setTimeout(() => refresh(), wait);
  }
  // A region the founder is using is never replaced: focus inside, an open <details>, a dirty field, or selected text.
  const busyRegion = (el) => el.contains(document.activeElement) && document.activeElement !== document.body || $('details[open]', el) || $$('input, textarea, select', el).some((f) => f.value !== f.defaultValue) || (getSelection()?.toString() && el.contains(getSelection().anchorNode));
  async function refresh(force) {
    if (document.hidden && !force) return; // resumes on visibilitychange
    if (!force && (drawerOpen() || dlg?.open || cmdk?.open)) { pending = true; refreshTimer = setTimeout(() => refresh(), 4000); return; }
    pending = false; lastRefresh = Date.now();
    let doc;
    try {
      const r = await fetch(location.pathname + location.search.replace(/([?&])inspect=[^&]*/, '$1'), { headers: { 'X-Partial': '1' }, credentials: 'same-origin' });
      if (!r.ok || r.redirected) return;
      doc = new DOMParser().parseFromString(await r.text(), 'text/html');
    } catch { return; }
    let held = 0;
    for (const el of $$('[data-region]')) {
      const fresh = $(`[data-region="${CSS.escape(el.dataset.region)}"]`, doc); if (!fresh) continue;
      if (!force && busyRegion(el)) { held++; continue; }
      if (el.innerHTML === fresh.innerHTML) continue;
      const thread = el.matches('[data-thread]') ? el : null;
      const atBottom = thread ? thread.scrollHeight - thread.scrollTop - thread.clientHeight < 80 : false;
      const before = thread ? $$('[data-msg]', thread).length : 0;
      const oldFeed = new Set($$('.feed-item', el).map((x) => x.dataset.id));
      const keepScroll = el.scrollTop;
      el.innerHTML = fresh.innerHTML;
      $$('.feed-item', el).forEach((x) => { if (oldFeed.size && !oldFeed.has(x.dataset.id)) x.classList.add('is-new'); });
      if (thread) { if (atBottom || force) thread.scrollTop = thread.scrollHeight; else { thread.scrollTop = keepScroll; if ($$('[data-msg]', thread).length > before) { const nb = thread.parentElement.querySelector('[data-new-msgs]'); if (nb) nb.hidden = false; } } }
      else el.scrollTop = keepScroll;
      enhance(el);
    }
    // Header facts (subtitle) refresh too, unless in use.
    const sub = $('.page-sub'); const nsub = $('.page-sub', doc); if (sub && nsub && !busyRegion(sub)) sub.innerHTML = nsub.innerHTML;
    applyOffice();
    if (held) { skipped = true; setLive('updates', 'Updates paused while you work · click to refresh'); }
    else if (live?.dataset.state === 'updates' || skipped) { skipped = false; liveBase ? liveBase() : setLive('live', 'Live'); }
  }

  // ---------------------------------------------------------------- relative times stay fresh without a refetch
  const rel = (d) => { const s = Math.round((Date.now() - d) / 1000); const a = Math.abs(s); const v = a < 60 ? `${a}s` : a < 3600 ? `${Math.round(a / 60)}m` : a < 86400 ? `${Math.round(a / 3600)}h` : `${Math.round(a / 86400)}d`; return s < 0 ? `in ${v}` : `${v} ago`; };
  setInterval(() => $$('time[datetime]').forEach((t) => { if (/ago$|^in /.test(t.textContent)) t.textContent = rel(new Date(t.getAttribute('datetime'))); }), 30_000);

  // Record panes (Summary, Conversation, Activity, Evidence, Technical Details): without JS every pane is stacked and the tabs are anchors.
  function panes(scope) {
    $$('.dtabs', scope).forEach((nav) => {
      if (nav.dataset.ready) return; nav.dataset.ready = '1';
      const root = nav.parentElement; const tabs = $$('[data-pane-tab]', nav); const sections = $$('[data-pane]', root);
      // Tabs and panels point at each other (ids are unique even when the drawer and the page both show a record).
      const uid = Math.random().toString(36).slice(2, 7);
      tabs.forEach((t) => { const p = sections.find((x) => x.dataset.pane === t.dataset.paneTab); t.id ||= `ptab-${uid}-${t.dataset.paneTab}`; if (p) { if (p.id) t.setAttribute('aria-controls', p.id); p.setAttribute('aria-labelledby', t.id); } });
      const show = (k, focus) => {
        tabs.forEach((t) => { const on = t.dataset.paneTab === k; t.setAttribute('aria-selected', String(on)); t.tabIndex = on ? 0 : -1; if (on && focus) t.focus(); });
        sections.forEach((p) => { p.hidden = p.dataset.pane !== k; });
        if (k === 'conversation') $$('[data-thread]', root).forEach((t) => { t.scrollTop = t.scrollHeight; }); // a hidden pane has no height until it is shown
      };
      const m = scope === document ? location.hash.match(/^#pane-([a-z]+)$/) : null;
      show(m && tabs.some((t) => t.dataset.paneTab === m[1]) ? m[1] : tabs[0].dataset.paneTab);
      nav.addEventListener('click', (e) => { const t = e.target.closest('[data-pane-tab]'); if (!t) return; e.preventDefault(); show(t.dataset.paneTab); });
      nav.addEventListener('keydown', (e) => {
        const i = tabs.findIndex((t) => t.getAttribute('aria-selected') === 'true'); let n = -1;
        if (e.key === 'ArrowRight') n = (i + 1) % tabs.length; else if (e.key === 'ArrowLeft') n = (i - 1 + tabs.length) % tabs.length; else if (e.key === 'Home') n = 0; else if (e.key === 'End') n = tabs.length - 1;
        if (n >= 0) { e.preventDefault(); show(tabs[n].dataset.paneTab, true); }
      });
    });
  }
  // A region that scrolls sideways must be reachable and operable from the keyboard.
  const sized = 'ResizeObserver' in window ? new ResizeObserver((es) => es.forEach((x) => fit(x.target))) : null;
  function fit(el) {
    const over = el.scrollWidth > el.clientWidth + 1;
    if (over && !el.hasAttribute('tabindex')) { el.tabIndex = 0; el.dataset.sc = '1'; el.setAttribute('role', 'region'); if (!el.hasAttribute('aria-label')) { el.dataset.scLabel = '1'; el.setAttribute('aria-label', `${(el.closest('section')?.querySelector('h2')?.textContent || 'Content').trim()}, scrolls sideways`); } }
    else if (!over && el.dataset.sc) { el.removeAttribute('tabindex'); el.removeAttribute('role'); if (el.dataset.scLabel) el.removeAttribute('aria-label'); el.removeAttribute('data-sc'); el.removeAttribute('data-sc-label'); }
  }
  function scrollers(scope) { $$('.tablewrap, .board, .gantt, .chart, .cx-chart', scope).forEach((el) => { if (el.dataset.fit) return; el.dataset.fit = '1'; fit(el); sized?.observe(el); }); }
  function enhance(scope) { chat(scope); panes(scope); contextRails(scope); scrollers(scope); }
  enhance(document); applyOffice();
})();
