/* Early theme bootstrap (ALWAYS Dark by default regardless of OS Light Mode;
   Light Mode ONLY activates if the user explicitly clicked the Theme toggle) */
(function () {
  var active = 'dark';
  try {
    var explicit = localStorage.getItem('spread_haking_tr_v2_theme_explicit') === '1';
    var saved = localStorage.getItem('spread_haking_tr_v1_theme');
    if (explicit && saved === 'light') {
      active = 'light';
    }
  } catch (e) {
    active = 'dark';
  }
  var root = document.documentElement;
  root.setAttribute('data-theme', active);
  root.style.colorScheme = active === 'light' ? 'light' : 'only dark';
  var csMeta = document.querySelector('meta[name="color-scheme"]');
  if (csMeta) csMeta.setAttribute('content', active === 'light' ? 'light' : 'only dark');
  var tcMeta = document.querySelector('meta[name="theme-color"]');
  if (tcMeta) tcMeta.setAttribute('content', active === 'light' ? '#f3f5f9' : '#06090f');
})();
