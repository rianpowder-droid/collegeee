// Script klasik (non-module) yang jalan sebelum render: perlindungan clickjacking untuk hosting
// statis yang tidak bisa mengirim header "frame-ancestors" (mis. GitHub Pages).
(function () {
  'use strict';
  if (window.top === window.self) { document.documentElement.classList.add('fs-ok'); return; }
  try { window.top.location.href = window.self.location.href; } catch (e) { /* lintas-origin: halaman tetap tersembunyi */ }
})();
