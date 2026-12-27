/* PWA: registro del service worker y aviso para actualizar la app. */
(function () {
  'use strict';

  if (!('serviceWorker' in navigator)) return;

  var regPromise = null;
  var hadController = !!navigator.serviceWorker.controller;
  var pendingWorker = null;
  var updateReady = false;
  var reloading = false;
  var banner = null;

  function buildBanner() {
    if (banner) return banner;
    banner = document.createElement('div');
    banner.className = 'pwa-update';
    banner.setAttribute('role', 'status');
    banner.setAttribute('aria-live', 'polite');

    var text = document.createElement('span');
    text.className = 'pwa-update-text';
    text.textContent = 'Nueva versión de Turniqo disponible. Actualiza para usar las últimas mejoras.';

    var yes = document.createElement('button');
    yes.type = 'button';
    yes.className = 'btn btn-primary btn-small';
    yes.textContent = 'Actualizar';
    yes.addEventListener('click', applyUpdate);

    var no = document.createElement('button');
    no.type = 'button';
    no.className = 'btn btn-ghost btn-small';
    no.textContent = 'Ahora no';
    no.addEventListener('click', function () { banner.hidden = true; });

    banner.appendChild(text);
    banner.appendChild(yes);
    banner.appendChild(no);
    document.body.appendChild(banner);
    return banner;
  }

  function showUpdate() {
    buildBanner().hidden = false;
  }

  function applyUpdate() {
    updateReady = true;
    if (!pendingWorker) { reloading = true; window.location.reload(); return; }
    pendingWorker.postMessage({ type: 'SKIP_WAITING' });
    // Si el navegador no cambia de controlador, se recarga igual.
    window.setTimeout(function () {
      if (reloading) return;
      reloading = true;
      window.location.reload();
    }, 4000);
  }

  function setup(reg) {
    if (hadController) {
      reg.addEventListener('updatefound', function () {
        var next = reg.installing;
        if (!next) return;
        next.addEventListener('statechange', function () {
          if (next.state === 'installed' && navigator.serviceWorker.controller) {
            pendingWorker = next;
            showUpdate();
          }
        });
      });
    }

    function check() {
      if (!navigator.onLine) return;
      reg.update().catch(function () {});
    }

    // Comprobar al iniciar, al volver a la app y periódicamente.
    check();
    window.setInterval(check, 60000);
    window.addEventListener('online', check);
    window.addEventListener('focus', check);
    window.addEventListener('pageshow', check);
    document.addEventListener('visibilitychange', function () {
      if (!document.hidden) check();
    });

    navigator.serviceWorker.addEventListener('controllerchange', function () {
      // No recargar automáticamente: el cliente puede estar en medio de una reserva.
      // La actualización queda disponible en el aviso y solo se aplica si el usuario
      // pulsa explícitamente "Actualizar".
      if (!hadController || reloading) return;
      pendingWorker = null;
      updateReady = true;
      showUpdate();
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
