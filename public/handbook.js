// Handbook: highlight the section being read in the contents rail, and make the Copy buttons work.
(() => {
  const links = [...document.querySelectorAll('.hb-toc a')];
  const secs = links.map((a) => document.querySelector(a.getAttribute('href'))).filter(Boolean);
  if (links.length) {
    const mark = () => {
      let cur = secs[0];
      for (const s of secs) if (s.getBoundingClientRect().top < 140) cur = s;
      for (const a of links) {
        if (a.getAttribute('href') === '#' + cur.id) a.setAttribute('aria-current', 'true'); else a.removeAttribute('aria-current');
      }
    };
    addEventListener('scroll', mark, { passive: true }); mark();
  }
  document.addEventListener('click', (e) => {
    const b = e.target.closest && e.target.closest('.hb-cmd button'); if (!b) return;
    const pre = b.previousElementSibling, done = (t) => { b.textContent = t; setTimeout(() => { b.textContent = 'Copy'; }, 1600); };
    const pick = () => { const r = document.createRange(); r.selectNodeContents(pre); const s = getSelection(); s.removeAllRanges(); s.addRange(r); done('Selected'); };
    try { navigator.clipboard.writeText(pre.textContent).then(() => done('Copied'), pick); } catch { pick(); }
  });
})();
