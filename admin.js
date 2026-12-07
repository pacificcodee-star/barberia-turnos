/**
 * Turnos Turniqo - Acceso (/acceso) con login por rol.
 * negocio: gestiona todos los barberos. barbero: solo su propia fila.
 */
(function () {
  'use strict';

  var AUTH_URL = '/api/auth';
  var API_URL = '/api/queue';
  var STORAGE_KEY = 'barberia_turnos_v2';
  var SESSION_KEY = 'barberia_admin_session_v1';
  var LEGACY_AUTH_KEY = 'barberia_admin_auth_v1';
  var POLL_MS = 5000;

  var BARBERS = [
    { id: 'carlos', name: 'Carlos', role: 'Cortes clásicos y fade', photo: 'https://images.unsplash.com/photo-1503951914875-452162b0f3f1?auto=format&fit=crop&w=800&h=1000&q=80' },
    { id: 'miguel', name: 'Miguel', role: 'Barba y perfilado', photo: 'https://images.unsplash.com/photo-1621605815971-fbc98d665033?auto=format&fit=crop&w=800&h=1000&q=80' },
    { id: 'andres', name: 'Andrés', role: 'Corte moderno y tijera', photo: 'https://images.unsplash.com/photo-1599351431202-1e0f0137899a?auto=format&fit=crop&w=800&h=1000&q=80' }
  ];

  var SERVICE_MINUTES = {
    'Corte': 20,
    'Corte y barba': 35,
    'Barba': 15,
    'Cejas / perfilado': 10
  };

  var state = { lastNumber: 0, barbers: {} };
  var session = null;
  var selectedBarberId = BARBERS[0].id;
  var pollTimer = null;
  var busy = false;

  // DOM
  var loginCard = document.getElementById('login-card');
  var loginForm = document.getElementById('form-login');
  var loginError = document.getElementById('login-error');
  var pinInput = document.getElementById('login-pin');
  var roleInputs = Array.prototype.slice.call(document.querySelectorAll('input[name="login-role"]'));
  var loginBarberField = document.getElementById('login-barber-field');
  var loginBarberSelect = document.getElementById('login-barbero');
  var logoutBtn = document.getElementById('btn-logout');
  var heroTitle = document.getElementById('admin-hero-title');
  var heroLead = document.getElementById('admin-hero-lead');
  var barberStep = document.getElementById('paso-barberos');
  var panel = document.getElementById('panel-admin');
  var barberGrid = document.getElementById('barber-grid');
  var refreshBtn = document.getElementById('btn-refrescar');
  var nextBtn = document.getElementById('btn-siguiente');
  var doneBtn = document.getElementById('btn-terminar');
  var resetBtn = document.getElementById('btn-reiniciar');
  var resetAllBtn = document.getElementById('btn-reiniciar-todo');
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

  function defaultBarberState() {
    return { lastNumber: 0, currentNumber: 0, currentName: '', currentLastName: '', currentPhone: '', currentService: '', currentDuration: 0, currentStartedAt: '', currentCode: '', servedCount: 0, waiting: [] };
  }
  function toInt(v) { var n = Number(v); return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0; }
  function serviceDuration(service, explicit) {
    var n = toInt(explicit);
    if (n > 0) return n;
    return SERVICE_MINUTES[String(service || '').trim()] || 15;
  }
  function fullName(name, lastName) { return (String(name || '').trim() + ' ' + String(lastName || '').trim()).trim(); }

  function normalizeBarber(b) {
    var base = defaultBarberState();
    if (!b || typeof b !== 'object') return base;
    base.currentNumber = toInt(b.currentNumber);
    base.currentName = typeof b.currentName === 'string' ? b.currentName : '';
    base.currentLastName = typeof b.currentLastName === 'string' ? b.currentLastName : '';
    base.currentPhone = typeof b.currentPhone === 'string' ? b.currentPhone : '';
    base.currentService = typeof b.currentService === 'string' ? b.currentService : '';
    base.currentDuration = serviceDuration(base.currentService, b.currentDuration);
    base.currentStartedAt = typeof b.currentStartedAt === 'string' ? b.currentStartedAt : '';
    base.currentCode = typeof b.currentCode === 'string' ? b.currentCode : '';
    base.servedCount = toInt(b.servedCount);
    base.waiting = Array.isArray(b.waiting) ? b.waiting.map(function (item) {
      return {
        number: toInt(item.number),
        name: typeof item.name === 'string' ? item.name : 'Cliente',
        lastName: typeof item.lastName === 'string' ? item.lastName : '',
        phone: typeof item.phone === 'string' ? item.phone : '',
        service: typeof item.service === 'string' ? item.service : '',
        duration: serviceDuration(item.service, item.duration),
        code: typeof item.code === 'string' ? item.code : '',
        joinedAt: typeof item.joinedAt === 'string' ? item.joinedAt : ''
      };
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

  function getSession() {
    if (!session) return null;
    if (Number(session.expiresAt) <= Date.now()) { clearSession(); return null; }
    return session;
  }
  function setSession(value) { session = value; sessionStorage.setItem(SESSION_KEY, JSON.stringify(value)); }
  function clearSession() { session = null; sessionStorage.removeItem(SESSION_KEY); sessionStorage.removeItem(LEGACY_AUTH_KEY); }

  function setBusyBtn(btn, on) { if (!btn) return; if (on) { btn.setAttribute('aria-busy', 'true'); btn.disabled = true; } else { btn.removeAttribute('aria-busy'); btn.disabled = false; } }
  function showAdminError(msg) { if (adminError) adminError.textContent = msg || ''; }
  function showLoginError(msg) { if (loginError) loginError.textContent = msg || ''; }
  function announce(msg) { if (queueAnnounce) { queueAnnounce.textContent = ''; window.setTimeout(function () { queueAnnounce.textContent = msg; }, 60); } }

  async function apiGet() {
    var res = await fetch(API_URL, { method: 'GET', headers: { 'Accept': 'application/json' }, cache: 'no-store' });
    if (!res.ok) throw new Error('API error');
    return normalizeState(await res.json());
  }
  async function apiPost(payload) {
    var res = await fetch(API_URL, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' }, body: JSON.stringify(payload) });
    var data = await res.json().catch(function () { return {}; });
    if (!res.ok) { var err = new Error(data && data.error ? data.error : 'No se pudo completar la acción.'); err.status = res.status; throw err; }
    return normalizeState(data.state || data);
  }
  async function fetchState() { try { state = await apiGet(); return state; } catch (e) { state = loadLocal(); return state; } }

  function applyLocalAction(action, barberId) {
    var b = state.barbers[barberId] || defaultBarberState();
    if (action === 'next') {
      if (b.currentNumber > 0) {
        b.servedCount += 1;
        b.currentNumber = 0; b.currentName = ''; b.currentService = ''; b.currentDuration = 0; b.currentStartedAt = ''; b.currentCode = '';
      }
      if (b.waiting.length > 0) {
        var next = b.waiting.shift();
        b.currentNumber = next.number;
        b.currentName = next.name;
        b.currentService = next.service || '';
        b.currentDuration = next.duration || serviceDuration(next.service);
        b.currentStartedAt = new Date().toISOString();
        b.currentCode = next.code || '';
      }
    } else if (action === 'done') {
      if (b.currentNumber > 0) b.servedCount += 1;
      b.currentNumber = 0; b.currentName = ''; b.currentService = ''; b.currentDuration = 0; b.currentStartedAt = ''; b.currentCode = '';
    } else if (action === 'reset') {
      b = defaultBarberState();
    }
    state.barbers[barberId] = b;
  }

  async function postAction(action) {
    var active = getSession();
    var payload = { action: action, barberId: selectedBarberId, token: active ? active.token : '' };
    try {
      state = await apiPost(payload);
      saveLocal(state);
      return state;
    } catch (e) {
      if (e && e.status === 401) { logout('Tu sesión terminó. Ingresa de nuevo.'); throw e; }
      if (e && e.status) throw e;
      state = loadLocal();
      applyLocalAction(action, selectedBarberId);
      saveLocal(state);
      return state;
    }
  }

  function renderLoginBarberField() {
    var role = getSelectedRole();
    if (loginBarberField) loginBarberField.hidden = role !== 'barbero';
    if (loginBarberSelect) loginBarberSelect.disabled = role !== 'barbero';
  }

  function getSelectedRole() {
    for (var i = 0; i < roleInputs.length; i++) if (roleInputs[i].checked) return roleInputs[i].value;
    return 'negocio';
  }

  function renderBarberSelect() {
    if (!loginBarberSelect) return;
    if (loginBarberSelect.options.length !== BARBERS.length) {
      loginBarberSelect.innerHTML = '';
      BARBERS.forEach(function (b) {
        var opt = document.createElement('option');
        opt.value = b.id; opt.textContent = b.name; loginBarberSelect.appendChild(opt);
      });
    }
    if (!loginBarberSelect.value) loginBarberSelect.value = BARBERS[0].id;
  }

  function renderRoleUi() {
    var active = getSession();
    if (!active) return;
    var isBusiness = active.role === 'negocio';
    if (barberStep) barberStep.hidden = !isBusiness;
    if (resetAllBtn) resetAllBtn.hidden = !isBusiness;
    if (logoutBtn) logoutBtn.hidden = false;
    if (heroTitle) heroTitle.innerHTML = isBusiness ? 'Panel del <span class="hero-accent">negocio.</span>' : 'Panel del <span class="hero-accent">barbero.</span>';
    if (heroLead) heroLead.textContent = isBusiness
      ? 'Gestiona las filas de todos los barberos desde un solo lugar.'
      : 'Gestiona únicamente tu fila y llama al siguiente cliente.';
    if (!isBusiness) selectedBarberId = active.barberId || BARBERS[0].id;
  }

  function renderBarberCards() {
    if (!barberGrid) return;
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
      btn.setAttribute('aria-label', (selectedBarberId === b.id ? 'Seleccionado: ' : 'Seleccionar a ') + b.name);

      var head = document.createElement('div');
      head.className = 'barber-card-head';
      var img = document.createElement('img');
      img.className = 'barber-card-photo';
      img.src = b.photo;
      img.alt = 'Foto de ' + b.name;
      img.loading = 'lazy';
      head.appendChild(img);

      var badge = document.createElement('span');
      badge.className = 'availability-badge' + (busyNow ? ' is-busy' : '');
      var dot = document.createElement('span');
      dot.className = 'availability-dot' + (busyNow ? ' is-busy' : '');
      badge.appendChild(dot);
      badge.appendChild(document.createTextNode(busyNow ? 'Ocupado' : 'Disponible'));
      head.appendChild(badge);
      btn.appendChild(head);

      var name = document.createElement('span');
      name.className = 'barber-card-name';
      name.textContent = b.name;
      btn.appendChild(name);

      var role = document.createElement('span');
      role.className = 'barber-card-role';
      role.textContent = b.role;
      btn.appendChild(role);

      var meta = document.createElement('span');
      meta.className = 'barber-card-meta';
      var count = document.createElement('span');
      count.className = 'barber-card-count';
      count.textContent = waiting + (waiting === 1 ? ' en espera' : ' en espera');
      var arrow = document.createElement('span');
      arrow.className = 'barber-card-arrow';
      arrow.setAttribute('aria-hidden', 'true');
      arrow.innerHTML = '<svg viewBox="0 0 16 16" width="15" height="15" fill="none"><path d="m6 3 5 5-5 5" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
      meta.appendChild(count);
      meta.appendChild(arrow);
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

    admNowNumber.textContent = busyNow ? String(bs.currentNumber) : '—';
    admNowName.textContent = busyNow ? (bs.currentName || 'Cliente') : 'Nadie en silla';
    var currentService = bs.currentService ? (bs.currentService + ' · ' + bs.currentDuration + ' min') : '';
    admNowService.textContent = currentService;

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
    if (!queueList) return;
    queueList.innerHTML = '';
    if (!bs.waiting.length) { if (queueEmpty) queueEmpty.hidden = false; return; }
    if (queueEmpty) queueEmpty.hidden = true;
    bs.waiting.forEach(function (item, index) {
      var li = document.createElement('li');
      li.className = 'queue-item';
      var meta = [];
      if (item.phone) meta.push(item.phone);
      if (item.service) meta.push(item.service + (item.duration ? ' · ' + item.duration + ' min' : ''));
      var info = '<div class="queue-info"><p class="queue-name"></p>' + (meta.length ? '<p class="queue-service"></p>' : '') + '</div>';
      li.innerHTML = '<span class="queue-pos">#' + item.number + '</span>' + info + '<span class="queue-badge ' + (index === 0 ? '' : 'queue-badge-muted') + '">' + (index === 0 ? 'Siguiente' : 'Espera') + '</span>';
      li.querySelector('.queue-name').textContent = fullName(item.name, item.lastName) || item.name;
      var svc = li.querySelector('.queue-service');
      if (svc) svc.textContent = meta.join(' · ');
      queueList.appendChild(li);
    });
  }

  function render() {
    renderRoleUi();
    renderBarberCards();
    renderPanel();
  }

  function unlock() {
    if (loginCard) loginCard.hidden = true;
    if (panel) panel.hidden = false;
    renderRoleUi();
    startPolling();
    fetchState().then(render).catch(function () {});
  }

  function logout(message) {
    clearSession();
    stopPolling();
    if (panel) panel.hidden = true;
    if (loginCard) loginCard.hidden = false;
    if (logoutBtn) logoutBtn.hidden = true;
    if (message) showLoginError(message);
    else showLoginError('');
    showAdminError('');
    if (pinInput) { pinInput.value = ''; pinInput.focus(); }
  }

  if (loginForm) {
    loginForm.addEventListener('submit', async function (e) {
      e.preventDefault();
      showLoginError('');
      var role = getSelectedRole();
      var barberId = role === 'barbero' ? (loginBarberSelect ? loginBarberSelect.value : '') : '';
      var pin = pinInput ? pinInput.value.trim() : '';
      if (!pin) { showLoginError('Ingresa el PIN.'); if (pinInput) pinInput.focus(); return; }
      if (role === 'barbero' && !barberId) { showLoginError('Selecciona tu barbero.'); return; }
      setBusyBtn(document.getElementById('btn-login'), true);
      try {
        var res = await fetch(AUTH_URL, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
          body: JSON.stringify({ role: role, barberId: barberId, pin: pin })
        });
        var data = await res.json().catch(function () { return {}; });
        if (!res.ok) throw new Error(data.error || 'No se pudo iniciar sesión.');
        setSession(data);
        selectedBarberId = data.barberId || BARBERS[0].id;
        unlock();
      } catch (err) {
        showLoginError(err && err.message ? err.message : 'No se pudo iniciar sesión. Intenta de nuevo.');
      } finally {
        setBusyBtn(document.getElementById('btn-login'), false);
      }
    });
  }
  roleInputs.forEach(function (input) { input.addEventListener('change', function () { showLoginError(''); renderLoginBarberField(); }); });
  if (pinInput) pinInput.addEventListener('input', function () { showLoginError(''); });
  if (logoutBtn) logoutBtn.addEventListener('click', function () { logout(''); });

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
      showAdminError(msg);
    } finally { busy = false; setBusyBtn(btn, false); }
  }

  if (nextBtn) nextBtn.addEventListener('click', function () { handleAction('next', nextBtn); });
  if (doneBtn) doneBtn.addEventListener('click', function () { handleAction('done', doneBtn); });
  if (resetBtn) {
    resetBtn.addEventListener('click', function () {
      var b = getBarber(selectedBarberId);
      handleAction('reset', resetBtn, '¿Seguro que quieres reiniciar la fila de ' + (b ? b.name : 'este barbero') + '?');
    });
  }
  if (resetAllBtn) {
    resetAllBtn.addEventListener('click', async function () {
      if (busy) return;
      var active = getSession();
      if (!active || active.role !== 'negocio') return;
      if (!window.confirm('¿Seguro que quieres reiniciar TODAS las filas?')) return;
      busy = true; setBusyBtn(resetAllBtn, true); showAdminError('');
      try {
        var res = await fetch(API_URL, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
          body: JSON.stringify({ action: 'reset', barberId: 'all', token: active.token })
        });
        var data = await res.json().catch(function () { return {}; });
        if (!res.ok) throw new Error(data.error || 'No se pudieron reiniciar las filas.');
        state = normalizeState(data.state || data);
        saveLocal(state);
        render();
        announce('Todas las filas se reiniciaron.');
      } catch (err) {
        if (err && err.status === 401) logout('Tu sesión terminó. Ingresa de nuevo.');
        else showAdminError(err && err.message ? err.message : 'No se pudieron reiniciar las filas.');
      } finally { busy = false; setBusyBtn(resetAllBtn, false); }
    });
  }

  if (refreshBtn) {
    refreshBtn.addEventListener('click', async function () {
      refreshBtn.classList.remove('is-spinning'); void refreshBtn.offsetWidth; refreshBtn.classList.add('is-spinning');
      await fetchState(); render();
    });
  }

  function startPolling() { stopPolling(); pollTimer = window.setInterval(async function () { if (document.hidden) return; try { await fetchState(); render(); } catch (e) {} }, POLL_MS); }
  function stopPolling() { if (pollTimer) { window.clearInterval(pollTimer); pollTimer = null; } }
  document.addEventListener('visibilitychange', function () {
    if (!getSession()) return;
    if (document.hidden) stopPolling();
    else { fetchState().then(render).catch(function () {}); startPolling(); }
  });

  function init() {
    sessionStorage.removeItem(LEGACY_AUTH_KEY);
    renderBarberSelect();
    renderLoginBarberField();
    var saved = getSession();
    if (saved && (saved.role === 'negocio' || (saved.role === 'barbero' && getBarber(saved.barberId)))) {
      selectedBarberId = saved.barberId || BARBERS[0].id;
      unlock();
    } else {
      clearSession();
      if (loginCard) loginCard.hidden = false;
      if (panel) panel.hidden = true;
      if (logoutBtn) logoutBtn.hidden = true;
      if (pinInput) pinInput.focus();
    }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
