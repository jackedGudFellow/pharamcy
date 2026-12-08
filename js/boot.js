// Before anything is drawn: apply the saved theme and language, so the page
// doesn't flash light (or left-to-right) while the saved settings load.
// A separate file so index.html needs no inline script under the CSP (F-06).
(function () {
  var root = document.documentElement, dark = false, look = null;
  try { dark = matchMedia('(prefers-color-scheme: dark)').matches; look = JSON.parse(localStorage.getItem('pharmacy3d.look') || 'null'); } catch (e) {}
  var theme = !look || look.theme === 'auto' || !look.theme ? (dark ? 'night' : 'coral') : look.resolved;
  if (theme) root.setAttribute('data-theme', theme);
  if (look && look.lang === 'ar') { root.lang = 'ar'; root.dir = 'rtl'; }
})();
