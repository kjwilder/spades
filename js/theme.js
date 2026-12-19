// Color theme: dark, light, or whatever the device prefers. Loaded as a classic script in
// <head> so the saved theme is set before the page first paints, without a flash of dark.

(function () {
  const media = window.matchMedia ? window.matchMedia('(prefers-color-scheme: light)') : null;
  let choice = 'system';

  function apply(pref) {
    choice = pref === 'light' || pref === 'dark' ? pref : 'system'; // default: follow the device
    const theme = choice === 'system' ? (media && media.matches ? 'light' : 'dark') : choice;
    document.documentElement.dataset.theme = theme;
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.content = theme === 'light' ? '#e9e2d3' : '#17130f';
  }

  let saved;
  try { saved = JSON.parse(localStorage.getItem('spades.prefs.v1') || '{}').theme; } catch { /* no storage */ }
  apply(saved);
  if (media) media.addEventListener('change', () => { if (choice === 'system') apply('system'); });
  // Follow a change saved in another tab, such as the game's Settings while a review is open.
  window.addEventListener('storage', (e) => {
    if (e.key !== 'spades.prefs.v1') return;
    try { apply(JSON.parse(e.newValue || '{}').theme); } catch { /* ignore */ }
  });
  window.applyTheme = apply;
})();
