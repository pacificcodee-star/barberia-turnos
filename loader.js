/* Animación de carga de la página. */
(function () {
  'use strict';

  function hide() {
    var el = document.getElementById('page-loader');
    if (!el || el.hidden) return;
    el.classList.add('is-hidden');
    window.setTimeout(function () { el.hidden = true; }, 320);
  }

  function show() {
    var el = document.getElementById('page-loader');
    if (!el) return;
    el.hidden = false;
    el.classList.remove('is-hidden');
  }

  window.turniqoLoader = { hide: hide, show: show };
  // Red de seguridad: nunca dejar la página tapada si algo falla.
  window.setTimeout(hide, 12000);
})();
