// Phones only: the header slides away while the page is scrolled down and comes back on any scroll up or page change,
// so the content gets the whole screen (as in photo-feed apps). One class on <html>; CSS in phone.css does the movement.
if (typeof window !== 'undefined') {
  const phone = matchMedia('(max-width:600px)'), root = document.documentElement;
  let lastY = 0;
  const show = () => { lastY = Math.max(0, scrollY); root.classList.remove('chrome-hidden'); };
  // Browsers already deliver scroll events at most once per frame, and this only flips a class.
  addEventListener('scroll', () => {
    const y = Math.max(0, scrollY), step = y - lastY;
    if (!phone.matches || y < 64) { show(); return; }
    if (Math.abs(step) < 8) return; // ignore jitter from momentum scrolling
    root.classList.toggle('chrome-hidden', step > 0); lastY = y;
  }, { passive: true });
  addEventListener('hashchange', show);
  phone.addEventListener?.('change', show);
}
