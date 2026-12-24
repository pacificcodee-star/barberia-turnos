/**
 * Página de comprobante/consulta de turno.
 */
(function () {
  'use strict';

  var API_URL = '/api/queue';
  var STORAGE_KEY = 'barberia_turnos_v2';
  var MY_TURN_KEY = 'barberia_mi_turno_v2';
  var POLL_MS = 5000;

  var CONFIG = {
    barbers: [
      { id: 'carlos', name: 'Carlos' },
      { id: 'miguel', name: 'Miguel' },
      { id: 'andres', name: 'Andrés' }
    ],
    services: [
      { name: 'Corte', duration: 20 },
      { name: 'Corte + barba', duration: 35 },
      { name: 'Barba', duration: 15 },
      { name: 'Cejas / perfilado', duration: 10 }
    ]
  };
  var BARBERS = CONFIG.barbers.slice();

  var state = { lastNumber: 0, barbers: {} };
  var pollTimer = null;
  var currentCode = '';

  var loadingEl = document.getElementById('ticket-loading');
  var notFoundEl = document.getElementById('ticket-not-found');
  var viewEl = document.getElementById('ticket-view');
  var tNumero = document.getElementById('t-numero');
  var tBarbero = document.getElementById('t-barbero');
  var tNombre = document.getElementById('t-nombre');
  var tTelefono = document.getElementById('t-telefono');
  var tServicio = document.getElementById('t-servicio');
  var tEstado = document.getElementById('t-estado');
  var tEstadoTexto = document.getElementById('t-estado-texto');
  var tPosicion = document.getElementById('t-posicion');
  var tCodigo = document.getElementById('t-codigo');
  var btnCopiar = document.getElementById('btn-copiar');
  var btnRefrescar = document.getElementById('btn-refrescar');
  var btnSacarOtro = document.getElementById('btn-sacar-otro');
  var btnNuevoTurno = document.getElementById('btn-nuevo-turno');
  var btnRenovar = document.getElementById('btn-renovar');
  var btnConfirmarAsistencia = document.getElementById('btn-confirmar-asistencia');
  var btnCancelar = document.getElementById('btn-cancelar');
  var tError = document.getElementById('t-error');
  var noticeModal = document.getElementById('notice-modal');
  var noticeTitle = document.getElementById('notice-title');
  var noticeMessage = document.getElementById('notice-message');
  var noticeClose = document.getElementById('notice-close');

  var noticeOnClose = null;
  function openNotice(title, message, onClose) {
    if (!noticeModal) return;
    if (noticeTitle) noticeTitle.textContent = title;
    if (noticeMessage) noticeMessage.textContent = message;
    noticeOnClose = typeof onClose === 'function' ? onClose : null;
    noticeModal.hidden = false;
    if (noticeClose) noticeClose.focus();
  }
  function closeNotice() {
    if (noticeModal) noticeModal.hidden = true;
    var action = noticeOnClose;
    noticeOnClose = null;
    if (action) action();
  }
  if (noticeClose) noticeClose.addEventListener('click', closeNotice);
  if (noticeModal) noticeModal.addEventListener('click', function (e) { if (e.target === noticeModal) closeNotice(); });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && noticeModal && !noticeModal.hidden) closeNotice(); });

  function toInt(v) { var n = Number(v); return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0; }
  function cleanCode(v) { return String(v || '').trim().toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 24); }
  function serviceDuration(service, explicit) {
    var n = toInt(explicit);
    if (n > 0) return n;
    for (var i = 0; i < CONFIG.services.length; i++) {
      if (CONFIG.services[i].name === String(service || '').trim()) return toInt(CONFIG.services[i].duration) || 15;
    }
    return 15;
  }
  function fullName(name, lastName) { return (String(name || '').trim() + ' ' + String(lastName || '').trim()).trim(); }
  function escapeHtml(str) { return String(str || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;'); }
  function getBarber(id) { for (var i = 0; i < BARBERS.length; i++) if (BARBERS[i].id === id) return BARBERS[i]; return null; }

  function defaultBarberState() { return { lastNumber: 0, currentNumber: 0, currentName: '', currentLastName: '', currentPhone: '', currentService: '', currentDuration: 0, currentCode: '', servedCount: 0, waiting: [] }; }
  function normalizeState(s) {
    var out = { lastNumber: 0, barbers: {} };
    if (!s || typeof s !== 'object') return out;
    out.lastNumber = toInt(s.lastNumber);
    if (s.barbers && typeof s.barbers === 'object') {
      for (var k in s.barbers) { if (Object.prototype.hasOwnProperty.call(s.barbers, k)) out.barbers[k] = normalizeBarber(s.barbers[k]); }
    }
    return out;
  }
  function normalizeBarber(b) {
    var base = defaultBarberState();
    if (!b || typeof b !== 'object') return base;
    base.currentNumber = toInt(b.currentNumber);
    base.currentName = typeof b.currentName === 'string' ? b.currentName : '';
    base.currentLastName = typeof b.currentLastName === 'string' ? b.currentLastName : '';
    base.currentPhone = typeof b.currentPhone === 'string' ? b.currentPhone : '';
    base.currentService = typeof b.currentService === 'string' ? b.currentService : '';
    base.currentDuration = serviceDuration(base.currentService, b.currentDuration);
    base.currentCode = typeof b.currentCode === 'string' ? cleanCode(b.currentCode) : '';
    base.servedCount = toInt(b.servedCount);
    base.waiting = Array.isArray(b.waiting) ? b.waiting.map(function (item) {
      return {
        number: toInt(item.number),
        name: typeof item.name === 'string' ? item.name : 'Cliente',
        lastName: typeof item.lastName === 'string' ? item.lastName : '',
        phone: typeof item.phone === 'string' ? item.phone : '',
        service: typeof item.service === 'string' ? item.service : '',
        duration: serviceDuration(item.service, item.duration),
        code: typeof item.code === 'string' ? cleanCode(item.code) : '',
        confirmed: item.confirmed === true,
        confirmRequestedAt: typeof item.confirmRequestedAt === 'string' ? item.confirmRequestedAt : '',
        scheduledAt: typeof item.scheduledAt === 'string' ? item.scheduledAt : '',
        joinedAt: typeof item.joinedAt === 'string' ? item.joinedAt : ''
      };
    }).filter(function (item) { return item.number > 0; }) : [];
    base.lastNumber = Math.max(toInt(b.lastNumber), base.currentNumber, base.servedCount);
    for (var i = 0; i < base.waiting.length; i++) base.lastNumber = Math.max(base.lastNumber, base.waiting[i].number);
    return base;
  }
  function getBarberState(id) { return (state.barbers && state.barbers[id]) ? normalizeBarber(state.barbers[id]) : defaultBarberState(); }

  function loadLocal() {
    try { var raw = localStorage.getItem(STORAGE_KEY); return raw ? normalizeState(JSON.parse(raw)) : { lastNumber: 0, barbers: {} }; }
    catch (e) { return { lastNumber: 0, barbers: {} }; }
  }
  function getMyTurn() {
    try {
      var raw = localStorage.getItem(MY_TURN_KEY); if (!raw) return null;
      var p = JSON.parse(raw);
      if (!p || typeof p.number !== 'number' || !p.barberId) return null;
      p.code = cleanCode(p.code);
      return p;
    } catch (e) { return null; }
  }

  async function loadConfig() {
    try {
      var res = await fetch('/api/config', { method: 'GET', headers: { 'Accept': 'application/json' }, cache: 'no-store' });
      if (!res.ok) return;
      var data = await res.json();
      if (!data || !Array.isArray(data.barbers) || !Array.isArray(data.services)) return;
      CONFIG = data;
      BARBERS = data.barbers.filter(function (b) { return b.active !== false; }).map(function (b) {
        return { id: b.id, name: b.name };
      });
    } catch (e) {}
  }

  async function postQueue(payload) {
    var res = await fetch(API_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
      body: JSON.stringify(payload)
    });
    var data = await res.json().catch(function () { return {}; });
    if (!res.ok) {
      var err = new Error(data.error || 'No se pudo completar la acción.');
      err.status = res.status;
      throw err;
    }
    return data;
  }

  async function fetchState() {
    try {
      var url = API_URL + (currentCode ? '?code=' + encodeURIComponent(currentCode) : '');
      var res = await fetch(url, { method: 'GET', headers: { 'Accept': 'application/json' }, cache: 'no-store' });
      if (!res.ok) throw new Error('API');
      state = normalizeState(await res.json());
    } catch (e) {
      state = loadLocal();
    }
    return state;
  }

  function findTurnByCode(code) {
    var needle = cleanCode(code);
    if (!needle) return null;
    for (var i = 0; i < BARBERS.length; i++) {
      var b = BARBERS[i];
      var bs = getBarberState(b.id);
      if (cleanCode(bs.currentCode) === needle && bs.currentNumber > 0) {
        return { type: 'current', barber: b, barberId: b.id, barberState: bs, number: bs.currentNumber, name: bs.currentName, lastName: bs.currentLastName, phone: bs.currentPhone, service: bs.currentService, duration: bs.currentDuration, code: bs.currentCode, currentStatus: bs.currentStatus };
      }
      for (var j = 0; j < bs.waiting.length; j++) {
        var item = bs.waiting[j];
        if (cleanCode(item.code) === needle) {
          return { type: 'waiting', barber: b, barberId: b.id, barberState: bs, number: item.number, name: item.name, lastName: item.lastName, phone: item.phone, service: item.service, duration: item.duration, code: item.code, confirmed: item.confirmed === true, confirmRequestedAt: item.confirmRequestedAt || '', scheduledAt: item.scheduledAt || '', ahead: j };
        }
      }
    }
    return null;
  }

  function render() {
    loadingEl.hidden = true;
    var result = findTurnByCode(currentCode);
    if (!result) {
      notFoundEl.hidden = false;
      viewEl.hidden = true;
      return;
    }
    notFoundEl.hidden = true;
    viewEl.hidden = false;

    tNumero.textContent = String(result.number);
    tBarbero.textContent = result.barber ? result.barber.name : 'Barbero';
    var dn = fullName(result.name, result.lastName) || result.name || 'Cliente';
    tNombre.textContent = 'Nombre: ' + dn;
    tTelefono.textContent = result.phone ? ('WhatsApp: ' + result.phone) : '';
    tServicio.textContent = result.service ? ('Servicio: ' + result.service + (result.duration ? ' · ' + result.duration + ' min' : '')) : '';

    tEstado.className = 'ticket-status';
    tPosicion.textContent = '';
    if (result.type === 'current') {
      tEstado.classList.add('is-ready');
      tEstadoTexto.textContent = '¡Es tu turno! Pasa con ' + (result.barber ? result.barber.name : 'el barbero') + '.';
      tPosicion.textContent = 'Acércate al puesto.';
    } else {
      var ahead = result.ahead;
      tEstadoTexto.textContent = ahead === 0 ? 'Eres el siguiente' : 'Estás en la lista';
      tPosicion.textContent = ahead === 0 ? 'Eres el siguiente. Prepárate.' : (ahead === 1 ? 'Hay 1 persona delante de ti.' : 'Hay ' + ahead + ' personas delante de ti.');
      if (result.confirmed) tEstadoTexto.textContent = 'Asistencia confirmada';
    }
    var activeTurn = result.type === 'waiting' || result.type === 'current';
    // Solo se bloquea cuando ya es su turno en la silla; confirmado y esperando todavía puede cancelar o renovar.
    var lockedTurn = result.type === 'current' &&
      (result.currentStatus === 'atendiendo' || result.currentStatus === 'acercandose');
    if (btnRenovar) btnRenovar.hidden = !activeTurn || lockedTurn;
    if (btnCancelar) btnCancelar.hidden = !activeTurn || lockedTurn;
    var appointmentAt = Date.parse(result.scheduledAt || '');
    var confirmAvailable = result.type === 'waiting' && !result.confirmed && !!result.confirmRequestedAt && Number.isFinite(appointmentAt) && Date.now() >= appointmentAt - 30 * 60000 && Date.now() <= appointmentAt;
    if (btnConfirmarAsistencia) btnConfirmarAsistencia.hidden = !confirmAvailable;
    if (result.type === 'waiting' && !result.confirmed && Number.isFinite(appointmentAt)) {
      tPosicion.textContent = result.confirmRequestedAt ? 'Confirma tu asistencia antes de la hora de tu cita.' : 'Te enviaremos por WhatsApp la confirmación 30 minutos antes de tu cita.';
    }
    if (tError) tError.textContent = '';

    tCodigo.textContent = result.code;
    document.title = 'Turno #' + result.number + ' | Turniqo';
  }

  async function refresh() {
    await fetchState();
    render();
  }

  function getCodeFromUrl() {
    try {
      var params = new URLSearchParams(window.location.search);
      return cleanCode(params.get('code') || '');
    } catch (e) { return ''; }
  }

  function startPolling() {
    stopPolling();
    pollTimer = window.setInterval(async function () {
      if (document.hidden) return;
      try { await refresh(); } catch (e) {}
    }, POLL_MS);
  }
  function stopPolling() { if (pollTimer) { window.clearInterval(pollTimer); pollTimer = null; } }

  document.addEventListener('visibilitychange', function () {
    if (document.hidden) stopPolling();
    else { refresh().catch(function () {}); startPolling(); }
  });

  if (btnCopiar) {
    btnCopiar.addEventListener('click', async function () {
      if (!currentCode) return;
      try {
        await navigator.clipboard.writeText(currentCode);
        btnCopiar.textContent = 'Copiado';
        setTimeout(function () { btnCopiar.textContent = 'Copiar código'; }, 1600);
      } catch (e) {
        btnCopiar.textContent = 'No se pudo copiar';
        setTimeout(function () { btnCopiar.textContent = 'Copiar código'; }, 1600);
      }
    });
  }
  if (btnRefrescar) {
    btnRefrescar.addEventListener('click', function () { refresh(); });
  }
  if (btnConfirmarAsistencia) {
    btnConfirmarAsistencia.addEventListener('click', async function () {
      var result = findTurnByCode(currentCode);
      if (!result || !result.barberId || result.type !== 'waiting') return;
      btnConfirmarAsistencia.disabled = true;
      try {
        await postQueue({ action: 'confirm', barberId: result.barberId, code: result.code });
        await refresh();
        openNotice('Asistencia confirmada', 'Tu asistencia quedó confirmada. ¡Te esperamos!');
      } catch (e) {
        if (tError) tError.textContent = (e && e.message) || 'No se pudo confirmar la asistencia.';
        await refresh();
      } finally { btnConfirmarAsistencia.disabled = false; }
    });
  }
  if (btnCancelar) {
    btnCancelar.addEventListener('click', async function () {
      var result = findTurnByCode(currentCode);
      if (!result || !result.barberId) return;
      if (!window.confirm('¿Cancelar tu turno?')) return;
      btnCancelar.disabled = true;
      try {
        await postQueue({ action: 'cancel', barberId: result.barberId, code: result.code });
        try { localStorage.removeItem(MY_TURN_KEY); } catch (e) {}
        openNotice('Turno cancelado', 'Tu turno #' + result.number + ' fue cancelado correctamente.', function () { window.location.href = 'index.html'; });
      } catch (e) {
        if (e && e.status === 409) {
          openNotice('Ups', 'Ya no se puede realizar esta acción, ha pasado el tiempo.');
          refresh();
        } else if (tError) {
          tError.textContent = (e && e.message) || 'No se pudo cancelar el turno.';
        }
      } finally { btnCancelar.disabled = false; }
    });
  }
  if (btnRenovar) {
    btnRenovar.addEventListener('click', async function () {
      var result = findTurnByCode(currentCode);
      if (!result || !result.barberId) return;
      if (!window.confirm('¿Renovar tu turno? Pasarás al final de la fila con un número nuevo.')) return;
      btnRenovar.disabled = true;
      try {
        var data = await postQueue({ action: 'reassign', barberId: result.barberId, code: result.code, duration: result.duration });
        currentCode = cleanCode(data.code || '');
        if (currentCode) {
          try { history.replaceState(null, '', '?code=' + encodeURIComponent(currentCode)); } catch (e) {}
          try {
            var mine = getMyTurn();
            if (mine) {
              mine.code = currentCode;
              if (data.number) mine.number = Number(data.number);
              localStorage.setItem(MY_TURN_KEY, JSON.stringify(mine));
            }
          } catch (e) {}
        }
        await refresh();
        var nuevoNumero = toInt(data.number);
        var nuevoCodigo = cleanCode(data.code || currentCode);
        openNotice('Turno renovado', 'Tu turno pasó al final de la fila.' +
          (nuevoNumero ? ' Nuevo número: #' + nuevoNumero + '.' : '') +
          (nuevoCodigo ? ' Código: ' + nuevoCodigo + '.' : ''));
      } catch (e) {
        if (e && e.status === 409) {
          openNotice('Ups', 'Ya no se puede realizar esta acción, ha pasado el tiempo.');
          refresh();
        } else if (tError) {
          tError.textContent = (e && e.message) || 'No se pudo renovar el turno.';
        }
      } finally { btnRenovar.disabled = false; }
    });
  }

  async function init() {
    await loadConfig();
    var codeFromUrl = getCodeFromUrl();
    currentCode = codeFromUrl;
    if (codeFromUrl) {
      // Llegó por el enlace del turno (p. ej. confirmación por WhatsApp):
      // solo se dejan las acciones del turno, sin botones para sacar otro.
      [btnSacarOtro, btnNuevoTurno, btnRefrescar].forEach(function (el) { if (el) el.hidden = true; });
    }
    if (!currentCode) {
      var mine = getMyTurn();
      if (mine && mine.code) currentCode = cleanCode(mine.code);
    }
    if (!currentCode) {
      loadingEl.hidden = true;
      notFoundEl.hidden = false;
      viewEl.hidden = true;
      if (window.turniqoLoader) window.turniqoLoader.hide();
      return;
    }
    await refresh();
    startPolling();
    if (window.turniqoLoader) window.turniqoLoader.hide();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
