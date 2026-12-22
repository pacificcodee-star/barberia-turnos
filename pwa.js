/* PWA: registro del service worker y actualización automática en segundo plano. */
(function () {
  'use strict';

  if (!('serviceWorker' in navigator)) return;

  var regPromise = null;
  var hadController = !!navigator.serviceWorker.controller;
  var updateReady = false;
  var reloading = false;
  var pendingWorker = null;
  var updateTimer = null;
  var lastActivityAt = Date.now();

  function hasOpenOverlay() {
    if (document.querySelector('dialog[open]')) return true;
    var backdrops = document.querySelectorAll('.modal-backdrop');
    for (var i = 0; i < backdrops.length; i++) if (!backdrops[i].hidden) return true;
    return false;
  }

  function hasDirtyForm() {
    var forms = document.querySelectorAll('form');
    for (var i = 0; i < forms.length; i++) {
      if (forms[i].dataset.dirty === '1' && forms[i].offsetParent !== null) return true;
    }
    return false;
  }

  function canApplyUpdate() {
    if (Date.now() - lastActivityAt < 8000) return false;
    if (hasOpenOverlay() || hasDirtyForm()) return false;
    var el = document.activeElement;
    if (el && /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)) return false;
    return true;
  }

  function applyUpdate() {
    if (!pendingWorker) return;
    if (!canApplyUpdate()) {
      if (!updateTimer) {
        updateTimer = window.setTimeout(function () { updateTimer = null; applyUpdate(); }, 3000);
      }
      return;
    }
    var worker = pendingWorker;
    pendingWorker = null;
    if (updateTimer) { window.clearTimeout(updateTimer); updateTimer = null; }
    if (worker.postMessage) worker.postMessage({ type: 'SKIP_WAITING' });
  }

  function setup(reg) {
    ['input', 'change', 'submit'].forEach(function (type) {
      document.addEventListener(type, function (event) {
        lastActivityAt = Date.now();
        var form = event.target && event.target.closest ? event.target.closest('form') : null;
        if (form && type !== 'submit') form.dataset.dirty = '1';
      }, true);
    });
    document.addEventListener('submit', function (event) { if (event.target) event.target.dataset.dirty = ''; }, true);
    document.addEventListener('reset', function (event) { if (event.target) event.target.dataset.dirty = ''; }, true);

    if (hadController) {
      reg.addEventListener('updatefound', function () {
        var next = reg.installing;
        if (!next) return;
        next.addEventListener('statechange', function () {
          if (next.state === 'installed' && navigator.serviceWorker.controller) {
            updateReady = true;
            pendingWorker = next;
            applyUpdate();
          }
        });
      });
    }

    function check() { reg.update().catch(function () {}); }
    check();
    window.setInterval(check, 60000);
    window.addEventListener('online', check);
    document.addEventListener('visibilitychange', function () { if (!document.hidden) check(); });
    navigator.serviceWorker.addEventListener('controllerchange', function () {
      if (!updateReady || reloading) return;
      reloading = true;
      window.location.reload();
    });
  }

  function registration() {
    if (!regPromise) {
      regPromise = navigator.serviceWorker.register('/sw.js', { scope: '/', updateViaCache: 'none' })
        .catch(function () { return navigator.serviceWorker.getRegistration('/'); })
        .then(function (reg) {
          if (!reg) throw new Error('No se pudo registrar el service worker.');
          setup(reg);
          return reg;
        })
        .catch(function (err) { regPromise = null; throw err; });
    }
    return regPromise;
  }

  registration().catch(function () {});
})();
