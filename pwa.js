/* PWA + notificaciones push del turno */
(function () {
  'use strict';

  var vapidMeta = document.querySelector('meta[name="vapid-public-key"]');
  var VAPID_PUBLIC_KEY = (vapidMeta && vapidMeta.content) || 'BG5jmpLSqdVbdfCmN2DSF70DPG_WSQx3bHSFPIfM6qSwm67vLuee_gPx27-XFcw8XGG2H0ln2___kjPq21Yxmeg';
  var PREF_KEY = 'barberia_notify_pref';
  var SUB_KEY = 'barberia_push_subscription';
  var CODE_KEY = 'barberia_notify_code';
  var MY_TURN_KEY = 'barberia_mi_turno_v2';

  var modalEl = document.getElementById('notify-modal');
  var statusEl = document.getElementById('notify-status');
  var btnOn = document.getElementById('btn-notify-activar');
  var btnOff = document.getElementById('btn-notify-omitir');
  var regPromise = null;
  var updateReady = false;
  var reloading = false;
  var hadController = false;
  var pendingWorker = null;
  var updateTimer = null;
  var lastActivityAt = Date.now();
  var lastFocused = null;
  var busy = false;

  function read(key) { try { return localStorage.getItem(key) || ''; } catch (e) { return ''; } }
  function write(key, value) { try { if (value) localStorage.setItem(key, value); else localStorage.removeItem(key); } catch (e) {} }
  function getPref() { return read(PREF_KEY); }
  function setPref(v) { write(PREF_KEY, v); }

  function getSavedSub() {
    try { var raw = read(SUB_KEY); return raw ? JSON.parse(raw) : null; } catch (e) { return null; }
  }
  function setSavedSub(sub) {
    var json = '';
    if (sub) {
      try { json = JSON.stringify(typeof sub.toJSON === 'function' ? sub.toJSON() : sub); } catch (e) { json = ''; }
    }
    write(SUB_KEY, json);
  }

  function cleanCode(v) {
    return String(v || '').trim().toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 24);
  }
  function getSavedCode() { return cleanCode(read(CODE_KEY)); }
  function setSavedCode(v) { write(CODE_KEY, cleanCode(v)); }

  function getMyTurn() {
    try {
      var p = JSON.parse(read(MY_TURN_KEY) || 'null');
      return p && typeof p === 'object' ? p : null;
    } catch (e) { return null; }
  }

  function setStatus(msg, bad) {
    if (!statusEl) return;
    if (!msg) { statusEl.textContent = ''; statusEl.hidden = true; return; }
    statusEl.textContent = msg;
    statusEl.hidden = false;
    statusEl.classList.toggle('is-error', !!bad);
  }

  function setRetryMode(on) {
    if (btnOn) btnOn.textContent = on ? 'Ya lo activé' : 'Activar';
  }

  function blockedMessage() {
    var ua = navigator.userAgent || '';
    var arrow = ' \u2192 ';
    var steps;
    if (/Safari/i.test(ua) && !/Chrome|Chromium|Edg|Firefox/i.test(ua)) {
      steps = 'Safari: Ajustes para este sitio' + arrow + 'Notificaciones' + arrow + 'Permitir. En iPhone instala la app en la pantalla de inicio.';
    } else if (/Firefox/i.test(ua)) {
      steps = 'Firefox: icono del candado' + arrow + 'Permisos' + arrow + 'Notificaciones' + arrow + 'Permitir.';
    } else {
      steps = 'Chrome/Edge: icono del candado' + arrow + 'Notificaciones' + arrow + 'Permitir.';
    }
    return 'El navegador bloque\u00f3 las notificaciones para este sitio. ' + steps + ' Si el equipo est\u00e1 en "No molestar", desact\u00edvalo. Luego pulsa "Ya lo activ\u00e9".';
  }

  function setBusy(on) {
    [btnOn, btnOff].forEach(function (b) {
      if (!b) return;
      b.disabled = on;
      if (on) b.setAttribute('aria-busy', 'true');
      else b.removeAttribute('aria-busy');
    });
  }

  function supported() {
    return 'Notification' in window && 'serviceWorker' in navigator && 'PushManager' in window;
  }

  function urlBase64ToUint8Array(base64String) {
    var padding = '='.repeat((4 - (base64String.length % 4)) % 4);
    var base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
    var raw = atob(base64);
    var arr = new Uint8Array(raw.length);
    for (var i = 0; i < raw.length; i++) arr[i] = raw.charCodeAt(i);
    return arr;
  }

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

  function showUpdatePrompt() {
    var box = document.getElementById('update-prompt');
    if (!box) {
      box = document.createElement('div');
      box.id = 'update-prompt';
      box.className = 'update-prompt';
      box.setAttribute('role', 'status');
      var text = document.createElement('div');
      var strong = document.createElement('strong');
      strong.textContent = 'Nueva versión disponible';
      var span = document.createElement('span');
      span.textContent = 'Se actualizará sola cuando termines.';
      text.appendChild(strong);
      text.appendChild(span);
      var button = document.createElement('button');
      button.type = 'button';
      button.className = 'btn btn-primary btn-small';
      button.textContent = 'Actualizar ahora';
      button.addEventListener('click', function () { applyUpdate(true); });
      box.appendChild(text);
      box.appendChild(button);
      document.body.appendChild(box);
    }
    box.hidden = false;
  }

  function applyUpdate(force) {
    if (!pendingWorker) return;
    if (!force && !canApplyUpdate()) {
      scheduleUpdateCheck();
      return;
    }
    if (force && (hasOpenOverlay() || hasDirtyForm()) && !window.confirm('Hay datos sin guardar. ¿Actualizar de todos modos?')) return;
    var worker = pendingWorker;
    pendingWorker = null;
    if (updateTimer) { window.clearTimeout(updateTimer); updateTimer = null; }
    if (worker.postMessage) worker.postMessage({ type: 'SKIP_WAITING' });
  }

  function scheduleUpdateCheck() {
    if (!pendingWorker || updateTimer) return;
    updateTimer = window.setTimeout(function () {
      updateTimer = null;
      applyUpdate(false);
    }, 3000);
  }

  function setupAutoUpdate(reg) {
    ['input', 'change', 'submit'].forEach(function (type) {
      document.addEventListener(type, function (event) {
        lastActivityAt = Date.now();
        var form = event.target && event.target.closest ? event.target.closest('form') : null;
        if (form && type !== 'submit') form.dataset.dirty = '1';
      }, true);
    });
    document.addEventListener('submit', function (event) {
      if (event.target) event.target.dataset.dirty = '';
    }, true);
    document.addEventListener('reset', function (event) {
      if (event.target) event.target.dataset.dirty = '';
    }, true);

    if (hadController) {
      reg.addEventListener('updatefound', function () {
        var next = reg.installing;
        if (!next) return;
        next.addEventListener('statechange', function () {
          if (next.state === 'installed' && navigator.serviceWorker.controller) {
            updateReady = true;
            pendingWorker = next;
            showUpdatePrompt();
            scheduleUpdateCheck();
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

  function getRegistration() {
    if (!('serviceWorker' in navigator)) return Promise.reject(new Error('Service worker no disponible.'));
    if (!regPromise) {
      hadController = !!navigator.serviceWorker.controller;
      regPromise = navigator.serviceWorker.register('/sw.js', { scope: '/' })
        .catch(function () { return navigator.serviceWorker.getRegistration('/'); })
        .then(function (reg) {
          if (!reg) throw new Error('No se pudo registrar el service worker.');
          setupAutoUpdate(reg);
          return reg;
        })
        .catch(function (err) { regPromise = null; throw err; });
    }
    return regPromise;
  }

  function getPushSubscription() {
    if (!supported()) return Promise.resolve(null);
    return getRegistration().then(function (reg) {
      if (!reg.pushManager) return null;
      return reg.pushManager.getSubscription().catch(function () { return null; });
    }).catch(function () { return null; });
  }

  function hasActiveNotifications() {
    if (!supported() || Notification.permission !== 'granted') return Promise.resolve(false);
    return getPushSubscription().then(function (sub) { return !!sub; });
  }

  function postNotify(body) {
    return fetch('/api/notify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
      body: JSON.stringify(body)
    }).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) {
        if (!res.ok) throw new Error(data.error || 'No se pudo completar la acción.');
        return data;
      });
    });
  }

  function linkTurn(info, sub, force) {
    var code = cleanCode(info && info.code);
    if (!code) return Promise.resolve(false);
    var payload = sub || getSavedSub();
    if (!payload || !payload.endpoint || !payload.keys) return Promise.resolve(false);
    if (!force && getSavedCode() === code) return Promise.resolve(true);

    return postNotify({
      action: 'subscribe',
      code: code,
      barberId: String((info && info.barberId) || ''),
      subscription: payload
    }).then(function () {
      setSavedCode(code);
      return true;
    });
  }

  function unlinkTurn(code) {
    var c = cleanCode(code || getSavedCode());
    setSavedCode('');
    if (!c) return Promise.resolve();
    return postNotify({ action: 'unsubscribe', code: c }).catch(function () {});
  }

  function showModal() {
    if (!modalEl) return;
    lastFocused = document.activeElement;
    setStatus('');
    setRetryMode(false);
    modalEl.hidden = false;
    document.body.classList.add('modal-open');
    var target = btnOn || modalEl.querySelector('button');
    if (target && typeof target.focus === 'function') target.focus();
  }

  function hideModal() {
    if (!modalEl) return;
    modalEl.hidden = true;
    document.body.classList.remove('modal-open');
    setStatus('');
    if (lastFocused && typeof lastFocused.focus === 'function') lastFocused.focus();
    lastFocused = null;
  }

  function rollbackSubscription(sub) {
    try { if (sub && typeof sub.unsubscribe === 'function') sub.unsubscribe().catch(function () {}); } catch (e) {}
    setSavedSub(null);
    setPref('off');
  }

  function activateNotifications() {
    if (busy) return;
    busy = true;
    setBusy(true);
    setStatus('');

    if (!supported()) {
      setStatus('Este navegador no admite notificaciones push.', true);
      busy = false;
      setBusy(false);
      return;
    }

    var currentSub = null;
    getRegistration()
      .then(function () {
        if (Notification.permission === 'denied') throw new Error(blockedMessage());
        if (Notification.permission !== 'granted') return Notification.requestPermission();
        return Notification.permission;
      })
      .then(function (perm) {
        if (perm === 'denied') throw new Error(blockedMessage());
        if (perm !== 'granted') throw new Error('No diste permiso a las notificaciones. Puedes volver a pulsar “Activar”.');
        return getPushSubscription();
      })
      .then(function (sub) {
        if (sub) return sub;
        return getRegistration().then(function (reg) {
          return reg.pushManager.subscribe({
            userVisibleOnly: true,
            applicationServerKey: urlBase64ToUint8Array(VAPID_PUBLIC_KEY)
          });
        });
      })
      .then(function (sub) {
        currentSub = sub;
        setSavedSub(sub);
        setPref('on');
        var mine = getMyTurn();
        if (!mine || !cleanCode(mine.code)) return false;
        return linkTurn(mine, sub, true);
      })
      .then(function () {
        setRetryMode(false);
        hideModal();
        getRegistration().then(function (reg) {
          return reg.showNotification('Notificaciones activadas', {
            body: 'Te avisaremos cuando falten 15 minutos para tu turno.',
            icon: '/icon-192.png',
            badge: '/icon-192.png',
            tag: 'notify-enabled',
            silent: false
          });
        }).catch(function () {});
      })
      .catch(function (err) {
        if (currentSub) rollbackSubscription(currentSub);
        setRetryMode(Notification.permission === 'denied');
        setStatus(err && err.message ? err.message : 'No se pudieron activar las notificaciones.', true);
      })
      .then(function () {
        busy = false;
        setBusy(false);
      });
  }

  function declineNotifications() {
    if (busy) return;
    setPref('off');
    unlinkTurn(getSavedCode());
    setRetryMode(false);
    hideModal();
  }

  function syncExistingTurn() {
    return getPushSubscription().then(function (sub) {
      if (!sub) return;
      setSavedSub(sub);
      var mine = getMyTurn();
      if (mine && cleanCode(mine.code)) return linkTurn(mine, sub, false);
    }).catch(function () {});
  }

  function init() {
    hasActiveNotifications().then(function (active) {
      if (active) {
        setPref('on');
        hideModal();
        syncExistingTurn();
        return;
      }
      if (getPref() === 'off') { hideModal(); return; }
      showModal();
      if (!supported()) {
        setRetryMode(false);
        setStatus('Este navegador no admite notificaciones push.', true);
      } else if (Notification.permission === 'denied') {
        setRetryMode(true);
        setStatus(blockedMessage(), true);
      }
    }).catch(function () {
      if (getPref() !== 'off') {
        showModal();
        setStatus('No se pudo comprobar el estado de las notificaciones.', true);
      }
    });
  }

  if (btnOn) btnOn.addEventListener('click', activateNotifications);
  if (btnOff) btnOff.addEventListener('click', declineNotifications);

  if (modalEl) {
    modalEl.addEventListener('click', function (event) {
      if (event.target === modalEl) declineNotifications();
    });
  }

  document.addEventListener('keydown', function (event) {
    if (event.key === 'Escape' && modalEl && !modalEl.hidden) {
      event.preventDefault();
      declineNotifications();
    }
  });

  window.addEventListener('barberia-turno', function (event) {
    var info = event.detail || null;
    if (!info || !cleanCode(info.code)) {
      unlinkTurn(getSavedCode());
      return;
    }
    hasActiveNotifications().then(function (active) {
      if (!active) {
        if (getPref() !== 'off') showModal();
        return;
      }
      setPref('on');
      return getPushSubscription().then(function (sub) {
        if (!sub) return;
        setSavedSub(sub);
        return linkTurn(info, sub, false).catch(function () {});
      });
    }).catch(function () {});
  });

  // --- Aviso para instalar la PWA en cualquier navegador ---
  var INSTALL_DISMISS = 'turniqo_install_dismissed';
  var installEvent = null;
  var installShown = false;
  var installTries = 0;
  var installNowBtn = null;

  function standaloneMode() {
    return window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
  }

  function installDismissed() {
    try { return sessionStorage.getItem(INSTALL_DISMISS) === '1'; } catch (e) { return false; }
  }

  function installHelpText() {
    var ua = navigator.userAgent || '';
    var isIos = /iphone|ipad|ipod/i.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    if (isIos) return 'En Safari: toca Compartir y elige «Agregar a inicio».';
    if (/Android/i.test(ua)) return 'Abre el menú del navegador y elige «Instalar aplicación» o «Agregar a pantalla de inicio».';
    if (/Firefox/i.test(ua)) return 'En Android: menú → «Agregar a pantalla de inicio». En escritorio, ábrelo en Chrome o Edge para instalarlo.';
    return 'Usa el ícono de instalar de la barra de direcciones o el menú del navegador → «Instalar aplicación».';
  }

  function hideInstallPrompt() {
    var box = document.getElementById('install-prompt');
    if (box) box.hidden = true;
  }

  function canShowInstall() {
    var notify = document.getElementById('notify-modal');
    if (notify && !notify.hidden) return false;
    var staff = document.getElementById('staff-push-prompt');
    if (staff && !staff.hidden) return false;
    return true;
  }

  function buildInstallPrompt() {
    var box = document.createElement('div');
    box.id = 'install-prompt';
    box.className = 'install-prompt';
    box.setAttribute('role', 'region');
    box.setAttribute('aria-label', 'Instalar la aplicación');

    var logo = document.createElement('img');
    logo.src = '/logo.png';
    logo.alt = '';
    logo.width = 40;
    logo.height = 40;
    logo.className = 'install-logo';

    var text = document.createElement('div');
    text.className = 'install-text';
    var strong = document.createElement('strong');
    var manifest = document.querySelector('link[rel="manifest"]');
    strong.textContent = manifest && /panel/i.test(manifest.getAttribute('href') || '') ? 'Instala el panel' : 'Instala Turniqo';
    var help = document.createElement('span');
    help.textContent = installHelpText();
    text.appendChild(strong);
    text.appendChild(help);

    var actions = document.createElement('div');
    actions.className = 'install-actions';
    var later = document.createElement('button');
    later.type = 'button';
    later.className = 'btn btn-ghost btn-small';
    later.textContent = 'Ahora no';
    later.addEventListener('click', function () {
      try { sessionStorage.setItem(INSTALL_DISMISS, '1'); } catch (e) {}
      hideInstallPrompt();
    });
    var now = document.createElement('button');
    now.type = 'button';
    now.className = 'btn btn-primary btn-small';
    now.textContent = 'Instalar';
    now.addEventListener('click', function () {
      if (installEvent) {
        var install = installEvent;
        installEvent = null;
        install.prompt();
        install.userChoice.then(hideInstallPrompt, hideInstallPrompt);
        return;
      }
      now.disabled = true;
      now.textContent = 'Preparando…';
      var started = Date.now();
      var timer = window.setInterval(function () {
        if (installEvent) {
          window.clearInterval(timer);
          now.disabled = false;
          now.textContent = 'Instalar ahora';
          return;
        }
        if (Date.now() - started > 3500) {
          window.clearInterval(timer);
          now.disabled = false;
          now.textContent = 'Instalar';
          var help = document.querySelector('#install-prompt .install-text span');
          if (help) help.textContent = installHelpText();
          var box = document.getElementById('install-prompt');
          if (box) box.classList.add('is-help');
        }
      }, 250);
    });
    installNowBtn = now;
    actions.appendChild(later);
    actions.appendChild(now);

    box.appendChild(logo);
    box.appendChild(text);
    box.appendChild(actions);
    document.body.appendChild(box);
    return box;
  }

  function showInstallPrompt() {
    if (installShown || standaloneMode() || installDismissed()) return;
    if (!canShowInstall()) {
      if (installTries++ < 15) window.setTimeout(showInstallPrompt, 2000);
      return;
    }
    installShown = true;
    var box = document.getElementById('install-prompt') || buildInstallPrompt();
    box.hidden = false;
    if (installEvent && installNowBtn) installNowBtn.textContent = 'Instalar';
  }

  function setupInstallPrompt() {
    window.addEventListener('beforeinstallprompt', function (event) {
      event.preventDefault();
      installEvent = event;
      if (installShown) {
        if (installNowBtn) installNowBtn.textContent = 'Instalar';
      } else {
        showInstallPrompt();
      }
    });
    window.addEventListener('appinstalled', function () {
      installEvent = null;
      hideInstallPrompt();
    });
    if (!standaloneMode() && !installDismissed()) {
      window.setTimeout(showInstallPrompt, 2500);
    }
  }

  setupInstallPrompt();
  init();
})();
