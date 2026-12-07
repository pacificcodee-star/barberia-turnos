/**
 * Turnos Barbería - Cliente
 * Selección de barbero + toma de turno por orden de llegada.
 */
(function () {
  'use strict';

  var API_URL = '/api/queue';
  var STORAGE_KEY = 'barberia_turnos_v2';
  var MY_TURN_KEY = 'barberia_mi_turno_v2';
  var POLL_MS = 5000;

  var BARBERS = [
    {
      id: 'carlos',
      name: 'Carlos',
      role: 'Cortes clásicos y fade',
      photo: 'https://images.unsplash.com/photo-1503951914875-452162b0f3f1?auto=format&fit=crop&w=800&h=1000&q=80'
    },
    {
      id: 'miguel',
      name: 'Miguel',
      role: 'Barba y perfilado',
      photo: 'https://images.unsplash.com/photo-1621605815971-fbc98d665033?auto=format&fit=crop&w=800&h=1000&q=80'
    },
    {
      id: 'andres',
      name: 'Andrés',
      role: 'Corte moderno y tijera',
      photo: 'https://images.unsplash.com/photo-1599351431202-1e0f0137899a?auto=format&fit=crop&w=800&h=1000&q=80'
    }
  ];

  var state = { lastNumber: 0, barbers: {} };
  var selectedBarberId = BARBERS[0].id;
  var pollTimer = null;
  var isSubmitting = false;
  var lastAnnouncedKey = '';

  // DOM
  var barberGrid = document.getElementById('barber-grid');
  var barberSelect = document.getElementById('barbero-select');
  var form = document.getElementById('form-turno');
  var nameInput = document.getElementById('nombre');
  var serviceInput = document.getElementById('servicio');
  var nameError = document.getElementById('nombre-error');
  var barberError = document.getElementById('barbero-error');
  var serviceError = document.getElementById('servicio-error');
  var formError = document.getElementById('form-error');
  var submitBtn = document.getElementById('btn-sacar');
  var ticketResult = document.getElementById('ticket-resultado');
  var myNumberEl = document.getElementById('mi-numero');
  var myBarberEl = document.getElementById('mi-barbero');
  var myNameEl = document.getElementById('mi-nombre-display');
  var myStatusEl = document.getElementById('mi-estado');
  var myStatusText = document.getElementById('mi-estado-texto');
  var myPositionEl = document.getElementById('mi-posicion');
  var btnAnother = document.getElementById('btn-otro-turno');
  var queueList = document.getElementById('lista-espera');
  var queueEmpty = document.getElementById('cola-vacia');
  var queueAnnounce = document.getElementById('cola-anuncio');
  var refreshBtn = document.getElementById('btn-refrescar');
  var turnoSub = document.getElementById('turno-sub');
  var colaSub = document.getElementById('cola-sub');

  // Selected panel
  var selectedEmpty = document.getElementById('selected-empty');
  var selectedBarberEl = document.getElementById('selected-barber');
  var selPhoto = document.getElementById('sel-photo');
  var selDot = document.getElementById('sel-dot');
  var selName = document.getElementById('sel-name');
  var selRole = document.getElementById('sel-role');
  var selBadge = document.getElementById('sel-badge');
  var selCurrent = document.getElementById('sel-current');
  var selWaiting = document.getElementById('sel-waiting');
  var selServed = document.getElementById('sel-served');
  var selNowNumber = document.getElementById('sel-now-number');
  var selNowName = document.getElementById('sel-now-name');

  function defaultBarberState() {
    return { currentNumber: 0, currentName: '', currentService: '', servedCount: 0, waiting: [] };
  }

  function normalizeState(s) {
    var out = { lastNumber: 0, barbers: {} };
    if (!s || typeof s !== 'object') return out;
    out.lastNumber = toInt(s.lastNumber);
    if (s.barbers && typeof s.barbers === 'object') {
      for (var k in s.barbers) {
        if (Object.prototype.hasOwnProperty.call(s.barbers, k)) out.barbers[k] = normalizeBarber(s.barbers[k]);
      }
    }
    return out;
  }

  function normalizeBarber(b) {
    var base = defaultBarberState();
    if (!b || typeof b !== 'object') return base;
    base.currentNumber = toInt(b.currentNumber);
    base.currentName = typeof b.currentName === 'string' ? b.currentName : '';
    base.currentService = typeof b.currentService === 'string' ? b.currentService : '';
    base.servedCount = toInt(b.servedCount);
    base.waiting = Array.isArray(b.waiting) ? b.waiting.map(function (item) {
      return {
        number: toInt(item.number),
        name: typeof item.name === 'string' ? item.name : 'Cliente',
        service: typeof item.service === 'string' ? item.service : '',
        joinedAt: typeof item.joinedAt === 'string' ? item.joinedAt : ''
      };
    }).filter(function (item) { return item.number > 0; }) : [];
    return base;
  }

  function toInt(v) { var n = Number(v); return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0; }

  function getBarber(id) {
    for (var i = 0; i < BARBERS.length; i++) if (BARBERS[i].id === id) return BARBERS[i];
    return null;
  }

  function getBarberState(id) {
    return (state.barbers && state.barbers[id]) ? normalizeBarber(state.barbers[id]) : defaultBarberState();
  }

  function loadLocal() {
    try {
      var raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return { lastNumber: 0, barbers: {} };
      return normalizeState(JSON.parse(raw));
    } catch (e) { return { lastNumber: 0, barbers: {} }; }
  }

  function saveLocal(s) { localStorage.setItem(STORAGE_KEY, JSON.stringify(s)); }

  function getMyTurn() {
    try {
      var raw = localStorage.getItem(MY_TURN_KEY);
      if (!raw) return null;
      var p = JSON.parse(raw);
      if (!p || typeof p.number !== 'number' || !p.barberId) return null;
      return p;
    } catch (e) { return null; }
  }
  function setMyTurn(info) { localStorage.setItem(MY_TURN_KEY, JSON.stringify(info)); }
  function clearMyTurn() { localStorage.removeItem(MY_TURN_KEY); }

  function setBusy(btn, busy) {
    if (!btn) return;
    if (busy) { btn.setAttribute('aria-busy', 'true'); btn.disabled = true; }
    else { btn.removeAttribute('aria-busy'); btn.disabled = false; }
  }

  function escapeInitial(name) {
    var n = (name || '').trim();
    return n ? n.charAt(0).toUpperCase() : '?';
  }

  // --- API ---
  async function apiGet() {
    var res = await fetch(API_URL, { method: 'GET', headers: { 'Accept': 'application/json' }, cache: 'no-store' });
    if (!res.ok) throw new Error('API error');
    return normalizeState(await res.json());
  }
  async function apiPost(payload) {
    var res = await fetch(API_URL, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' }, body: JSON.stringify(payload) });
    var data = await res.json().catch(function () { return {}; });
    if (!res.ok) { var err = new Error(data && data.error ? data.error : 'No se pudo completar la acción.'); err.status = res.status; throw err; }
    return normalizeState(data);
  }
  async function fetchState() {
    try { state = await apiGet(); return state; }
    catch (e) { state = loadLocal(); return state; }
  }
  async function joinQueue(barberId, name, service) {
    try {
      state = await apiPost({ action: 'join', barberId: barberId, name: name, service: service });
      saveLocal(state);
      return state;
    } catch (e) {
      if (e && e.status) throw e;
      state = loadLocal();
      var b = state.barbers[barberId] || defaultBarberState();
      var next = state.lastNumber + 1;
      b.waiting.push({ number: next, name: name, service: service, joinedAt: new Date().toISOString() });
      state.lastNumber = next;
      state.barbers[barberId] = b;
      saveLocal(state);
      return state;
    }
  }

  // --- Render ---
  function renderBarberSelect() {
    var current = barberSelect.value || selectedBarberId;
    if (barberSelect.options.length !== BARBERS.length + 1) {
      barberSelect.innerHTML = '<option value="">Selecciona un barbero</option>';
      BARBERS.forEach(function (b) {
        var opt = document.createElement('option');
        opt.value = b.id;
        opt.textContent = b.name;
        barberSelect.appendChild(opt);
      });
    }
    barberSelect.value = current || '';
  }

  function renderBarberCards() {
    barberGrid.innerHTML = '';
    BARBERS.forEach(function (b) {
      var bs = getBarberState(b.id);
      var isBusy = bs.currentNumber > 0;
      var waiting = bs.waiting.length;
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'barber-card';
      btn.setAttribute('aria-pressed', selectedBarberId === b.id ? 'true' : 'false');
      btn.dataset.barberId = b.id;
      btn.setAttribute('aria-label', (selectedBarberId === b.id ? 'Seleccionado: ' : 'Seleccionar a ') + b.name + (isBusy ? ', ocupado' : ', disponible'));

      var head = document.createElement('div');
      head.className = 'barber-card-head';

      var photoWrap = document.createElement('div');
      photoWrap.className = 'barber-photo-wrap';

      var img = document.createElement('img');
      img.className = 'barber-photo';
      img.src = b.photo;
      img.alt = 'Foto de ' + b.name;
      img.loading = 'lazy';
      img.width = 96;
      img.height = 96;
      img.addEventListener('error', function () {
        img.style.display = 'none';
        var fb = document.createElement('div');
        fb.className = 'barber-photo-fallback';
        fb.textContent = escapeInitial(b.name);
        fb.setAttribute('aria-hidden', 'true');
        photoWrap.insertBefore(fb, photoWrap.firstChild);
      });
      photoWrap.appendChild(img);

      var infoWrap = document.createElement('div');
      infoWrap.style.minWidth = '0';
      infoWrap.style.flex = '1';

      var name = document.createElement('p');
      name.className = 'barber-name';
      name.textContent = b.name;
      var role = document.createElement('p');
      role.className = 'barber-role';
      role.textContent = b.role;
      var avail = document.createElement('span');
      avail.className = 'barber-availability' + (isBusy ? ' is-busy' : '');
      avail.style.marginTop = '8px';
      avail.innerHTML = '<span class="avail-dot" aria-hidden="true"></span><span>' + (isBusy ? 'Atendiendo' : 'Disponible') + '</span>';

      infoWrap.appendChild(name);
      infoWrap.appendChild(role);
      infoWrap.appendChild(avail);

      var mark = document.createElement('span');
      mark.className = 'barber-selected-mark';
      mark.setAttribute('aria-hidden', 'true');
      mark.innerHTML = selectedBarberId === b.id
        ? '<svg viewBox="0 0 16 16" width="14" height="14" fill="none"><path d="M3 8.5 6.5 12 13 4.5" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>'
        : '';

      head.appendChild(photoWrap);
      head.appendChild(infoWrap);
      head.appendChild(mark);

      var meta = document.createElement('div');
      meta.className = 'barber-meta';
      meta.innerHTML =
        '<div class="barber-meta-item"><p class="barber-meta-value">' + (bs.currentNumber > 0 ? '#' + bs.currentNumber : '—') + '</p><p class="barber-meta-label">Atendiendo</p></div>' +
        '<div class="barber-meta-item"><p class="barber-meta-value">' + waiting + '</p><p class="barber-meta-label">En espera</p></div>' +
        '<div class="barber-meta-item"><p class="barber-meta-value">' + bs.servedCount + '</p><p class="barber-meta-label">Atendidos</p></div>';

      btn.appendChild(head);
      btn.appendChild(meta);

      btn.addEventListener('click', function () {
        selectBarber(b.id, true);
      });

      barberGrid.appendChild(btn);
    });
  }

  function selectBarber(id, scroll) {
    selectedBarberId = id;
    barberSelect.value = id;
    clearFieldErrors();
    syncFormState();
    renderBarberCards();
    renderSelectedPanel();
    renderQueue();
    renderMyTurn();
    if (scroll) {
      var section = document.getElementById('seccion-turno');
      if (section) {
        var top = section.getBoundingClientRect().top + window.scrollY - 90;
        window.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
      }
    }
  }

  function syncFormState() {
    var hasBarber = !!selectedBarberId;
    serviceInput.disabled = !hasBarber;
    nameInput.disabled = !hasBarber;
  }

  function renderSelectedPanel() {
    var b = getBarber(selectedBarberId);
    if (!b) {
      selectedEmpty.hidden = false;
      selectedBarberEl.hidden = true;
      turnoSub.textContent = 'Selecciona un barbero arriba para continuar.';
      return;
    }
    var bs = getBarberState(selectedBarberId);
    selectedEmpty.hidden = true;
    selectedBarberEl.hidden = false;

    selPhoto.src = b.photo;
    selPhoto.alt = 'Foto de ' + b.name;
    selPhoto.onerror = function () { selPhoto.style.visibility = 'hidden'; };
    selPhoto.style.visibility = 'visible';

    selName.textContent = b.name;
    selRole.textContent = b.role;

    var busy = bs.currentNumber > 0;
    selBadge.textContent = busy ? 'Ocupado' : 'Disponible';
    selBadge.className = 'status-badge' + (busy ? ' is-busy' : '');
    selDot.className = 'selected-availability-dot' + (busy ? ' is-busy' : '');

    selCurrent.textContent = bs.currentNumber > 0 ? '#' + bs.currentNumber : '—';
    selWaiting.textContent = String(bs.waiting.length);
    selServed.textContent = String(bs.servedCount);

    if (selNowNumber) selNowNumber.textContent = bs.currentNumber > 0 ? String(bs.currentNumber) : '—';
    if (selNowName) selNowName.textContent = bs.currentNumber > 0 ? (bs.currentName || 'Cliente') : 'Sin atender ahora';

    if (turnoSub) turnoSub.textContent = 'Estás sacando turno con ' + b.name + '.';
    if (colaSub) colaSub.textContent = 'Fila actual de ' + b.name + '.';
  }

  function renderQueue() {
    if (!queueList || !queueEmpty) return;
    var bs = getBarberState(selectedBarberId);
    queueList.innerHTML = '';
    if (!bs.waiting.length) {
      queueEmpty.hidden = false;
      return;
    }
    queueEmpty.hidden = true;
    bs.waiting.forEach(function (item, index) {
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

  function renderMyTurn() {
    var mine = getMyTurn();
    if (!mine) {
      ticketResult.hidden = true;
      form.hidden = false;
      return;
    }
    var barber = getBarber(mine.barberId);
    var bs = getBarberState(mine.barberId);

    ticketResult.hidden = false;
    form.hidden = true;
    myNumberEl.textContent = String(mine.number);
    myBarberEl.textContent = barber ? barber.name : 'Barbero';
    myNameEl.textContent = mine.name ? mine.name : '';

    var inWaiting = null;
    var waitingIndex = -1;
    for (var i = 0; i < bs.waiting.length; i++) {
      if (bs.waiting[i].number === mine.number) { inWaiting = bs.waiting[i]; waitingIndex = i; break; }
    }

    myStatusEl.className = 'ticket-status';
    myPositionEl.textContent = '';

    if (bs.currentNumber === mine.number) {
      myStatusEl.classList.add('is-ready');
      myStatusText.textContent = '¡Es tu turno! Pasa con ' + (barber ? barber.name : 'el barbero') + '.';
      announce('Es tu turno. Pasa con el barbero.');
    } else if (inWaiting) {
      var ahead = waitingIndex;
      var aheadText = ahead === 0 ? 'Eres el siguiente. Prepárate.' : (ahead === 1 ? 'Hay 1 persona delante de ti.' : 'Hay ' + ahead + ' personas delante de ti.');
      myStatusText.textContent = waitingIndex === 0 ? 'Eres el siguiente' : 'Estás en la lista';
      myPositionEl.textContent = aheadText;
    } else if (state.lastNumber === 0 && bs.currentNumber === 0 && bs.waiting.length === 0 && bs.servedCount === 0) {
      myStatusText.textContent = 'La fila se reinició.';
      myPositionEl.textContent = 'Si aún necesitas atención, saca un turno nuevo.';
    } else if (mine.number <= state.lastNumber) {
      myStatusEl.classList.add('is-done');
      myStatusText.textContent = 'Este turno ya fue atendido.';
      myPositionEl.textContent = 'Gracias por tu visita.';
    } else {
      myStatusText.textContent = 'Tu turno ya no está en la fila.';
      myPositionEl.textContent = 'Si aún necesitas atención, saca un turno nuevo.';
    }
  }

  function announce(msg) {
    if (!queueAnnounce) return;
    var key = msg + '|' + selectedBarberId + '|' + (getBarberState(selectedBarberId).currentNumber);
    if (key === lastAnnouncedKey) return;
    lastAnnouncedKey = key;
    queueAnnounce.textContent = '';
    window.setTimeout(function () { queueAnnounce.textContent = msg; }, 60);
  }

  function clearFieldErrors() {
    nameError.textContent = '';
    barberError.textContent = '';
    serviceError.textContent = '';
    formError.textContent = '';
    nameInput.removeAttribute('aria-invalid');
    barberSelect.removeAttribute('aria-invalid');
    serviceInput.removeAttribute('aria-invalid');
  }

  // --- Events ---
  barberSelect.addEventListener('change', function () {
    if (barberSelect.value) {
      selectBarber(barberSelect.value, false);
    }
  });

  form.addEventListener('submit', async function (e) {
    e.preventDefault();
    clearFieldErrors();

    var barberId = barberSelect.value;
    var name = nameInput.value.trim();
    var service = serviceInput.value;
    var ok = true;

    if (!barberId) {
      barberError.textContent = 'Selecciona un barbero.';
      barberSelect.setAttribute('aria-invalid', 'true');
      barberSelect.focus();
      ok = false;
    }
    if (!service) {
      serviceError.textContent = 'Selecciona un servicio.';
      serviceInput.setAttribute('aria-invalid', 'true');
      if (ok) serviceInput.focus();
      ok = false;
    }
    if (!name) {
      nameError.textContent = 'Escribe tu nombre para sacar un turno.';
      nameInput.setAttribute('aria-invalid', 'true');
      if (ok) nameInput.focus();
      ok = false;
    } else if (name.length < 2) {
      nameError.textContent = 'El nombre es muy corto.';
      nameInput.setAttribute('aria-invalid', 'true');
      if (ok) nameInput.focus();
      ok = false;
    }
    if (!ok) return;
    if (isSubmitting) return;

    isSubmitting = true;
    setBusy(submitBtn, true);
    formError.textContent = '';

    try {
      await joinQueue(barberId, name, service);
      var bs = getBarberState(barberId);
      var myNumber = state.lastNumber;
      // fallback: buscar por nombre
      for (var i = bs.waiting.length - 1; i >= 0; i--) {
        if (bs.waiting[i].name === name) { myNumber = bs.waiting[i].number; break; }
      }
      setMyTurn({ number: myNumber, name: name, service: service, barberId: barberId });
      form.reset();
      barberSelect.value = barberId;
      render();
      announce('Turno número ' + myNumber + ' registrado.');
    } catch (err) {
      formError.textContent = err && err.message ? err.message : 'No se pudo sacar el turno. Intenta de nuevo.';
    } finally {
      isSubmitting = false;
      setBusy(submitBtn, false);
    }
  });

  nameInput.addEventListener('input', function () { nameError.textContent = ''; nameInput.removeAttribute('aria-invalid'); });
  barberSelect.addEventListener('change', function () { barberError.textContent = ''; barberSelect.removeAttribute('aria-invalid'); });
  serviceInput.addEventListener('change', function () { serviceError.textContent = ''; serviceInput.removeAttribute('aria-invalid'); });

  btnAnother.addEventListener('click', function () {
    var mine = getMyTurn();
    var keepBarber = mine ? mine.barberId : selectedBarberId;
    clearMyTurn();
    clearFieldErrors();
    form.reset();
    if (keepBarber) { selectedBarberId = keepBarber; barberSelect.value = keepBarber; }
    render();
    nameInput.focus();
  });

  refreshBtn.addEventListener('click', async function () {
    refreshBtn.classList.remove('is-spinning');
    void refreshBtn.offsetWidth;
    refreshBtn.classList.add('is-spinning');
    await fetchState();
    render();
  });

  function startPolling() {
    stopPolling();
    pollTimer = window.setInterval(async function () {
      if (document.hidden) return;
      try { await fetchState(); render(); } catch (e) {}
    }, POLL_MS);
  }
  function stopPolling() { if (pollTimer) { window.clearInterval(pollTimer); pollTimer = null; } }

  document.addEventListener('visibilitychange', function () {
    if (document.hidden) { stopPolling(); }
    else { fetchState().then(render).catch(function () {}); startPolling(); }
  });

  function render() {
    renderBarberSelect();
    renderBarberCards();
    renderSelectedPanel();
    renderQueue();
    renderMyTurn();
    syncFormState();
  }

  async function init() {
    // Si el usuario ya tiene turno, preseleccionar ese barbero
    var mine = getMyTurn();
    if (mine && mine.barberId && getBarber(mine.barberId)) {
      selectedBarberId = mine.barberId;
    }
    await fetchState();
    render();
    // Si vino de otra acción y hay selección, sincronizar
    if (selectedBarberId) barberSelect.value = selectedBarberId;
    startPolling();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
