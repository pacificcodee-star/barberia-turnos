/**
 * Turnos Barbería - Página de clientes
 * Maneja la toma de turnos y la visualización de la fila en tiempo real.
 * Usa la API /api/queue cuando está disponible (Cloudflare Pages Functions + KV).
 * Si la API no responde, usa localStorage como modo local de prueba.
 */
(function () {
  'use strict';

  var API_URL = '/api/queue';
  var STORAGE_KEY = 'barberia_turnos_v1';
  var MY_TURN_KEY = 'barberia_mi_turno_v1';
  var POLL_MS = 5000;

  var state = null;
  var pollTimer = null;
  var isSubmitting = false;

  // --- DOM ---
  var form = document.getElementById('form-turno');
  var nameInput = document.getElementById('nombre');
  var serviceInput = document.getElementById('servicio');
  var nameError = document.getElementById('nombre-error');
  var formError = document.getElementById('form-error');
  var submitBtn = document.getElementById('btn-sacar');
  var ticketResult = document.getElementById('ticket-resultado');
  var ticketForm = document.getElementById('form-turno');
  var myNumberEl = document.getElementById('mi-numero');
  var myNameEl = document.getElementById('mi-nombre-display');
  var myStatusEl = document.getElementById('mi-estado');
  var myStatusText = document.getElementById('mi-estado-texto');
  var myPositionEl = document.getElementById('mi-posicion');
  var btnAnother = document.getElementById('btn-otro-turno');
  var currentNumberEl = document.getElementById('numero-actual');
  var currentNameEl = document.getElementById('nombre-actual');
  var waitingCountEl = document.getElementById('conteo-espera');
  var servedCountEl = document.getElementById('conteo-atendidos');
  var queueList = document.getElementById('lista-espera');
  var queueEmpty = document.getElementById('cola-vacia');
  var queueAnnounce = document.getElementById('cola-anuncio');
  var refreshBtn = document.getElementById('btn-refrescar');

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

  function loadLocal() {
    try {
      var raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return defaultState();
      var parsed = JSON.parse(raw);
      return normalizeState(parsed);
    } catch (e) {
      return defaultState();
    }
  }

  function saveLocal(s) {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(s));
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

  function toInt(v) {
    var n = Number(v);
    return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0;
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function getMyTurn() {
    try {
      var raw = localStorage.getItem(MY_TURN_KEY);
      if (!raw) return null;
      var parsed = JSON.parse(raw);
      if (!parsed || typeof parsed.number !== 'number') return null;
      return parsed;
    } catch (e) {
      return null;
    }
  }

  function setMyTurn(info) {
    localStorage.setItem(MY_TURN_KEY, JSON.stringify(info));
  }

  function clearMyTurn() {
    localStorage.removeItem(MY_TURN_KEY);
  }

  function setBusy(btn, busy) {
    if (!btn) return;
    if (busy) {
      btn.setAttribute('aria-busy', 'true');
      btn.disabled = true;
    } else {
      btn.removeAttribute('aria-busy');
      btn.disabled = false;
    }
  }

  // --- API ---
  async function apiGet() {
    var res = await fetch(API_URL, {
      method: 'GET',
      headers: { 'Accept': 'application/json' },
      cache: 'no-store'
    });
    if (!res.ok) throw new Error('API error');
    var data = await res.json();
    return normalizeState(data);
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
      // Fallback local para pruebas sin backend
      state = loadLocal();
      return state;
    }
  }

  async function joinQueue(name, service) {
    try {
      state = await apiPost({ action: 'join', name: name, service: service });
      saveLocal(state);
      return state;
    } catch (e) {
      // Fallback local
      if (e && e.status) throw e; // error real del servidor
      state = loadLocal();
      var next = state.lastNumber + 1;
      var entry = {
        number: next,
        name: name,
        service: service,
        joinedAt: new Date().toISOString()
      };
      state.lastNumber = next;
      state.waiting.push(entry);
      saveLocal(state);
      return state;
    }
  }

  // --- Render ---
  function render() {
    if (!state) state = defaultState();

    // Ahora atendiendo
    if (state.currentNumber > 0) {
      currentNumberEl.textContent = String(state.currentNumber);
      currentNameEl.textContent = state.currentName || 'Cliente';
    } else {
      currentNumberEl.textContent = '—';
      currentNameEl.textContent = 'Nadie en silla todavía';
    }

    waitingCountEl.textContent = String(state.waiting.length);
    servedCountEl.textContent = String(state.servedCount);

    // Lista de espera
    renderQueue();

    // Mi turno
    renderMyTurn();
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

      if (index === 0) {
        var badge = document.createElement('span');
        badge.className = 'queue-badge';
        badge.textContent = 'Siguiente';
        li.appendChild(badge);
      }

      queueList.appendChild(li);
    });
  }

  function renderMyTurn() {
    var mine = getMyTurn();
    if (!mine) {
      ticketResult.hidden = true;
      ticketForm.hidden = false;
      return;
    }

    ticketResult.hidden = false;
    ticketForm.hidden = true;
    myNumberEl.textContent = String(mine.number);
    myNameEl.textContent = mine.name ? mine.name : '';

    // Determinar estado
    var inWaiting = null;
    var waitingIndex = -1;
    for (var i = 0; i < state.waiting.length; i++) {
      if (state.waiting[i].number === mine.number) {
        inWaiting = state.waiting[i];
        waitingIndex = i;
        break;
      }
    }

    myStatusEl.className = 'ticket-status';

    if (state.currentNumber === mine.number) {
      myStatusEl.classList.add('is-ready');
      myStatusText.textContent = '¡Es tu turno! Pasa con el barbero.';
      myPositionEl.textContent = '';
      announce('Es tu turno. Pasa con el barbero.');
    } else if (inWaiting) {
      var ahead = waitingIndex;
      var aheadText;
      if (ahead === 0) {
        aheadText = 'Eres el siguiente. Prepárate.';
      } else if (ahead === 1) {
        aheadText = 'Hay 1 persona delante de ti.';
      } else {
        aheadText = 'Hay ' + ahead + ' personas delante de ti.';
      }
      myStatusText.textContent = waitingIndex === 0 ? 'Eres el siguiente' : 'Estás en la lista';
      myPositionEl.textContent = aheadText;
    } else if (state.lastNumber === 0 && state.currentNumber === 0) {
      // La fila fue reiniciada
      myStatusText.textContent = 'La fila se reinició.';
      myPositionEl.textContent = 'Si aún necesitas atención, saca un turno nuevo.';
    } else if (mine.number <= state.lastNumber) {
      // El turno ya pasó
      myStatusEl.classList.add('is-done');
      myStatusText.textContent = 'Este turno ya fue atendido.';
      myPositionEl.textContent = 'Gracias por tu visita.';
    } else {
      myStatusText.textContent = 'Tu turno ya no está en la fila.';
      myPositionEl.textContent = 'Si aún necesitas atención, saca un turno nuevo.';
    }
  }

  var lastAnnouncedCurrent = null;
  function announce(msg) {
    // Evitar repetir el mismo anuncio de "es tu turno"
    var key = msg + '|' + (state ? state.currentNumber : '');
    if (key === lastAnnouncedCurrent) return;
    lastAnnouncedCurrent = key;
    queueAnnounce.textContent = '';
    window.setTimeout(function () {
      queueAnnounce.textContent = msg;
    }, 60);
  }

  // --- Eventos ---
  function clearErrors() {
    nameError.textContent = '';
    formError.textContent = '';
    nameInput.removeAttribute('aria-invalid');
  }

  function showNameError(msg) {
    nameError.textContent = msg;
    nameInput.setAttribute('aria-invalid', 'true');
  }

  form.addEventListener('submit', async function (e) {
    e.preventDefault();
    clearErrors();

    var name = nameInput.value.trim();
    var service = serviceInput.value;

    if (!name) {
      showNameError('Escribe tu nombre para sacar un turno.');
      nameInput.focus();
      return;
    }
    if (name.length < 2) {
      showNameError('El nombre es muy corto.');
      nameInput.focus();
      return;
    }

    if (isSubmitting) return;
    isSubmitting = true;
    setBusy(submitBtn, true);
    formError.textContent = '';

    try {
      var previousLast = state ? state.lastNumber : 0;
      await joinQueue(name, service);

      // El último turno emitido es el nuestro
      var myNumber = state.lastNumber;
      // Si el fallback local falló raro, calcular
      if (myNumber <= previousLast) {
        // buscar por nombre como último recurso
        for (var i = state.waiting.length - 1; i >= 0; i--) {
          if (state.waiting[i].name === name) {
            myNumber = state.waiting[i].number;
            break;
          }
        }
      }

      setMyTurn({ number: myNumber, name: name, service: service });
      form.reset();
      render();
      announce('Turno número ' + myNumber + ' registrado para ' + name + '.');
    } catch (err) {
      formError.textContent = err && err.message ? err.message : 'No se pudo sacar el turno. Intenta de nuevo.';
    } finally {
      isSubmitting = false;
      setBusy(submitBtn, false);
    }
  });

  nameInput.addEventListener('input', function () {
    if (nameError.textContent) {
      nameError.textContent = '';
      nameInput.removeAttribute('aria-invalid');
    }
  });

  btnAnother.addEventListener('click', function () {
    clearMyTurn();
    clearErrors();
    form.reset();
    render();
    nameInput.focus();
  });

  refreshBtn.addEventListener('click', async function () {
    refreshBtn.classList.remove('is-spinning');
    // force reflow to restart animation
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
      } catch (e) {
        // silencioso: mantenemos el último estado
      }
    }, POLL_MS);
  }

  function stopPolling() {
    if (pollTimer) {
      window.clearInterval(pollTimer);
      pollTimer = null;
    }
  }

  document.addEventListener('visibilitychange', function () {
    if (document.hidden) {
      stopPolling();
    } else {
      fetchState().then(render).catch(function () {});
      startPolling();
    }
  });

  // --- Init ---
  async function init() {
    await fetchState();
    render();
    startPolling();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
