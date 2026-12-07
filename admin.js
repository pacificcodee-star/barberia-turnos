/**
 * Turnos Turniqo - Panel administrativo (/acceso).
 * Login por usuario y contraseña hasheada; el rol viene del servidor.
 */
(function () {
  'use strict';

  var AUTH_URL = '/api/auth';
  var QUEUE_URL = '/api/queue';
  var CONFIG_URL = '/api/config';
  var USERS_URL = '/api/users';
  var SESSION_KEY = 'turniqo_admin_session_v1';
  var POLL_MS = 5000;

  var session = null;
  var config = { businessName: 'Turniqo', barbers: [], services: [], schedule: { open: '09:00', close: '20:00', closedDays: [] } };
  var state = { lastNumber: 0, barbers: {}, sales: [] };
  var users = [];
  var selectedBarberId = '';
  var currentModule = 'inicio';
  var editingBarberId = '';
  var editingServiceId = '';
  var pollTimer = null;
  var busy = false;

  function $(id) { return document.getElementById(id); }

  function toInt(v) {
    var n = Number(v);
    return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0;
  }

  function money(v) {
    return '$' + Math.round(toInt(v)).toLocaleString('es-CO');
  }

  function compactMoney(v) {
    var n = toInt(v);
    if (n >= 1000000) return '$' + (n / 1000000).toFixed(1).replace('.', ',') + 'M';
    if (n >= 1000) return '$' + Math.round(n / 1000) + 'k';
    return '$' + n;
  }

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function slug(v) {
    return String(v || '').trim().toLowerCase()
      .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
  }

  function setBusy(btn, on) {
    if (!btn) return;
    if (on) { btn.setAttribute('aria-busy', 'true'); btn.disabled = true; }
    else { btn.removeAttribute('aria-busy'); btn.disabled = false; }
  }

  function toast(message) {
    var el = document.createElement('div');
    el.className = 'dash-toast';
    el.setAttribute('role', 'status');
    el.textContent = message;
    document.body.appendChild(el);
    window.setTimeout(function () { if (el.parentNode) el.parentNode.removeChild(el); }, 3200);
  }

  function showGlobalError(message, isSuccess) {
    var el = $('dash-global-error');
    if (!el) return;
    el.textContent = message || '';
    el.hidden = !message;
    el.classList.toggle('is-success', !!isSuccess);
  }

  function showLoginError(message) {
    var el = $('login-error');
    if (el) el.textContent = message || '';
  }

  function announce(message) {
    var el = $('op-announce');
    if (!el) return;
    el.textContent = '';
    window.setTimeout(function () { el.textContent = message; }, 60);
  }

  function readSession() {
    try {
      var raw = sessionStorage.getItem(SESSION_KEY);
      if (!raw) return null;
      var value = JSON.parse(raw);
      if (!value || !value.token || !value.user || Number(value.expiresAt) <= Date.now()) {
        sessionStorage.removeItem(SESSION_KEY);
        return null;
      }
      return value;
    } catch (e) {
      return null;
    }
  }

  function saveSession(data) {
    session = { token: data.token, expiresAt: data.expiresAt, user: data.user };
    sessionStorage.setItem(SESSION_KEY, JSON.stringify(session));
  }

  function clearSession() {
    session = null;
    sessionStorage.removeItem(SESSION_KEY);
  }

  function currentUser() { return (session && session.user) || {}; }
  function isBusiness() { return currentUser().role === 'negocio'; }

  async function request(url, options) {
    options = options || {};
    var headers = options.headers || {};
    headers['Accept'] = 'application/json';
    var body;
    if (options.body !== undefined) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(options.body);
    }
    var res = await fetch(url, {
      method: options.method || 'GET',
      headers: headers,
      body: body,
      cache: 'no-store'
    });
    var data = await res.json().catch(function () { return {}; });
    if (!res.ok) {
      var err = new Error(data && data.error ? data.error : 'No se pudo completar la acción.');
      err.status = res.status;
      throw err;
    }
    return data;
  }

  function authHeaders() {
    return { 'Authorization': 'Bearer ' + (session ? session.token : '') };
  }

  function defaultBarberState() {
    return {
      lastNumber: 0, currentNumber: 0, currentName: '', currentLastName: '', currentPhone: '',
      currentService: '', currentDuration: 0, currentStartedAt: '', currentCode: '',
      servedCount: 0, waiting: []
    };
  }

  function serviceDuration(service, explicit) {
    var n = toInt(explicit);
    if (n > 0) return Math.min(n, 180);
    for (var i = 0; i < config.services.length; i++) {
      if (config.services[i].name === String(service || '').trim()) return toInt(config.services[i].duration) || 15;
    }
    return 15;
  }

  function normalizeBarberState(b) {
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
        number: toInt(item && item.number),
        name: typeof (item && item.name) === 'string' ? item.name : 'Cliente',
        lastName: typeof (item && item.lastName) === 'string' ? item.lastName : '',
        phone: typeof (item && item.phone) === 'string' ? item.phone : '',
        service: typeof (item && item.service) === 'string' ? item.service : '',
        duration: serviceDuration(item && item.service, item && item.duration),
        code: typeof (item && item.code) === 'string' ? item.code : '',
        joinedAt: typeof (item && item.joinedAt) === 'string' ? item.joinedAt : ''
      };
    }).filter(function (item) { return item.number > 0; }) : [];
    base.lastNumber = Math.max(toInt(b.lastNumber), base.currentNumber, base.servedCount);
    for (var i = 0; i < base.waiting.length; i++) base.lastNumber = Math.max(base.lastNumber, base.waiting[i].number);
    return base;
  }

  function normalizeState(s) {
    var out = { lastNumber: 0, barbers: {}, sales: [] };
    if (!s || typeof s !== 'object') return out;
    out.lastNumber = toInt(s.lastNumber);
    out.sales = Array.isArray(s.sales) ? s.sales.slice(0, 5000).map(function (item) {
      return {
        id: typeof (item && item.id) === 'string' ? item.id : '',
        barberId: typeof (item && item.barberId) === 'string' ? item.barberId : '',
        barberName: typeof (item && item.barberName) === 'string' ? item.barberName : '',
        service: typeof (item && item.service) === 'string' ? item.service : '',
        price: toInt(item && item.price),
        duration: toInt(item && item.duration),
        number: toInt(item && item.number),
        code: typeof (item && item.code) === 'string' ? item.code : '',
        client: typeof (item && item.client) === 'string' ? item.client : '',
        at: typeof (item && item.at) === 'string' ? item.at : ''
      };
    }) : [];
    if (s.barbers && typeof s.barbers === 'object') {
      Object.keys(s.barbers).forEach(function (key) { out.barbers[key] = normalizeBarberState(s.barbers[key]); });
    }
    return out;
  }

  function getBarberState(id) {
    return state.barbers && state.barbers[id] ? normalizeBarberState(state.barbers[id]) : defaultBarberState();
  }

  function configBarbers() {
    return Array.isArray(config.barbers) ? config.barbers : [];
  }

  function visibleBarbers() {
    return configBarbers().filter(function (b) { return b && b.active !== false; });
  }

  function getBarber(id) {
    var list = configBarbers();
    for (var i = 0; i < list.length; i++) if (list[i] && list[i].id === id) return list[i];
    if (!isBusiness() && currentUser().barberId === id) {
      return {
        id: id,
        name: currentUser().name || 'Mi fila',
        role: 'Atención personal',
        photo: '',
        active: true
      };
    }
    return null;
  }

  function barberOptions() {
    var list = visibleBarbers();
    if (!isBusiness() && currentUser().barberId && !list.some(function (b) { return b.id === currentUser().barberId; })) {
      list = [{ id: currentUser().barberId, name: currentUser().name || 'Mi fila' }].concat(list);
    }
    return list;
  }

  function ensureSelection() {
    if (!isBusiness()) {
      selectedBarberId = currentUser().barberId || (visibleBarbers()[0] && visibleBarbers()[0].id) || '';
      return;
    }
    var list = visibleBarbers();
    if (!list.some(function (b) { return b.id === selectedBarberId; })) {
      selectedBarberId = list.length ? list[0].id : '';
    }
  }

  function scopedSales() {
    var sales = Array.isArray(state.sales) ? state.sales : [];
    if (isBusiness()) return sales;
    return sales.filter(function (s) { return s.barberId === currentUser().barberId; });
  }

  function sumSales(list) {
    return list.reduce(function (total, item) { return total + toInt(item.price); }, 0);
  }

  function isSameDay(value, date) {
    var d = new Date(value);
    return !Number.isNaN(d.getTime()) && d.toDateString() === date.toDateString();
  }

  function isSameMonth(value, date) {
    var d = new Date(value);
    return !Number.isNaN(d.getTime()) && d.getFullYear() === date.getFullYear() && d.getMonth() === date.getMonth();
  }

  function fillSelect(select, options, selected) {
    if (!select) return;
    select.innerHTML = '';
    options.forEach(function (opt) {
      var el = document.createElement('option');
      el.value = opt.value;
      el.textContent = opt.label;
      select.appendChild(el);
    });
    if (selected) select.value = selected;
  }

  function fillSelects() {
    var options = barberOptions().map(function (b) { return { value: b.id, label: b.name }; });

    var opSelect = $('op-barber');
    if (opSelect) {
      fillSelect(opSelect, options, selectedBarberId);
      opSelect.disabled = !isBusiness() || options.length <= 1;
    }

    var userSelect = $('user-barber');
    if (userSelect) {
      fillSelect(userSelect, configBarbers().filter(function (b) { return b.active !== false; })
        .map(function (b) { return { value: b.id, label: b.name }; }), '');
    }

    var reportSelect = $('report-barber');
    if (reportSelect) {
      var previous = reportSelect.value || 'all';
      var reportOptions = [{ value: 'all', label: 'Todos' }].concat(options.map(function (o) {
        return { value: o.value, label: o.label };
      }));
      fillSelect(reportSelect, reportOptions, previous);
      if (!isBusiness() && currentUser().barberId) {
        reportSelect.value = currentUser().barberId;
        reportSelect.disabled = true;
      } else {
        reportSelect.disabled = false;
      }
    }
  }

  function renderKpis() {
    var now = new Date();
    var sales = scopedSales();
    var today = sales.filter(function (s) { return isSameDay(s.at, now); });
    var month = sales.filter(function (s) { return isSameMonth(s.at, now); });
    var served = 0;
    if (isBusiness()) {
      Object.keys(state.barbers || {}).forEach(function (id) { served += toInt(state.barbers[id].servedCount); });
    } else {
      served = toInt((state.barbers[currentUser().barberId] || {}).servedCount);
    }

    $('kpi-today').textContent = money(sumSales(today));
    $('kpi-month').textContent = money(sumSales(month));
    $('kpi-served').textContent = String(served);
    $('kpi-ticket').textContent = today.length ? money(sumSales(today) / today.length) : '$0';
    $('kpi-today-note').textContent = today.length + ' turnos terminados';
    $('kpi-month-note').textContent = month.length + ' turnos terminados';
  }

  function lastDays(days) {
    var result = [];
    var formatter = new Intl.DateTimeFormat('es-CO', { weekday: 'short' });
    for (var i = days - 1; i >= 0; i--) {
      var date = new Date();
      date.setHours(0, 0, 0, 0);
      date.setDate(date.getDate() - i);
      var label = formatter.format(date).replace('.', '').trim().slice(0, 2);
      result.push({ date: date, label: label.charAt(0).toUpperCase() + label.slice(1) });
    }
    return result;
  }

  function renderChart() {
    var host = $('earnings-chart');
    if (!host) return;

    var days = lastDays(7);
    var sales = scopedSales();
    var data = days.map(function (day) {
      return {
        label: day.label,
        value: sumSales(sales.filter(function (s) { return isSameDay(s.at, day.date); }))
      };
    });

    var width = 720;
    var height = 240;
    var pad = { left: 56, right: 18, top: 18, bottom: 38 };
    var plotW = width - pad.left - pad.right;
    var plotH = height - pad.top - pad.bottom;
    var max = Math.max.apply(null, data.map(function (d) { return d.value; }).concat([0]));
    if (max <= 0) max = 1000;

    var x = function (i) { return pad.left + (data.length === 1 ? plotW / 2 : (i / (data.length - 1)) * plotW); };
    var y = function (v) { return pad.top + plotH - (v / max) * plotH; };

    var grid = '';
    for (var g = 0; g <= 2; g++) {
      var value = max * g / 2;
      var gy = y(value);
      grid += '<line class="dash-chart-grid" x1="' + pad.left + '" y1="' + gy.toFixed(1) + '" x2="' + (width - pad.right) + '" y2="' + gy.toFixed(1) + '"/>';
      grid += '<text class="dash-chart-tick" x="' + (pad.left - 10) + '" y="' + (gy + 4).toFixed(1) + '" text-anchor="end">' + escapeHtml(compactMoney(value)) + '</text>';
    }

    var line = data.map(function (d, i) {
      return (i === 0 ? 'M' : 'L') + x(i).toFixed(1) + ' ' + y(d.value).toFixed(1);
    }).join(' ');
    var area = line + ' L ' + x(data.length - 1).toFixed(1) + ' ' + (pad.top + plotH) + ' L ' + x(0).toFixed(1) + ' ' + (pad.top + plotH) + ' Z';

    var dots = data.map(function (d, i) {
      return '<circle class="dash-chart-dot" cx="' + x(i).toFixed(1) + '" cy="' + y(d.value).toFixed(1) + '" r="4"><title>' + escapeHtml(d.label) + ': ' + escapeHtml(money(d.value)) + '</title></circle>';
    }).join('');

    var labels = data.map(function (d, i) {
      return '<text class="dash-chart-label" x="' + x(i).toFixed(1) + '" y="' + (height - 12) + '" text-anchor="middle">' + escapeHtml(d.label) + '</text>';
    }).join('');

    host.innerHTML =
      '<svg viewBox="0 0 ' + width + ' ' + height + '" preserveAspectRatio="xMidYMid meet" aria-hidden="true" focusable="false">' +
        '<defs><linearGradient id="dash-chart-fill" x1="0" y1="0" x2="0" y2="1">' +
          '<stop offset="0%" stop-color="var(--color-accent)" stop-opacity="0.22"/>' +
          '<stop offset="100%" stop-color="var(--color-accent)" stop-opacity="0"/>' +
        '</linearGradient></defs>' +
        grid +
        '<path class="dash-chart-area" d="' + area + '"/>' +
        '<path class="dash-chart-line" d="' + line + '"/>' +
        dots + labels +
      '</svg>';

    $('chart-total').textContent = money(sumSales(data.map(function (d) { return { price: d.value }; })));

    var details = $('chart-data');
    if (details) {
      var rows = data.map(function (d) {
        return '<tr><th scope="row">' + escapeHtml(d.label) + '</th><td>' + escapeHtml(money(d.value)) + '</td></tr>';
      }).join('');
      details.innerHTML = '<summary>Ver datos de la gráfica</summary><table><thead><tr><th scope="col">Día</th><th scope="col">Ganancia</th></tr></thead><tbody>' + rows + '</tbody></table>';
    }
  }

  function renderOperations() {
    var b = getBarber(selectedBarberId);
    var bs = getBarberState(selectedBarberId);
    var field = $('op-barber-field');
    if (field) field.hidden = !isBusiness();
    $('op-subtitle').textContent = isBusiness()
      ? 'Gestiona la fila del barbero seleccionado.'
      : 'Gestiona únicamente tu fila.';

    var photo = $('op-photo');
    if (photo) {
      if (b && b.photo) { photo.src = b.photo; photo.alt = 'Foto de ' + b.name; photo.hidden = false; }
      else { photo.removeAttribute('src'); photo.alt = ''; photo.hidden = true; }
    }
    $('op-name').textContent = b ? b.name : 'Sin barbero';
    $('op-service').textContent = bs.currentNumber > 0 && bs.currentService
      ? bs.currentService + ' · ' + bs.currentDuration + ' min'
      : 'Nadie en silla';
    $('op-number').textContent = bs.currentNumber > 0 ? '#' + bs.currentNumber : '#—';

    var status = $('op-status');
    status.textContent = bs.currentNumber > 0 ? 'Ocupado' : 'Disponible';
    status.classList.toggle('is-busy', bs.currentNumber > 0);

    $('op-next').disabled = bs.waiting.length === 0 || busy;
    $('op-done').disabled = bs.currentNumber === 0 || busy;
    $('op-reset').disabled = busy || !selectedBarberId;
    $('op-waiting-count').textContent = String(bs.waiting.length);

    var list = $('op-queue');
    list.innerHTML = '';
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
      name.textContent = String(item.name + ' ' + (item.lastName || '')).trim() || 'Cliente';
      var meta = document.createElement('p');
      meta.className = 'queue-service';
      meta.textContent = [item.service + (item.duration ? ' · ' + item.duration + ' min' : ''), item.phone].filter(Boolean).join(' · ');
      info.appendChild(name);
      info.appendChild(meta);
      var badge = document.createElement('span');
      badge.className = 'queue-badge' + (index === 0 ? '' : ' queue-badge-muted');
      badge.textContent = index === 0 ? 'Siguiente' : 'Espera';
      li.appendChild(pos);
      li.appendChild(info);
      li.appendChild(badge);
      list.appendChild(li);
    });
    $('op-empty').hidden = bs.waiting.length > 0;
  }

  function initialOf(name) {
    return String(name || '?').trim().charAt(0).toUpperCase() || '?';
  }

  function iconButton(action, id, label, icon, variant) {
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'dash-icon-btn' + (variant ? ' ' + variant : '');
    btn.dataset.action = action;
    btn.dataset.id = id;
    btn.setAttribute('aria-label', label);
    btn.title = label;
    btn.innerHTML = icon;
    return btn;
  }

  var ICON_EDIT = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"></path><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"></path></svg>';
  var ICON_TRASH = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18"></path><path d="M8 6V4h8v2"></path><path d="M19 6l-1 14H6L5 6"></path><path d="M10 11v6M14 11v6"></path></svg>';

  function renderBarberTable() {
    var wrap = $('barber-rows');
    if (!wrap) return;
    wrap.innerHTML = '';
    var list = configBarbers();
    $('barbers-count').textContent = list.length + (list.length === 1 ? ' barbero' : ' barberos');
    if (!list.length) {
      wrap.innerHTML = '<div class="dash-empty-state"><p class="dash-empty-title">Aún no hay barberos</p><p>Agrega el primero con el formulario.</p></div>';
      return;
    }
    list.forEach(function (b) {
      var card = document.createElement('article');
      card.className = 'team-card' + (b.active === false ? ' is-off' : '');

      var photo = document.createElement('div');
      photo.className = 'team-photo';
      photo.setAttribute('aria-hidden', 'true');
      if (b.photo) {
        var img = document.createElement('img');
        img.src = b.photo;
        img.alt = '';
        img.width = 48;
        img.height = 48;
        img.loading = 'lazy';
        img.addEventListener('error', function () {
          img.remove();
          photo.textContent = initialOf(b.name);
        });
        photo.appendChild(img);
      } else {
        photo.textContent = initialOf(b.name);
      }

      var info = document.createElement('div');
      info.className = 'team-info';
      var strong = document.createElement('strong');
      strong.textContent = b.name;
      var role = document.createElement('span');
      role.className = 'team-role';
      role.textContent = b.role || 'Sin especialidad';
      var badge = document.createElement('span');
      badge.className = 'dash-status' + (b.active === false ? ' is-off' : '');
      badge.textContent = b.active === false ? 'Inactivo' : 'Activo';
      info.appendChild(strong);
      info.appendChild(role);
      info.appendChild(badge);

      var actions = document.createElement('div');
      actions.className = 'team-actions';
      actions.appendChild(iconButton('edit-barber', b.id, 'Editar a ' + b.name, ICON_EDIT));
      actions.appendChild(iconButton('delete-barber', b.id, 'Eliminar a ' + b.name, ICON_TRASH, 'is-danger'));

      card.appendChild(photo);
      card.appendChild(info);
      card.appendChild(actions);
      wrap.appendChild(card);
    });
  }

  function renderServiceTable() {
    var body = $('service-rows');
    if (!body) return;
    body.innerHTML = '';
    var list = Array.isArray(config.services) ? config.services : [];
    $('services-count').textContent = list.length + (list.length === 1 ? ' servicio' : ' servicios');
    if (!list.length) {
      body.innerHTML = '<tr><td colspan="4" class="dash-empty-row">Aún no hay servicios registrados.</td></tr>';
      return;
    }
    list.forEach(function (s) {
      var tr = document.createElement('tr');
      var name = document.createElement('td');
      var strong = document.createElement('strong');
      strong.textContent = s.name;
      var small = document.createElement('small');
      small.textContent = s.description || 'Sin descripción';
      name.appendChild(strong);
      name.appendChild(document.createElement('br'));
      name.appendChild(small);
      var price = document.createElement('td');
      price.textContent = money(s.price);
      var duration = document.createElement('td');
      duration.textContent = toInt(s.duration) + ' min';
      var actions = document.createElement('td');
      actions.className = 'dash-row-actions';
      var edit = document.createElement('button');
      edit.type = 'button';
      edit.className = 'btn btn-ghost btn-small';
      edit.dataset.action = 'edit-service';
      edit.dataset.id = s.id;
      edit.textContent = 'Editar';
      var del = document.createElement('button');
      del.type = 'button';
      del.className = 'btn btn-danger-ghost btn-small';
      del.dataset.action = 'delete-service';
      del.dataset.id = s.id;
      del.textContent = 'Eliminar';
      actions.appendChild(edit);
      actions.appendChild(del);
      tr.appendChild(name);
      tr.appendChild(price);
      tr.appendChild(duration);
      tr.appendChild(actions);
      body.appendChild(tr);
    });
  }

  function renderConfigForm() {
    $('config-name').value = config.businessName || 'Turniqo';
    $('config-phone').value = config.phone || '';
    $('config-address').value = config.address || '';
    $('config-logo').value = config.logo || '/logo.png';
    $('config-currency').value = 'COP';
    var schedule = config.schedule || { open: '09:00', close: '20:00', closedDays: [] };
    $('config-open').value = schedule.open || '09:00';
    $('config-close').value = schedule.close || '20:00';
    var closed = Array.isArray(schedule.closedDays) ? schedule.closedDays.map(Number) : [];
    var boxes = document.querySelectorAll('input[name="closed-day"]');
    for (var i = 0; i < boxes.length; i++) boxes[i].checked = closed.indexOf(toInt(boxes[i].value)) >= 0;
  }

  function renderUserTable() {
    var body = $('user-rows');
    if (!body) return;
    body.innerHTML = '';
    if (!isBusiness()) return;
    if (!users.length) {
      body.innerHTML = '<tr><td colspan="3" class="dash-empty-row">Solo existe el acceso del negocio.</td></tr>';
      return;
    }
    users.forEach(function (u) {
      var tr = document.createElement('tr');
      var who = document.createElement('td');
      var strong = document.createElement('strong');
      strong.textContent = u.username;
      var small = document.createElement('small');
      small.textContent = u.role === 'negocio' ? 'Administración' : (u.name || 'Barbero');
      who.appendChild(strong);
      who.appendChild(small);
      var assigned = document.createElement('td');
      var assignedBarber = getBarber(u.barberId);
      assigned.textContent = u.role === 'negocio' ? 'Todos' : (assignedBarber ? assignedBarber.name : 'Sin asignar');
      var actions = document.createElement('td');
      actions.className = 'dash-row-actions';
      if (u.id !== 'root') {
        actions.appendChild(iconButton('delete-user', u.id, 'Eliminar acceso de ' + u.username, ICON_TRASH, 'is-danger'));
      } else {
        var main = document.createElement('span');
        main.className = 'dash-status';
        main.textContent = 'Principal';
        actions.appendChild(main);
      }
      tr.appendChild(who);
      tr.appendChild(assigned);
      tr.appendChild(actions);
      body.appendChild(tr);
    });
  }

  function renderReports() {
    var sales = scopedSales();
    var range = $('report-range') ? $('report-range').value : '7';
    var barber = $('report-barber') ? $('report-barber').value : 'all';
    var cutoff = range === 'all' ? null : new Date(Date.now() - toInt(range) * 24 * 60 * 60 * 1000);
    var filtered = sales.filter(function (s) {
      if (barber && barber !== 'all' && s.barberId !== barber) return false;
      if (!cutoff) return true;
      var at = new Date(s.at);
      return !Number.isNaN(at.getTime()) && at >= cutoff;
    }).slice().sort(function (a, b) { return String(b.at).localeCompare(String(a.at)); });

    $('report-total').textContent = money(sumSales(filtered));
    $('report-count').textContent = String(filtered.length);
    $('report-average').textContent = filtered.length ? money(sumSales(filtered) / filtered.length) : '$0';
    $('report-desc').textContent = isBusiness()
      ? 'Detalle de los turnos terminados en el periodo seleccionado.'
      : 'Detalle de tus turnos terminados en el periodo seleccionado.';

    var body = $('report-rows');
    body.innerHTML = '';
    if (!filtered.length) {
      body.innerHTML = '<tr><td colspan="5" class="dash-empty-row">No hay ventas en este periodo.</td></tr>';
      return;
    }
    filtered.forEach(function (s) {
      var tr = document.createElement('tr');
      [
        s.at ? new Intl.DateTimeFormat('es-CO', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(s.at)) : '—',
        (getBarber(s.barberId) || {}).name || s.barberName || 'Barbero',
        s.client || 'Cliente',
        s.service || '—',
        money(s.price)
      ].forEach(function (text, index) {
        var td = document.createElement('td');
        td.textContent = text;
        if (index === 4) td.className = 'dash-money';
        tr.appendChild(td);
      });
      body.appendChild(tr);
    });
  }

  function renderDynamic() {
    ensureSelection();
    fillSelects();
    renderKpis();
    renderChart();
    renderOperations();
    renderReports();
  }

  function renderAll() {
    applyRoleUi();
    renderDynamic();
    renderBarberTable();
    renderServiceTable();
    renderConfigForm();
    renderUserTable();
    fillSelects();
  }

  function applyRoleUi() {
    var business = isBusiness();
    var hiddenSections = document.querySelectorAll('[data-role="business"]');
    for (var i = 0; i < hiddenSections.length; i++) hiddenSections[i].hidden = !business;
    var barberSections = document.querySelectorAll('[data-role="barber"]');
    for (var j = 0; j < barberSections.length; j++) barberSections[j].hidden = business;

    $('dash-user-name').textContent = currentUser().name || currentUser().username || 'Usuario';
    $('dash-user-role').textContent = business ? 'Negocio' : 'Barbero';
    $('dash-user-initial').textContent = (currentUser().name || currentUser().username || 'T').charAt(0).toUpperCase();

    $('dash-kicker').textContent = business ? 'Panel del negocio' : 'Mi panel';
    $('dash-subtitle').textContent = business
      ? 'Ganancias, filas y desempeño de todos los barberos.'
      : 'Tus ganancias, tu fila y tus reportes.';

    if (!business && ['barberos', 'servicios', 'configuracion'].indexOf(currentModule) >= 0) setModule('inicio');
  }

  function setModule(name) {
    var sections = document.querySelectorAll('.dash-module');
    for (var i = 0; i < sections.length; i++) {
      sections[i].hidden = sections[i].getAttribute('data-module-panel') !== name;
    }
    var navs = document.querySelectorAll('.dash-nav-item');
    for (var j = 0; j < navs.length; j++) {
      var active = navs[j].getAttribute('data-module') === name;
      navs[j].classList.toggle('is-active', active);
      if (active) navs[j].setAttribute('aria-current', 'page');
      else navs[j].removeAttribute('aria-current');
    }
    var titles = {
      inicio: ['Dashboard', 'Resumen', isBusiness() ? 'Ganancias y desempeño del negocio.' : 'Tus ganancias, tu fila y tus reportes.'],
      barberos: ['Barberos', 'Equipo', 'Registra barberos, fotos y accesos al panel.'],
      servicios: ['Servicios', 'Catálogo', 'Precios y duraciones usados al sacar un turno.'],
      configuracion: ['Configuración', 'Negocio', 'Datos públicos y preferencias de Turniqo.'],
      reportes: ['Reportes', 'Ventas', 'Consulta el detalle de los turnos terminados.']
    };
    var info = titles[name] || titles.inicio;
    currentModule = name;
    $('dash-title').textContent = info[0];
    $('dash-kicker').textContent = info[1];
    $('dash-subtitle').textContent = info[2];
    if (name === 'reportes') renderReports();
  }

  function showLogin(message) {
    clearSession();
    stopPolling();
    $('dashboard').hidden = true;
    $('login-view').hidden = false;
    showLoginError(message || '');
    showGlobalError('');
    var userInput = $('login-username');
    if (userInput) userInput.focus();
  }

  function showDashboard() {
    $('login-view').hidden = true;
    $('dashboard').hidden = false;
    applyRoleUi();
    setModule('inicio');
    $('contenido-panel').focus();
  }

  function handleError(err, fallback) {
    if (!err) return;
    if (err.status === 401) {
      showLogin('Tu sesión terminó. Ingresa de nuevo.');
      return;
    }
    showGlobalError(err.message || fallback || 'No se pudo completar la acción.');
  }

  async function loadAll() {
    $('dash-loading').hidden = false;
    showGlobalError('');
    try {
      config = await request(CONFIG_URL);
      state = normalizeState(await request(QUEUE_URL));
      users = isBusiness()
        ? ((await request(USERS_URL, { headers: authHeaders() })).users || [])
        : [];
      ensureSelection();
      renderAll();
      startPolling();
    } finally {
      $('dash-loading').hidden = true;
    }
  }

  function startPolling() {
    stopPolling();
    pollTimer = window.setInterval(async function () {
      if (document.hidden) return;
      try {
        state = normalizeState(await request(QUEUE_URL));
        renderDynamic();
      } catch (e) {
        if (e && e.status === 401) showLogin('Tu sesión terminó. Ingresa de nuevo.');
      }
    }, POLL_MS);
  }

  function stopPolling() {
    if (pollTimer) { window.clearInterval(pollTimer); pollTimer = null; }
  }

  function configPayload(overrides) {
    var base = {
      businessName: config.businessName,
      phone: config.phone,
      address: config.address,
      logo: config.logo,
      currency: 'COP',
      barbers: configBarbers(),
      services: config.services || [],
      schedule: config.schedule || { open: '09:00', close: '20:00', closedDays: [] }
    };
    if (overrides) Object.keys(overrides).forEach(function (key) { base[key] = overrides[key]; });
    return base;
  }

  async function saveConfig(next) {
    var saved = await request(CONFIG_URL, {
      method: 'POST',
      body: { token: session.token, config: next }
    });
    config = saved && Array.isArray(saved.barbers) ? saved : next;
    renderAll();
    return config;
  }

  async function handleQueueAction(action, btn) {
    if (busy || !selectedBarberId) return;
    if (action === 'reset' && !window.confirm('¿Reiniciar la fila de ' + (getBarber(selectedBarberId) || {}).name + '?')) return;
    busy = true;
    setBusy(btn, true);
    $('op-error').textContent = '';
    try {
      state = normalizeState(await request(QUEUE_URL, {
        method: 'POST',
        body: { action: action, barberId: selectedBarberId, token: session.token }
      }));
      renderDynamic();
      if (action === 'next') announce('Llamando al turno #' + getBarberState(selectedBarberId).currentNumber + '.');
      else if (action === 'done') announce('Turno terminado y registrado en ventas.');
      else announce('Fila reiniciada.');
      toast(action === 'done' ? 'Venta registrada.' : 'Acción completada.');
    } catch (e) {
      if (e && e.status === 401) showLogin('Tu sesión terminó. Ingresa de nuevo.');
      else $('op-error').textContent = e.message || 'No se pudo completar la acción.';
    } finally {
      busy = false;
      setBusy(btn, false);
      renderOperations();
    }
  }

  function setBarberPhoto(value) {
    var photo = value || '';
    $('barber-photo').value = photo;
    var preview = $('barber-photo-preview');
    var placeholder = $('barber-photo-placeholder');
    if (photo) {
      preview.src = photo;
      preview.hidden = false;
      placeholder.hidden = true;
    } else {
      preview.removeAttribute('src');
      preview.hidden = true;
      placeholder.hidden = false;
    }
    $('barber-photo-clear').hidden = !photo;
  }

  function resizeImage(file) {
    return new Promise(function (resolve, reject) {
      if (!file || !/^image\//.test(file.type)) return reject(new Error('Elige un archivo de imagen.'));
      if (file.size > 8 * 1024 * 1024) return reject(new Error('La imagen supera los 8 MB.'));
      var url = URL.createObjectURL(file);
      var img = new Image();
      img.onload = function () {
        var size = 320;
        var canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        var ctx = canvas.getContext('2d');
        var side = Math.min(img.width, img.height);
        ctx.drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, size, size);
        URL.revokeObjectURL(url);
        var quality = 0.82;
        var data = canvas.toDataURL('image/jpeg', quality);
        while (data.length > 110000 && quality > 0.4) {
          quality -= 0.12;
          data = canvas.toDataURL('image/jpeg', quality);
        }
        resolve(data);
      };
      img.onerror = function () {
        URL.revokeObjectURL(url);
        reject(new Error('No se pudo leer la imagen.'));
      };
      img.src = url;
    });
  }

  async function handleBarberPhoto(file) {
    if (!file) return;
    try {
      setBarberPhoto(await resizeImage(file));
      $('barber-error').textContent = '';
    } catch (err) {
      $('barber-error').textContent = err.message || 'No se pudo cargar la imagen.';
    }
  }

  function editBarber(id) {
    var b = configBarbers().filter(function (item) { return item.id === id; })[0];
    if (!b) return;
    editingBarberId = id;
    $('barber-id').value = id;
    $('barber-name').value = b.name || '';
    $('barber-role').value = b.role || '';
    setBarberPhoto(b.photo || '');
    $('barber-active').checked = b.active !== false;
    $('barber-cancel').hidden = false;
    $('barber-form-title').textContent = 'Editar barbero';
    $('barber-form-desc').textContent = 'Actualiza sus datos y su foto.';
    $('barber-save').querySelector('.btn-label').textContent = 'Guardar cambios';
    $('barber-name').focus();
  }

  function resetBarberForm() {
    editingBarberId = '';
    $('barber-form').reset();
    $('barber-id').value = '';
    setBarberPhoto('');
    $('barber-active').checked = true;
    $('barber-cancel').hidden = true;
    $('barber-form-title').textContent = 'Nuevo barbero';
    $('barber-form-desc').textContent = 'Sus datos aparecerán en la página principal.';
    $('barber-save').querySelector('.btn-label').textContent = 'Guardar barbero';
    $('barber-error').textContent = '';
  }

  function editService(id) {
    var s = (config.services || []).filter(function (item) { return item.id === id; })[0];
    if (!s) return;
    editingServiceId = id;
    $('service-id').value = id;
    $('service-name').value = s.name || '';
    $('service-desc').value = s.description || '';
    $('service-price').value = toInt(s.price);
    $('service-duration').value = toInt(s.duration);
    $('service-cancel').hidden = false;
    $('service-save').querySelector('.btn-label').textContent = 'Actualizar servicio';
    $('service-name').focus();
  }

  function resetServiceForm() {
    editingServiceId = '';
    $('service-form').reset();
    $('service-id').value = '';
    $('service-cancel').hidden = true;
    $('service-save').querySelector('.btn-label').textContent = 'Guardar servicio';
    $('service-error').textContent = '';
  }

  function bindEvents() {
    $('login-form').addEventListener('submit', async function (e) {
      e.preventDefault();
      showLoginError('');
      var username = $('login-username').value.trim();
      var password = $('login-password').value;
      if (!username || !password) {
        showLoginError('Ingresa tu usuario y contraseña.');
        return;
      }
      setBusy($('login-submit'), true);
      try {
        var data = await request(AUTH_URL, { method: 'POST', body: { username: username, password: password } });
        saveSession(data);
        $('login-password').value = '';
        showDashboard();
        await loadAll();
      } catch (err) {
        showLoginError(err && err.status === 401 ? 'Usuario o contraseña incorrectos.' : (err.message || 'No se pudo iniciar sesión.'));
      } finally {
        setBusy($('login-submit'), false);
      }
    });

    $('toggle-password').addEventListener('click', function () {
      var input = $('login-password');
      var show = input.type === 'password';
      input.type = show ? 'text' : 'password';
      this.setAttribute('aria-label', show ? 'Ocultar contraseña' : 'Mostrar contraseña');
    });

    $('logout-btn').addEventListener('click', function () { showLogin(''); });

    $('refresh-btn').addEventListener('click', async function () {
      setBusy($('refresh-btn'), true);
      try { await loadAll(); toast('Datos actualizados.'); }
      catch (e) { handleError(e, 'No se pudieron actualizar los datos.'); }
      finally { setBusy($('refresh-btn'), false); }
    });

    var navs = document.querySelectorAll('.dash-nav-item');
    for (var i = 0; i < navs.length; i++) {
      navs[i].addEventListener('click', function () { setModule(this.getAttribute('data-module')); });
    }

    $('op-barber').addEventListener('change', function () {
      selectedBarberId = this.value;
      $('op-error').textContent = '';
      renderOperations();
    });
    $('op-next').addEventListener('click', function () { handleQueueAction('next', this); });
    $('op-done').addEventListener('click', function () { handleQueueAction('done', this); });
    $('op-reset').addEventListener('click', function () { handleQueueAction('reset', this); });

    $('barber-form').addEventListener('submit', async function (e) {
      e.preventDefault();
      $('barber-error').textContent = '';
      var name = $('barber-name').value.trim();
      if (!name) { $('barber-error').textContent = 'Escribe el nombre del barbero.'; $('barber-name').focus(); return; }
      var id = editingBarberId || slug(name) || ('b_' + Date.now().toString(36));
      var next = configBarbers().slice();
      var existing = next.filter(function (b) { return b.id === id; })[0];
      var barber = {
        id: id,
        name: name,
        role: $('barber-role').value.trim(),
        photo: $('barber-photo').value.trim(),
        active: $('barber-active').checked
      };
      if (existing) next[next.indexOf(existing)] = barber;
      else next.push(barber);
      setBusy($('barber-save'), true);
      try {
        await saveConfig(configPayload({ barbers: next }));
        resetBarberForm();
        toast(existing ? 'Barbero actualizado.' : 'Barbero registrado.');
      } catch (err) { handleError(err, 'No se pudo guardar el barbero.'); }
      finally { setBusy($('barber-save'), false); }
    });

    $('barber-cancel').addEventListener('click', resetBarberForm);

    $('barber-file').addEventListener('change', function () {
      handleBarberPhoto(this.files && this.files[0]);
      this.value = '';
    });
    $('barber-photo-clear').addEventListener('click', function () { setBarberPhoto(''); });
    var drop = $('barber-photo-drop');
    ['dragenter', 'dragover'].forEach(function (type) {
      drop.addEventListener(type, function (e) { e.preventDefault(); drop.classList.add('is-dragging'); });
    });
    ['dragleave', 'drop'].forEach(function (type) {
      drop.addEventListener(type, function (e) { e.preventDefault(); drop.classList.remove('is-dragging'); });
    });
    drop.addEventListener('drop', function (e) {
      var file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
      handleBarberPhoto(file);
    });

    $('barber-rows').addEventListener('click', async function (e) {
      var btn = e.target.closest ? e.target.closest('button[data-action]') : null;
      if (!btn) return;
      var id = btn.dataset.id;
      if (btn.dataset.action === 'edit-barber') { editBarber(id); return; }
      if (btn.dataset.action === 'delete-barber') {
        var b = configBarbers().filter(function (item) { return item.id === id; })[0];
        if (!b || !window.confirm('¿Eliminar a ' + b.name + ' del catálogo?')) return;
        var next = configBarbers().filter(function (item) { return item.id !== id; });
        try {
          await saveConfig(configPayload({ barbers: next }));
          ensureSelection();
          renderAll();
          toast('Barbero eliminado.');
        } catch (err) { handleError(err, 'No se pudo eliminar el barbero.'); }
      }
    });

    $('service-form').addEventListener('submit', async function (e) {
      e.preventDefault();
      $('service-error').textContent = '';
      var name = $('service-name').value.trim();
      var price = toInt($('service-price').value);
      var duration = toInt($('service-duration').value);
      if (!name) { $('service-error').textContent = 'Escribe el nombre del servicio.'; $('service-name').focus(); return; }
      if (duration < 5 || duration > 180) { $('service-error').textContent = 'La duración debe estar entre 5 y 180 minutos.'; $('service-duration').focus(); return; }
      var id = editingServiceId || slug(name) || ('s_' + Date.now().toString(36));
      var list = (config.services || []).slice();
      var existing = list.filter(function (s) { return s.id === id; })[0];
      var service = { id: id, name: name, description: $('service-desc').value.trim(), price: price, duration: duration };
      if (existing) list[list.indexOf(existing)] = service;
      else list.push(service);
      setBusy($('service-save'), true);
      try {
        await saveConfig(configPayload({ services: list }));
        resetServiceForm();
        toast(existing ? 'Servicio actualizado.' : 'Servicio registrado.');
      } catch (err) { handleError(err, 'No se pudo guardar el servicio.'); }
      finally { setBusy($('service-save'), false); }
    });

    $('service-cancel').addEventListener('click', resetServiceForm);

    $('service-rows').addEventListener('click', async function (e) {
      var btn = e.target.closest ? e.target.closest('button[data-action]') : null;
      if (!btn) return;
      var id = btn.dataset.id;
      if (btn.dataset.action === 'edit-service') { editService(id); return; }
      if (btn.dataset.action === 'delete-service') {
        var s = (config.services || []).filter(function (item) { return item.id === id; })[0];
        if (!s || !window.confirm('¿Eliminar el servicio ' + s.name + '?')) return;
        var next = (config.services || []).filter(function (item) { return item.id !== id; });
        try {
          await saveConfig(configPayload({ services: next }));
          toast('Servicio eliminado.');
        } catch (err) { handleError(err, 'No se pudo eliminar el servicio.'); }
      }
    });

    $('config-form').addEventListener('submit', async function (e) {
      e.preventDefault();
      $('config-error').textContent = '';
      var name = $('config-name').value.trim();
      if (!name) { $('config-error').textContent = 'Escribe el nombre visible del negocio.'; $('config-name').focus(); return; }
      setBusy($('config-save'), true);
      try {
        await saveConfig(configPayload({
          businessName: name,
          phone: $('config-phone').value.trim(),
          address: $('config-address').value.trim(),
          logo: $('config-logo').value.trim() || '/logo.png',
          schedule: {
            open: $('config-open').value || '09:00',
            close: $('config-close').value || '20:00',
            closedDays: Array.prototype.slice.call(document.querySelectorAll('input[name="closed-day"]:checked')).map(function (cb) { return toInt(cb.value); })
          }
        }));
        toast('Configuración guardada.');
      } catch (err) {
        $('config-error').textContent = err.message || 'No se pudo guardar la configuración.';
        handleError(err, 'No se pudo guardar la configuración.');
      } finally { setBusy($('config-save'), false); }
    });

    $('user-form').addEventListener('submit', async function (e) {
      e.preventDefault();
      $('user-error').textContent = '';
      var username = $('user-username').value.trim().toLowerCase();
      var password = $('user-password').value;
      var barberId = $('user-barber').value;
      if (!username || password.length < 6 || !barberId) {
        $('user-error').textContent = 'Completa usuario, contraseña (mínimo 6 caracteres) y barbero.';
        return;
      }
      setBusy($('user-save'), true);
      try {
        var barber = getBarber(barberId);
        var data = await request(USERS_URL, {
          method: 'POST',
          body: { token: session.token, username: username, password: password, name: (barber && barber.name) || username, barberId: barberId }
        });
        users.push(data.user);
        $('user-form').reset();
        renderUserTable();
        toast('Acceso creado con contraseña hasheada.');
      } catch (err) {
        $('user-error').textContent = err.message || 'No se pudo crear el acceso.';
        handleError(err, 'No se pudo crear el acceso.');
      } finally { setBusy($('user-save'), false); }
    });

    $('user-rows').addEventListener('click', async function (e) {
      var btn = e.target.closest ? e.target.closest('button[data-action="delete-user"]') : null;
      if (!btn) return;
      if (!window.confirm('¿Eliminar este acceso de barbero?')) return;
      try {
        await request(USERS_URL + '?id=' + encodeURIComponent(btn.dataset.id), {
          method: 'DELETE',
          headers: authHeaders()
        });
        users = users.filter(function (u) { return u.id !== btn.dataset.id; });
        renderUserTable();
        toast('Acceso eliminado.');
      } catch (err) { handleError(err, 'No se pudo eliminar el acceso.'); }
    });

    $('report-range').addEventListener('change', renderReports);
    $('report-barber').addEventListener('change', renderReports);
    $('report-export').addEventListener('click', function () {
      var rows = Array.prototype.slice.call($('report-rows').querySelectorAll('tr'));
      if (!rows.length) return;
      var lines = [['Fecha', 'Barbero', 'Cliente', 'Servicio', 'Valor'].join(',')];
      rows.forEach(function (tr) {
        var cells = Array.prototype.slice.call(tr.querySelectorAll('td'));
        if (cells.length < 5) return;
        lines.push(cells.map(function (td) { return '"' + td.textContent.replace(/"/g, '""') + '"'; }).join(','));
      });
      var blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8' });
      var url = URL.createObjectURL(blob);
      var a = document.createElement('a');
      a.href = url;
      a.download = 'reporte-turniqo.csv';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    });

    document.addEventListener('visibilitychange', function () {
      if (!session) return;
      if (document.hidden) stopPolling();
      else {
        request(QUEUE_URL).then(function (data) {
          state = normalizeState(data);
          renderDynamic();
        }).catch(function () {});
        startPolling();
      }
    });
  }

  function init() {
    bindEvents();
    var saved = readSession();
    if (!saved) { showLogin(''); return; }
    session = saved;
    showDashboard();
    loadAll().catch(function (e) { handleError(e, 'No se pudo cargar el panel.'); });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
