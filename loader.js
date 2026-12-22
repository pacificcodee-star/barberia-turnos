/* Animación de carga de la página. */
(function () {
  'use strict';

  var appReady = false;
  var windowReady = document.readyState === 'complete';
  var finished = false;
  var startedAt = Date.now();
  var MIN_VISIBLE_MS = 4000;

  function fade() {
    if (finished) return;
    finished = true;
    var el = document.getElementById('page-loader');
    if (!el || el.hidden) return;
    el.classList.add('is-hidden');
    window.setTimeout(function () { el.hidden = true; }, 320);
  }

  function maybeHide() {
    if (!appReady || !windowReady) return;
    var remaining = MIN_VISIBLE_MS - (Date.now() - startedAt);
    if (remaining > 0) { window.setTimeout(fade, remaining); return; }
    fade();
  }

  function hide() {
    appReady = true;
    maybeHide();
  }

  function show() {
    var el = document.getElementById('page-loader');
    if (!el) return;
    finished = false;
    el.hidden = false;
    el.classList.remove('is-hidden');
  }

  window.addEventListener('load', function () {
    windowReady = true;
    maybeHide();
  });

  window.turniqoLoader = { hide: hide, show: show };
  // Red de seguridad: nunca dejar la página tapada si algo falla.
  window.setTimeout(fade, 20000);
})();
