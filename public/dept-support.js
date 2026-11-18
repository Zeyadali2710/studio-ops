// Help desk: keep the newest message in view and let arrow keys move through the conversation list.
(() => {
  const msgs = document.querySelector('.cx-msgs');
  if (msgs) msgs.scrollTop = msgs.scrollHeight;
  document.querySelectorAll('.cx-list').forEach((nav) => nav.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    const items = [...nav.querySelectorAll('a.cx-item')]; const i = items.indexOf(document.activeElement);
    if (i < 0) return;
    e.preventDefault(); items[Math.max(0, Math.min(items.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)))]?.focus();
  }));
})();
