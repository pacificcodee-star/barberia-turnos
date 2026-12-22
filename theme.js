/* Tema claro/oscuro: automático según el sistema y botón para cambiarlo. */
(function () {
  'use strict';
  var KEY = 'turniqo-theme';
  var root = document.documentElement;
  var media = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;

  function stored() { try { return localStorage.getItem(KEY); } catch (e) { return null; } }
  function current() { return root.getAttribute('data-theme') === 'dark' ? 'dark' : 'light'; }

  function syncButtons() {
    var dark = current() === 'dark';
    var buttons = document.querySelectorAll('[data-theme-toggle]');
    for (var i = 0; i < buttons.length; i++) {
      buttons[i].setAttribute('aria-pressed', dark ? 'true' : 'false');
      buttons[i].setAttribute('aria-label', dark ? 'Cambiar a modo claro' : 'Cambiar a modo oscuro');
      buttons[i].setAttribute('title', dark ? 'Modo claro' : 'Modo oscuro');
    }
  }

  function apply(theme) {
    root.setAttribute('data-theme', theme);
    syncButtons();
  }

  apply(current());

  document.addEventListener('DOMContentLoaded', function () {
    syncButtons();
    var buttons = document.querySelectorAll('[data-theme-toggle]');
    for (var i = 0; i < buttons.length; i++) {
      buttons[i].addEventListener('click', function () {
        var next = current() === 'dark' ? 'light' : 'dark';
        try { localStorage.setItem(KEY, next); } catch (e) {}
        apply(next);
      });
    }
  });

  // Si el usuario no eligió manualmente, se sigue la preferencia del sistema.
  if (media) {
    var onChange = function (event) { if (!stored()) apply(event.matches ? 'dark' : 'light'); };
    if (media.addEventListener) media.addEventListener('change', onChange);
    else if (media.addListener) media.addListener(onChange);
  }
})();
