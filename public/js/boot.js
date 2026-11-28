// Runs before first paint: apply the saved theme variables so there is no flash of the default look.
(function () {
  try {
    var v = JSON.parse(localStorage.getItem('nbx.vars') || 'null');
    if (v) { var r = document.documentElement; for (var k in v) r.style.setProperty(k, v[k]); r.dataset.mode = localStorage.getItem('nbx.mode') || 'dark'; }
    var l = localStorage.getItem('nbx.lang'); if (l) document.documentElement.lang = l;
    // 16.11: the Spanish dictionary is no longer bundled; start fetching it now, alongside the app, for Spanish speakers
    var es = l ? l.indexOf('"es') === 0 || l === 'es' : /^es\b/i.test(navigator.language || '');
    if (es) { var pl = document.createElement('link'); pl.rel = 'modulepreload'; pl.href = '/js/es.js'; document.head.appendChild(pl); }
  } catch (e) {}
})();
// 13.8: service worker (installable app, offline page, push notifications).
(function () { try { if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) { addEventListener('load', function () { navigator.serviceWorker.register('/sw.js').catch(function () {}); }); } } catch (e) {} })();
