// Calendar day links scroll to and focus the matching deadline in the rail; works without JS as plain anchors.
document.querySelectorAll('.cal-month a[href^="#ob-"]').forEach((a) => a.addEventListener('click', () => {
  const t = document.getElementById(a.getAttribute('href').slice(1)); if (t) { t.setAttribute('tabindex', '-1'); setTimeout(() => t.focus({ preventScroll: true }), 0); }
}));
