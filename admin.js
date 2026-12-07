/**
 * Turnos Barbería - Panel del barbero
 * Permite llamar al siguiente turno, terminar el actual y reiniciar la fila.
 * PIN por defecto: 1234 (cámbialo abajo o configura ADMIN_PIN en Cloudflare).
 */
(function () {
  'use strict';

  var ADMIN_PIN = '1234'; // <-- cámbialo antes de publicar
  var API_URL = '/api/queue';
  var STORAGE_KEY = 'barberia_turnos_v1';
  var AUTH_KEY = 'barberia_admin_auth_v1';
  var POLL_MS = 5000;

  var state = null;
  var pollTimer = null;
  var busy = false;

  // --- DOM ---
  var pinCard = document.getElementById('pin-card');
  var pinForm = document.getElementById('form-pin');
  var pinInput = document.getElementById('pin');
  var pinError = document.getElementById('pin-error');
  var pinBtn = document.getElementById('btn-pin');
  var panel = document.getElementById('panel-admin');

  var currentNumberEl = document.getElementById('numero-actual');
  var currentNameEl = document.getElementById('nombre-actual');
  var currentServiceEl = document.getElementById('servicio-actual');
  var waitingCountEl = document.getElementById('conteo-espera');
  var servedCountEl = document.getElementById('conteo-atendidos');
  var lastNumberEl = document.getElementById('conteo-ultimo');
  var queueList = document.getElementById('lista-espera');
  var queueEmpty = document.getElementById('cola-vacia');
  var queueAnnounce = document.getElementById('cola-anuncio');
  var refreshBtn = document.getElementById('btn-refrescar');
  var nextBtn = document.getElementById('btn-siguiente');
  var doneBtn = document.getElementById('btn-terminar');
  var resetBtn = document.getElementById('btn-reiniciar');
  var adminError = document.getElementById('admin-error');

  // --- Utilidades ---
  function defaultState() {
    return {
      lastNumber: 0,
      currentNumber: 0,
      currentName: '',
      currentService: '',
      servedCount: 0,
      waiting: []
    };
  }

  function toInt(v) {
    var n = Number(v);
    return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0;
  }

  function normalizeState(s) {
    var base = defaultState();
    if (!s || typeof s !== 'object') return base;
    base.lastNumber = toInt(s.lastNumber);
    base.currentNumber = toInt(s.currentNumber);
    base.currentName = typeof s.currentName === 'string' ? s.currentName : '';
    base.currentService = typeof s.currentService === 'string' ? s.currentService : '';
    base.servedCount = toInt(s.servedCount);
    base.waiting = Array.isArray(s.waiting) ? s.waiting.map(function (item) {
      return {
        number: toInt(item.number),
        name: typeof item.name === 'string' ? item.name : 'Cliente',
        service: typeof item.service === 'string' ? item.service : '',
        joinedAt: typeof item.joinedAt === 'string' ? item.joinedAt : ''
      };
    }).filter(function (item) { return item.number > 0; }) : [];
    return base;
  }

  function loadLocal() {
    try {
      var raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return defaultState();
      return normalizeState(JSON.parse(raw));
    } catch (e) {
      return defaultState();
    }
  }

  function saveLocal(s) {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(s));
  }

  function getPin() {
    return sessionStorage.getItem(AUTH_KEY) || '';
  }

  function setPin(pin) {
    sessionStorage.setItem(AUTH_KEY, pin);
  }

  function setBusy(btn, on) {
    if (!btn) return;
    if (on) {
      btn.setAttribute('aria-busy', 'true');
      btn.disabled = true;
    } else {
      btn.removeAttribute('aria-busy');
      btn.disabled = false;
    }
  }

  function showAdminError(msg) {
    adminError.textContent = msg || '';
  }

  function announce(msg) {
    queueAnnounce.textContent = '';
    window.setTimeout(function () { queueAnnounce.textContent = msg; }, 60);
  }

  // --- API ---
  async function apiGet() {
    var res = await fetch(API_URL, {
      method: 'GET',
      headers: { 'Accept': 'application/json' },
      cache: 'no-store'
    });
    if (!res.ok) throw new Error('API error');
    return normalizeState(await res.json());
  }

  async function apiPost(payload) {
    var res = await fetch(API_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
      body: JSON.stringify(payload)
    });
    var data = await res.json().catch(function () { return {}; });
    if (!res.ok) {
      var err = new Error(data && data.error ? data.error : 'No se pudo completar la acción.');
      err.status = res.status;
      throw err;
    }
    return normalizeState(data);
  }

  async function fetchState() {
    try {
      state = await apiGet();
      return state;
    } catch (e) {
      state = loadLocal();
      return state;
    }
  }

  async function postAction(action) {
    var payload = { action: action, pin: getPin() || ADMIN_PIN };
    try {
      state = await apiPost(payload);
      saveLocal(state);
      return state;
    } catch (e) {
      if (e && e.status) throw e;
      // Fallback local
      state = loadLocal();
      applyLocalAction(action);
      saveLocal(state);
      return state;
    }
  }

  function applyLocalAction(action) {
    if (action === 'next') {
      if (state.currentNumber > 0) {
        // Auto-finish current before calling next
        state.servedCount += 1;
        state.currentNumber = 0;
        state.currentName = '';
        state.currentService = '';
      }
      if (state.waiting.length === 0) return;
      var next = state.waiting.shift();
      state.currentNumber = next.number;
      state.currentName = next.name;
      state.currentService = next.service || '';
    } else if (action === 'done') {
      if (state.currentNumber > 0) {
        state.servedCount += 1;
      }
      state.currentNumber = 0;
      state.currentName = '';
      state.currentService = '';
    } else if (action === 'reset') {
      state = defaultState();
    }
  }

  // --- Render ---
  function render() {
    if (!state) state = defaultState();

    if (state.currentNumber > 0) {
      currentNumberEl.textContent = String(state.currentNumber);
      currentNameEl.textContent = state.currentName || 'Cliente';
      currentServiceEl.textContent = state.currentService || '';
    } else {
      currentNumberEl.textContent = '—';
      currentNameEl.textContent = 'Nadie en silla todavía';
      currentServiceEl.textContent = '';
    }

    waitingCountEl.textContent = String(state.waiting.length);
    servedCountEl.textContent = String(state.servedCount);
    lastNumberEl.textContent = String(state.lastNumber);

    // Botones según contexto
    nextBtn.disabled = state.waiting.length === 0;
    doneBtn.disabled = state.currentNumber === 0;

    renderQueue();
  }

  function renderQueue() {
    queueList.innerHTML = '';

    if (!state.waiting.length) {
      queueEmpty.hidden = false;
      return;
    }
    queueEmpty.hidden = true;

    state.waiting.forEach(function (item, index) {
      var li = document.createElement('li');
      li.className = 'queue-item';

      var pos = document.createElement('span');
      pos.className = 'queue-pos';
      pos.textContent = '#' + item.number;

      var info = document.createElement('div');
      info.className = 'queue-info';

      var name = document.createElement('p');
      name.className = 'queue-name';
      name.textContent = item.name;
      info.appendChild(name);

      if (item.service) {
        var svc = document.createElement('p');
        svc.className = 'queue-service';
        svc.textContent = item.service;
        info.appendChild(svc);
      }

      li.appendChild(pos);
      li.appendChild(info);

      var badge = document.createElement('span');
      badge.className = 'queue-badge' + (index === 0 ? '' : ' queue-badge-muted');
      badge.textContent = index === 0 ? 'Siguiente' : 'Espera';
      li.appendChild(badge);

      queueList.appendChild(li);
    });
  }

  // --- Auth ---
  function isAuthed() {
    return !!sessionStorage.getItem(AUTH_KEY);
  }

  function unlock() {
    pinCard.hidden = true;
    panel.hidden = false;
    startPolling();
    fetchState().then(render).catch(function () {});
  }

  pinForm.addEventListener('submit', function (e) {
    e.preventDefault();
    pinError.textContent = '';
    var value = pinInput.value.trim();
    if (!value) {
      pinError.textContent = 'Ingresa el PIN.';
      pinInput.focus();
      return;
    }
    if (value === ADMIN_PIN) {
      setPin(value);
      unlock();
    } else {
      pinError.textContent = 'PIN incorrecto.';
      pinInput.focus();
    }
  });

  pinInput.addEventListener('input', function () {
    pinError.textContent = '';
  });

  // --- Actions ---
  async function handleAction(action, btn, confirmMsg) {
    if (busy) return;
    if (confirmMsg && !window.confirm(confirmMsg)) return;
    busy = true;
    setBusy(btn, true);
    showAdminError('');
    try {
      await postAction(action);
      render();
      if (action === 'next' && state.currentNumber > 0) {
        announce('Llamando al turno número ' + state.currentNumber + ', ' + state.currentName + '.');
      } else if (action === 'done') {
        announce('Turno marcado como terminado.');
      } else if (action === 'reset') {
        announce('La fila fue reiniciada.');
      }
    } catch (err) {
      var msg = err && err.message ? err.message : 'No se pudo completar la acción.';
      if (err && err.status === 401) msg = 'PIN incorrecto. Recarga la página e ingresa de nuevo.';
      showAdminError(msg);
    } finally {
      busy = false;
      setBusy(btn, false);
    }
  }

  nextBtn.addEventListener('click', function () {
    handleAction('next', nextBtn);
  });

  doneBtn.addEventListener('click', function () {
    handleAction('done', doneBtn);
  });

  resetBtn.addEventListener('click', function () {
    handleAction('reset', resetBtn, '¿Seguro que quieres reiniciar la fila? Se borrarán los turnos de hoy.');
  });

  refreshBtn.addEventListener('click', async function () {
    refreshBtn.classList.remove('is-spinning');
    void refreshBtn.offsetWidth;
    refreshBtn.classList.add('is-spinning');
    await fetchState();
    render();
  });

  // --- Polling ---
  function startPolling() {
    stopPolling();
    pollTimer = window.setInterval(async function () {
      if (document.hidden) return;
      try {
        await fetchState();
        render();
      } catch (e) { /* silencio */ }
    }, POLL_MS);
  }

  function stopPolling() {
    if (pollTimer) {
      window.clearInterval(pollTimer);
      pollTimer = null;
    }
  }

  document.addEventListener('visibilitychange', function () {
    if (!isAuthed()) return;
    if (document.hidden) {
      stopPolling();
    } else {
      fetchState().then(render).catch(function () {});
      startPolling();
    }
  });

  // --- Init ---
  function init() {
    if (isAuthed()) {
      unlock();
    } else {
      pinCard.hidden = false;
      panel.hidden = true;
      pinInput.focus();
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
