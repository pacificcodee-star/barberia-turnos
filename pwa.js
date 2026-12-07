/* PWA + notificaciones push del turno */
(function () {
  'use strict';

  var VAPID_PUBLIC_KEY = 'BG5jmpLSqdVbdfCmN2DSF70DPG_WSQx3bHSFPIfM6qSwm67vLuee_gPx27-XFcw8XGG2H0ln2___kjPq21Yxmeg';
  var PREF_KEY = 'barberia_notify_pref';
  var CODE_KEY = 'barberia_notify_code';
  var MY_TURN_KEY = 'barberia_mi_turno_v2';

  var promptEl = document.getElementById('notify-prompt');
  var statusEl = document.getElementById('notify-status');
  var btnOn = document.getElementById('btn-notify-activar');
  var btnOff = document.getElementById('btn-notify-omitir');

  function getPref() { try { return localStorage.getItem(PREF_KEY); } catch (e) { return null; } }
  function setPref(v) { try { localStorage.setItem(PREF_KEY, v); } catch (e) {} }
  function getSavedCode() { try { return localStorage.getItem(CODE_KEY) || ''; } catch (e) { return ''; } }
  function setSavedCode(v) { try { if (v) localStorage.setItem(CODE_KEY, v); else localStorage.removeItem(CODE_KEY); } catch (e) {} }
  function getMyTurn() {
    try { return JSON.parse(localStorage.getItem(MY_TURN_KEY) || 'null'); } catch (e) { return null; }
  }

  function setStatus(msg, bad) {
    if (!statusEl) return;
    statusEl.textContent = msg;
    statusEl.style.color = bad ? '#b83a2d' : '#176a4a';
    statusEl.hidden = false;
  }

  function urlBase64ToUint8Array(base64String) {
    var padding = '='.repeat((4 - (base64String.length % 4)) % 4);
    var base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
    var raw = atob(base64);
    var arr = new Uint8Array(raw.length);
    for (var i = 0; i < raw.length; i++) arr[i] = raw.charCodeAt(i);
    return arr;
  }

  function supported() {
    return 'Notification' in window && 'serviceWorker' in navigator && 'PushManager' in window;
  }

  async function subscribeAndSave(info) {
    if (!supported()) { setStatus('Este navegador no admite notificaciones.', true); return false; }
    try {
      var perm = Notification.permission;
      if (perm !== 'granted') perm = await Notification.requestPermission();
      if (perm !== 'granted') { setStatus('Permiso de notificaciones no concedido.', true); return false; }

      var reg = await navigator.serviceWorker.ready;
      var sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(VAPID_PUBLIC_KEY)
      });
      var code = String((info && info.code) || '').trim().toUpperCase();
      var res = await fetch('/api/notify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
        body: JSON.stringify({
          action: 'subscribe',
          code: code,
          barberId: (info && info.barberId) || '',
          subscription: sub.toJSON()
        })
      });
      var data = await res.json().catch(function () { return {}; });
      if (!res.ok) throw new Error(data.error || 'No se pudo activar.');
      setSavedCode(code);
      setStatus(code ? 'Notificaciones activadas para tu turno.' : 'Notificaciones activadas. Se vincularán a tu próximo turno.');
      setPref('on');
      if (promptEl) promptEl.hidden = true;
      return true;
    } catch (e) {
      setStatus('No se pudieron activar las notificaciones en este navegador.', true);
      return false;
    }
  }

  async function unsubscribe(code) {
    var old = String(code || getSavedCode() || '').trim().toUpperCase();
    if (!old) return;
    try {
      await fetch('/api/notify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
        body: JSON.stringify({ action: 'unsubscribe', code: old })
      });
    } catch (e) {}
    setSavedCode('');
  }

  function showPrompt() {
    if (!promptEl) return;
    var pref = getPref();
    if (pref === 'off') { promptEl.hidden = true; return; }
    if (pref === 'on') {
      promptEl.hidden = true;
      if (supported() && Notification.permission === 'granted') {
        var mine = getMyTurn();
        if (mine && mine.code) subscribeAndSave(mine);
      }
      return;
    }
    promptEl.hidden = false;
    if (!supported()) setStatus('Este navegador no admite notificaciones push.', true);
  }

  if (btnOn) btnOn.addEventListener('click', function () { subscribeAndSave(getMyTurn()); });
  if (btnOff) btnOff.addEventListener('click', function () {
    setPref('off');
    unsubscribe();
    if (promptEl) promptEl.hidden = true;
  });

  window.addEventListener('barberia-turno', function (event) {
    var info = event.detail || null;
    if (!info) { unsubscribe(); return; }
    if (getPref() === 'on') subscribeAndSave(info);
  });

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(function () {});
  }
  showPrompt();
})();
