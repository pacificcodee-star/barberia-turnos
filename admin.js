/**
 * Turnos Urban Afro Styles Barbershop - Panel del barbero (por barbero)
 */
(function () {
  'use strict';

  var ADMIN_PIN = '1234'; // fallback local; en producción usa ADMIN_PIN en Cloudflare
  var API_URL = '/api/queue';
  var STORAGE_KEY = 'barberia_turnos_v2';
  var AUTH_KEY = 'barberia_admin_auth_v1';
  var POLL_MS = 5000;

  var BARBERS = [
    { id: 'carlos', name: 'Carlos', role: 'Cortes clásicos y fade', photo: 'https://images.unsplash.com/photo-1503951914875-452162b0f3f1?auto=format&fit=crop&w=800&h=1000&q=80' },
    { id: 'miguel', name: 'Miguel', role: 'Barba y perfilado', photo: 'https://images.unsplash.com/photo-1621605815971-fbc98d665033?auto=format&fit=crop&w=800&h=1000&q=80' },
    { id: 'andres', name: 'Andrés', role: 'Corte moderno y tijera', photo: 'https://images.unsplash.com/photo-1599351431202-1e0f0137899a?auto=format&fit=crop&w=800&h=1000&q=80' }
  ];

  var state = { lastNumber: 0, barbers: {} };
  var selectedBarberId = BARBERS[0].id;
  var pollTimer = null;
  var busy = false;

  // DOM
  var pinCard = document.getElementById('pin-card');
  var pinForm = document.getElementById('form-pin');
  var pinInput = document.getElementById('pin');
  var pinError = document.getElementById('pin-error');
  var panel = document.getElementById('panel-admin');
  var barberGrid = document.getElementById('barber-grid');
  var refreshBtn = document.getElementById('btn-refrescar');
  var nextBtn = document.getElementById('btn-siguiente');
  var doneBtn = document.getElementById('btn-terminar');
  var resetBtn = document.getElementById('btn-reiniciar');
  var adminError = document.getElementById('admin-error');
  var queueList = document.getElementById('lista-espera');
  var queueEmpty = document.getElementById('cola-vacia');
  var queueAnnounce = document.getElementById('cola-anuncio');
  var panelSub = document.getElementById('panel-sub');
  var colaSub = document.getElementById('cola-sub');

  var admPhoto = document.getElementById('adm-photo');
  var admDot = document.getElementById('adm-dot');
  var admName = document.getElementById('adm-name');
  var admRole = document.getElementById('adm-role');
  var admBadge = document.getElementById('adm-badge');
  var admNowNumber = document.getElementById('adm-now-number');
  var admNowName = document.getElementById('adm-now-name');
  var admNowService = document.getElementById('adm-now-service');
  var admWaiting = document.getElementById('adm-waiting');
  var admServed = document.getElementById('adm-served');
  var admLast = document.getElementById('adm-last');

  function defaultBarberState() { return { lastNumber: 0, currentNumber: 0, currentName: '', currentLastName: '', currentPhone: '', currentService: '', currentCode: '', servedCount: 0, waiting: [] }; }
  function toInt(v) { var n = Number(v); return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0; }
  function fullName(name,lastName){ return (String(name||'').trim() + ' ' + String(lastName||'').trim()).trim(); }
  function normalizeBarber(b) {
    var base = defaultBarberState();
    if (!b || typeof b !== 'object') return base;
    base.currentNumber = toInt(b.currentNumber);
    base.currentName = typeof b.currentName === 'string' ? b.currentName : '';
    base.currentLastName = typeof b.currentLastName === 'string' ? b.currentLastName : '';
    base.currentPhone = typeof b.currentPhone === 'string' ? b.currentPhone : '';
    base.currentService = typeof b.currentService === 'string' ? b.currentService : '';
    base.currentCode = typeof b.currentCode === 'string' ? b.currentCode : '';
    base.servedCount = toInt(b.servedCount);
    base.waiting = Array.isArray(b.waiting) ? b.waiting.map(function (item) {
      return { number: toInt(item.number), name: typeof item.name === 'string' ? item.name : 'Cliente', lastName: typeof item.lastName === 'string' ? item.lastName : '', phone: typeof item.phone === 'string' ? item.phone : '', service: typeof item.service === 'string' ? item.service : '', code: typeof item.code === 'string' ? item.code : '', joinedAt: typeof item.joinedAt === 'string' ? item.joinedAt : '' };
    }).filter(function (item) { return item.number > 0; }) : [];
    base.lastNumber = Math.max(toInt(b.lastNumber), base.currentNumber, base.servedCount);
    for (var i = 0; i < base.waiting.length; i++) base.lastNumber = Math.max(base.lastNumber, base.waiting[i].number);
    return base;
  }
  function normalizeState(s) {
    var out = { lastNumber: 0, barbers: {} };
    if (!s || typeof s !== 'object') return out;
    out.lastNumber = toInt(s.lastNumber);
    if (s.barbers && typeof s.barbers === 'object') {
      for (var k in s.barbers) { if (Object.prototype.hasOwnProperty.call(s.barbers, k)) out.barbers[k] = normalizeBarber(s.barbers[k]); }
    }
    return out;
  }
  function getBarber(id) { for (var i = 0; i < BARBERS.length; i++) if (BARBERS[i].id === id) return BARBERS[i]; return null; }
  function getBarberState(id) { return (state.barbers && state.barbers[id]) ? normalizeBarber(state.barbers[id]) : defaultBarberState(); }
  function loadLocal() { try { var raw = localStorage.getItem(STORAGE_KEY); return raw ? normalizeState(JSON.parse(raw)) : { lastNumber: 0, barbers: {} }; } catch (e) { return { lastNumber: 0, barbers: {} }; } }
  function saveLocal(s) { localStorage.setItem(STORAGE_KEY, JSON.stringify(s)); }
  function getPin() { return sessionStorage.getItem(AUTH_KEY) || ''; }
  function setPin(pin) { sessionStorage.setItem(AUTH_KEY, pin); }
  function isAuthed() { return !!sessionStorage.getItem(AUTH_KEY); }
  function setBusyBtn(btn, on) { if (!btn) return; if (on) { btn.setAttribute('aria-busy', 'true'); btn.disabled = true; } else { btn.removeAttribute('aria-busy'); btn.disabled = false; } }
  function showAdminError(msg) { adminError.textContent = msg || ''; }
  function announce(msg) { queueAnnounce.textContent = ''; window.setTimeout(function () { queueAnnounce.textContent = msg; }, 60); }
  function escapeInitial(name) { var n = (name || '').trim(); return n ? n.charAt(0).toUpperCase() : '?'; }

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
  async function fetchState() { try { state = await apiGet(); return state; } catch (e) { state = loadLocal(); return state; } }

  function applyLocalAction(action, barberId) {
    var b = state.barbers[barberId] || defaultBarberState();
    if (action === 'next') {
      if (b.currentNumber > 0) { b.servedCount += 1; b.currentNumber = 0; b.currentName = ''; b.currentService = ''; }
      if (b.waiting.length > 0) {
        var next = b.waiting.shift();
        b.currentNumber = next.number; b.currentName = next.name; b.currentService = next.service || '';
      }
    } else if (action === 'done') {
      if (b.currentNumber > 0) { b.servedCount += 1; }
      b.currentNumber = 0; b.currentName = ''; b.currentService = '';
    } else if (action === 'reset') {
      b = defaultBarberState();
    }
    state.barbers[barberId] = b;
  }

  async function postAction(action) {
    var payload = { action: action, barberId: selectedBarberId, pin: getPin() || ADMIN_PIN };
    try {
      state = await apiPost(payload);
      saveLocal(state);
      return state;
    } catch (e) {
      if (e && e.status) throw e;
      state = loadLocal();
      applyLocalAction(action, selectedBarberId);
      saveLocal(state);
      return state;
    }
  }

  function renderBarberCards() {
    barberGrid.innerHTML = '';
    BARBERS.forEach(function (b) {
      var bs = getBarberState(b.id);
      var busyNow = bs.currentNumber > 0;
      var waiting = bs.waiting.length;
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'barber-card';
      btn.setAttribute('aria-pressed', selectedBarberId === b.id ? 'true' : 'false');
      btn.dataset.barberId = b.id;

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
        photoWrap.insertBefore(fb, photoWrap.firstChild);
      });
      photoWrap.appendChild(img);

      var infoWrap = document.createElement('div');
      infoWrap.style.minWidth = '0';
      infoWrap.style.flex = '1';
      infoWrap.innerHTML = '<p class="barber-name">' + b.name + '</p><p class="barber-role">' + b.role + '</p>';

      var avail = document.createElement('span');
      avail.className = 'barber-availability' + (busyNow ? ' is-busy' : '');
      avail.style.marginTop = '8px';
      avail.innerHTML = '<span class="avail-dot" aria-hidden="true"></span><span>' + (busyNow ? 'Atendiendo' : 'Disponible') + '</span>';
      infoWrap.appendChild(avail);

      var mark = document.createElement('span');
      mark.className = 'barber-selected-mark';
      mark.setAttribute('aria-hidden', 'true');
      mark.innerHTML = selectedBarberId === b.id ? '<svg viewBox="0 0 16 16" width="14" height="14" fill="none"><path d="M3 8.5 6.5 12 13 4.5" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>' : '';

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
      btn.addEventListener('click', function () { selectedBarberId = b.id; render(); });
      barberGrid.appendChild(btn);
    });
  }

  function renderPanel() {
    var b = getBarber(selectedBarberId);
    var bs = getBarberState(selectedBarberId);
    if (!b) return;

    admPhoto.src = b.photo;
    admPhoto.alt = 'Foto de ' + b.name;
    admPhoto.onerror = function () { admPhoto.style.visibility = 'hidden'; };
    admPhoto.style.visibility = 'visible';
    admName.textContent = b.name;
    admRole.textContent = b.role;
    var busyNow = bs.currentNumber > 0;
    admBadge.textContent = busyNow ? 'Ocupado' : 'Disponible';
    admBadge.className = 'status-badge' + (busyNow ? ' is-busy' : '');
    admDot.className = 'selected-availability-dot' + (busyNow ? ' is-busy' : '');

    admNowNumber.textContent = bs.currentNumber > 0 ? String(bs.currentNumber) : '—';
    admNowName.textContent = bs.currentNumber > 0 ? (bs.currentName || 'Cliente') : 'Nadie en silla';
    admNowService.textContent = bs.currentService || '';

    admWaiting.textContent = String(bs.waiting.length);
    admServed.textContent = String(bs.servedCount);
    admLast.textContent = String(bs.lastNumber || 0);

    nextBtn.disabled = bs.waiting.length === 0;
    doneBtn.disabled = bs.currentNumber === 0;
    panelSub.textContent = 'Gestionando la fila de ' + b.name + '.';
    colaSub.textContent = 'Fila actual de ' + b.name + '.';

    renderQueue(bs);
  }

  function renderQueue(bs) {
    queueList.innerHTML = '';
    if (!bs.waiting.length) { queueEmpty.hidden = false; return; }
    queueEmpty.hidden = true;
    bs.waiting.forEach(function (item, index) {
      var li = document.createElement('li');
      li.className = 'queue-item';
      var meta = [];
      if (item.phone) meta.push(item.phone);
      if (item.service) meta.push(item.service);
      var info = '<div class="queue-info"><p class="queue-name"></p>' + (meta.length ? '<p class="queue-service"></p>' : '') + '</div>';
      li.innerHTML = '<span class="queue-pos">#' + item.number + '</span>' + info + '<span class="queue-badge ' + (index === 0 ? '' : 'queue-badge-muted') + '">' + (index === 0 ? 'Siguiente' : 'Espera') + '</span>';
      li.querySelector('.queue-name').textContent = fullName(item.name, item.lastName) || item.name;
      var svc = li.querySelector('.queue-service');
      if (svc) { var meta=[]; if (item.phone) meta.push(item.phone); if (item.service) meta.push(item.service); svc.textContent = meta.join(' · '); }
      queueList.appendChild(li);
    });
  }

  function render() {
    renderBarberCards();
    renderPanel();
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
    if (!value) { pinError.textContent = 'Ingresa el PIN.'; pinInput.focus(); return; }
    if (value === ADMIN_PIN) { setPin(value); unlock(); }
    else { pinError.textContent = 'PIN incorrecto.'; pinInput.focus(); }
  });
  pinInput.addEventListener('input', function () { pinError.textContent = ''; });

  async function handleAction(action, btn, confirmMsg) {
    if (busy) return;
    if (!selectedBarberId) { showAdminError('Selecciona un barbero.'); return; }
    if (confirmMsg && !window.confirm(confirmMsg)) return;
    busy = true; setBusyBtn(btn, true); showAdminError('');
    try {
      await postAction(action);
      render();
      var bs = getBarberState(selectedBarberId);
      var b = getBarber(selectedBarberId);
      if (action === 'next' && bs.currentNumber > 0) announce('Llamando al turno #' + bs.currentNumber + ' de ' + (b ? b.name : 'barbero') + '.');
      else if (action === 'done') announce('Turno marcado como terminado.');
      else if (action === 'reset') announce('Fila reiniciada.');
    } catch (err) {
      var msg = err && err.message ? err.message : 'No se pudo completar la acción.';
      if (err && err.status === 401) msg = 'PIN incorrecto. Recarga la página e ingresa de nuevo.';
      showAdminError(msg);
    } finally { busy = false; setBusyBtn(btn, false); }
  }

  nextBtn.addEventListener('click', function () { handleAction('next', nextBtn); });
  doneBtn.addEventListener('click', function () { handleAction('done', doneBtn); });
  resetBtn.addEventListener('click', function () {
    var b = getBarber(selectedBarberId);
    handleAction('reset', resetBtn, '¿Seguro que quieres reiniciar la fila de ' + (b ? b.name : 'este barbero') + '?');
  });

  refreshBtn.addEventListener('click', async function () {
    refreshBtn.classList.remove('is-spinning'); void refreshBtn.offsetWidth; refreshBtn.classList.add('is-spinning');
    await fetchState(); render();
  });

  function startPolling() { stopPolling(); pollTimer = window.setInterval(async function () { if (document.hidden) return; try { await fetchState(); render(); } catch (e) {} }, POLL_MS); }
  function stopPolling() { if (pollTimer) { window.clearInterval(pollTimer); pollTimer = null; } }
  document.addEventListener('visibilitychange', function () {
    if (!isAuthed()) return;
    if (document.hidden) stopPolling();
    else { fetchState().then(render).catch(function () {}); startPolling(); }
  });

  function init() {
    if (isAuthed()) unlock();
    else { pinCard.hidden = false; panel.hidden = true; pinInput.focus(); }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
