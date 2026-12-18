/* Avisos del equipo en el panel: push en la PWA/navegador y respaldo local. */
(function () {
  'use strict';

  var VAPID = (document.querySelector('meta[name="vapid-public-key"]') || {}).content || '';
  var SESSION_KEY = 'turniqo_admin_session_v1';
  var PROMPT_KEY = 'turniqo_staff_prompt_dismissed';
  var supported = 'Notification' in window && 'serviceWorker' in navigator;
  var pushSupported = supported && 'PushManager' in window && !!VAPID;
  var state = { name: 'checking', message: 'Comprobando…', push: false };
  var listeners = [];
  var regPromise = null;

  function token() {
    try {
      var saved = JSON.parse(sessionStorage.getItem(SESSION_KEY) || 'null');
      return saved && saved.token ? saved.token : '';
    } catch (e) { return ''; }
  }

  function set(name, message, push) {
    state = { name: name, message: message || '', push: !!push };
    listeners.forEach(function (fn) { try { fn(state); } catch (e) {} });
  }

  function onChange(fn) {
    listeners.push(fn);
    fn(state);
  }

  function bytes(base64) {
    var padded = (base64 + '='.repeat((4 - (base64.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/');
    return Uint8Array.from(atob(padded), function (char) { return char.charCodeAt(0); });
  }

  function blockedHelp() {
    var ua = navigator.userAgent || '';
    if (/Safari/i.test(ua) && !/Chrome|Chromium|Edg|Firefox/i.test(ua)) {
      return 'Están bloqueados. En Safari: Ajustes para este sitio → Notificaciones → Permitir. En iPhone instala el panel en la pantalla de inicio.';
    }
    return 'Están bloqueados. Toca el candado junto a la dirección → Notificaciones → Permitir, y recarga.';
  }

  function registration() {
    if (!('serviceWorker' in navigator)) return Promise.reject(new Error('Service worker no disponible.'));
    if (!regPromise) {
      regPromise = navigator.serviceWorker.register('/sw.js', { scope: '/', updateViaCache: 'none' })
        .then(function () { return navigator.serviceWorker.ready; })
        .catch(function (err) { regPromise = null; throw err; });
    }
    return regPromise;
  }

  function save(subscription) {
    var savedToken = token();
    if (!savedToken) return Promise.reject(new Error('Inicia sesión de nuevo para activar los avisos.'));
    return fetch('/api/staff-notify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
      body: JSON.stringify({
        token: savedToken,
        subscription: typeof subscription.toJSON === 'function' ? subscription.toJSON() : subscription
      })
    }).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) {
        if (!res.ok) throw new Error(data.error || 'No se pudo guardar este dispositivo.');
        return data;
      });
    });
  }

  function remove(subscription) {
    var savedToken = token();
    if (!savedToken || !subscription) return Promise.resolve();
    return fetch('/api/staff-notify', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
      body: JSON.stringify({ token: savedToken, endpoint: subscription.endpoint })
    }).catch(function () {});
  }

  function sync() {
    if (!supported) { set('unsupported', 'Este navegador no admite avisos.', false); return Promise.resolve(false); }
    if (Notification.permission === 'denied') { set('denied', blockedHelp(), false); return Promise.resolve(false); }
    if (Notification.permission !== 'granted') { set('off', 'Activa los avisos para recibir turnos nuevos.', false); return Promise.resolve(false); }
    if (!pushSupported) { set('local', 'Avisos activos mientras el panel esté abierto.', false); return Promise.resolve(true); }
    return registration().then(function (reg) {
      if (!reg || !reg.pushManager) throw new Error('El navegador no pudo iniciar el servicio de avisos. Recarga la página.');
      return reg.pushManager.getSubscription().then(function (existing) {
        if (existing) return existing;
        return reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytes(VAPID) });
      }).then(save).then(function () {
        set('on', 'Avisos activos en este dispositivo.', true);
        return true;
      });
    }).catch(function (err) {
      var text = String((err && (err.name + ' ' + err.message)) || err || '');
      if (/AbortError|push service|Registration failed|NotAllowed/i.test(text)) {
        set('local', 'Avisos activos mientras el panel esté abierto (este navegador no permite push en segundo plano).', false);
        return true;
      }
      set('error', (err && err.message) || 'No se pudieron activar los avisos.', false);
      return false;
    });
  }

  function enable() {
    if (!supported) return sync();
    set('working', 'Conectando los avisos…', false);
    var permission = Notification.permission;
    if (permission !== 'granted') {
      return Promise.resolve().then(function () {
        try { return Notification.requestPermission(); } catch (e) { return 'default'; }
      }).then(function (result) {
        permission = result || Notification.permission;
        return afterPermission(permission);
      });
    }
    return afterPermission(permission);
  }

  function afterPermission(permission) {
    if (permission === 'denied') { set('denied', blockedHelp(), false); return false; }
    if (permission !== 'granted') { set('off', 'Para activarlos elige «Permitir» cuando el navegador pregunte.', false); return false; }
    return sync();
  }

  function disable() {
    return registration().then(function (reg) {
      return reg && reg.pushManager ? reg.pushManager.getSubscription() : null;
    }).catch(function () { return null; }).then(function (subscription) {
      return remove(subscription).then(function () {
        return subscription ? subscription.unsubscribe().catch(function () {}) : null;
      });
    }).then(function () {
      set('off', 'Avisos desactivados en este dispositivo.', false);
    });
  }

  function showLocal(title, body, url, tag) {
    if (!supported || Notification.permission !== 'granted') return Promise.resolve(false);
    return registration().then(function (reg) {
      if (!reg) return false;
      return reg.showNotification(title, {
        body: body || '',
        icon: '/icon-192.png',
        badge: '/icon-192.png',
        tag: tag || ('turniqo-' + Date.now()),
        renotify: true,
        silent: false,
        vibrate: [300, 120, 300],
        data: { url: url || '/acceso' }
      }).then(function () { return true; });
    }).catch(function () { return false; });
  }

  function notifyLocal(title, body, url, tag) {
    if (state.name !== 'local') return;
    showLocal(title, body, url || '/acceso', tag || 'turniqo-staff');
  }

  var notices = [];
  var unread = 0;

  function timeLabel(value) {
    var date = new Date(value || '');
    if (Number.isNaN(date.getTime())) return '';
    return new Intl.DateTimeFormat('es-CO', { hour: 'numeric', minute: '2-digit', hour12: true, timeZone: 'America/Bogota' }).format(date);
  }

  function dayLabel(value) {
    var date = new Date(value || '');
    if (Number.isNaN(date.getTime())) return '';
    var today = new Date();
    if (date.toDateString() === today.toDateString()) return 'Hoy';
    var yesterday = new Date();
    yesterday.setDate(yesterday.getDate() - 1);
    if (date.toDateString() === yesterday.toDateString()) return 'Ayer';
    return new Intl.DateTimeFormat('es-CO', { day: '2-digit', month: 'short', timeZone: 'America/Bogota' }).format(date);
  }

  function moneyLabel(value) {
    return '$' + Math.round(Number(value) || 0).toLocaleString('es-CO');
  }

  function noticeCopy(notice) {
    var who = notice.client || 'Cliente';
    var barber = notice.barberName ? ' · ' + notice.barberName : '';
    if (notice.type === 'join') return { title: 'Nuevo turno', body: '#' + notice.number + ' ' + who + ' · ' + (notice.service || 'Servicio') + barber, tone: 'blue' };
    if (notice.type === 'cancel') return { title: notice.actor === 'equipo' ? 'Turno cancelado por el equipo' : 'Turno cancelado por el cliente', body: '#' + notice.number + ' ' + who + barber, tone: 'red' };
    if (notice.type === 'renew') return { title: 'Turno renovado', body: '#' + notice.number + ' → #' + notice.newNumber + ' ' + who + barber, tone: 'amber' };
    if (notice.type === 'call') return { title: 'Turno llamado', body: '#' + notice.number + ' ' + who + barber, tone: 'blue' };
    if (notice.type === 'attend') return { title: 'Cliente en atención', body: '#' + notice.number + ' ' + who + (notice.service ? ' · ' + notice.service : '') + barber, tone: 'blue' };
    if (notice.type === 'noshow') return { title: 'Cliente no asistió', body: '#' + notice.number + ' ' + who + barber, tone: 'red' };
    if (notice.type === 'confirm') return { title: 'Asistencia confirmada', body: '#' + notice.number + ' ' + who + barber, tone: 'green' };
    if (notice.type === 'done') return { title: 'Turno finalizado', body: '#' + notice.number + ' ' + who + (notice.price ? ' · ' + moneyLabel(notice.price) : '') + barber, tone: 'green' };
    if (notice.type === 'soon') return { title: 'Turno próximo', body: '#' + notice.number + ' ' + who + ' · faltan ' + notice.minutesLeft + ' min' + barber, tone: 'amber' };
    return { title: 'Aviso', body: who, tone: 'blue' };
  }

  var NOTICE_ICON = '<svg viewBox="0 0 20 20" width="18" height="18" fill="none"><path d="M10 3a4.5 4.5 0 0 0-4.5 4.5c0 3-1 4.2-1.5 5h12c-.5-.8-1.5-2-1.5-5A4.5 4.5 0 0 0 10 3Z" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/><path d="M8.3 15.5a1.8 1.8 0 0 0 3.4 0" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>';

  function renderNotices() {
    var list = document.getElementById('staff-notify-list');
    var summary = document.getElementById('staff-notify-summary');
    var badge = document.getElementById('staff-bell-badge');
    if (badge) {
      badge.hidden = !unread;
      badge.textContent = unread > 9 ? '9+' : String(unread);
    }
    if (summary) summary.textContent = unread ? unread + ' sin leer' : (notices.length ? notices.length + ' avisos' : 'Sin avisos.');
    if (!list) return;
    list.innerHTML = '';
    if (!notices.length) {
      var empty = document.createElement('div');
      empty.className = 'nt-empty';
      empty.innerHTML = '<span class="nt-ico nt-ico-muted" aria-hidden="true">' + NOTICE_ICON + '</span><strong>Sin avisos nuevos</strong><p>Aquí verás los turnos nuevos, cancelados, renovados y finalizados.</p>';
      list.appendChild(empty);
      return;
    }
    var lastDay = '';
    notices.slice(0, 20).forEach(function (notice, index) {
      var day = dayLabel(notice.at);
      if (day && day !== lastDay) {
        lastDay = day;
        var head = document.createElement('div');
        head.className = 'nt-day';
        head.textContent = day;
        list.appendChild(head);
      }
      var copy = noticeCopy(notice);
      var item = document.createElement('div');
      item.className = 'nt-item' + (index < unread ? ' is-unread' : '');
      var ico = document.createElement('span');
      ico.className = 'nt-ico nt-ico-' + copy.tone;
      ico.setAttribute('aria-hidden', 'true');
      ico.innerHTML = NOTICE_ICON;
      var text = document.createElement('div');
      text.className = 'nt-text';
      var strong = document.createElement('strong');
      strong.textContent = copy.title;
      var body = document.createElement('span');
      body.textContent = copy.body;
      var time = document.createElement('time');
      time.textContent = timeLabel(notice.at);
      text.appendChild(strong);
      text.appendChild(body);
      if (time.textContent) text.appendChild(time);
      item.appendChild(ico);
      item.appendChild(text);
      list.appendChild(item);
    });
  }

  function setNotices(items, unreadCount) {
    notices = Array.isArray(items) ? items.slice(0, 30) : [];
    unread = Math.max(0, Number(unreadCount) || 0);
    renderNotices();
  }

  function markSeen() {
    var savedToken = token();
    if (!savedToken) return Promise.resolve();
    return fetch('/api/staff-notifications', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Accept': 'application/json', 'Authorization': 'Bearer ' + savedToken },
      body: JSON.stringify({ token: savedToken, action: 'seen' })
    }).then(function () {
      unread = 0;
      renderNotices();
    }).catch(function () {});
  }

  window.staffPush = {
    get state() { return state; },
    onChange: onChange,
    enable: enable,
    sync: sync,
    test: function () { return showLocal('Prueba de aviso', 'Así te llegarán los turnos nuevos.', '/acceso', 'turniqo-staff-test'); },
    notifyLocal: notifyLocal,
    setNotices: setNotices,
    disable: disable
  };

  /* ------------------------- Interfaz ------------------------- */
  var bell = document.getElementById('staff-bell');
  var bellBadge = document.getElementById('staff-bell-badge');
  var dialog = document.getElementById('staff-notify-dialog');
  var closeBtn = document.getElementById('staff-notify-close');
  var statusEl = document.getElementById('staff-notify-status');
  var enableBtn = document.getElementById('staff-notify-enable');
  var testBtn = document.getElementById('staff-notify-test');
  var disableBtn = document.getElementById('staff-notify-disable');
  var prompt = document.getElementById('staff-push-prompt');
  var promptStatus = document.getElementById('staff-push-status');
  var promptEnable = document.getElementById('staff-push-enable');
  var promptClose = document.getElementById('staff-push-close');

  function dismissed() {
    try { return sessionStorage.getItem(PROMPT_KEY) === '1'; } catch (e) { return false; }
  }

  function hidePrompt() {
    if (prompt) prompt.hidden = true;
  }

  function openDialog() {
    if (!dialog) return;
    if (!dialog.open) dialog.show();
    markSeen();
  }

  function closeDialog() {
    if (dialog && dialog.open) dialog.close();
  }

  window.staffPush.onChange(function (current) {
    var active = current.name === 'on' || current.name === 'local';
    if (statusEl) statusEl.textContent = current.message;
    if (promptStatus) promptStatus.textContent = current.message;
    if (bellBadge) bellBadge.hidden = !unread;
    if (enableBtn) enableBtn.hidden = active || current.name === 'denied' || current.name === 'unsupported';
    if (testBtn) testBtn.hidden = !active;
    if (disableBtn) disableBtn.hidden = !active;
    if (prompt) {
      prompt.hidden = active || dismissed() || !token() || current.name === 'unsupported' || current.name === 'denied';
    }
  });

  if (bell) bell.addEventListener('click', openDialog);
  if (closeBtn) closeBtn.addEventListener('click', closeDialog);
  document.addEventListener('click', function (event) {
    if (!dialog || !dialog.open) return;
    if (dialog.contains(event.target) || (bell && bell.contains(event.target))) return;
    dialog.close();
  });
  document.addEventListener('keydown', function (event) {
    if (event.key === 'Escape' && dialog && dialog.open) dialog.close();
  });
  if (enableBtn) enableBtn.addEventListener('click', function () { enableBtn.disabled = true; enable().then(function () { enableBtn.disabled = false; }); });
  if (testBtn) testBtn.addEventListener('click', function () { window.staffPush.test(); });
  if (disableBtn) disableBtn.addEventListener('click', function () { disableBtn.disabled = true; disable().then(function () { disableBtn.disabled = false; }); });
  if (promptEnable) promptEnable.addEventListener('click', function () { promptEnable.disabled = true; enable().then(function () { promptEnable.disabled = false; }); });
  if (promptClose) promptClose.addEventListener('click', function () {
    try { sessionStorage.setItem(PROMPT_KEY, '1'); } catch (e) {}
    hidePrompt();
  });

  function start() {
    if (!token()) { set('off', 'Inicia sesión para activar los avisos.', false); return; }
    sync();
  }

  window.addEventListener('turniqo:session', start);
  window.addEventListener('turniqo:session-ended', function () {
    var savedToken = token();
    if (savedToken) {
      registration().then(function (reg) {
        return reg && reg.pushManager ? reg.pushManager.getSubscription() : null;
      }).then(function (subscription) {
        if (!subscription) return;
        return fetch('/api/staff-notify', {
          method: 'DELETE',
          headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
          body: JSON.stringify({ token: savedToken, endpoint: subscription.endpoint })
        });
      }).catch(function () {});
    }
    hidePrompt();
    closeDialog();
    set('off', 'Inicia sesión para activar los avisos.', false);
  });
  start();
})();
