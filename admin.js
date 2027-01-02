/**
 * Turnos Turniqo - Panel administrativo (/acceso).
 * Login por usuario y contraseña hasheada; el rol viene del servidor.
 */
(function () {
  'use strict';

  var AUTH_URL = '/api/auth';
  var PASSWORD_RESET_URL = '/api/password-reset';
  var passwordResetToken = '';
  var QUEUE_URL = '/api/queue';
  var CONFIG_URL = '/api/config';
  var USERS_URL = '/api/users';
  var STAFF_NOTIFY_URL = '/api/staff-notifications';
  var SESSION_KEY = 'turniqo_admin_session_v1';
  var POLL_MS = 5000;
  var TURNOS_LIVE_POLL_MS = 2000;
  var liveTickTimer = null;
  var pollInFlight = false;

  var session = null;
  var config = { businessName: 'Turniqo', barbers: [], services: [], schedule: { open: '09:00', close: '20:00', closedDays: [] } };
  var state = { lastNumber: 0, barbers: {}, sales: [] };
  var users = [];
  var selectedBarberId = '';
  var currentModule = 'inicio';
  var editingBarberId = '';
  var editingServiceId = '';
  var editingSpecialDateId = '';
  var barberQuery = '';
  var turnsBarber = 'all';
  var reportPage = 1;
  var moduleTablePages = { clients: 1, finance: 1, loyalty: 1, audit: 1, membershipTurns: 1 };
  var MODULE_TABLE_PAGE_SIZE = 10;
  var turnsStatus = 'all';
  var selectedTurnDate = '';
  var turnCreateAt = '';
  var lastStaffNotices = [];
  var lastTurnFocus = '';
  var turnHistory = [];
  var turnHistoryLoaded = false;
  var clientStats = [];
  var clientsDirectory = [];
  var loyaltyDirectory = [];
  var unavailabilityEntries = [];
  var editingUnavailabilityId = '';
  var waBarberId = '';
  var pollTimer = null;
  var busy = false;

  function $(id) { return document.getElementById(id); }

  function setText(id, value) {
    var el = $(id);
    if (el) el.textContent = value;
  }

  function toInt(v) {
    var n = Number(v);
    return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0;
  }

  // Hora "HH:MM" en formato de 12 horas con a. m. / p. m.
  function timeLabel12(value) {
    var parts = String(value || '').split(':');
    var h = Number(parts[0]);
    var m = Number(parts[1]);
    if (!isFinite(h) || !isFinite(m)) return String(value || '');
    var suffix = h >= 12 ? 'p. m.' : 'a. m.';
    var h12 = h % 12 || 12;
    return h12 + ':' + (m < 10 ? '0' : '') + m + ' ' + suffix;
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

  var DAY_NAMES = [
    { day: 1, long: 'Lunes' },
    { day: 2, long: 'Martes' },
    { day: 3, long: 'Miércoles' },
    { day: 4, long: 'Jueves' },
    { day: 5, long: 'Viernes' },
    { day: 6, long: 'Sábado' },
    { day: 0, long: 'Domingo' }
  ];

  function timeToMinutes(value) {
    var parts = String(value || '').split(':');
    return toInt(parts[0]) * 60 + toInt(parts[1]);
  }

  function scheduleDay(day) {
    var days = config.schedule && Array.isArray(config.schedule.days) ? config.schedule.days : [];
    for (var i = 0; i < days.length; i++) {
      if (days[i] && Number(days[i].day) === day) return days[i];
    }
    return null;
  }

  function isBusinessOpenNow() {
    var now = businessParts(new Date());
    var entry = scheduleDay(now.day);
    if (!entry) return true;
    if (entry.closed) return false;
    var open = timeToMinutes(entry.open);
    var close = timeToMinutes(entry.close);
    if (open === close) return false;
    return open < close ? (now.minutes >= open && now.minutes < close) : (now.minutes >= open || now.minutes < close);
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

  function showRecoveryScreen(mode) {
    $('login-form').hidden = mode !== 'login';
    $('forgot-password-form').hidden = mode !== 'forgot';
    $('reset-password-form').hidden = mode !== 'reset';
    $('login-forgot-link').hidden = mode !== 'login';
    $('login-foot').hidden = mode !== 'login';
    if (mode === 'forgot') $('recovery-email').focus();
    if (mode === 'reset') $('new-password').focus();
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
    var res;
    try {
      res = await fetch(url, {
        method: options.method || 'GET',
        headers: headers,
        body: body,
        cache: 'no-store'
      });
    } catch (networkError) {
      var offline = new Error('No se pudo conectar con el servidor. Revisa tu conexión e intenta de nuevo.');
      offline.cause = networkError;
      throw offline;
    }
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
      currentService: '', currentDuration: 0, currentStartedAt: '', currentScheduledAt: '', currentCode: '', currentStatus: '',
      servedCount: 0, waiting: []
    };
  }

  function serviceDuration(service, explicit) {
    var n = toInt(explicit);
    if (n > 0) return Math.min(n, 180);
    var services = Array.isArray(config.services) ? config.services : [];
    for (var i = 0; i < services.length; i++) {
      if (services[i].name === String(service || '').trim()) return toInt(services[i].duration) || 15;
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
    base.currentScheduledAt = typeof b.currentScheduledAt === 'string' ? b.currentScheduledAt : '';
    base.currentCode = typeof b.currentCode === 'string' ? b.currentCode : '';
    base.currentStatus = typeof b.currentStatus === 'string' ? b.currentStatus : '';
    base.approachAt = typeof b.approachAt === 'string' ? b.approachAt : '';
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
        confirmed: !!(item && item.confirmed === true),
        confirmRequestedAt: typeof (item && item.confirmRequestedAt) === 'string' ? item.confirmRequestedAt : '',
        scheduledAt: typeof (item && item.scheduledAt) === 'string' ? item.scheduledAt : '',
        notes: typeof (item && item.notes) === 'string' ? item.notes : '',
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

  function nextWhatsAppInstance(currentId) {
    var used = configBarbers()
      .filter(function (b) { return b.id !== currentId; })
      .map(function (b) { return b.whatsappInstance; })
      .filter(Boolean);
    for (var i = 2; i < 50; i++) {
      var name = 'barberia_' + i;
      if (used.indexOf(name) < 0) return name;
    }
    return '';
  }

  function visibleBarbers() {
    return configBarbers().filter(function (b) { return b && b.active !== false; });
  }

  function defaultBarberModules() { return ['turnos', 'indisponibilidad', 'whatsapp', 'reportes', 'fidelizacion']; }
  function allBarberModules() { return defaultBarberModules().concat(['membresia']); }
  function setBarberModuleChecks(modules) {
    var selected = Array.isArray(modules) ? modules : defaultBarberModules();
    document.querySelectorAll('[data-barber-module]').forEach(function (input) { input.checked = selected.indexOf(input.getAttribute('data-barber-module')) >= 0; });
  }
  function selectedBarberModules() {
    return Array.prototype.slice.call(document.querySelectorAll('[data-barber-module]:checked')).map(function (input) { return input.getAttribute('data-barber-module'); });
  }
  function barberHasModule(name) {
    if (name === 'membresia') {
      var barber = configBarbers().filter(function (item) { return item.id === currentUser().barberId; })[0];
      return !!(barber && barber.membershipsEnabled === true);
    }
    var modules = currentUser().modules;
    return (Array.isArray(modules) ? modules : defaultBarberModules()).indexOf(name) >= 0;
  }

  function userForBarber(barberId) {
    for (var i = 0; i < users.length; i++) {
      if (users[i] && users[i].barberId === barberId && users[i].role !== 'negocio') return users[i];
    }
    return null;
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

  // Fuente única de ventas: los mismos turnos finalizados que utiliza Reportes.
  // No usar state.sales como respaldo para evitar diferencias entre módulos.
  function scopedSales() {
    var sales = (Array.isArray(turnHistory) ? turnHistory : [])
      .filter(function (item) {
        return item && String(item.status || '').toLowerCase() === 'finalizado';
      }).map(function (item) {
        return {
          id: item.id || item.code || '',
          barberId: item.barberId || '',
          barberName: item.barberName || '',
          service: item.service || '',
          price: toInt(item.price),
          number: toInt(item.number),
          code: item.code || item.id || '',
          client: item.client || '',
          at: item.updatedAt || item.createdAt || ''
        };
      });
    if (isBusiness()) return sales;
    return sales.filter(function (s) { return s.barberId === currentUser().barberId; });
  }

  function sumSales(list) {
    return list.reduce(function (total, item) { return total + toInt(item.price); }, 0);
  }

  function isSameDay(value, date) {
    var d = new Date(value);
    return !Number.isNaN(d.getTime()) && dateKey(d) === dateKey(date);
  }

  function isSameMonth(value, date) {
    var d = new Date(value);
    return !Number.isNaN(d.getTime()) && dateKey(d).slice(0, 7) === dateKey(date).slice(0, 7);
  }

  function businessParts(value) {
    var date = value instanceof Date ? value : new Date(value || Date.now());
    if (Number.isNaN(date.getTime())) return { day: 0, minutes: 0, dateKey: '' };
    var parts = new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/Bogota', weekday: 'short', year: 'numeric', month: '2-digit',
      day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false
    }).formatToParts(date);
    var get = function (type) { var found = parts.filter(function (part) { return part.type === type; })[0]; return found ? found.value : ''; };
    var weekdays = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
    var hour = Number(get('hour'));
    if (hour === 24) hour = 0;
    return {
      day: weekdays[get('weekday')],
      minutes: hour * 60 + Number(get('minute')),
      dateKey: get('year') + '-' + get('month') + '-' + get('day')
    };
  }

  function dateKey(value) {
    return businessParts(value).dateKey;
  }

  function whatsappHref(value) {
    var digits = String(value || '').replace(/\D/g, '');
    if (digits.length === 10) digits = '57' + digits;
    return digits ? 'https://wa.me/' + digits : '';
  }

  function specialDates() {
    return Array.isArray(config.specialDates) ? config.specialDates : [];
  }

  function specialPercentFor(date) {
    var key = dateKey(date || new Date());
    var rule = specialDates().filter(function (item) { return item.date === key; })[0];
    return rule ? Math.min(toInt(rule.percent), 200) : 0;
  }

  function effectivePrice(base) {
    return Math.round(toInt(base) * (1 + specialPercentFor(new Date()) / 100));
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

  function sparkPoints(values) {
    var width = 120, height = 34, pad = 3;
    var max = Math.max.apply(null, values.concat([1]));
    var step = values.length > 1 ? (width - pad * 2) / (values.length - 1) : 0;
    return values.map(function (v, i) {
      return { x: pad + i * step, y: height - pad - (v / max) * (height - pad * 2) };
    });
  }

  function smoothPath(pts) {
    if (!pts.length) return '';
    if (pts.length === 1) return 'M ' + pts[0].x.toFixed(1) + ' ' + pts[0].y.toFixed(1);
    var path = 'M ' + pts[0].x.toFixed(1) + ' ' + pts[0].y.toFixed(1);
    for (var i = 0; i < pts.length - 1; i++) {
      var p0 = pts[i - 1] || pts[i];
      var p1 = pts[i];
      var p2 = pts[i + 1];
      var p3 = pts[i + 2] || p2;
      var c1x = p1.x + (p2.x - p0.x) / 4.5;
      var c1y = p1.y + (p2.y - p0.y) / 4.5;
      var c2x = p2.x - (p3.x - p1.x) / 4.5;
      var c2y = p2.y - (p3.y - p1.y) / 4.5;
      path += ' C ' + c1x.toFixed(1) + ' ' + c1y.toFixed(1) + ', ' + c2x.toFixed(1) + ' ' + c2y.toFixed(1) + ', ' + p2.x.toFixed(1) + ' ' + p2.y.toFixed(1);
    }
    return path;
  }

  function renderSpark(id, values, color) {
    var el = $(id);
    if (!el) return;
    var series = values.length > 1 ? values : [values[0] || 0, values[0] || 0];
    var pts = sparkPoints(series);
    var line = smoothPath(pts);
    if (!line) { el.innerHTML = ''; return; }
    var area = line + ' L ' + pts[pts.length - 1].x.toFixed(1) + ' 33 L ' + pts[0].x.toFixed(1) + ' 33 Z';
    el.innerHTML =
      '<path d="' + area + '" fill="' + color + '" fill-opacity="0.12" stroke="none"></path>' +
      '<path d="' + line + '" class="spark-line" style="stroke:' + color + '"></path>';
  }

  function setTrend(id, percent) {
    var el = $(id);
    if (!el) return;
    if (percent === null || percent === undefined) { el.hidden = true; return; }
    el.hidden = false;
    el.className = 'stat-trend' + (percent < 0 ? ' is-down' : '');
    el.textContent = (percent < 0 ? '↓ ' : '↑ ') + (percent > 0 ? '+' : '') + percent + '%';
  }

  function percentChange(current, previous) {
    if (!previous) return current > 0 ? 100 : null;
    return Math.round(((current - previous) / previous) * 100);
  }

  function renderKpis() {
    var now = new Date();
    var sales = scopedSales();
    var today = sales.filter(function (s) { return isSameDay(s.at, now); });
    var month = sales.filter(function (s) { return isSameMonth(s.at, now); });
    var yesterday = sales.filter(function (s) { return isSameDay(s.at, new Date(now.getTime() - 86400000)); });
    var prevMonthDate = new Date(now.getTime());
    prevMonthDate.setMonth(prevMonthDate.getMonth() - 1);
    var prevMonth = sales.filter(function (s) { return isSameMonth(s.at, prevMonthDate) && !isSameMonth(s.at, now); });
    var ids = isBusiness()
      ? configBarbers().map(function (b) { return b.id; })
      : [currentUser().barberId].filter(Boolean);
    var waiting = 0;
    ids.forEach(function (id) { waiting += getBarberState(id).waiting.length; });

    setText('kpi-today', money(sumSales(today)));
    setText('kpi-month', money(sumSales(month)));
    setText('kpi-served', String(today.length));
    var waitingEl = $('kpi-waiting');
    if (waitingEl) waitingEl.textContent = String(waiting);
    setText('kpi-today-note', today.length + (today.length === 1 ? ' venta registrada' : ' ventas registradas'));
    setText('kpi-month-note', 'Ticket promedio ' + (today.length ? money(sumSales(today) / today.length) : '$0'));

    var user = currentUser();
    var firstName = String(user.name || user.username || '').split(/\s+/)[0];
    setText('dash-greeting', '¡Hola' + (firstName ? ', ' + firstName : '') + '! 👋');

    setTrend('kpi-today-trend', percentChange(sumSales(today), sumSales(yesterday)));
    setTrend('kpi-served-trend', percentChange(today.length, yesterday.length));
    setTrend('kpi-month-trend', percentChange(sumSales(month), sumSales(prevMonth)));

    var week = lastDays(7);
    var salesSeries = week.map(function (day) {
      return sumSales(sales.filter(function (s) { return isSameDay(s.at, day.date); }));
    });
    var servedSeries = week.map(function (day) {
      return sales.filter(function (s) { return isSameDay(s.at, day.date); }).length;
    });
    renderSpark('kpi-today-spark', salesSeries, '#2563eb');
    renderSpark('kpi-served-spark', servedSeries, '#7c3aed');
    renderSpark('kpi-month-spark', salesSeries, '#d97706');
    renderSpark('kpi-waiting-spark', ids.map(function (id) { return getBarberState(id).waiting.length; }), '#16a34a');
  }

  function renderLastSales() {
    var body = $('last-sales-rows');
    if (!body) return;
    body.innerHTML = '';
    var sales = scopedSales().slice()
      .sort(function (a, b) { return String(b.at).localeCompare(String(a.at)); })
      .slice(0, 5);
    if (!sales.length) {
      body.innerHTML = '<tr><td colspan="4" class="dash-empty-row">Aún no hay ventas registradas.</td></tr>';
      return;
    }
    var timeFmt = new Intl.DateTimeFormat('es-CO', { hour: 'numeric', minute: '2-digit', hour12: true, timeZone: 'America/Bogota' });
    sales.forEach(function (s) {
      var tr = document.createElement('tr');
      var at = new Date(s.at);
      [
        Number.isNaN(at.getTime()) ? '—' : timeFmt.format(at),
        (getBarber(s.barberId) || {}).name || s.barberName || 'Barbero',
        s.service || 'Sin servicio',
        money(s.price)
      ].forEach(function (text, index) {
        var td = document.createElement('td');
        td.textContent = text;
        if (index === 3) td.className = 'dash-money';
        tr.appendChild(td);
      });
      body.appendChild(tr);
    });
  }

  function renderTopServices() {
    var list = $('top-services');
    var card = $('top-services-card');
    if (!list || !card) return;
    list.innerHTML = '';
    var now = new Date();
    var map = {};
    scopedSales().filter(function (s) { return isSameDay(s.at, now); }).forEach(function (s) {
      var key = s.service || 'Sin servicio';
      if (!map[key]) map[key] = { name: key, count: 0, total: 0 };
      map[key].count++;
      map[key].total += toInt(s.price);
    });
    var ranked = Object.keys(map).map(function (key) { return map[key]; })
      .sort(function (a, b) { return b.count - a.count || b.total - a.total; })
      .slice(0, 4);
    card.hidden = !ranked.length;
    ranked.forEach(function (item) {
      var box = document.createElement('div');
      box.className = 'mini-stat';
      var label = document.createElement('span');
      label.className = 'mini-stat-label';
      label.textContent = item.name;
      var row = document.createElement('div');
      row.className = 'mini-stat-row';
      var count = document.createElement('strong');
      count.textContent = item.count + '×';
      var total = document.createElement('span');
      total.textContent = money(item.total);
      row.appendChild(count);
      row.appendChild(total);
      box.appendChild(label);
      box.appendChild(row);
      list.appendChild(box);
    });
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

  // Dona de distribución de servicios del mes.
  function renderDistribution() {
    var host = $('dist-donut');
    var legend = $('dist-legend');
    if (!host || !legend) return;
    var now = new Date();
    var map = {};
    scopedSales().filter(function (s) { return isSameMonth(s.at, now); }).forEach(function (s) {
      var key = s.service || 'Sin servicio';
      map[key] = (map[key] || 0) + 1;
    });
    var entries = Object.keys(map)
      .map(function (key) { return { name: key, count: map[key] }; })
      .sort(function (a, b) { return b.count - a.count; })
      .slice(0, 4);
    var total = entries.reduce(function (sum, item) { return sum + item.count; }, 0);
    var colors = ['#2563eb', '#8b5cf6', '#06b6d4', '#f59e0b'];
    legend.innerHTML = '';
    if (!total) {
      host.innerHTML = '<p class="dist-empty">Sin ventas este mes.</p>';
      return;
    }
    var radius = 42;
    var circumference = 2 * Math.PI * radius;
    var offset = 0;
    var segments = entries.map(function (item, index) {
      var fraction = item.count / total;
      var seg = '<circle class="dist-seg" cx="60" cy="60" r="' + radius + '" fill="none" stroke="' + colors[index] + '" stroke-width="14" stroke-linecap="round" stroke-dasharray="' + (fraction * circumference).toFixed(2) + ' ' + circumference.toFixed(2) + '" stroke-dashoffset="' + (-offset * circumference).toFixed(2) + '" transform="rotate(-90 60 60)" style="animation-delay:' + (index * 0.12) + 's"></circle>';
      offset += fraction;
      return seg;
    }).join('');
    host.innerHTML = '<svg viewBox="0 0 120 120" class="dist-svg" aria-hidden="true">' +
      '<circle cx="60" cy="60" r="' + radius + '" fill="none" stroke="var(--color-surface-3)" stroke-width="14"></circle>' +
      segments +
      '<text x="60" y="58" text-anchor="middle" class="dist-center-value">' + total + '</text>' +
      '<text x="60" y="72" text-anchor="middle" class="dist-center-label">servicios</text>' +
      '</svg>';
    entries.forEach(function (item, index) {
      var li = document.createElement('li');
      var dot = document.createElement('span');
      dot.className = 'dist-dot';
      dot.style.background = colors[index];
      var name = document.createElement('span');
      name.className = 'dist-name';
      name.textContent = item.name;
      var pct = document.createElement('strong');
      pct.className = 'dist-pct';
      pct.textContent = Math.round((item.count / total) * 100) + '%';
      li.appendChild(dot); li.appendChild(name); li.appendChild(pct);
      legend.appendChild(li);
    });
  }

  var chartPeriod = 7;

  function renderChart() {
    var host = $('earnings-chart');
    if (!host) return;

    setText('chart-title', chartPeriod === 365 ? 'Ventas del último año' : 'Ventas de los últimos ' + chartPeriod + ' días');
    var days = lastDays(chartPeriod);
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

    var points = data.map(function (d, i) { return { x: x(i), y: y(d.value) }; });
    var line = (function (pts) {
      if (!pts.length) return '';
      if (pts.length === 1) return 'M ' + pts[0].x.toFixed(1) + ' ' + pts[0].y.toFixed(1);
      var path = 'M ' + pts[0].x.toFixed(1) + ' ' + pts[0].y.toFixed(1);
      for (var i = 0; i < pts.length - 1; i++) {
        var p0 = pts[i - 1] || pts[i];
        var p1 = pts[i];
        var p2 = pts[i + 1];
        var p3 = pts[i + 2] || p2;
        var c1x = p1.x + (p2.x - p0.x) / 4.5;
        var c1y = p1.y + (p2.y - p0.y) / 4.5;
        var c2x = p2.x - (p3.x - p1.x) / 4.5;
        var c2y = p2.y - (p3.y - p1.y) / 4.5;
        path += ' C ' + c1x.toFixed(1) + ' ' + c1y.toFixed(1) + ', ' + c2x.toFixed(1) + ' ' + c2y.toFixed(1) + ', ' + p2.x.toFixed(1) + ' ' + p2.y.toFixed(1);
      }
      return path;
    })(points);
    var area = line + ' L ' + x(data.length - 1).toFixed(1) + ' ' + (pad.top + plotH) + ' L ' + x(0).toFixed(1) + ' ' + (pad.top + plotH) + ' Z';

    var dots = data.length > 14 ? '' : data.map(function (d, i) {
      return '<circle class="dash-chart-dot" cx="' + x(i).toFixed(1) + '" cy="' + y(d.value).toFixed(1) + '" r="4"><title>' + escapeHtml(d.label) + ': ' + escapeHtml(money(d.value)) + '</title></circle>';
    }).join('');

    var labelEvery = data.length > 12 ? Math.ceil(data.length / 6) : 1;
    var labels = data.map(function (d, i) {
      if (i % labelEvery !== 0 && i !== data.length - 1) return '';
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
    setText('op-name', b ? b.name : 'Sin barbero');
    $('op-service').textContent = bs.currentNumber > 0 && bs.currentService
      ? bs.currentService + ' · ' + bs.currentDuration + ' min'
      : 'Nadie en silla';
    setText('op-number', bs.currentNumber > 0 ? '#' + bs.currentNumber : '#—');

    var status = $('op-status');
    var closed = !isBusinessOpenNow();
    var called = bs.currentNumber > 0 && bs.currentStatus === 'llamado';
    setText('op-status', closed ? 'Cerrado' : (bs.currentNumber > 0 ? (called ? 'Llamado' : 'Atendiendo') : 'Disponible'));
    status.className = 'dash-status' + (closed ? ' is-off' : (bs.currentNumber > 0 ? ' is-busy' : ''));

    $('op-attend').hidden = !called;
    $('op-attend').disabled = busy;
    $('op-done').disabled = bs.currentNumber === 0 || called || busy;
    $('op-reset').disabled = busy || !selectedBarberId;
    setText('op-waiting-count', String(bs.waiting.length));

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
  var ICON_KEY = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="8" cy="8" r="4"></circle><path d="m11 11 9 9"></path><path d="m17 17 2-2"></path><path d="m14 14 2-2"></path></svg>';
  var ICON_USER = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="8" r="3.5"></circle><path d="M5 20c0-3.5 3.1-6 7-6s7 2.5 7 6"></path></svg>';
  var ICON_POWER = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v9"></path><path d="M7.5 6.5a7 7 0 1 0 9 0"></path></svg>';

  function textCell(text, className) {
    var td = document.createElement('td');
    td.textContent = text;
    if (className) td.className = className;
    return td;
  }

  function renderBarberTable() {
    var body = $('barber-rows');
    if (!body) return;
    body.innerHTML = '';
    var all = configBarbers();
    var query = barberQuery.trim().toLowerCase();
    var list = query
      ? all.filter(function (b) {
        var access = userForBarber(b.id);
        return String(b.name || '').toLowerCase().indexOf(query) >= 0 ||
          String(b.role || '').toLowerCase().indexOf(query) >= 0 ||
          (access && String(access.username || '').toLowerCase().indexOf(query) >= 0);
      })
      : all;
    var countEl = $('barbers-count');
    if (countEl) countEl.textContent = all.length + (all.length === 1 ? ' barbero' : ' barberos');
    if (!all.length) {
      body.innerHTML = '<tr><td colspan="5" class="dash-empty-row">Aún no hay barberos registrados. Usa “Nuevo barbero” para agregar el primero.</td></tr>';
      return;
    }
    if (!list.length) {
      body.innerHTML = '<tr><td colspan="5" class="dash-empty-row">Ningún barbero coincide con “' + escapeHtml(barberQuery.trim()) + '”.</td></tr>';
      return;
    }
    list.forEach(function (b) {
      var access = userForBarber(b.id);
      var sales = (state.sales || []).filter(function (s) { return s && s.barberId === b.id; });
      var totalSales = sumSales(sales);
      var bs = getBarberState(b.id);
      var pending = 0;
      bs.waiting.forEach(function (item) {
        var matched = (config.services || []).filter(function (s) { return s.name === item.service; })[0];
        pending += matched ? effectivePrice(matched.price) : 0;
      });

      var tr = document.createElement('tr');
      tr.dataset.barber = b.id;

      var person = document.createElement('td');
      var cell = document.createElement('div');
      cell.className = 'barber-cell';
      var avatar = document.createElement('span');
      avatar.className = 'barber-avatar';
      avatar.setAttribute('aria-hidden', 'true');
      if (b.photo) {
        var img = document.createElement('img');
        img.src = b.photo;
        img.alt = '';
        img.width = 40;
        img.height = 40;
        img.loading = 'lazy';
        img.addEventListener('error', function () {
          img.remove();
          avatar.textContent = initialOf(b.name);
        });
        avatar.appendChild(img);
      } else {
        avatar.textContent = initialOf(b.name);
      }
      var info = document.createElement('span');
      info.className = 'barber-cell-text';
      var strong = document.createElement('strong');
      strong.textContent = b.name;
      var role = document.createElement('span');
      role.className = 'barber-cell-role';
      role.textContent = b.role || 'Sin especialidad';
      var acc = document.createElement('span');
      acc.className = 'barber-cell-access';
      acc.textContent = access ? 'Acceso: ' + access.username : 'Sin acceso al panel';
      info.appendChild(strong);
      info.appendChild(role);
      info.appendChild(acc);
      if (b.whatsapp) {
        var wa = document.createElement('a');
        wa.className = 'wa-link';
        wa.href = 'https://wa.me/' + b.whatsapp;
        wa.target = '_blank';
        wa.rel = 'noopener';
        wa.textContent = 'WhatsApp +' + b.whatsapp;
        info.appendChild(wa);
      }
      if (b.whatsappInstance) {
        var instanceLine = document.createElement('span');
        instanceLine.className = 'team-role';
        instanceLine.textContent = 'Instancia: ' + b.whatsappInstance;
        info.appendChild(instanceLine);
      }
      cell.appendChild(avatar);
      cell.appendChild(info);
      person.appendChild(cell);

      tr.appendChild(person);

      var services = document.createElement('td');
      services.innerHTML = '<strong class="barber-money">' + escapeHtml(money(totalSales)) + '</strong><small>' + sales.length + (sales.length === 1 ? ' servicio' : ' servicios') + '</small>';
      tr.appendChild(services);

      var pendingCell = document.createElement('td');
      pendingCell.innerHTML = '<strong class="barber-money is-pending">' + escapeHtml(money(pending)) + '</strong><small>' + bs.waiting.length + ' en espera</small>';
      tr.appendChild(pendingCell);

      var statusCell = document.createElement('td');
      var badge = document.createElement('span');
      badge.className = 'dash-status' + (b.active === false ? ' is-off' : '');
      badge.textContent = b.active === false ? 'Inactivo' : 'Activo';
      statusCell.appendChild(badge);
      tr.appendChild(statusCell);

      var actions = document.createElement('td');
      actions.className = 'dash-row-actions barber-row-actions';
      actions.appendChild(iconButton('manage-access', b.id, 'Gestionar acceso de ' + b.name, ICON_USER, 'is-gold'));
      actions.appendChild(iconButton('edit-barber', b.id, 'Editar a ' + b.name, ICON_EDIT));
      actions.appendChild(iconButton(
        b.active === false ? 'activate-barber' : 'deactivate-barber',
        b.id,
        (b.active === false ? 'Activar a ' : 'Inactivar a ') + b.name,
        ICON_POWER,
        b.active === false ? '' : 'is-warn'
      ));
      tr.appendChild(actions);

      body.appendChild(tr);
    });
  }

  function renderServiceTable() {
    var body = $('service-rows');
    if (!body) return;
    body.innerHTML = '';
    var list = Array.isArray(config.services) ? config.services : [];
    setText('services-count', list.length + (list.length === 1 ? ' servicio' : ' servicios'));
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
      var special = specialPercentFor(new Date());
      if (special) {
        price.innerHTML = '<strong class="dash-money">' + escapeHtml(money(effectivePrice(s.price))) + '</strong>';
        var promo = document.createElement('small');
        promo.textContent = 'Normal ' + money(s.price) + ' · +' + special + '%';
        price.appendChild(promo);
      } else {
        price.textContent = money(s.price);
      }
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

  function scheduleTimeParts(value) {
    var parts = String(value || '09:00').split(':');
    var hour = toInt(parts[0]) % 24;
    var minute = String(toInt(parts[1])).padStart(2, '0');
    return { hour: hour % 12 || 12, minute: minute, period: hour >= 12 ? 'PM' : 'AM' };
  }

  function scheduleTimeValue(input, period) {
    var match = String(input.value || '').match(/^(1[0-2]|0?[1-9]):([0-5][0-9])$/);
    if (!match) return '';
    var hour = Number(match[1]) % 12;
    if (period.value === 'PM') hour += 12;
    return String(hour).padStart(2, '0') + ':' + match[2];
  }

  function updateScheduleLiveStatus() {
    var status = $('schedule-live-status');
    if (!status) return;
    var schedule = readScheduleForm();
    var now = businessParts(new Date());
    var today = schedule.days.filter(function (day) { return Number(day.day) === now.day; })[0];
    var openMinutes = today ? timeToMinutes(today.open) : 540;
    var closeMinutes = today ? timeToMinutes(today.close) : 1200;
    var isClosed = !today || today.closed || !today.open || !today.close || openMinutes === closeMinutes;
    var isOpen = false;
    if (!isClosed) {
      isOpen = openMinutes < closeMinutes
        ? now.minutes >= openMinutes && now.minutes < closeMinutes
        : now.minutes >= openMinutes || now.minutes < closeMinutes;
    }
    status.classList.toggle('is-open', isOpen);
    status.classList.toggle('is-closed', !isOpen);
    if (isClosed) {
      status.textContent = 'Cerrado hoy · El negocio no atiende este día.';
    } else if (isOpen) {
      status.textContent = 'Abierto ahora · Horario de hoy: ' + today.open + ' a ' + today.close + '.';
    } else if (now.minutes < openMinutes) {
      status.textContent = 'Cerrado ahora · Abre hoy a las ' + today.open + '.';
    } else {
      status.textContent = 'Cerrado ahora · El horario de hoy terminó a las ' + today.close + '.';
    }
  }

  function renderScheduleForm() {
    var wrap = $('schedule-days');
    if (!wrap) return;
    wrap.innerHTML = '';
    DAY_NAMES.forEach(function (item) {
      var entry = scheduleDay(item.day) || { open: '09:00', close: '20:00', closed: false };
      var row = document.createElement('div');
      row.className = 'schedule-row';
      row.dataset.day = String(item.day);

      var name = document.createElement('span');
      name.className = 'schedule-day';
      name.textContent = item.long;

      function makeTimeField(value, attribute, label) {
        var parts = scheduleTimeParts(value);
        var field = document.createElement('div');
        field.className = 'schedule-time-field';
        var input = document.createElement('input');
        input.className = 'input';
        input.type = 'text';
        input.inputMode = 'numeric';
        input.maxLength = 5;
        input.placeholder = '09:00';
        input.value = String(parts.hour).padStart(2, '0') + ':' + parts.minute;
        input.setAttribute(attribute, '');
        input.setAttribute('aria-label', label);
        var period = document.createElement('select');
        period.className = 'input schedule-period';
        period.setAttribute('aria-label', label + ' AM o PM');
        ['AM', 'PM'].forEach(function (value) {
          var option = document.createElement('option');
          option.value = value;
          option.textContent = value;
          period.appendChild(option);
        });
        period.value = parts.period;
        field.appendChild(input);
        field.appendChild(period);
        return { field: field, input: input, period: period };
      }

      var openField = makeTimeField(entry.open || '09:00', 'data-open', 'Hora de apertura del ' + item.long.toLowerCase());
      var closeField = makeTimeField(entry.close || '20:00', 'data-close', 'Hora de cierre del ' + item.long.toLowerCase());

      var closedLabel = document.createElement('label');
      closedLabel.className = 'schedule-closed';
      var closed = document.createElement('input');
      closed.type = 'checkbox';
      closed.checked = entry.closed === true;
      closed.setAttribute('data-closed', '');
      closed.setAttribute('aria-label', 'Cerrado el ' + item.long.toLowerCase());
      var closedText = document.createElement('span');
      closedText.textContent = 'Cerrado';
      closedLabel.appendChild(closed);
      closedLabel.appendChild(closedText);

      function applyClosed() {
        [openField.input, openField.period, closeField.input, closeField.period].forEach(function (control) {
          control.disabled = closed.checked;
        });
        row.classList.toggle('is-closed', closed.checked);
      }
      closed.addEventListener('change', function () { applyClosed(); updateScheduleLiveStatus(); });
      [openField.input, openField.period, closeField.input, closeField.period].forEach(function (control) {
        control.addEventListener('input', updateScheduleLiveStatus);
        control.addEventListener('change', updateScheduleLiveStatus);
      });
      applyClosed();

      row.appendChild(name);
      row.appendChild(openField.field);
      row.appendChild(closeField.field);
      row.appendChild(closedLabel);
      wrap.appendChild(row);
    });
    updateScheduleLiveStatus();
  }

  function readScheduleForm(containerId) {
    var target = containerId || 'schedule-days';
    var rows = document.querySelectorAll('#' + target + ' .schedule-row');
    var days = [];
    for (var i = 0; i < rows.length; i++) {
      var row = rows[i];
      var openInput = row.querySelector('input[data-open]');
      var closeInput = row.querySelector('input[data-close]');
      var openPeriod = openInput.parentNode.querySelector('select');
      var closePeriod = closeInput.parentNode.querySelector('select');
      days.push({
        day: toInt(row.dataset.day),
        open: scheduleTimeValue(openInput, openPeriod) || '',
        close: scheduleTimeValue(closeInput, closePeriod) || '',
        closed: row.querySelector('input[data-closed]').checked
      });
    }
    return { days: days };
  }

  function renderConfigForm() {
    var nameEl = $('config-name');
    var phoneEl = $('config-phone');
    var addressEl = $('config-address');
    var currencyEl = $('config-currency');
    if (nameEl) nameEl.value = config.businessName || 'Turniqo';
    if (phoneEl) phoneEl.value = config.phone || '';
    if (addressEl) addressEl.value = config.address || '';
    if (currencyEl) currencyEl.value = 'COP';
    setConfigLogo(config.logo || '/logo.png');
    renderScheduleForm();
  }

  function turnBarbers() {
    return configBarbers().filter(function (b) {
      return isBusiness() || b.id === currentUser().barberId;
    });
  }

  function turnTimeLabel(value) {
    var date = new Date(value || '');
    if (Number.isNaN(date.getTime())) return '—';
    return new Intl.DateTimeFormat('es-CO', { hour: 'numeric', minute: '2-digit', hour12: true, timeZone: 'America/Bogota' }).format(date);
  }

  function scheduledTurnTime(code, barberId) {
    var key = String(code || '').trim().toUpperCase();
    if (!key) return '';
    var match = (Array.isArray(turnHistory) ? turnHistory : []).filter(function (item) {
      return item && String(item.code || item.id || '').trim().toUpperCase() === key
        && (!barberId || !item.barberId || item.barberId === barberId)
        && typeof item.scheduledAt === 'string' && item.scheduledAt;
    })[0];
    return match ? match.scheduledAt : '';
  }

  function turnRows(){
    var rows=[],seen={};
    function add(row){
      var key=String(row.code||'').trim().toUpperCase();
      if(key&&seen[key])return;
      if(key)seen[key]=true;
      rows.push(row);
    }
    turnBarbers().forEach(function(b){
      var bs=getBarberState(b.id);
      if(bs.currentNumber>0){
        var approaching=bs.currentStatus==='acercandose';
        var currentAt=bs.currentScheduledAt||scheduledTurnTime(bs.currentCode,b.id);
        if(currentAt)add({kind:'current',status:'confirmed',statusLabel:approaching?'Confirmada · llamada':'Confirmada · atendiendo',
          barberId:b.id,barberName:b.name,number:bs.currentNumber,name:String(bs.currentName+' '+(bs.currentLastName||'')).trim()||'Cliente',
          phone:bs.currentPhone||'',service:bs.currentService||'Servicio por definir',duration:bs.currentDuration||0,
          code:bs.currentCode||'',currentStatus:bs.currentStatus||'',startedAt:bs.currentStartedAt||'',at:currentAt,barberWhatsapp:b.whatsapp||''});
      }
      bs.waiting.forEach(function(item,index){
        if(!item.scheduledAt)return;
        add({kind:'waiting',status:item.confirmed?'confirmed':'waiting',statusLabel:item.confirmed?'Confirmada':'Pendiente',
          confirmed:item.confirmed===true,barberId:b.id,barberName:b.name,number:item.number,
          name:String(item.name+' '+(item.lastName||'')).trim()||'Cliente',phone:item.phone||'',service:item.service||'Servicio por definir',
          duration:item.duration||0,notes:item.notes||'',code:item.code||'',at:item.scheduledAt,
          first:index===0,hasCurrent:bs.currentNumber>0,barberWhatsapp:b.whatsapp||''});
      });
    });
    // Las ventas se ubican por la hora reservada guardada en el historial,
    // nunca por el instante en que se cerró o cobró el servicio.
    scopedSales().forEach(function(s){
      var scheduledAt=scheduledTurnTime(s.code,s.barberId);
      if(!scheduledAt)return;
      var owner=getBarber(s.barberId);
      add({kind:'sale',status:'done',statusLabel:'Atendida',barberId:s.barberId,barberName:(owner&&owner.name)||s.barberName||'Barbero',
        number:s.number,name:s.client||'Cliente',phone:'',service:s.service||'Servicio por definir',duration:serviceDuration(s.service,s.duration),
        code:s.code||'',at:scheduledAt,price:toInt(s.price),barberWhatsapp:(owner&&owner.whatsapp)||'',saleId:s.id||''});
    });
    (Array.isArray(turnHistory)?turnHistory:[]).forEach(function(item){
      if(!item||!item.scheduledAt)return;
      var code=String(item.code||item.id||'').trim().toUpperCase();
      if(code&&seen[code])return;
      var raw=String(item.status||'').toLowerCase();
      // Los turnos renovados se conservan en el historial, pero no deben
      // volver a mostrarse en el panel operativo de Turnos del barbero.
      if(raw==='eliminado'||raw==='renovado')return;
      var status=raw==='finalizado'||raw==='done'?'done'
        :raw==='cancelado'||raw==='cancelada'||raw==='cancelled'?'cancelled'
        :raw==='no_asistio'||raw==='noshow'?'noshow'
        :raw==='confirmado'||raw==='confirmed'||raw==='atendiendo'?'confirmed'
        :raw==='renovado'?'renewed':'waiting';
      var owner=getBarber(item.barberId);
      add({kind:status==='done'?'sale':status==='cancelled'?'cancelled':status==='noshow'?'noshow':'history',
        status:status,statusLabel:status==='done'?'Atendida':status==='cancelled'?'Cancelada':status==='noshow'?'No asistió':status==='confirmed'?'Confirmada':status==='renewed'?'Renovada':'Pendiente',
        barberId:item.barberId||'',barberName:item.barberName||(owner&&owner.name)||'Barbero',number:item.number||0,
        name:item.client||'Cliente',phone:item.phone||'',service:item.service||'Servicio por definir',
        duration:serviceDuration(item.service,item.duration),code:code,at:item.scheduledAt,
        price:toInt(item.price),barberWhatsapp:(owner&&owner.whatsapp)||''});
    });
    rows.sort(function(a,b){return String(a.at).localeCompare(String(b.at))||(toInt(a.number)-toInt(b.number));});
    return rows;
  }
  function dateFromKey(key){return new Date(String(key)+'T12:00:00-05:00');}
  function shiftDateKey(key,amount){var d=dateFromKey(key);d.setUTCDate(d.getUTCDate()+amount);return d.toISOString().slice(0,10);}
  function weekStartKey(key){var day=dateFromKey(key).getUTCDay();return shiftDateKey(key,day===0?-6:1-day);}
  function renderTurnMonth(rows){
    var key=selectedTurnDate.slice(0,7),input=$('turns-month');
    if(input&&input.value!==key)input.value=key;
    var date=dateFromKey(key+'-01');
    var label=new Intl.DateTimeFormat('es-CO',{month:'long',year:'numeric',timeZone:'America/Bogota'}).format(date);
    setText('turns-month-label',label);
    var count=rows.filter(function(r){return r.at&&dateKey(r.at).slice(0,7)===key;}).length;
    setText('turns-month-count',count+(count===1?' turno en el mes':' turnos en el mes'));
  }
  async function showTurnDetails(row){
    // Los registros de ventas no incluyen el teléfono; se recupera del historial persistido usando el código del turno.
    if(row&&!row.phone){
      var historyList=Array.isArray(turnHistory)?turnHistory:[];
      var codeKey=String(row.code||'').trim().toUpperCase();
      var historyMatch=codeKey?historyList.filter(function(item){return String(item.code||item.id||'').trim().toUpperCase()===codeKey;})[0]:null;
      if(!historyMatch||!historyMatch.phone){
        try{
          var historyData=await request('/api/turn-history',{headers:authHeaders()});
          if(Array.isArray(historyData.turns)){
            turnHistory=historyData.turns;
            historyList=turnHistory;
            historyMatch=codeKey?historyList.filter(function(item){return String(item.code||item.id||'').trim().toUpperCase()===codeKey;})[0]:null;
            if(!historyMatch||!historyMatch.phone){
              historyMatch=historyList.filter(function(item){
                var sameOwner=!row.barberId||item.barberId===row.barberId;
                var sameNumber=toInt(item.number)===toInt(row.number);
                var sameClient=!row.name||String(item.client||'').trim().toLowerCase()===String(row.name).trim().toLowerCase();
                return sameOwner&&sameNumber&&sameClient&&item.phone;
              })[0]||historyMatch;
            }
          }
        }catch(err){ /* El detalle sigue abriendo aunque el historial no responda. */ }
      }
      if(historyMatch&&historyMatch.phone)row.phone=historyMatch.phone;
    }
    var d=$('turn-detail-dialog');if(!d)return;
    var box=$('turn-detail-content');box.innerHTML='';
    var date=new Date(row.at||'');
    var dateLabel=Number.isNaN(date.getTime())?'—':new Intl.DateTimeFormat('es-CO',{weekday:'long',day:'numeric',month:'long',year:'numeric',timeZone:'America/Bogota'}).format(date);
    var rangeLabel=turnTimeLabel(row.at);
    var duration=serviceDuration(row.service,row.duration);
    var statusKey=String(row.status||'waiting').toLowerCase();
    var status=document.createElement('span');status.className='turn-detail-status turn-detail-status-'+statusKey;status.textContent=row.statusLabel||'Pendiente';
    var toneKey=statusKey==='cancelled'?'cancelled-blue':statusKey;
    var hero=document.createElement('section');hero.className='turn-detail-hero turn-detail-tone-'+toneKey;
    // El botón de cierre permanece como hijo directo del diálogo para que no desaparezca al reconstruir el contenido.
    var closeControl=d.querySelector('.turn-detail-close');
    if(closeControl){if(closeControl.parentElement!==d)d.insertBefore(closeControl,$('turn-detail-content'));closeControl.textContent='×';closeControl.setAttribute('aria-label','Cerrar');}
    var avatar=document.createElement('span');avatar.className='turn-detail-avatar';avatar.textContent=String(row.name||'C').trim().charAt(0).toUpperCase()||'C';
    var identity=document.createElement('div');identity.className='turn-detail-identity';
    identity.appendChild(status);
    var client=document.createElement('strong');client.className='turn-detail-client';client.textContent=row.name||'Cliente';
    var when=document.createElement('span');when.className='turn-detail-when';when.textContent=rangeLabel+' · '+dateLabel;
    var code=document.createElement('small');code.className='turn-detail-code';code.textContent=row.code?'Código '+row.code:'Turno #'+(row.number||'—');
    identity.appendChild(client);identity.appendChild(when);identity.appendChild(code);
    hero.appendChild(avatar);hero.appendChild(identity);box.appendChild(hero);
    var quick=document.createElement('nav');quick.className='turn-detail-quick';quick.setAttribute('aria-label','Acciones de contacto');
    if(row.phone){
      var call=document.createElement('a');call.className='turn-detail-quick-btn';call.href='tel:'+String(row.phone).replace(/[^+0-9]/g,'');call.innerHTML='<img class="turn-detail-action-icon" src="https://cdn-icons-png.flaticon.com/512/319/319046.png" alt="" aria-hidden="true"><strong>Llamar</strong>';call.setAttribute('aria-label','Llamar al cliente');quick.appendChild(call);
      var wa=document.createElement('a');wa.className='turn-detail-quick-btn is-wa';wa.href=whatsappHref(row.phone);wa.target='_blank';wa.rel='noopener';wa.innerHTML='<img class="turn-detail-action-icon" src="https://cdn.simpleicons.org/whatsapp/25D366" alt="" aria-hidden="true"><strong>WhatsApp</strong>';wa.setAttribute('aria-label','Escribir por WhatsApp');quick.appendChild(wa);
    }
    box.appendChild(quick);
    var section=document.createElement('section');section.className='turn-detail-section';
    var heading=document.createElement('h3');heading.textContent='Información del turno';section.appendChild(heading);
    var details=[
      ['Fecha',dateLabel,'▦'],
      ['Duración',duration+' minutos','◷'],
      ['Barbero',row.barberName||'—','♙'],
      ['Servicio',row.service||'—','✂']
    ];
    if(row.price!==undefined&&row.price!==null)details.push(['Valor',money(row.price),'$']);
    if(row.notes)details.push(['Observaciones',row.notes,'✎']);
    var grid=document.createElement('div');grid.className='turn-detail-grid';
    details.forEach(function(item){
      var tile=document.createElement('div');tile.className='turn-detail-tile';
      var icon=document.createElement('span');icon.className='turn-detail-tile-icon';icon.textContent=item[2];
      var label=document.createElement('span');label.className='turn-detail-label';label.textContent=item[0];
      var value=document.createElement('strong');value.className='turn-detail-value';value.textContent=String(item[1]);
      tile.appendChild(icon);tile.appendChild(label);tile.appendChild(value);grid.appendChild(tile);
    });
    section.appendChild(grid);box.appendChild(section);
    var contact=document.createElement('section');contact.className='turn-detail-contact';
    var contactHead=document.createElement('h3');contactHead.textContent='Datos de contacto';contact.appendChild(contactHead);
    var phone=document.createElement('div');phone.className='turn-detail-phone';
    var phoneIcon=document.createElement('span');phoneIcon.className='turn-detail-phone-icon';phoneIcon.innerHTML='<img class="turn-detail-phone-image" src="https://cdn-icons-png.flaticon.com/512/319/319046.png" alt="" aria-hidden="true">';
    var phoneInfo=document.createElement('div');phoneInfo.className='turn-detail-phone-info';
    var phoneLabel=document.createElement('span');phoneLabel.textContent='Teléfono';
    var phoneValue=document.createElement('strong');phoneValue.textContent=row.phone?String(row.phone).replace(/^\\s*\\+57\\s*/, '').trim():'No registrado';
    phoneInfo.appendChild(phoneLabel);phoneInfo.appendChild(phoneValue);phone.appendChild(phoneIcon);phone.appendChild(phoneInfo);contact.appendChild(phone);box.appendChild(contact);
    var actionWrap=document.createElement('div');actionWrap.className='turn-detail-actions';
    var specs=row.kind==='waiting'?(row.confirmed?[['close-attended','Asistió','btn-ghost'],['close-noshow','No asistió','btn-danger-ghost'],['cancel','Cancelar','btn-danger-ghost']]:[['staff-confirm','Confirmar asistencia','btn-primary'],['close-attended','Asistió','btn-ghost'],['close-noshow','No asistió','btn-danger-ghost'],['cancel','Cancelar','btn-danger-ghost']]):row.kind==='current'?(row.currentStatus==='atendiendo'?[['finish','Terminar','btn-primary'],['cancel','Cancelar','btn-danger-ghost']]:[['attend','Atender','btn-primary'],['noshow','No asistió','btn-danger-ghost'],['cancel','Cancelar','btn-danger-ghost']]):((row.kind==='sale'||row.kind==='noshow'||row.kind==='history')?[...(row.status==='noshow'?[['set-attendance','Cambiar a asistió','btn-primary']]:[['set-no-show','Cambiar a no asistió','btn-danger-ghost']])]:[]);
    specs.forEach(function(spec){var b=turnActionButton(spec[0],row,spec[1],spec[2]);b.addEventListener('click',async function(){if(spec[0]==='cancel'&&!window.confirm('¿Cancelar este turno?'))return;if((spec[0]==='close-noshow'||spec[0]==='noshow')&&!window.confirm('¿Marcar que el cliente no asistió?'))return;if(spec[0]==='close-attended'&&!window.confirm('¿Marcar que el cliente asistió y finalizar su turno?'))return;if(spec[0]==='set-attendance'&&!window.confirm('¿Corregir el registro y marcar este turno como asistido?'))return;if(spec[0]==='set-no-show'&&!window.confirm('¿Corregir el registro y marcar este turno como no asistido?'))return;var action=spec[0];if(action==='close-attended'||action==='close-noshow'){b.dataset.attended=action==='close-attended'?'1':'0';action='close';}if(action==='set-attendance'||action==='set-no-show'){b.dataset.attended=action==='set-attendance'?'1':'0';action='set-attendance';}var ok=await handleTurnAction(action,row.barberId,row.code,b);if(ok&&d.open)d.close();});actionWrap.appendChild(b);});
    var del=turnDeleteButton(row);del.classList.add('btn','btn-danger-ghost','btn-small');del.setAttribute('aria-label','Eliminar turno');del.title='Eliminar turno';
    del.addEventListener('click',async function(){if(!window.confirm('¿Eliminar definitivamente este turno del calendario?'))return;var ok=await handleTurnAction('delete',row.barberId,row.code,del);if(ok&&d.open)d.close();});
    actionWrap.appendChild(del);box.appendChild(actionWrap);
    if(typeof d.showModal==='function')d.showModal();else d.setAttribute('open','');
  }
  function openTurnCreateAt(dayKey,minutes){
    dayKey=dayKey||dateKey(new Date());
    if(String(dayKey).length!==10)dayKey=dateKey(new Date());
    minutes=Number.isFinite(Number(minutes))?Number(minutes):540;
    var hh=Math.floor(minutes/60),mm=minutes%60,time=(hh<10?'0':'')+hh+':'+(mm<10?'0':'')+mm;
    var iso=new Date(dayKey+'T'+time+':00-05:00').toISOString(),weekday=dateFromKey(dayKey).getUTCDay();
    var ds=config.schedule&&Array.isArray(config.schedule.days)?config.schedule.days.filter(function(x){return Number(x.day)===weekday;})[0]:null;
    var op=String(ds&&ds.open||'07:00').split(':'),cl=String(ds&&ds.close||'22:00').split(':');
    if(ds&&(ds.closed||minutes<Number(op[0])*60+Number(op[1])||minutes>=Number(cl[0])*60+Number(cl[1]))){setText('turns-error','Ese espacio está fuera del horario de atención.');return;}
    if(Date.parse(iso)<Date.now()-60000){setText('turns-error','No puedes agendar una hora que ya pasó.');return;}
    turnCreateAt=iso;$('turn-create-scheduled-at').value=iso;
    setText('turn-create-slot-label','Nueva cita: '+new Intl.DateTimeFormat('es-CO',{weekday:'long',day:'numeric',month:'long',year:'numeric',hour:'numeric',minute:'2-digit',timeZone:'America/Bogota'}).format(new Date(iso)));
    $('turn-create-date').value=dayKey;$('turn-create-time').value=time;
    var dialog=$('turn-create-dialog');
    if(!dialog){setText('turns-error','No se encontró la ventana para agendar el turno.');return;}
    if(typeof dialog.showModal==='function'){if(!dialog.open)dialog.showModal();}
    else dialog.setAttribute('open','');
    var nameField=$('turn-create-name');if(nameField)nameField.focus();
  }
  function openTurnCreateDialog(dayKey,time){
    dayKey=dayKey||dateKey(new Date());
    if(String(dayKey).length!==10)dayKey=dateKey(new Date());
    time=(String(time||'').length===5&&String(time).charAt(2)===':')?String(time):'09:00';
    $('turn-create-date').value=dayKey;
    turnCreateAt='';
    $('turn-create-scheduled-at').value='';
    $('turn-create-time').innerHTML='<option value="">Cargando horarios...</option>';
    setText('turn-create-slot-label','Selecciona la fecha y hora de la cita.');
    var dialog=$('turn-create-dialog');
    if(!dialog){setText('turns-error','No se encontró la ventana para agendar el turno.');return;}
    if(typeof dialog.showModal==='function'){if(!dialog.open)dialog.showModal();}
    else dialog.setAttribute('open','');
    loadTurnCreateSlots();
  }
  async function loadTurnCreateSlots(){
    var select=$('turn-create-time'),date=$('turn-create-date').value,barberId=$('turn-create-barber').value,service=$('turn-create-service').value;
    if(!select)return;
    select.innerHTML='<option value="">Cargando horarios...</option>';
    $('turn-create-scheduled-at').value='';turnCreateAt='';
    if(!date||!barberId||!service){select.innerHTML='<option value="">Selecciona barbero, servicio y fecha</option>';return;}
    try{
      var data=await request(QUEUE_URL,{method:'POST',body:{action:'slots',barberId:barberId,service:service,date:date,token:session.token}});
      var slots=data.slots||[];select.innerHTML='';
      if(!slots.length){select.innerHTML='<option value="">No hay horarios disponibles</option>';setText('turn-create-time-hint','No hay horas libres para este barbero, servicio y fecha.');return;}
      var placeholder=document.createElement('option');placeholder.value='';placeholder.textContent='Selecciona una hora';select.appendChild(placeholder);
      slots.forEach(function(slot){var option=document.createElement('option');option.value=slot.iso;option.textContent=slot.label;select.appendChild(option);});
      setText('turn-create-time-hint',slots.length+' horarios disponibles. Las horas ocupadas o bloqueadas no se muestran.');
    }catch(err){select.innerHTML='<option value="">No se pudieron cargar los horarios</option>';setText('turn-create-time-hint',err.message||'Intenta de nuevo.');}
  }

  function renderTurnCalendar(rows){
    var cal=$('turn-calendar');if(!cal)return;cal.innerHTML='';
    var startKey=weekStartKey(selectedTurnDate),days=[];
    for(var di=0;di<7;di++)days.push(shiftDateKey(startKey,di));
    var weekRows=rows.filter(function(r){return r.at&&dateKey(r.at)>=days[0]&&dateKey(r.at)<=days[6];});
    var weekStart=dateFromKey(days[0]),weekEnd=dateFromKey(days[6]);
    var weekLabel=weekStart.getUTCMonth()===weekEnd.getUTCMonth()
      ?weekStart.getUTCDate()+' – '+new Intl.DateTimeFormat('es-CO',{day:'numeric',month:'long',year:'numeric',timeZone:'America/Bogota'}).format(weekEnd)
      :new Intl.DateTimeFormat('es-CO',{day:'numeric',month:'short',timeZone:'America/Bogota'}).format(weekStart)+' – '+new Intl.DateTimeFormat('es-CO',{day:'numeric',month:'short',year:'numeric',timeZone:'America/Bogota'}).format(weekEnd);
    setText('turn-calendar-date',weekLabel);setText('turns-week-count',weekRows.length+(weekRows.length===1?' turno esta semana':' turnos esta semana'));
    // El rango horario debe incluir también turnos ya reservados, aunque el horario
    // del negocio haya cambiado o el día esté marcado como cerrado actualmente.
    var opens=[],closes=[];
    days.forEach(function(key){
      var d=scheduleDay(dateFromKey(key).getUTCDay());
      if(d&&!d.closed){
        var op=timeToMinutes(d.open||'07:00'),cl=timeToMinutes(d.close||'22:00');
        if(Number.isFinite(op)&&Number.isFinite(cl)&&cl>op){opens.push(op);closes.push(cl);}
      }
    });
    weekRows.forEach(function(r){
      var start=businessParts(r.at).minutes;
      if(!Number.isFinite(start)||start<0||start>=1440)return;
      var end=Math.min(1440,start+Math.max(15,serviceDuration(r.service,r.duration)||30));
      opens.push(start);closes.push(end);
    });
    var hourStart=opens.length?Math.floor(Math.min.apply(Math,opens)/60):7;
    var hourEnd=closes.length?Math.ceil(Math.max.apply(Math,closes)/60):22;
    hourStart=Math.max(0,Math.min(23,hourStart));
    hourEnd=Math.max(hourStart+1,Math.min(24,hourEnd));
    var pxPerMinute=64/30,totalHeight=(hourEnd-hourStart)*60*pxPerMinute;
    cal.style.setProperty('--days','7');cal.style.setProperty('--slot-h','64px');cal.style.setProperty('--body-h',totalHeight+'px');
    var head=document.createElement('div');head.className='cal-head';
    var corner=document.createElement('div');corner.className='cal-corner';corner.textContent='◷';head.appendChild(corner);
    days.forEach(function(key){var date=dateFromKey(key),items=weekRows.filter(function(r){return dateKey(r.at)===key;});
      var a=document.createElement('button');a.type='button';a.className='cal-day-head'+(key===dateKey(new Date())?' is-today':'')+(key===selectedTurnDate?' is-selected':'')+(date.getUTCDay()===0||date.getUTCDay()===6?' is-weekend':'');
      a.dataset.date=key;
      var dow=document.createElement('span');dow.className='cal-dow';dow.textContent=new Intl.DateTimeFormat('es-CO',{weekday:'short',timeZone:'America/Bogota'}).format(date).replace('.','');
      var num=document.createElement('span');num.className='cal-num';num.textContent=String(date.getUTCDate());
      var count=document.createElement('span');count.className='cal-count'+(items.length?'':' is-empty');count.textContent=items.length?(items.length+' '+(items.length===1?'turno':'turnos')):'Libre';
      a.append(dow,num,count);head.appendChild(a);
    });
    cal.appendChild(head);
    var body=document.createElement('div');body.className='cal-body';
    var times=document.createElement('div');times.className='cal-times';
    for(var hr=hourStart;hr<hourEnd;hr++){var t=document.createElement('div');t.className='cal-time';t.style.height=(64*2)+'px';var ts=document.createElement('span');ts.textContent=(hr%12||12)+':00'+(hr>=12?' p. m.':' a. m.');t.appendChild(ts);times.appendChild(t);}body.appendChild(times);
    days.forEach(function(key){
      var date=dateFromKey(key),dayItems=weekRows.filter(function(r){return dateKey(r.at)===key;}).map(function(r){var mins=businessParts(r.at).minutes;return Object.assign({},r,{_start:mins,_end:mins+Math.max(15,serviceDuration(r.service,r.duration)||30)});}).filter(function(r){return r._start>=hourStart*60&&r._start<hourEnd*60;}).sort(function(a,b){return a._start-b._start;});
      var col=document.createElement('div');col.className='cal-col'+(key===dateKey(new Date())?' is-today':'')+(key===selectedTurnDate?' is-selected':'')+(date.getUTCDay()===0||date.getUTCDay()===6?' is-weekend':'');col.dataset.date=key;
      var slots=document.createElement('div');slots.className='cal-slots';slots.dataset.date=key;slots.dataset.start=String(hourStart*60);slots.dataset.px=String(pxPerMinute);
      for(var minute=hourStart*60;minute<hourEnd*60;minute+=30){var slot=document.createElement('div');slot.className='cal-slot'+((minute%60)!==0?' is-half':'');slot.style.height=(64)+'px';var slotTime=document.createElement('span');slotTime.textContent=String(Math.floor(minute/60)%12||12)+':'+String(minute%60).padStart(2,'0')+(minute>=720?' p. m.':' a. m.');slot.appendChild(slotTime);slots.appendChild(slot);}
      col.appendChild(slots);
      if(key===dateKey(new Date())){var now=businessParts(new Date());if(now.minutes>=hourStart*60&&now.minutes<hourEnd*60){var line=document.createElement('div');line.className='cal-now';line.style.top=((now.minutes-hourStart*60)*pxPerMinute)+'px';var label=document.createElement('span');label.textContent=String(Math.floor(now.minutes/60)).padStart(2,'0')+':'+String(now.minutes%60).padStart(2,'0');line.appendChild(label);col.appendChild(line);}}
      var events=document.createElement('div');events.className='cal-events';
      var laneEnds=[],clusterEnd=-1,cluster=0,clusterCounts={},placements=[];
      dayItems.forEach(function(r){if(r._start>=clusterEnd){cluster++;laneEnds=[];}var lane=0;while(laneEnds[lane]&&laneEnds[lane]>r._start)lane++;laneEnds[lane]=r._end;clusterEnd=Math.max(clusterEnd,r._end);clusterCounts[cluster]=Math.max(clusterCounts[cluster]||1,lane+1);placements.push({row:r,lane:lane,cluster:cluster});});
      placements.forEach(function(p){var r=p.row,minutes=r._start-hourStart*60,top=minutes*pxPerMinute,height=Math.max(30,(r._end-r._start)*pxPerMinute-4),lanes=clusterCounts[p.cluster]||1;
        var tone=r.status==='waiting'?'amber':(r.status==='done'?'emerald':((r.status==='cancelled'||r.status==='noshow')?'red':'blue'));
        var card=document.createElement('article');card.className='cal-event'+(height<56?' is-compact':(height<84?' is-short':(height<120?' is-medium':'')));card.dataset.tone=tone;card.dataset.turnEvent='1';card.tabIndex=0;card.setAttribute('role','button');card.style.top=(top+2)+'px';card.style.height=height+'px';card.style.left='calc('+p.lane+' * 100% / '+lanes+')';card.style.width='calc(100% / '+lanes+' - '+(lanes>1?3:0)+'px)';card._turnRow=r;
        var range=document.createElement('span');range.className='cal-event-time';range.textContent=turnTimeLabel(r.at)+' – '+turnTimeLabel(new Date(Date.parse(r.at)+serviceDuration(r.service,r.duration)*60000).toISOString());
        var client=document.createElement('span');client.className='cal-event-title';client.textContent=r.name||'Cliente';
        var sub=document.createElement('span');sub.className='cal-event-sub';sub.textContent=(r.service||'Servicio por definir')+(isBusiness()&&r.barberName?' · '+r.barberName:'');
        var status=document.createElement('span');status.className='cal-event-status';status.textContent=r.status==='waiting'?'Pendiente':r.status==='confirmed'?'Confirmada':r.status==='done'?'Atendida':r.status==='noshow'?'No asistió':'Cancelada';
        card.append(range,client,sub,status);
        if(r.kind==='current'&&r.status==='confirmed'){
          var progressStart=Date.parse(r.startedAt||r.at),progressDuration=Math.max(1,serviceDuration(r.service,r.duration))*60000;
          var progressPercent=Number.isFinite(progressStart)?Math.max(0,Math.min(100,((Date.now()-progressStart)/progressDuration)*100)):0;
          var progress=document.createElement('div');progress.className='cal-live-progress';progress.setAttribute('role','progressbar');progress.setAttribute('aria-label','Tiempo transcurrido de la atención');progress.setAttribute('aria-valuemin','0');progress.setAttribute('aria-valuemax','100');progress.setAttribute('aria-valuenow',String(Math.round(progressPercent)));
          progress.dataset.startedAt=String(Number.isFinite(progressStart)?progressStart:0);progress.dataset.durationMs=String(progressDuration);
          progress.style.cssText='height:5px;margin-top:5px;border-radius:99px;background:rgba(20,30,45,.14);overflow:hidden;width:100%;';
          var progressFill=document.createElement('span');progressFill.className='cal-live-progress-fill';progressFill.style.cssText='display:block;height:100%;width:'+progressPercent+'%;border-radius:inherit;background:#16a34a;transition:width .8s linear;';
          progress.appendChild(progressFill);card.appendChild(progress);
        }
        if(isBusiness()&&r.barberName){var initial=document.createElement('span');initial.className='cal-event-barber';initial.textContent=r.barberName.trim().charAt(0).toUpperCase();card.appendChild(initial);}
        events.appendChild(card);
      });
      col.appendChild(events);body.appendChild(col);
    });
    cal.appendChild(body);
  }

  function renderTurnos(){
    if(!selectedTurnDate)selectedTurnDate=dateKey(new Date());
    var dateInput=$('turns-go-date');if(dateInput&&dateInput.value!==selectedTurnDate)dateInput.value=selectedTurnDate;
    var all=turnRows(),weekStart=weekStartKey(selectedTurnDate),weekEnd=shiftDateKey(weekStart,6),selected=all.filter(function(r){return r.at&&dateKey(r.at)>=weekStart&&dateKey(r.at)<=weekEnd;});
    setText('turns-count-waiting',String(selected.filter(function(r){return r.status==='waiting';}).length));
    setText('turns-count-confirmed',String(selected.filter(function(r){return r.status==='confirmed'||r.status==='called'||r.status==='current';}).length));
    setText('turns-count-done',String(selected.filter(function(r){return r.status==='done';}).length));
    setText('turns-count-cancelled',String(selected.filter(function(r){return r.status==='cancelled';}).length));
    setText('turns-count-noshow',String(selected.filter(function(r){return r.status==='noshow';}).length));
    var barbers=turnBarbers(),select=$('turns-barber');
    if(select){
      if(!isBusiness()&&String(currentUser().barberId||'')){turnsBarber=String(currentUser().barberId||'');fillSelect(select,barbers.map(function(b){return{value:b.id,label:b.name};}),turnsBarber);select.disabled=true;}
      else{
        fillSelect(select,[{value:'all',label:'Todos'}].concat(barbers.map(function(b){return{value:b.id,label:b.name};})),turnsBarber);
        select.disabled=false;
      }
    }
    var cb=$('turn-create-barber');if(cb)fillSelect(cb,barbers.map(function(b){return{value:b.id,label:b.name};}),cb.value);
    var barberField=$('turn-create-barber-field');if(barberField)barberField.hidden=!isBusiness();
    var ss=$('turn-create-service');if(ss)fillSelect(ss,(config.services||[]).map(function(s){return{value:s.name,label:s.name};}),ss.value);
    var saveButton=$('turn-create-save');if(saveButton)saveButton.disabled=!barbers.length||!(config.services||[]).length;
    var list=selected.filter(function(r){if(turnsBarber!=='all'&&r.barberId!==turnsBarber)return false;if(turnsStatus!=='all'&&r.status!==turnsStatus)return false;return true;});
    setText('turns-total',String(list.length));renderTurnMonth(all);renderTurnCalendar(list);
  }

  function turnActionButton(action, row, label, variant) {
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn ' + variant + ' btn-small';
    btn.dataset.turnAction = action;
    btn.dataset.barber = row.barberId;
    btn.dataset.code = row.code || '';
    btn.textContent = label;
    return btn;
  }

  function turnDeleteButton(row) {
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'dash-icon-btn is-danger';
    btn.dataset.turnAction = 'delete';
    btn.dataset.barber = row.barberId;
    btn.dataset.code = row.code || '';
    btn.dataset.number = String(row.number || '');
    btn.dataset.saleId = row.saleId || '';
    btn.setAttribute('aria-label', 'Eliminar turno #' + row.number);
    btn.title = 'Eliminar turno';
    btn.innerHTML = ICON_TRASH;
    return btn;
  }

  async function handleTurnAction(action, barberId, code, btn) {
    // Los nombres visuales del calendario se normalizan a las acciones reales de la API.
    if (action === 'finish') action = 'done';
    if (action === 'call') action = 'next';
    if (busy) return;
    busy = true;
    setBusy(btn, true);
    setText('turns-error', '');
    try {
      var payload = { action: action, barberId: barberId, token: session.token };
      if (code) payload.code = code;
      if (btn.dataset.number) payload.number = toInt(btn.dataset.number);
      if (btn.dataset.saleId) payload.saleId = btn.dataset.saleId;
      if (btn.dataset.attended) payload.attended = btn.dataset.attended === '1';
      var data = await request(QUEUE_URL, { method: 'POST', body: payload });
      state = normalizeState(data.state || data);
      renderAll();
      await loadTurnHistory();
      loadStaffNotices();
      var doneMessage = action === 'done' ? 'Turno terminado y venta registrada.'
        : action === 'staff-confirm' ? 'Asistencia del cliente confirmada.'
          : action === 'close' ? (btn.dataset.attended === '1' ? 'Cliente marcado como asistió y turno finalizado.' : 'Cliente marcado como no asistió.')
            : action === 'next' ? 'Turno llamado.'
            : action === 'attend' ? 'Turno en atención.'
              : action === 'noshow' ? 'Turno marcado como no asistió.'
                : action === 'set-attendance' ? (btn.dataset.attended === '1' ? 'Registro corregido: cliente asistió.' : 'Registro corregido: cliente no asistió.')
                  : action === 'delete' ? 'Turno eliminado sin ingreso.'
                  : 'Turno cancelado.';
      toast(doneMessage);
      return true;
    } catch (err) {
      setText('turns-error', err.message || 'No se pudo completar la acción.');
      if (err && err.status === 401) showLogin('Tu sesión terminó. Ingresa de nuevo.');
      return false;
    } finally {
      busy = false;
      setBusy(btn, false);
    }
  }

  function unavailabilityDateLabel(value) {
    var date = new Date(String(value) + 'T12:00:00Z');
    if (Number.isNaN(date.getTime())) return value || '—';
    return new Intl.DateTimeFormat('es-CO', { dateStyle: 'medium', timeZone: 'America/Bogota' }).format(date);
  }

  var UNAVAILABILITY_DAYS = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'];

  function unavailabilityDayLabel(entry) {
    if (entry && entry.day !== null && entry.day !== undefined && entry.day !== '') {
      return UNAVAILABILITY_DAYS[Number(entry.day)] || ('Día ' + entry.day);
    }
    return unavailabilityDateLabel(entry && entry.date);
  }

  function visibleUnavailability() {
    if (isBusiness()) return unavailabilityEntries;
    var own = currentUser().barberId;
    return unavailabilityEntries.filter(function (entry) { return entry.barberId === own; });
  }

  function renderUnavailability() {
    var select = $('unavailability-barber');
    if (!select) return;
    fillSelect(select, turnBarbers().map(function (b) { return { value: b.id, label: b.name }; }), select.value);
    if (!isBusiness()) select.value = currentUser().barberId || '';
    $('unavailability-barber-field').hidden = !isBusiness();
    $('unavailability-save').disabled = !turnBarbers().length;

    var list = visibleUnavailability();
    var deleteAll = $('unavailability-delete-all');
    if (deleteAll) deleteAll.hidden = !list.length;
    setText('unavailability-count', String(list.length));
    var body = $('unavailability-rows');
    body.innerHTML = '';
    if (!list.length) {
      body.innerHTML = '<tr><td colspan="4" class="dash-empty-row">Sin bloqueos programados.</td></tr>';
      return;
    }
    list.forEach(function (entry) {
      var tr = document.createElement('tr');
      tr.appendChild(textCell(unavailabilityDayLabel(entry)));
      tr.appendChild(textCell(entry.start === '00:00' && entry.end === '23:59' ? 'Todo el día' : timeLabel12(entry.start) + ' – ' + timeLabel12(entry.end)));
      tr.appendChild(textCell(entry.note || '—'));
      var actions = document.createElement('td');
      actions.className = 'dash-row-actions';
      var edit = document.createElement('button');
      edit.type = 'button';
      edit.className = 'btn btn-ghost btn-small';
      edit.dataset.action = 'edit-unavailability';
      edit.dataset.id = entry.id;
      edit.textContent = 'Editar';
      var del = document.createElement('button');
      del.type = 'button';
      del.className = 'btn btn-danger-ghost btn-small';
      del.dataset.action = 'delete-unavailability';
      del.dataset.id = entry.id;
      del.textContent = 'Eliminar';
      actions.appendChild(edit);
      actions.appendChild(del);
      tr.appendChild(actions);
      body.appendChild(tr);
    });
  }

  function syncUnavailabilityFullDay() {
    var full = $('unavailability-full-day').checked;
    var inputs = document.querySelectorAll('#unavailability-ranges input, #unavailability-ranges select');
    for (var i = 0; i < inputs.length; i++) inputs[i].disabled = full;
    var add = $('unavailability-add-range');
    if (add) add.disabled = full;
  }

  function addUnavailabilityRange(start, end) {
    var wrap = $('unavailability-ranges');
    if (!wrap) return;
    var row = document.createElement('div');
    row.className = 'unavailability-range';

    var startField = document.createElement('div');
    startField.className = 'field';
    var startLabel = document.createElement('label');
    startLabel.className = 'field-label';
    startLabel.textContent = 'Desde';
    function makeUnavailabilityTime(value, className, label) {
      var parts = scheduleTimeParts(value || '09:00');
      var wrap = document.createElement('div');
      wrap.className = 'schedule-time-field unavailability-time-field';
      var input = document.createElement('input');
      input.className = 'input ' + className;
      input.type = 'text';
      input.inputMode = 'numeric';
      input.maxLength = 5;
      input.placeholder = '09:00';
      input.value = String(parts.hour).padStart(2, '0') + ':' + parts.minute;
      input.setAttribute('aria-label', label + ' hora');
      var period = document.createElement('select');
      period.className = 'input schedule-period unavailability-time-period';
      period.setAttribute('aria-label', label + ' AM o PM');
      ['AM', 'PM'].forEach(function (name) {
        var option = document.createElement('option');
        option.value = name;
        option.textContent = name;
        period.appendChild(option);
      });
      period.value = parts.period;
      wrap.appendChild(input);
      wrap.appendChild(period);
      return { wrap: wrap, input: input, period: period };
    }
    var startControl = makeUnavailabilityTime(start || '09:00', 'unavailability-range-start', 'Desde');
    var startInput = startControl.input;
    startField.appendChild(startLabel);
    startField.appendChild(startControl.wrap);

    var endField = document.createElement('div');
    endField.className = 'field';
    var endLabel = document.createElement('label');
    endLabel.className = 'field-label';
    endLabel.textContent = 'Hasta';
    var endControl = makeUnavailabilityTime(end || '12:00', 'unavailability-range-end', 'Hasta');
    var endInput = endControl.input;
    endField.appendChild(endLabel);
    endField.appendChild(endControl.wrap);

    var remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'btn btn-danger-ghost btn-small range-remove';
    remove.textContent = 'Quitar';
    remove.addEventListener('click', function () {
      if (wrap.children.length <= 1) return;
      row.remove();
    });

    row.appendChild(startField);
    row.appendChild(endField);
    row.appendChild(remove);
    wrap.appendChild(row);
    syncUnavailabilityFullDay();
  }

  function setUnavailabilityRanges(ranges) {
    var wrap = $('unavailability-ranges');
    if (!wrap) return;
    wrap.innerHTML = '';
    var list = Array.isArray(ranges) && ranges.length ? ranges : [{ start: '09:00', end: '12:00' }];
    list.forEach(function (range) { addUnavailabilityRange(range.start, range.end); });
  }

  function readUnavailabilityRanges() {
    return Array.prototype.slice.call(document.querySelectorAll('#unavailability-ranges .unavailability-range')).map(function (row) {
      var startInput = row.querySelector('.unavailability-range-start');
      var endInput = row.querySelector('.unavailability-range-end');
      var startPeriod = row.querySelectorAll('.unavailability-time-period')[0];
      var endPeriod = row.querySelectorAll('.unavailability-time-period')[1];
      return {
        start: scheduleTimeValue(startInput, startPeriod),
        end: scheduleTimeValue(endInput, endPeriod)
      };
    });
  }

  function selectedWeekdays() {
    return Array.prototype.slice.call(document.querySelectorAll('.unavailability-weekday:checked')).map(function (input) {
      return Number(input.value);
    });
  }

  function setWeekdays(all) {
    var inputs = document.querySelectorAll('.unavailability-weekday');
    for (var i = 0; i < inputs.length; i++) inputs[i].checked = !!all;
  }

  function editUnavailability(id) {
    var entry = unavailabilityEntries.filter(function (item) { return item.id === id; })[0];
    if (!entry) return;
    editingUnavailabilityId = id;
    $('unavailability-id').value = id;
    $('unavailability-barber').value = entry.barberId;
    setUnavailabilityRanges([{ start: entry.start, end: entry.end }]);
    setWeekdays(false);
    var specific = $('unavailability-specific-date');
    var specificNote = $('unavailability-specific-note');
    var dayInputs = document.querySelectorAll('.unavailability-weekday');
    if (entry.date) {
      specific.value = entry.date;
      if (specificNote) {
        specificNote.hidden = false;
        specificNote.textContent = 'Editando el bloqueo del ' + formatSpecialDate(entry.date) + '. Se conservará ese día específico.';
      }
      var weekday = new Date(entry.date + 'T12:00:00Z').getUTCDay();
      for (var i = 0; i < dayInputs.length; i++) dayInputs[i].checked = Number(dayInputs[i].value) === weekday;
    } else {
      specific.value = '';
      if (specificNote) specificNote.hidden = true;
      for (var j = 0; j < dayInputs.length; j++) dayInputs[j].checked = Number(dayInputs[j].value) === Number(entry.day);
    }
    $('unavailability-full-day').checked = entry.start === '00:00' && entry.end === '23:59';
    syncUnavailabilityFullDay();
    $('unavailability-note').value = entry.note || '';
    $('unavailability-cancel').hidden = false;
    $('unavailability-form-title').textContent = 'Editar bloqueo';
    $('unavailability-save').querySelector('.btn-label').textContent = 'Guardar cambios';
    var firstDay = document.querySelector('.unavailability-weekday');
    if (firstDay) firstDay.focus();
  }

  function resetUnavailabilityForm() {
    editingUnavailabilityId = '';
    $('unavailability-form').reset();
    $('unavailability-id').value = '';
    setUnavailabilityRanges();
    setWeekdays(true);
    $('unavailability-specific-date').value = '';
    $('unavailability-specific-note').hidden = true;
    $('unavailability-full-day').checked = false;
    syncUnavailabilityFullDay();
    $('unavailability-cancel').hidden = true;
    $('unavailability-form-title').textContent = 'Nuevo bloqueo';
    $('unavailability-save').querySelector('.btn-label').textContent = 'Guardar bloqueo';
    $('unavailability-error').textContent = '';
  }

  function whatsappStateLabel(state) {
    if (state === 'open') return 'Conectado';
    if (state === 'connecting') return 'Conectando';
    if (state === 'close') return 'Desconectado';
    return 'Sin conexión';
  }

  async function loadWhatsAppStatus() {
    var select = $('wa-barber');
    if (!select) return;
    waBarberId = isBusiness() ? (select.value || '') : (currentUser().barberId || '');
    if (!waBarberId && isBusiness()) {
      select.value = waBarberId = (turnBarbers()[0] || {}).id || '';
    }
    $('wa-barber-field').hidden = !isBusiness();
    try {
      var data = await request('/api/whatsapp-instance?barberId=' + encodeURIComponent(waBarberId), { headers: authHeaders() });
      setText('wa-instance', data.instance || 'Sin instancia');
      var label = whatsappStateLabel(data.state);
      setText('wa-state-badge', label);
      var badge = $('wa-state-badge');
      if (badge) badge.className = 'badge-soft ' + (data.state === 'open' ? 'green' : (data.state === 'connecting' ? 'amber' : ''));
      $('wa-connect').disabled = !data.configured || !data.instance;
      $('wa-webhook').disabled = !data.configured || !data.instance;
      setText('wa-status', !data.configured
        ? 'Falta configurar Evolution API en Cloudflare.'
        : (!data.instance
          ? 'Asigna una instancia de WhatsApp a este barbero en el módulo Barberos.'
          : (data.state === 'open' ? 'WhatsApp conectado para este barbero.' : 'Listo para vincular el WhatsApp del barbero.')));
    } catch (err) {
      setText('wa-status', err.message || 'No se pudo consultar WhatsApp.');
    }
  }


  // --- Chats de WhatsApp (maqueta de iPhone) ---
  var waChats = [];
  var waOpenChat = null;

  function waChatLabel(chat) {
    if (!chat) return '';
    return chat.name || ('+' + chat.phone);
  }

  function waTimeLabel(value) {
    if (!value) return '';
    var date = new Date(value);
    if (isNaN(date.getTime())) return '';
    return date.toLocaleTimeString('es-CO', { hour: 'numeric', minute: '2-digit', hour12: true, timeZone: 'America/Bogota' });
  }

  var WA_AVATAR_COLORS = ['#d9d3f0', '#cde7f0', '#f0d5cd', '#d8e8c8', '#f0e6c8', '#f3d3e6'];

  function waAvatarColor(id) {
    var sum = 0;
    var text = String(id || '');
    for (var i = 0; i < text.length; i++) sum += text.charCodeAt(i);
    return WA_AVATAR_COLORS[sum % WA_AVATAR_COLORS.length];
  }

  function waDayKey(value) {
    var date = new Date(value);
    if (isNaN(date.getTime())) return '';
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Bogota', year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
  }

  function waDayLabel(value) {
    var key = waDayKey(value);
    if (!key) return '';
    if (key === waDayKey(new Date())) return 'Hoy';
    if (key === waDayKey(Date.now() - 86400000)) return 'Ayer';
    return new Intl.DateTimeFormat('es-CO', { timeZone: 'America/Bogota', day: 'numeric', month: 'short' }).format(new Date(value));
  }

  function updatePhoneClock() {
    var el = $('wa-phone-clock');
    if (!el) return;
    var now = new Date();
    el.textContent = String(now.getHours()).padStart(2, '0') + ':' + String(now.getMinutes()).padStart(2, '0');
  }

  function applyFrameColor(color) {
    var value = color || '#1c1c20';
    var phone = document.querySelector('.iphone');
    if (phone) phone.style.setProperty('--iphone-frame', value);
    var swatches = document.querySelectorAll('.wa-frame-swatch');
    for (var i = 0; i < swatches.length; i++) {
      swatches[i].classList.toggle('is-active', swatches[i].getAttribute('data-color') === value);
    }
  }

  function renderWaChats() {
    var list = $('wa-chat-list');
    if (!list) return;
    setText('wa-chat-count', String(waChats.length));
    var empty = $('wa-chat-empty');
    if (empty) empty.hidden = waChats.length > 0;
    list.innerHTML = '';
    waChats.forEach(function (chat) {
      var li = document.createElement('li');
      li.className = 'wa-chat-item';

      var avatar = document.createElement('span');
      avatar.className = 'wa-avatar';
      avatar.style.background = waAvatarColor(chat.id);
      avatar.textContent = chat.name ? chat.name.charAt(0).toUpperCase() : chat.phone.slice(-2);

      var info = document.createElement('div');
      info.className = 'wa-chat-info';
      var top = document.createElement('div');
      top.className = 'wa-chat-top';
      var name = document.createElement('strong');
      name.textContent = waChatLabel(chat);
      var time = document.createElement('time');
      time.textContent = waTimeLabel(chat.updatedAt);
      top.appendChild(name); top.appendChild(time);
      var preview = document.createElement('p');
      preview.className = 'wa-chat-preview';
      preview.textContent = chat.last ? ((chat.last.dir === 'out' ? 'Tú: ' : '') + chat.last.text) : 'Sin mensajes';
      var barber = document.createElement('span');
      barber.className = 'wa-chat-barber';
      var owner = getBarber(chat.barberId);
      barber.textContent = (owner ? owner.name : chat.barberId) + (chat.count ? ' · ' + chat.count + ' mensajes' : '');
      info.appendChild(top); info.appendChild(preview); info.appendChild(barber);

      var del = document.createElement('button');
      del.type = 'button';
      del.className = 'wa-chat-delete';
      del.setAttribute('aria-label', 'Eliminar chat de ' + waChatLabel(chat));
      del.innerHTML = '<svg viewBox="0 0 20 20" width="15" height="15" fill="none" aria-hidden="true"><path d="M4 6h12M8 6V4.5A1.5 1.5 0 0 1 9.5 3h1A1.5 1.5 0 0 1 12 4.5V6m-6.5 0 .7 9a1.5 1.5 0 0 0 1.5 1.4h4.6a1.5 1.5 0 0 0 1.5-1.4l.7-9" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>';
      del.addEventListener('click', function (e) { e.stopPropagation(); deleteWaChat(chat); });

      li.appendChild(avatar); li.appendChild(info);
      if (chat.last && chat.last.dir === 'in') {
        var dot = document.createElement('span');
        dot.className = 'wa-chat-dot';
        li.appendChild(dot);
      }
      li.appendChild(del);
      li.addEventListener('click', function () { openWaChat(chat.id); });
      list.appendChild(li);
    });
  }

  async function loadWaChats() {
    try {
      var data = await request('/api/whatsapp-chats', { headers: authHeaders() });
      waChats = Array.isArray(data.chats) ? data.chats : [];
    } catch (err) {
      waChats = [];
    }
    renderWaChats();
    if (waOpenChat) {
      var still = waChats.some(function (chat) { return chat.id === waOpenChat.id; });
      if (still) await openWaChat(waOpenChat.id, true);
      else closeWaChat();
    }
  }

  async function openWaChat(id, silent) {
    try {
      var data = await request('/api/whatsapp-chats?id=' + encodeURIComponent(id), { headers: authHeaders() });
      if (!data.chat) return;
      waOpenChat = data.chat;
      $('wa-chat-list-view').hidden = true;
      $('wa-chat-view').hidden = false;
      setText('wa-chat-name', waChatLabel(waOpenChat));
      var owner = getBarber(waOpenChat.barberId);
      setText('wa-chat-sub', '+' + waOpenChat.phone + ' · ' + (owner ? owner.name : waOpenChat.barberId));
      var headAvatar = $('wa-chat-avatar');
      if (headAvatar) {
        headAvatar.textContent = waOpenChat.name ? waOpenChat.name.charAt(0).toUpperCase() : waOpenChat.phone.slice(-2);
        headAvatar.style.background = waAvatarColor(waOpenChat.id);
      }
      renderWaMessages();
      setText('wa-chat-error', '');
      if (!silent) $('wa-chat-input').focus();
    } catch (err) {
      setText('wa-chat-error', err.message || 'No se pudo abrir el chat.');
    }
  }

  function closeWaChat() {
    waOpenChat = null;
    $('wa-chat-view').hidden = true;
    $('wa-chat-list-view').hidden = false;
    setText('wa-chat-error', '');
  }

  function renderWaMessages() {
    var wrap = $('wa-messages');
    if (!wrap || !waOpenChat) return;
    wrap.innerHTML = '';
    var list = Array.isArray(waOpenChat.messages) ? waOpenChat.messages : [];
    if (!list.length) {
      var note = document.createElement('p');
      note.className = 'wa-messages-empty';
      note.textContent = 'Sin mensajes todavía.';
      wrap.appendChild(note);
    }
    var lastDay = '';
    list.forEach(function (msg) {
      var dayKey = waDayKey(msg.at);
      if (dayKey && dayKey !== lastDay) {
        lastDay = dayKey;
        var sep = document.createElement('p');
        sep.className = 'wa-date';
        sep.textContent = waDayLabel(msg.at);
        wrap.appendChild(sep);
      }
      var bubble = document.createElement('div');
      bubble.className = 'wa-bubble ' + (msg.dir === 'out' ? 'is-out' : 'is-in');
      var text = document.createElement('p');
      text.textContent = msg.text;
      var time = document.createElement('span');
      time.className = 'wa-bubble-time';
      time.textContent = waTimeLabel(msg.at);
      bubble.appendChild(text);
      bubble.appendChild(time);
      wrap.appendChild(bubble);
    });
    wrap.scrollTop = wrap.scrollHeight;
  }

  async function deleteWaChat(chat) {
    if (!window.confirm('¿Eliminar el chat de ' + waChatLabel(chat) + '?')) return;
    try {
      await request('/api/whatsapp-chats', { method: 'POST', body: { token: session.token, action: 'delete', id: chat.id } });
      if (waOpenChat && waOpenChat.id === chat.id) closeWaChat();
      await loadWaChats();
    } catch (err) {
      setText('wa-chat-error', err.message || 'No se pudo eliminar el chat.');
    }
  }

  function renderWhatsApp() {
    var select = $('wa-barber');
    if (!select) return;
    fillSelect(select, turnBarbers().map(function (b) { return { value: b.id, label: b.name }; }), select.value || waBarberId);
    loadWhatsAppStatus();
    loadWaChats();
    updatePhoneClock();
    try {
      var savedFrame = window.localStorage.getItem('turniqo_iphone_frame');
      applyFrameColor(savedFrame || '#1c1c20');
    } catch (e) {}
  }

  function historyStatus(status) {
    var map = {
      pendiente: ['Pendiente', 'gold'],
      confirmado: ['Confirmado', 'blue'],
      llamado: ['Llamado', 'amber'],
      atendiendo: ['Atendiendo', 'blue'],
      finalizado: ['Atendida', 'green'],
      cancelado: ['Cancelado', 'red'],
      no_asistio: ['No asistió', 'red'],
      renovado: ['Renovado', 'amber'],
      eliminado: ['Eliminado', '']
    };
    return map[status] || [status || '—', ''];
  }

  function reportFilters() {
    var range = $('report-range') ? $('report-range').value : '7';
    var barber = $('report-barber') ? $('report-barber').value : 'all';
    var from = range === 'custom' && $('report-from') ? $('report-from').value : '';
    var to = range === 'custom' && $('report-to') ? $('report-to').value : '';
    if (range === 'month') {
      var currentDate = dateKey(new Date());
      from = currentDate.slice(0, 7) + '-01';
      to = currentDate;
    }
    var cutoff = (range === 'all' || range === 'custom' || range === 'month') ? null : new Date(Date.now() - toInt(range) * 24 * 60 * 60 * 1000);
    return { barber: barber, cutoff: cutoff, from: from, to: to };
  }

  function inReportRange(value, filters) {
    var at = new Date(value);
    var valid = !Number.isNaN(at.getTime());
    if (filters.cutoff && (!valid || at < filters.cutoff)) return false;
    if (filters.from || filters.to) {
      if (!valid) return false;
      var key = dateKey(at);
      if (filters.from && key < filters.from) return false;
      if (filters.to && key > filters.to) return false;
    }
    return true;
  }

  // Turnos del periodo ordenados de menor a mayor por número de turno.
  function reportTurnRows() {
    var filters = reportFilters();
    return turnHistory.filter(function (item) {
      if (!item) return false;
      if (filters.barber && filters.barber !== 'all' && item.barberId !== filters.barber) return false;
      return inReportRange(item.updatedAt || item.createdAt || '', filters);
    }).slice().sort(function (a, b) {
      return (toInt(a.number) - toInt(b.number)) || String(a.updatedAt).localeCompare(String(b.updatedAt));
    });
  }

  async function deleteReportTurn(item, btn) {
    if (!item) return;
    var label = '#' + toInt(item.number) + ' · ' + (item.service || 'servicio') + (toInt(item.price) ? ' (' + money(item.price) + ')' : '');
    if (!window.confirm('¿Eliminar el turno ' + label + '? Si estaba atendido, se restará del valor real.')) return;
    setText('report-error', '');
    setBusy(btn, true);
    try {
      state = normalizeState(await request(QUEUE_URL, {
        method: 'POST',
        body: { action: 'delete', barberId: item.barberId, code: item.code || item.id, token: session.token }
      }));
      renderDynamic();
      toast('Turno eliminado. Valor actualizado.');
    } catch (e) {
      if (e && e.status === 401) showLogin('Tu sesión terminó. Ingresa de nuevo.');
      else setText('report-error', e.message || 'No se pudo eliminar el turno.');
    } finally {
      setBusy(btn, false);
    }
  }

  var REPORT_PAGE_SIZE = 20;

  function pagerPages(current, total) {
    if (total <= 7) {
      var all = [];
      for (var i = 1; i <= total; i++) all.push(i);
      return all;
    }
    var pages = [1];
    var start = Math.max(2, current - 1);
    var end = Math.min(total - 1, current + 1);
    if (start > 2) pages.push('...');
    for (var p = start; p <= end; p++) pages.push(p);
    if (end < total - 1) pages.push('...');
    pages.push(total);
    return pages;
  }

  function renderReportPager(totalPages, totalRows) {
    var pager = $('report-pager');
    if (!pager) return;
    pager.innerHTML = '';
    if (totalRows <= REPORT_PAGE_SIZE) { pager.hidden = true; return; }
    pager.hidden = false;

    function pageButton(label, page, disabled) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = label;
      if (page === reportPage) btn.setAttribute('aria-current', 'page');
      if (disabled) btn.disabled = true;
      else if (page !== reportPage) {
        btn.addEventListener('click', function () {
          reportPage = page;
          renderReportTable();
        });
      }
      return btn;
    }

    pager.appendChild(pageButton('Anterior', reportPage - 1, reportPage <= 1));
    pagerPages(reportPage, totalPages).forEach(function (page) {
      if (page === '...') {
        var gap = document.createElement('span');
        gap.className = 'dash-pager-gap';
        gap.textContent = '...';
        pager.appendChild(gap);
      } else {
        pager.appendChild(pageButton(String(page), page, false));
      }
    });
    pager.appendChild(pageButton('Siguiente', reportPage + 1, reportPage >= totalPages));
  }

  function renderReportTable() {
    var body = $('report-rows');
    if (!body) return;
    var allRows = reportTurnRows();
    var totalPages = Math.max(1, Math.ceil(allRows.length / REPORT_PAGE_SIZE));
    if (reportPage > totalPages) reportPage = totalPages;
    if (reportPage < 1) reportPage = 1;
    var rows = allRows.slice((reportPage - 1) * REPORT_PAGE_SIZE, reportPage * REPORT_PAGE_SIZE);
    body.innerHTML = '';
    renderReportPager(totalPages, allRows.length);
    if (!rows.length) {
      body.innerHTML = '<tr><td colspan="8" class="dash-empty-row">No hay turnos en este periodo.</td></tr>';
      return;
    }
    var dateFmt = new Intl.DateTimeFormat('es-CO', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'America/Bogota' });
    rows.forEach(function (item) {
      var tr = document.createElement('tr');
      tr.appendChild(textCell('#' + toInt(item.number)));
      tr.appendChild(textCell(item.updatedAt ? dateFmt.format(new Date(item.updatedAt)) : '—'));
      tr.appendChild(textCell(item.client || 'Cliente'));
      var owner = getBarber(item.barberId);
      tr.appendChild(textCell(item.barberName || (owner ? owner.name : '') || item.barberId || '—'));
      tr.appendChild(textCell(item.service || '—'));
      var value = document.createElement('td');
      value.className = 'dash-money';
      value.textContent = toInt(item.price) ? money(item.price) : '—';
      tr.appendChild(value);
      var status = document.createElement('td');
      var info = historyStatus(item.status);
      var badge = document.createElement('span');
      badge.className = 'badge-soft ' + info[1];
      badge.textContent = info[0];
      status.appendChild(badge);
      tr.appendChild(status);
      var actions = document.createElement('td');
      if (item.status === 'finalizado') {
        var del = document.createElement('button');
        del.type = 'button';
        del.className = 'dash-icon-btn is-danger';
        del.setAttribute('aria-label', 'Eliminar turno #' + toInt(item.number));
        del.title = 'Eliminar turno';
        del.innerHTML = '<svg viewBox="0 0 20 20" width="15" height="15" fill="none" aria-hidden="true"><path d="M4 6h12M8 6V4.5A1.5 1.5 0 0 1 9.5 3h1A1.5 1.5 0 0 1 12 4.5V6m-6.5 0 .7 9a1.5 1.5 0 0 0 1.5 1.4h4.6a1.5 1.5 0 0 0 1.5-1.4l.7-9" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>';
        del.addEventListener('click', function () { deleteReportTurn(item, del); });
        actions.appendChild(del);
      } else {
        actions.textContent = '—';
      }
      tr.appendChild(actions);
      body.appendChild(tr);
    });
  }

  async function loadTurnHistory() {
    try {
      var data = await request('/api/turn-history', { headers: authHeaders() });
      turnHistory = Array.isArray(data.turns) ? data.turns : [];
      clientStats = Array.isArray(data.clients) ? data.clients : [];
      turnHistoryLoaded = true;
    } catch (err) { /* el historial no bloquea reportes */ }
    renderReportTable();
    renderTopClients();
    if (currentModule === 'turnos') renderTurnos();
    if (currentModule === 'reportes') renderReportsSummary();
    if (currentModule === 'inicio' && turnHistoryLoaded) {
      renderKpis();
      renderChart();
      renderLastSales();
      renderTopServices();
      renderDistribution();
    }
  }

  // Clientes que más servicios han comprado, agrupados por celular en el servidor.
  function renderTopClients() {
    var body = $('top-clients-rows');
    if (!body) return;
    body.innerHTML = '';
    var list = clientStats.slice(0, 5);
    if (!list.length) {
      body.innerHTML = '<tr><td colspan="4" class="dash-empty-row">Aún no hay clientes atendidos.</td></tr>';
      return;
    }
    list.forEach(function (c) {
      var tr = document.createElement('tr');
      tr.appendChild(textCell(c.name || 'Cliente'));
      tr.appendChild(textCell(c.phone || '—'));
      tr.appendChild(textCell(String(toInt(c.count))));
      var total = textCell(money(c.total));
      total.className = 'dash-money';
      tr.appendChild(total);
      body.appendChild(tr);
    });
  }

  function renderReportsSummary() {
    var filters = reportFilters();
    var attended = scopedSales().filter(function (sale) {
      if (filters.barber && filters.barber !== 'all' && sale.barberId !== filters.barber) return false;
      return inReportRange(sale.at, filters);
    });
    setText('report-total', money(sumSales(attended)));
    setText('report-count', String(attended.length));
    setText('report-average', attended.length ? money(sumSales(attended) / attended.length) : '$0');
  }

  function renderReports() {
    renderReportsSummary();
    $('report-desc').textContent = isBusiness()
      ? 'Todos los turnos del periodo, del menor al mayor. Solo los turnos finalizados suman al total.'
      : 'Tus turnos del periodo, del menor al mayor. Solo los turnos finalizados (Atendida) suman al total.';
    renderReportTable();
    if (!turnHistoryLoaded) loadTurnHistory();
  }

  function bogotaDateKey(date) {
    var parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Bogota', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(date || new Date());
    function part(type) { return (parts.find(function (x) { return x.type === type; }) || {}).value || ''; }
    return part('year') + '-' + part('month') + '-' + part('day');
  }

  function renderModuleTablePager(key, pagerId, totalRows, onPage) {
    var pager = $(pagerId);
    if (!pager) return;
    var totalPages = Math.max(1, Math.ceil(totalRows / MODULE_TABLE_PAGE_SIZE));
    moduleTablePages[key] = Math.max(1, Math.min(moduleTablePages[key] || 1, totalPages));
    pager.innerHTML = '';
    pager.hidden = totalRows <= MODULE_TABLE_PAGE_SIZE;
    if (pager.hidden) return;
    function add(label, page, disabled, current) {
      var button = document.createElement('button');
      button.type = 'button'; button.textContent = label; button.disabled = !!disabled;
      if (current) button.setAttribute('aria-current', 'page');
      if (!disabled && !current) button.addEventListener('click', function () { moduleTablePages[key] = page; onPage(); });
      pager.appendChild(button);
    }
    add('Anterior', moduleTablePages[key] - 1, moduleTablePages[key] <= 1, false);
    pagerPages(moduleTablePages[key], totalPages).forEach(function (page) {
      if (page === '...') { var gap = document.createElement('span'); gap.className = 'dash-pager-gap'; gap.textContent = '...'; pager.appendChild(gap); }
      else add(String(page), page, false, page === moduleTablePages[key]);
    });
    add('Siguiente', moduleTablePages[key] + 1, moduleTablePages[key] >= totalPages, false);
  }

  window.renderModuleTableRows = function (key, bodyId, pagerId, rows, columns, emptyText, renderRow) {
    var body = $(bodyId);
    if (!body) return;
    var start = ((moduleTablePages[key] || 1) - 1) * MODULE_TABLE_PAGE_SIZE;
    var visibleRows = rows.slice(start, start + MODULE_TABLE_PAGE_SIZE);
    body.innerHTML = '';
    if (!rows.length) body.innerHTML = '<tr><td colspan="' + columns + '" class="dash-empty-row">' + emptyText + '</td></tr>';
    visibleRows.forEach(function (item) { body.appendChild(renderRow(item)); });
    renderModuleTablePager(key, pagerId, rows.length, function () { window.renderModuleTableRows(key, bodyId, pagerId, rows, columns, emptyText, renderRow); });
  };

  async function renderClients() {
    var body = $('clients-rows');
    if (!body) return;
    body.innerHTML = '<tr><td colspan="6" class="dash-empty-row">Cargando clientes...</td></tr>';
    try {
      var data = await request('/api/business-tools?view=clients', { headers: authHeaders() });
      clientsDirectory = Array.isArray(data.clients) ? data.clients : [];
      drawClients();
    } catch (err) {
      body.innerHTML = '<tr><td colspan="5" class="dash-empty-row">No se pudo cargar el directorio.</td></tr>'; if ($('clients-pager')) $('clients-pager').hidden = true;
      setText('clients-error', err.message || 'Error al cargar clientes.');
    }
  }

  function drawClients() {
    var body = $('clients-rows');
    if (!body) return;
    var query = String($('clients-search') ? $('clients-search').value : '').trim().toLowerCase();
    var rows = clientsDirectory.filter(function (c) {
      return !query || String(c.name || '').toLowerCase().includes(query) || String(c.phone || '').includes(query);
    });
    setText('clients-count', String(clientsDirectory.length));
    setText('clients-visits', String(clientsDirectory.reduce(function (n, c) { return n + toInt(c.visits); }, 0)));
    setText('clients-total', money(clientsDirectory.reduce(function (n, c) { return n + toInt(c.total); }, 0)));
    window.renderModuleTableRows('clients', 'clients-rows', 'clients-pager', rows, 5, 'No hay clientes que coincidan con la búsqueda.', function (c) {
      var tr = document.createElement('tr');
      [c.name || 'Cliente', c.phone || '—', String(toInt(c.visits)), money(c.total), c.lastVisit ? new Date(c.lastVisit).toLocaleDateString('es-CO', { timeZone: 'America/Bogota' }) : '—'].forEach(function (v, i) { var td = document.createElement('td'); td.textContent = v; if (i === 3) td.className = 'dash-money'; tr.appendChild(td); });
      return tr;
    });
  }

  async function renderFinance() {
    var body = $('finance-expense-rows');
    if (!body) return;
    var today = bogotaDateKey(new Date());
    if (!$('finance-from').value) $('finance-from').value = today.slice(0, 8) + '01';
    if (!$('finance-to').value) $('finance-to').value = today;
    body.innerHTML = '<tr><td colspan="5" class="dash-empty-row">Cargando movimientos...</td></tr>';
    try {
      var from = $('finance-from').value || '';
      var to = $('finance-to').value || '';
      var data = await request('/api/business-tools?view=finance&from=' + encodeURIComponent(from) + '&to=' + encodeURIComponent(to), { headers: authHeaders() });
      setText('finance-revenue', money(data.revenue));
      setText('finance-expenses', money(data.expenses));
      setText('finance-balance', money(data.balance));
      var rows = Array.isArray(data.expenseRows) ? data.expenseRows : [];
      window.renderModuleTableRows('finance', 'finance-expense-rows', 'finance-pager', rows, 5, 'No hay gastos registrados en este periodo.', function (item) {
        var tr = document.createElement('tr');
        [new Date(item.at).toLocaleDateString('es-CO', { timeZone: 'America/Bogota' }), item.description, item.category || 'General', money(item.amount)].forEach(function (v, i) { var td = document.createElement('td'); td.textContent = v; if (i === 3) td.className = 'dash-money'; tr.appendChild(td); });
        var action = document.createElement('td'); var del = document.createElement('button'); del.type = 'button'; del.className = 'btn btn-ghost btn-small'; del.textContent = 'Eliminar'; del.dataset.expenseDelete = item.id; action.appendChild(del); tr.appendChild(action); return tr;
      });
    } catch (err) {
      body.innerHTML = '<tr><td colspan="5" class="dash-empty-row">No se pudieron cargar las finanzas.</td></tr>';
      setText('finance-error', err.message || 'Error al cargar finanzas.');
    }
  }

  async function renderLoyalty() {
    var body = $('loyalty-rows');
    if (!body) return;
    body.innerHTML = '<tr><td colspan="7" class="dash-empty-row">Cargando fidelización...</td></tr>';
    try {
      var data = await request('/api/business-tools?view=loyalty', { headers: authHeaders() });
      loyaltyDirectory = Array.isArray(data.clients) ? data.clients : [];
      var rewards = Array.isArray(data.rewards) ? data.rewards : [];
      var rules = Array.isArray(data.rules) && data.rules.length ? data.rules : [{ points: 20, discount: 20 }];
      for (var ruleIndex = 0; ruleIndex < 5; ruleIndex++) {
        var rule = rules[ruleIndex] || {};
        var pointsInput = $('loyalty-rule-points-' + (ruleIndex + 1));
        var discountInput = $('loyalty-rule-discount-' + (ruleIndex + 1));
        if (pointsInput && document.activeElement !== pointsInput) pointsInput.value = rule.points || '';
        if (discountInput && document.activeElement !== discountInput) discountInput.value = rule.discount || '';
      }
      var normalizeLoyaltyName = function (value) {
        return String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
      };
      var rewardForClient = function (client) {
        var phone = String(client.phone || '').replace(/\D/g, '').slice(-10);
        var matching = rewards.filter(function (reward) {
          return String(reward.barberId || '') === String(client.barberId || '') &&
            String(reward.phone || '').replace(/\D/g, '').slice(-10) === phone &&
            normalizeLoyaltyName(reward.client) === normalizeLoyaltyName(client.name);
        });
        matching.sort(function (a, b) {
          var aPending = String(a.status || 'pendiente').toLowerCase() !== 'utilizada' ? 1 : 0;
          var bPending = String(b.status || 'pendiente').toLowerCase() !== 'utilizada' ? 1 : 0;
          return bPending - aPending || String(b.createdAt || '').localeCompare(String(a.createdAt || ''));
        });
        return matching[0] || null;
      };
      setText('loyalty-frequent', String(loyaltyDirectory.filter(function (c) { return c.tier === 'Frecuente'; }).length));
      setText('loyalty-vip', String(loyaltyDirectory.filter(function (c) { return c.tier === 'VIP'; }).length));
      setText('loyalty-points', String(loyaltyDirectory.reduce(function (n, c) { return n + toInt(c.points); }, 0)));
      var rewardBody = $('loyalty-reward-rows');
      if (rewardBody) {
        rewardBody.innerHTML = '';
        if (!rewards.length) rewardBody.innerHTML = '<tr><td colspan="4" class="dash-empty-row">Aún no hay recompensas desbloqueadas.</td></tr>';
        rewards.forEach(function (reward) {
          var tr = document.createElement('tr');
          var status = String(reward.status || 'pendiente').toLowerCase() === 'utilizada' ? 'Utilizada' : 'Pendiente de usar';
          [reward.client || 'Cliente', reward.barberName || '—', (toInt(reward.discount) || 20) + ' % de descuento (' + toInt(reward.pointsAtUnlock || reward.points) + ' puntos)', (reward.sent ? 'WhatsApp enviado · ' : 'WhatsApp pendiente · ') + status].forEach(function (value) {
            var td = document.createElement('td'); td.textContent = value; tr.appendChild(td);
          });
          rewardBody.appendChild(tr);
        });
      }
      if (body.dataset.rewardUseBound !== '1') {
        body.dataset.rewardUseBound = '1';
        body.addEventListener('click', async function (event) {
          var button = event.target.closest('[data-reward-use]');
          if (!button || !button.dataset.rewardUse) return;
          if (!window.confirm('¿Confirmas que el cliente ya utilizó el descuento de ' + (button.dataset.discount || 'su') + '%?')) return;
          button.disabled = true;
          try {
            await request('/api/business-tools', { method: 'POST', headers: authHeaders(), body: { action: 'reward-use', key: button.dataset.rewardUse } });
            toast('Recompensa marcada como utilizada.');
            await renderLoyalty();
          } catch (err) {
            toast(err.message || 'No se pudo actualizar la recompensa.');
            button.disabled = false;
          }
        });
      }
      window.renderModuleTableRows('loyalty', 'loyalty-rows', 'loyalty-pager', loyaltyDirectory, 7, 'Aún no hay clientes con visitas registradas.', function (c) {
        var reward = rewardForClient(c);
        var used = reward && String(reward.status || 'pendiente').toLowerCase() === 'utilizada';
        var tr = document.createElement('tr');
        [c.name || 'Cliente', c.phone || '—', String(toInt(c.visits)), c.tier, String(toInt(c.points)), money(c.total)].forEach(function (v, i) {
          var td = document.createElement('td'); td.textContent = v; if (i === 4) td.className = 'dash-money'; tr.appendChild(td);
        });
        var rewardCell = document.createElement('td');
        rewardCell.textContent = !reward ? 'Sin recompensa' : (used ? 'Utilizada' : 'Pendiente · ' + (toInt(reward.discount) || 20) + ' %');
        if (reward && !used) {
          var useButton = document.createElement('button');
          useButton.type = 'button'; useButton.className = 'btn btn-ghost btn-small';
          useButton.textContent = 'Marcar utilizada'; useButton.dataset.rewardUse = reward.key || '';
          useButton.dataset.discount = String(toInt(reward.discount) || 20);
          useButton.style.marginTop = '6px';
          rewardCell.appendChild(document.createElement('br'));
          rewardCell.appendChild(useButton);
        }
        tr.appendChild(rewardCell);
        return tr;
      });
    } catch (err) {
      body.innerHTML = '<tr><td colspan="7" class="dash-empty-row">No se pudo cargar fidelización.</td></tr>';
      setText('loyalty-error', err.message || 'Error al cargar fidelización.');
    }
  }

  async function renderAudit() {
    var body = $('audit-rows');
    if (!body) return;
    body.innerHTML = '<tr><td colspan="4" class="dash-empty-row">Cargando actividad...</td></tr>';
    try {
      var data = await request('/api/business-tools?view=audit', { headers: authHeaders() });
      var logs = Array.isArray(data.logs) ? data.logs : [];
      window.renderModuleTableRows('audit', 'audit-rows', 'audit-pager', logs, 4, 'Todavía no hay actividad registrada.', function (item) {
        var tr = document.createElement('tr'); [item.at ? new Date(item.at).toLocaleString('es-CO', { timeZone: 'America/Bogota' }) : '—', String(item.action || '').replace(/_/g, ' '), item.detail || '—', item.user || 'sistema'].forEach(function (v) { var td = document.createElement('td'); td.textContent = v; tr.appendChild(td); }); return tr;
      });
    } catch (err) {
      body.innerHTML = '<tr><td colspan="4" class="dash-empty-row">No se pudo cargar el registro.</td></tr>';
      setText('audit-error', err.message || 'Error al cargar auditoría.');
    }
  }

  function renderModule(name) {
    try {
      if (name === 'turnos') { renderTurnos(); loadTurnHistory(); return; }
      if (name === 'indisponibilidad') { renderUnavailability(); return; }
      if (name === 'whatsapp') { renderWhatsApp(); return; }
      if (name === 'barberos') { renderBarberTable(); return; }
      if (name === 'servicios') { renderServiceTable(); renderSpecialDates(); return; }
      if (name === 'configuracion') { renderConfigForm(); return; }
      if (name === 'reportes') { renderReports(); return; }
      if (name === 'clientes') { renderClients(); return; }
      if (name === 'finanzas') { renderFinance(); return; }
      if (name === 'fidelizacion') { renderLoyalty(); return; }
      if (name === 'membresia') { renderMembershipModule(); return; }
      if (name === 'auditoria') { renderAudit(); return; }
      renderKpis();
      renderChart();
      renderLastSales();
      renderTopServices();
      renderDistribution();
      loadTurnHistory();
    } catch (err) {
      console.error('Error al renderizar el módulo ' + name, err);
      if (name === 'turnos') {
        setText('turns-error', 'No se pudo mostrar el calendario: ' + (err && err.message ? err.message : 'error inesperado.'));
      } else {
        showGlobalError('No se pudo cargar el módulo ' + name + '. Revisa la consola para ver el detalle.');
      }
    }
  }


  function renderDynamic() {
    ensureSelection();
    fillSelects();
    if (currentModule === 'inicio') {
      renderKpis();
      renderChart();
      renderLastSales();
      renderTopServices();
      renderDistribution();
    } else if (currentModule === 'turnos') {
      try { renderTurnos(); }
      catch (err) {
        console.error('Error al actualizar el calendario de turnos', err);
        setText('turns-error', 'No se pudo actualizar el calendario: ' + (err && err.message ? err.message : 'error inesperado.'));
      }
    } else if (currentModule === 'reportes') {
      renderReports();
    }
  }

  function renderAll() {
    applyRoleUi();
    ensureSelection();
    fillSelects();
    applyBusinessLogo();
    renderModule(currentModule);
    if (!turnHistoryLoaded) loadTurnHistory();
  }

  function applyRoleUi() {
    var business = isBusiness();
    var hiddenSections = document.querySelectorAll('[data-role="business"]');
    for (var i = 0; i < hiddenSections.length; i++) hiddenSections[i].hidden = !business;
    var barberSections = document.querySelectorAll('[data-role="barber"]');
    for (var j = 0; j < barberSections.length; j++) barberSections[j].hidden = business;
    document.querySelectorAll('.dash-nav-item[data-module]').forEach(function (item) {
      var key = item.getAttribute('data-module');
      // Restaura siempre la visibilidad (puede venir oculto de una sesión de barbero).
      item.hidden = !business && allBarberModules().indexOf(key) >= 0 && !barberHasModule(key);
    });
    var navSections = document.querySelectorAll('.dash-nav-section');
    for (var k = 0; k < navSections.length; k++) {
      navSections[k].hidden = !navSections[k].querySelector('.dash-nav-item:not([hidden])');
    }
    // Los elementos con data-role vuelven a mostrarse para el negocio: hay que
    // devolver la visibilidad a la sección activa para no apilar módulos.
    applyModuleVisibility(currentModule);

    setText('dash-user-name', currentUser().name || currentUser().username || 'Usuario');
    setText('dash-user-role', business ? 'Negocio' : 'Barbero');
    setText('dash-user-initial', (currentUser().name || currentUser().username || 'T').charAt(0).toUpperCase());

    if (!business && ['barberos', 'servicios', 'configuracion'].indexOf(currentModule) >= 0) setModule('inicio');
  }

  function applyModuleVisibility(name) {
    var business = isBusiness();
    var sections = document.querySelectorAll('.dash-module');
    for (var i = 0; i < sections.length; i++) {
      var role = sections[i].getAttribute('data-role');
      var panelName = sections[i].getAttribute('data-module-panel');
      var allowed = !role || (role === 'business' && business) || (role === 'barber' && !business);
      if (!business && allBarberModules().indexOf(panelName) >= 0 && !barberHasModule(panelName)) allowed = false;
      sections[i].hidden = panelName !== name || !allowed;
    }
  }

  // Posiciona la píldora deslizante del nav inferior móvil sobre el módulo activo.
  function updateNavPill() {
    var nav = document.querySelector('.dash-nav');
    if (!nav) return;
    if (window.innerWidth > 900) return;
    var active = nav.querySelector('.dash-nav-item.is-active');
    if (!active) return;
    nav.style.setProperty('--pill-x', active.offsetLeft + 'px');
    nav.style.setProperty('--pill-y', active.offsetTop + 'px');
    nav.style.setProperty('--pill-w', active.offsetWidth + 'px');
    nav.style.setProperty('--pill-h', active.offsetHeight + 'px');
    nav.classList.add('is-pill-ready');
  }

  function setModule(name) {
    if (!isBusiness() && ['barberos', 'servicios', 'configuracion', 'clientes', 'finanzas', 'auditoria'].indexOf(name) >= 0) name = 'inicio';
    if (!isBusiness() && allBarberModules().indexOf(name) >= 0 && !barberHasModule(name)) name = 'inicio';
    applyModuleVisibility(name);
    var navs = document.querySelectorAll('.dash-nav-item');
    for (var j = 0; j < navs.length; j++) {
      var active = navs[j].getAttribute('data-module') === name;
      navs[j].classList.toggle('is-active', active);
      if (active) navs[j].setAttribute('aria-current', 'page');
      else navs[j].removeAttribute('aria-current');
    }
    var titles = {
      inicio: ['Panel', 'Resumen', isBusiness() ? 'Ganancias y desempeño del negocio.' : 'Tus ganancias, tu fila y tus reportes.'],
      turnos: ['Turnos', 'Fila', 'Gestiona los turnos del día.'],
      indisponibilidad: ['Indisponibilidad', 'Disponibilidad', 'Bloquea días u horas en que un barbero no atiende.'],
      whatsapp: ['WhatsApp', 'Conexión', ''],
      barberos: ['Barberos', 'Equipo', 'Registra barberos, fotos y accesos al panel.'],
      servicios: ['Servicios', 'Catálogo', 'Precios y duraciones usados al sacar un turno.'],
      configuracion: ['Configuración', 'Negocio', 'Datos públicos y preferencias de Turniqo.'],
      reportes: ['Reportes', 'Ventas', 'Consulta el detalle de los turnos terminados.'],
      clientes: ['Clientes', 'Directorio', 'Consulta visitas, servicios y gasto acumulado.'],
      finanzas: ['Finanzas', 'Balance', 'Controla ingresos, gastos y resultado del negocio.'],
      fidelizacion: ['Fidelización', 'Clientes frecuentes', 'Reconoce y administra los puntos de tus clientes.'],
      membresia: ['Membresía', 'Tarjetas prepagadas', 'Administra las membresías de tus clientes y controla sus asistencias.'],
      paquetes: ['Paquetes y membresías', 'Servicios prepagados', 'Administra paquetes y tarjetas de servicios de tus clientes.'],
      auditoria: ['Auditoría', 'Actividad', 'Consulta los movimientos y cambios registrados en el sistema.']
    };
    var info = titles[name] || titles.inicio;
    // Encabezado de cada módulo con su icono, título y subtítulo.
    var heads = document.querySelectorAll('[data-module-head]');
    for (var h = 0; h < heads.length; h++) {
      var headSection = heads[h].closest('.dash-module');
      var modName = headSection ? headSection.getAttribute('data-module-panel') : '';
      var modInfo = titles[modName] || titles.inicio;
      var navIcon = document.querySelector('.dash-nav-item[data-module="' + modName + '"] svg');
      heads[h].innerHTML = '';
      if (navIcon) {
        var iconWrap = document.createElement('span');
        iconWrap.className = 'module-head-icon';
        iconWrap.setAttribute('aria-hidden', 'true');
        iconWrap.appendChild(navIcon.cloneNode(true));
        heads[h].appendChild(iconWrap);
      }
      var headText = document.createElement('div');
      var headTitle = document.createElement('h2');
      headTitle.className = 'module-head-title';
      headTitle.textContent = modInfo[0];
      var headSub = document.createElement('p');
      headSub.className = 'module-head-sub';
      headSub.textContent = modInfo[2] || '';
      headText.appendChild(headTitle);
      headText.appendChild(headSub);
      heads[h].appendChild(headText);
    }
    currentModule = name;
    if (name === 'paquetes') renderMemberships();
    if (name === 'turnos') lastTurnFocus = '';
    if (name !== 'barberos') closeBarberForm();
    if (name !== 'membresia') closeMembershipAssign();
    ['barber-error', 'service-error', 'config-error'].forEach(function (id) {
      var el = $(id);
      if (el) el.textContent = '';
    });
    showGlobalError('');
    var newBarber = $('barber-new-btn');
    if (newBarber) newBarber.hidden = name !== 'barberos' || !isBusiness();
    var mobileNav = document.querySelector('.dash-nav');
    var activeNavItem = mobileNav && mobileNav.querySelector('.dash-nav-item.is-active');
    if (mobileNav && activeNavItem && window.innerWidth <= 900) {
      var targetScroll = activeNavItem.offsetLeft - (mobileNav.clientWidth - activeNavItem.offsetWidth) / 2;
      mobileNav.scrollTo({ left: Math.max(0, targetScroll), behavior: 'smooth' });
    }
    updateNavPill();
    renderModule(name);
  }

  function showLogin(message) {
    window.dispatchEvent(new Event('turniqo:session-ended'));
    clearSession();
    stopPolling();
    $('dashboard').hidden = true;
    $('login-view').hidden = false;
    if (window.turniqoLoader) window.turniqoLoader.hide();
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

  function applyStaffNotices(data) {
    data = data && typeof data === 'object' ? data : {};
    var sourceNotices = Array.isArray(data.notifications) ? data.notifications : [];
    var notices = sourceNotices.map(function (notice) {
      var copy = Object.assign({}, notice);
      var owner = getBarber(notice.barberId);
      copy.barberName = owner ? owner.name : '';
      return copy;
    });
    lastStaffNotices = notices;
    if (window.staffPush && window.staffPush.setNotices) {
      window.staffPush.setNotices(notices, data.unread || 0);
    }
  }

  async function loadStaffNotices() {
    if (!session) return;
    try {
      applyStaffNotices(await request(STAFF_NOTIFY_URL, { headers: authHeaders() }));
      if (currentModule === 'turnos') renderTurnos();
    } catch (e) { /* los avisos no bloquean el panel */ }
  }

  async function loadAll() {
    $('dash-loading').hidden = false;
    showGlobalError('');
    try {
      config = await request(CONFIG_URL, { headers: authHeaders() });
      var fetched = await Promise.all([
        request(QUEUE_URL, { headers: authHeaders() }),
        request(STAFF_NOTIFY_URL, { headers: authHeaders() }).catch(function () { return null; }),
        isBusiness() ? request(USERS_URL, { headers: authHeaders() }).catch(function () { return { users: [] }; }) : Promise.resolve({ users: [] }),
        request('/api/unavailability', { headers: authHeaders() }).catch(function () { return { entries: [] }; }),
        request('/api/turn-history', { headers: authHeaders() }).catch(function () { return { turns: [] }; })
      ]);
      state = normalizeState(fetched[0]);
      if (fetched[1]) applyStaffNotices(fetched[1]);
      users = fetched[2].users || [];
      unavailabilityEntries = fetched[3].entries || [];
      turnHistory = Array.isArray(fetched[4].turns) ? fetched[4].turns : [];
      ensureSelection();
      renderAll();
      startPolling();
    } finally {
      $('dash-loading').hidden = true;
      if (window.turniqoLoader) window.turniqoLoader.hide();
    }
  }

  function updateLiveTurnProgress() {
    if (document.hidden || currentModule !== 'turnos') return;
    var now = Date.now();
    document.querySelectorAll('.cal-live-progress').forEach(function (bar) {
      var startedAt = Number(bar.dataset.startedAt), durationMs = Number(bar.dataset.durationMs);
      if (!startedAt || !durationMs) return;
      var percent = Math.max(0, Math.min(100, ((now - startedAt) / durationMs) * 100));
      var fill = bar.querySelector('.cal-live-progress-fill');
      if (fill) fill.style.width = percent + '%';
      bar.setAttribute('aria-valuenow', String(Math.round(percent)));
    });
    var today = document.querySelector('.cal-col.is-today'), line = today && today.querySelector('.cal-now');
    if (line) {
      var nowParts = businessParts(new Date()), slots = today.querySelector('.cal-slots');
      if (slots) {
        var start = Number(slots.dataset.start), px = Number(slots.dataset.px);
        if (Number.isFinite(start) && Number.isFinite(px)) line.style.top = ((nowParts.minutes - start) * px) + 'px';
      }
      var label = line.querySelector('span');
      if (label) label.textContent = String(Math.floor(nowParts.minutes / 60)).padStart(2, '0') + ':' + String(nowParts.minutes % 60).padStart(2, '0');
    }
  }

  function startPolling() {
    stopPolling();
    pollTimer = window.setInterval(async function () {
      if (document.hidden || pollInFlight) return;
      pollInFlight = true;
      try {
        var tasks = [
          request(QUEUE_URL, { headers: authHeaders() }),
          request(STAFF_NOTIFY_URL, { headers: authHeaders() }).catch(function () { return null; })
        ];
        if (currentModule === 'turnos') tasks.push(request('/api/turn-history', { headers: authHeaders() }).catch(function () { return null; }));
        var fetched = await Promise.all(tasks);
        state = normalizeState(fetched[0]);
        if (fetched[1]) applyStaffNotices(fetched[1]);
        if (fetched[2] && Array.isArray(fetched[2].turns)) turnHistory = fetched[2].turns;
        renderDynamic();
      } catch (e) {
        if (e && e.status === 401) showLogin('Tu sesión terminó. Ingresa de nuevo.');
      } finally {
        pollInFlight = false;
      }
    }, TURNOS_LIVE_POLL_MS);
    if (liveTickTimer) window.clearInterval(liveTickTimer);
    liveTickTimer = window.setInterval(updateLiveTurnProgress, 1000);
  }

  function stopPolling() {
    if (pollTimer) { window.clearInterval(pollTimer); pollTimer = null; }
    if (liveTickTimer) { window.clearInterval(liveTickTimer); liveTickTimer = null; }
    pollInFlight = false;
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
      schedule: config.schedule || { days: [] },
      specialDates: config.specialDates || []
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
    setText('op-error', '');
    try {
      state = normalizeState(await request(QUEUE_URL, {
        method: 'POST',
        body: { action: action, barberId: selectedBarberId, token: session.token }
      }));
      renderDynamic();
      loadStaffNotices();
      if (action === 'next') announce('Llamando al turno #' + getBarberState(selectedBarberId).currentNumber + '.');
      else if (action === 'attend') announce('Cliente en atención.');
      else if (action === 'done') announce('Turno terminado y registrado en ventas.');
      else announce('Fila reiniciada.');
      toast(action === 'done' ? 'Venta registrada.' : (action === 'attend' ? 'Turno en atención.' : 'Acción completada.'));
    } catch (e) {
      if (e && e.status === 401) showLogin('Tu sesión terminó. Ingresa de nuevo.');
      else setText('op-error', e.message || 'No se pudo completar la acción.');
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
      setText('barber-error', '');
    } catch (err) {
      setText('barber-error', err.message || 'No se pudo cargar la imagen.');
    }
  }

  function applyBusinessLogo() {
    var logo = (config && config.logo) || '/logo.png';
    var imgs = document.querySelectorAll('.dash-sidebar-brand img, .dash-login-brand img');
    for (var i = 0; i < imgs.length; i++) {
      if (imgs[i].getAttribute('src') !== logo) imgs[i].src = logo;
    }
  }

  function setConfigLogo(value) {
    var logo = value || '/logo.png';
    var input = $('config-logo');
    if (input) input.value = logo;
    var preview = $('config-logo-preview');
    var placeholder = $('config-logo-placeholder');
    if (preview) {
      if (logo) { preview.src = logo; preview.hidden = false; }
      else { preview.removeAttribute('src'); preview.hidden = true; }
    }
    if (placeholder) placeholder.hidden = !!logo;
    var clear = $('config-logo-clear');
    if (clear) clear.hidden = logo === '/logo.png';
  }

  function resizeLogo(file) {
    return new Promise(function (resolve, reject) {
      if (!file || !/^image\//.test(file.type)) return reject(new Error('Elige un archivo de imagen.'));
      if (file.size > 8 * 1024 * 1024) return reject(new Error('La imagen supera los 8 MB.'));
      var url = URL.createObjectURL(file);
      var img = new Image();
      img.onload = function () {
        URL.revokeObjectURL(url);
        var maxSide = 360;
        var scale = Math.min(1, maxSide / Math.max(img.width, img.height));
        var canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(img.width * scale));
        canvas.height = Math.max(1, Math.round(img.height * scale));
        var ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        var data = canvas.toDataURL('image/png');
        while (data.length > 110000 && canvas.width > 60) {
          canvas.width = Math.max(1, Math.round(canvas.width * 0.8));
          canvas.height = Math.max(1, Math.round(canvas.height * 0.8));
          ctx = canvas.getContext('2d');
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
          data = canvas.toDataURL('image/png');
        }
        if (data.length > 118000) return reject(new Error('El logo es muy pesado. Usa una imagen más simple.'));
        resolve(data);
      };
      img.onerror = function () { URL.revokeObjectURL(url); reject(new Error('No se pudo leer la imagen.')); };
      img.src = url;
    });
  }

  function openBarberForm(id, focusAccess) {
    var dialog = $('barber-form-card');
    if (!dialog.open) {
      dialog.showModal();
      document.body.classList.add('has-modal');
    }
    if (id) editBarber(id);
    else resetBarberForm();
    window.setTimeout(function () {
      var target = focusAccess ? $('barber-username') : $('barber-name');
      if (target) target.focus({ preventScroll: true });
    }, 60);
  }

  function closeBarberForm() {
    var dialog = $('barber-form-card');
    if (dialog.open) dialog.close();
  }

  function editBarber(id) {
    var b = configBarbers().filter(function (item) { return item.id === id; })[0];
    if (!b) return;
    var dialog = $('barber-form-card');
    if (!dialog.open) {
      dialog.showModal();
      document.body.classList.add('has-modal');
    }
    editingBarberId = id;
    $('barber-id').value = id;
    $('barber-name').value = b.name || '';
    $('barber-role').value = b.role || '';
    $('barber-whatsapp').value = b.whatsapp || '';
    $('barber-email').value = b.email || '';
    $('barber-whatsapp-instance').value = b.whatsappInstance || '';
    setBarberPhoto(b.photo || '');
    $('barber-active').checked = b.active !== false;
    var access = userForBarber(id);
    setBarberModuleChecks(access && Array.isArray(access.modules) ? access.modules : defaultBarberModules());
    $('barber-username').value = access ? access.username : '';
    $('barber-password').value = '';
    $('barber-password').placeholder = access ? 'Dejar vacío para mantenerla' : 'Mínimo 6 caracteres';
    $('barber-access-note').textContent = access
      ? 'Este barbero ya tiene acceso. Puedes cambiar el usuario o la contraseña.'
      : 'Crea el usuario con el que este barbero entrará a su fila.';
    $('barber-access-remove').hidden = !access;
    $('barber-access-remove').dataset.id = access ? access.id : '';
    $('barber-cancel').hidden = false;
    setText('barber-form-title', 'Editar barbero');
    setText('barber-form-desc', 'Actualiza sus datos, su foto y su acceso.');
    $('barber-save').querySelector('.btn-label').textContent = 'Guardar cambios';
  }

  function resetBarberForm() {
    editingBarberId = '';
    $('barber-form').reset();
    $('barber-id').value = '';
    setBarberPhoto('');
    $('barber-active').checked = true;
    $('barber-whatsapp').value = '';
    $('barber-email').value = '';
    $('barber-whatsapp-instance').value = '';
    $('barber-username').value = '';
    $('barber-password').value = '';
    setBarberModuleChecks(defaultBarberModules());
    $('barber-password').placeholder = 'Mínimo 6 caracteres';
    setText('barber-access-note', 'Crea el usuario con el que este barbero entrará a su fila.');
    $('barber-access-remove').hidden = true;
    $('barber-access-remove').dataset.id = '';
    $('barber-cancel').hidden = true;
    setText('barber-form-title', 'Nuevo barbero');
    setText('barber-form-desc', 'Sus datos aparecerán en la página principal.');
    $('barber-save').querySelector('.btn-label').textContent = 'Guardar barbero';
    setText('barber-error', '');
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
    setText('service-error', '');
  }

  function formatSpecialDate(value) {
    var date = new Date(String(value) + 'T12:00:00Z');
    if (Number.isNaN(date.getTime())) return value || '—';
    return new Intl.DateTimeFormat('es-CO', { dateStyle: 'medium', timeZone: 'America/Bogota' }).format(date);
  }

  function renderSpecialDates() {
    var body = $('special-date-rows');
    if (!body) return;
    body.innerHTML = '';
    var list = specialDates();
    if (!list.length) {
      body.innerHTML = '<tr><td colspan="4" class="dash-empty-row">Sin fechas especiales.</td></tr>';
      return;
    }
    list.forEach(function (rule) {
      var tr = document.createElement('tr');
      tr.appendChild(textCell(formatSpecialDate(rule.date)));
      tr.appendChild(textCell(rule.label || 'Precio especial'));
      var percent = document.createElement('td');
      percent.innerHTML = '<strong>+' + toInt(rule.percent) + '%</strong>';
      tr.appendChild(percent);
      var actions = document.createElement('td');
      actions.className = 'dash-row-actions';
      var edit = document.createElement('button');
      edit.type = 'button';
      edit.className = 'btn btn-ghost btn-small';
      edit.dataset.action = 'edit-special';
      edit.dataset.id = rule.id;
      edit.textContent = 'Editar';
      var del = document.createElement('button');
      del.type = 'button';
      del.className = 'btn btn-danger-ghost btn-small';
      del.dataset.action = 'delete-special';
      del.dataset.id = rule.id;
      del.textContent = 'Eliminar';
      actions.appendChild(edit);
      actions.appendChild(del);
      tr.appendChild(actions);
      body.appendChild(tr);
    });
  }

  function editSpecialDate(id) {
    var rule = specialDates().filter(function (item) { return item.id === id; })[0];
    if (!rule) return;
    editingSpecialDateId = id;
    $('special-date-id').value = id;
    $('special-date-date').value = rule.date;
    $('special-date-percent').value = rule.percent;
    $('special-date-label').value = rule.label || '';
    $('special-date-cancel').hidden = false;
    $('special-date-save').querySelector('.btn-label').textContent = 'Guardar cambios';
    $('special-date-date').focus();
  }

  function resetSpecialDateForm() {
    editingSpecialDateId = '';
    $('special-date-form').reset();
    $('special-date-id').value = '';
    $('special-date-percent').value = '20';
    $('special-date-cancel').hidden = true;
    $('special-date-save').querySelector('.btn-label').textContent = 'Agregar fecha';
    setText('special-date-error', '');
  }

  function isSidebarCollapsed() {
    return document.documentElement.getAttribute('data-sidebar') === 'collapsed';
  }

  function applySidebarState(collapsed, persist) {
    if (collapsed) document.documentElement.setAttribute('data-sidebar', 'collapsed');
    else document.documentElement.removeAttribute('data-sidebar');
    var btn = $('sidebar-toggle');
    if (btn) {
      btn.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
      btn.setAttribute('aria-label', collapsed ? 'Expandir menú' : 'Contraer menú');
      btn.title = collapsed ? 'Expandir menú' : 'Contraer menú';
    }
    if (persist) {
      try { localStorage.setItem('turniqo_sidebar_collapsed', collapsed ? '1' : '0'); } catch (e) {}
    }
  }


  var membershipData = { packages: [], memberships: [] };
  function membershipDate(value) {
    if (!value) return '—';
    var date = new Date(value);
    if (!Number.isFinite(date.getTime())) return '—';
    return new Intl.DateTimeFormat('es-CO', {
      timeZone: 'America/Bogota', day: '2-digit', month: '2-digit',
      year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: true
    }).format(date);
  }
  async function renderMemberships() {
    if (!isBusiness()) return;
    try {
      membershipData = await request('/api/memberships', { headers: authHeaders() });
      $('mp-service').innerHTML = (config.services || []).map(function(s){return '<option value="'+escapeHtml(s.name)+'">'+escapeHtml(s.name)+'</option>';}).join('');
      $('mm-package').innerHTML = membershipData.packages.filter(function(p){return p.active!==false;}).map(function(p){return '<option value="'+escapeHtml(p.id)+'">'+escapeHtml(p.name)+' · '+p.total+' servicios</option>';}).join('');
      $('membership-package-list').innerHTML = '<table class="dash-table"><thead><tr><th>Paquete</th><th>Servicio incluido</th><th>Servicios</th><th>Precio</th><th>Estado</th></tr></thead><tbody>'+membershipData.packages.map(function(p){
        var services=(p.services||[]).map(function(s){return escapeHtml(s.service);}).join(', ');
        return '<tr><td>'+escapeHtml(p.name)+'</td><td>'+services+'</td><td>'+p.total+'</td><td>'+escapeHtml(money(p.price))+'</td><td>'+(p.active===false?'Inactivo':'Activo')+'</td></tr>';
      }).join('')+'</tbody></table>';
      $('membership-client-list').innerHTML = '<table class="dash-table"><thead><tr><th>Cliente</th><th>Celular</th><th>Paquete</th><th>Servicios usados</th><th>Disponibles</th><th>Último consumo</th><th>Tarjeta</th><th>Historial</th></tr></thead><tbody>'+membershipData.memberships.map(function(m){
        var movements=Array.isArray(m.movements)?m.movements.slice().sort(function(a,b){return String(b.at||'').localeCompare(String(a.at||''));}):[];
        var history=movements.length?'<details><summary>'+movements.length+' consumo(s)</summary><ul>'+movements.map(function(x){return '<li>'+escapeHtml(x.service||'Servicio')+' · '+escapeHtml(membershipDate(x.at))+' · Turno '+escapeHtml(x.turnCode||'—')+'</li>';}).join('')+'</ul></details>':'Sin consumos';
        var card='/api/membership-card?id='+encodeURIComponent(m.id);
        return '<tr><td>'+escapeHtml(m.firstName+' '+m.lastName)+'</td><td>'+escapeHtml(m.phone)+'</td><td>'+escapeHtml(m.packageName)+'</td><td>'+Number(m.used||0)+'</td><td><strong>'+Number(m.remaining||0)+'/'+Number(m.total||0)+'</strong></td><td>'+escapeHtml(movements.length?membershipDate(movements[0].at):'Sin uso')+'</td><td><a href="'+card+'" target="_blank" rel="noopener">Ver tarjeta</a></td><td>'+history+'</td></tr>';
      }).join('')+'</tbody></table>';
      $('membership-barber-toggles').innerHTML = '<table class="dash-table"><thead><tr><th>Barbero</th><th>Módulo de membresías</th></tr></thead><tbody>'+(config.barbers||[]).map(function(b){return '<tr><td>'+escapeHtml(b.name)+'</td><td><label><input type="checkbox" data-membership-barber="'+escapeHtml(b.id)+'" '+(b.membershipsEnabled?'checked':'')+'> Habilitado</label></td></tr>';}).join('')+'</tbody></table>';
    } catch(err) { showGlobalError(err.message || 'No se pudo cargar el módulo de membresías.'); }
  }
  function membershipPhoneDigits(value) { return String(value || '').replace(/\D/g, ''); }
  function splitMembershipName(value) {
    var parts = String(value || '').replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
    return { first: parts[0] || '', last: parts.slice(1).join(' ') || '' };
  }
  function membershipRowHtml(item) {
    var movements = Array.isArray(item.movements) ? item.movements.slice().sort(function (a, b) { return String(b.at || '').localeCompare(String(a.at || '')); }) : [];
    var history = movements.length ? '<details><summary>' + movements.length + ' consumo(s)</summary><ul>' + movements.map(function (x) {
      return '<li>' + escapeHtml(x.service || 'Servicio') + ' · ' + escapeHtml(membershipDate(x.at)) + ' · Turno ' + escapeHtml(x.turnCode || '—') + '</li>';
    }).join('') + '</ul></details>' : 'Sin consumos';
    var card = '/api/membership-card?id=' + encodeURIComponent(item.id);
    return '<tr><td>' + escapeHtml(item.firstName + ' ' + item.lastName) + '</td><td>' + escapeHtml(item.phone) + '</td><td>' + escapeHtml(item.packageName) + '</td><td>' + Number(item.used || 0) + '</td><td><strong>' + Number(item.remaining || 0) + '/' + Number(item.total || 0) + '</strong></td><td>' + escapeHtml(movements.length ? membershipDate(movements[0].at) : 'Sin uso') + '</td><td><a href="' + card + '" target="_blank" rel="noopener">Ver tarjeta</a></td><td>' + history + '</td></tr>';
  }
  function membershipTableHtml(list) {
    return '<table class="dash-table"><thead><tr><th>Cliente</th><th>Celular</th><th>Membresía</th><th>Servicios usados</th><th>Disponibles</th><th>Último consumo</th><th>Tarjeta</th><th>Historial</th></tr></thead><tbody>' +
      (list.length ? list.map(membershipRowHtml).join('') : '<tr><td colspan="8" class="dash-empty-row">Sin membresías registradas.</td></tr>') + '</tbody></table>';
  }
  function drawMembershipTurns() {
    var searchEl = $('membership-turns-search');
    if (!searchEl) return;
    var query = membershipPhoneDigits(searchEl.value);
    var all = Array.isArray(membershipData.turns) ? membershipData.turns : [];
    var rows = query ? all.filter(function (t) { return membershipPhoneDigits(t.phone).indexOf(query) >= 0; }) : all;
    setText('membership-turns-count', String(rows.length));
    window.renderModuleTableRows('membershipTurns', 'membership-turns-rows', 'membership-turns-pager', rows, 7,
      query ? 'No hay turnos registrados con ese número de celular.' : 'Aún no hay clientes con turnos registrados.',
      function (t) {
        var tr = document.createElement('tr');
        var dateText = t.updatedAt ? new Date(t.updatedAt).toLocaleDateString('es-CO', { timeZone: 'America/Bogota', day: '2-digit', month: '2-digit', year: 'numeric' }) : (t.day || '—');
        [t.client || 'Cliente', t.phone || '—', dateText, t.barberName || '—', t.service || '—', t.status || '—'].forEach(function (v) {
          var td = document.createElement('td'); td.textContent = v; tr.appendChild(td);
        });
        var action = document.createElement('td');
        var btn = document.createElement('button');
        btn.type = 'button'; btn.className = 'btn btn-secondary btn-small'; btn.textContent = 'Asignar membresía';
        btn.dataset.assignClient = t.client || '';
        btn.dataset.assignPhone = t.phone || '';
        btn.dataset.assignService = t.service || '';
        action.appendChild(btn); tr.appendChild(action);
        return tr;
      });
    var memberships = Array.isArray(membershipData.memberships) ? membershipData.memberships : [];
    setText('membership-active-count', String(memberships.filter(function (m) { return m.status === 'active' && Number(m.remaining) > 0; }).length));
    var phoneCard = $('membership-phone-card');
    if (phoneCard) {
      var byPhone = query ? memberships.filter(function (m) { return membershipPhoneDigits(m.phone).indexOf(query) >= 0; }) : [];
      phoneCard.hidden = !query;
      if (query) {
        setText('membership-phone-label', query.length === 10 ? '+' + query : query);
        $('membership-phone-list').innerHTML = membershipTableHtml(byPhone);
      }
    }
    $('membership-module-list').innerHTML = membershipTableHtml(memberships);
  }
  async function renderMembershipModule() {
    setText('membership-turns-error', '');
    try {
      membershipData = await request('/api/memberships', { headers: authHeaders() });
      $('membership-service-options').innerHTML = (config.services || []).map(function (s) {
        return '<option value="' + escapeHtml(s.name) + '"></option>';
      }).join('');
      drawMembershipTurns();
    } catch (err) {
      setText('membership-turns-error', err.message || 'No se pudo cargar el módulo de membresías.');
    }
  }
  function openMembershipAssign(btn) {
    var name = splitMembershipName(btn.dataset.assignClient || '');
    var phone = membershipPhoneDigits(btn.dataset.assignPhone || '');
    $('ma-first').value = name.first;
    $('ma-last').value = name.last;
    $('ma-phone').value = phone;
    setText('ma-client-label', btn.dataset.assignClient || 'Cliente');
    setText('ma-phone-label', phone ? '+' + phone : '—');
    setText('membership-assign-desc', phone ? 'Registra los servicios prepagados para el celular +' + phone + '.' : 'Registra los servicios prepagados para este cliente.');
    $('ma-service').value = btn.dataset.assignService || '';
    $('ma-quantity').value = '5';
    $('ma-price').value = '';
    $('ma-name').value = '';
    $('ma-description').value = '';
    setText('ma-error', '');
    var dialog = $('membership-assign-dialog');
    if (!dialog.open) { dialog.showModal(); document.body.classList.add('has-modal'); }
    window.setTimeout(function () { $('ma-service').focus({ preventScroll: true }); }, 60);
  }
  function closeMembershipAssign() {
    var dialog = $('membership-assign-dialog');
    if (dialog && dialog.open) dialog.close();
  }
  function bindMembershipEvents() {
    var searchEl = $('membership-turns-search');
    if (searchEl) searchEl.addEventListener('input', function () {
      moduleTablePages['membershipTurns'] = 1;
      drawMembershipTurns();
    });
    $('membership-turns-clear').addEventListener('click', function () {
      searchEl.value = ''; moduleTablePages['membershipTurns'] = 1; drawMembershipTurns(); searchEl.focus();
    });
    $('membership-turns-rows').addEventListener('click', function (e) {
      var btn = e.target.closest('button[data-assign-client]');
      if (btn) openMembershipAssign(btn);
    });
    $('membership-assign-close').addEventListener('click', closeMembershipAssign);
    $('ma-cancel').addEventListener('click', closeMembershipAssign);
    $('membership-assign-dialog').addEventListener('close', function () { document.body.classList.remove('has-modal'); });
    $('membership-assign-dialog').addEventListener('click', function (e) { if (e.target === this) this.close(); });
    $('membership-assign-form').addEventListener('submit', async function (e) {
      e.preventDefault(); setText('ma-error', ''); var btn = $('ma-save'); setBusy(btn, true);
      try {
        await request('/api/memberships', { method: 'POST', headers: authHeaders(), body: {
          action: 'membership-assign',
          firstName: $('ma-first').value, lastName: $('ma-last').value, phone: $('ma-phone').value,
          service: $('ma-service').value, quantity: toInt($('ma-quantity').value), price: toInt($('ma-price').value),
          name: $('ma-name').value, description: $('ma-description').value
        }});
        closeMembershipAssign();
        await renderMembershipModule();
        toast('Membresía asignada.');
      } catch (err) { setText('ma-error', err.message || 'No se pudo asignar la membresía.'); }
      finally { setBusy(btn, false); }
    });
    $('membership-package-form').addEventListener('submit', async function(e){
      e.preventDefault(); setText('mp-error',''); var btn=$('mp-save'); setBusy(btn,true);
      try { var qty=toInt($('mp-quantity').value);
        await request('/api/memberships',{method:'POST',headers:authHeaders(),body:{action:'package-save',package:{name:$('mp-name').value,description:$('mp-description').value,total:qty,price:toInt($('mp-price').value),services:[{service:$('mp-service').value,quantity:qty}]}}});
        this.reset(); $('mp-quantity').value='5'; await renderMemberships(); toast('Paquete creado.');
      } catch(err){setText('mp-error',err.message||'No se pudo crear el paquete.');} finally{setBusy(btn,false);}
    });
    $('membership-sale-form').addEventListener('submit',async function(e){
      e.preventDefault(); setText('mm-error',''); var btn=$('mm-save'); setBusy(btn,true);
      try { await request('/api/memberships',{method:'POST',headers:authHeaders(),body:{action:'membership-create',packageId:$('mm-package').value,firstName:$('mm-first').value,lastName:$('mm-last').value,phone:$('mm-phone').value}});
        this.reset(); await renderMemberships(); toast('Membresía registrada.');
      } catch(err){setText('mm-error',err.message||'No se pudo registrar la membresía.');} finally{setBusy(btn,false);}
    });
    $('membership-barber-toggles').addEventListener('change',async function(e){
      var input=e.target.closest('input[data-membership-barber]'); if(!input)return;
      var barberId=input.getAttribute('data-membership-barber');
      var next=(config.barbers||[]).map(function(b){return b.id===barberId?Object.assign({},b,{membershipsEnabled:input.checked}):b;});
      input.disabled=true;
      try { await saveConfig(configPayload({barbers:next})); toast('Permiso de membresías actualizado.'); }
      catch(err){input.checked=!input.checked;showGlobalError(err.message||'No se pudo actualizar el permiso.');}
      finally{input.disabled=false;}
    });
  }
  function bindEvents() {
    $('login-forgot-link').addEventListener('click', function () {
      setText('recovery-error', '');
      setText('recovery-success', '');
      showRecoveryScreen('forgot');
    });

    $('recovery-back').addEventListener('click', function () {
      showRecoveryScreen('login');
    });

    $('reset-back').addEventListener('click', function () {
      passwordResetToken = '';
      var cleanUrl = new URL(window.location.href);
      cleanUrl.searchParams.delete('reset');
      window.history.replaceState(window.history.state, '', cleanUrl.pathname + cleanUrl.search + cleanUrl.hash);
      showRecoveryScreen('login');
    });

    $('forgot-password-form').addEventListener('submit', async function (e) {
      e.preventDefault();
      setText('recovery-error', '');
      setText('recovery-success', '');
      var email = $('recovery-email').value.trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        setText('recovery-error', 'Escribe un correo electrónico válido.');
        $('recovery-email').focus();
        return;
      }
      setBusy($('recovery-submit'), true);
      try {
        var result = await request(PASSWORD_RESET_URL, { method: 'POST', body: { action: 'request', email: email } });
        setText('recovery-success', result.message || 'Si el correo está registrado para un barbero, recibirás un enlace.');
        $('forgot-password-form').reset();
      } catch (err) {
        setText('recovery-error', err.message || 'No se pudo solicitar la recuperación.');
      } finally {
        setBusy($('recovery-submit'), false);
      }
    });

    $('reset-password-form').addEventListener('submit', async function (e) {
      e.preventDefault();
      setText('reset-error', '');
      setText('reset-success', '');
      var password = $('new-password').value;
      var confirmation = $('new-password-confirm').value;
      if (password.length < 8) {
        setText('reset-error', 'La contraseña debe tener al menos 8 caracteres.');
        $('new-password').focus();
        return;
      }
      if (password !== confirmation) {
        setText('reset-error', 'Las contraseñas no coinciden.');
        $('new-password-confirm').focus();
        return;
      }
      setBusy($('reset-submit'), true);
      try {
        var result = await request(PASSWORD_RESET_URL, {
          method: 'POST',
          body: { action: 'confirm', token: passwordResetToken, password: password }
        });
        passwordResetToken = '';
        $('reset-password-form').reset();
        var cleanUrl = new URL(window.location.href);
        cleanUrl.searchParams.delete('reset');
        window.history.replaceState(window.history.state, '', cleanUrl.pathname + cleanUrl.search + cleanUrl.hash);
        showRecoveryScreen('login');
        showLoginError(result.message || 'Contraseña actualizada. Ya puedes iniciar sesión.');
        $('login-username').focus();
      } catch (err) {
        setText('reset-error', err.message || 'No se pudo cambiar la contraseña.');
      } finally {
        setBusy($('reset-submit'), false);
      }
    });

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
        window.dispatchEvent(new Event('turniqo:session'));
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

    $('sidebar-toggle').addEventListener('click', function () {
      applySidebarState(!isSidebarCollapsed(), true);
    });

    // Los filtros solo se aplican al pulsar el botón Aplicar.
    $('turns-barber').addEventListener('change', function () {});
    $('turns-status').addEventListener('change', function () {});
    $('turn-create-form').addEventListener('submit', async function (e) {
      e.preventDefault();
      setText('turns-error', '');
      var barberId = $('turn-create-barber').value;
      var name = $('turn-create-name').value.trim();
      var service = $('turn-create-service').value;
      var scheduledDate = $('turn-create-date').value;
      var scheduledTime = $('turn-create-time').value;
      if (!barberId || !name || !service) {
        setText('turns-error', 'Completa barbero, cliente y servicio.');
        return;
      }
      if (!scheduledDate || !scheduledTime) {
        setText('turns-error', 'Selecciona la fecha y la hora del turno.');
        return;
      }
      var btn = $('turn-create-save');
      setBusy(btn, true);
      try {
        var data = await request(QUEUE_URL, {
          method: 'POST',
          body: {
            action: 'join', barberId: barberId, name: name,
            lastName: $('turn-create-lastname').value.trim(),
            phone: $('turn-create-phone').value.trim(),
            service: service, scheduledAt: $('turn-create-time').value || $('turn-create-scheduled-at').value || turnCreateAt, token: session.token
          }
        });
        state = normalizeState(data.state || data);
        $('turn-create-form').reset();
        $('turn-create-scheduled-at').value = '';
        turnCreateAt = '';
        setText('turn-create-slot-label', 'Selecciona la fecha y hora de la cita.');
        var createDialog = $('turn-create-dialog');
        if (createDialog && createDialog.open) createDialog.close();
        renderAll();
        toast('Cita agendada correctamente.');
      } catch (err) {
        setText('turns-error', err.message || 'No se pudo agregar el turno.');
      } finally { setBusy(btn, false); }
    });
    $('turn-create-date').addEventListener('change',loadTurnCreateSlots);
    $('turn-create-barber').addEventListener('change',loadTurnCreateSlots);
    $('turn-create-service').addEventListener('change',loadTurnCreateSlots);
    $('turn-create-time').addEventListener('change',function(){
      turnCreateAt=this.value;$('turn-create-scheduled-at').value=this.value||'';
      if(this.value)setText('turn-create-slot-label','Hora seleccionada: '+new Intl.DateTimeFormat('es-CO',{weekday:'long',day:'numeric',month:'long',year:'numeric',hour:'numeric',minute:'2-digit',timeZone:'America/Bogota'}).format(new Date(this.value)));
    });
    $('turn-create-close').addEventListener('click',function(){var d=$('turn-create-dialog');if(d&&d.open)d.close();});
    $('turns-add-date').addEventListener('click',function(){
      var day=selectedTurnDate||dateKey(new Date()),date=dateFromKey(day),schedule=scheduleDay(date.getUTCDay())||{};
      openTurnCreateDialog(day,schedule.open||'09:00');
    });
    $('turns-today').addEventListener('click',function(){selectedTurnDate=dateKey(new Date());renderTurnos();});
    $('turns-go-date-btn').addEventListener('click',function(){
      var dateValue=$('turns-go-date').value;
      turnsBarber=$('turns-barber').value||'all';
      turnsStatus=$('turns-status').value||'all';
      if(dateValue)selectedTurnDate=dateValue;
      renderTurnos();
    });
    $('turns-month').addEventListener('change',function(){if(!this.value)return;var day=Number(selectedTurnDate.slice(8,10))||1,parts=this.value.split('-'),last=new Date(Date.UTC(Number(parts[0]),Number(parts[1]),0)).getUTCDate();selectedTurnDate=this.value+'-'+String(Math.min(day,last)).padStart(2,'0');renderTurnos();});
    $('turns-month-prev').addEventListener('click',function(){var d=dateFromKey(selectedTurnDate);d.setUTCDate(1);d.setUTCMonth(d.getUTCMonth()-1);selectedTurnDate=d.toISOString().slice(0,10);renderTurnos();});
    $('turns-month-next').addEventListener('click',function(){var d=dateFromKey(selectedTurnDate);d.setUTCDate(1);d.setUTCMonth(d.getUTCMonth()+1);selectedTurnDate=d.toISOString().slice(0,10);renderTurnos();});
    $('turns-week-prev').addEventListener('click',function(){selectedTurnDate=shiftDateKey(selectedTurnDate,-7);renderTurnos();});
    $('turns-week-next').addEventListener('click',function(){selectedTurnDate=shiftDateKey(selectedTurnDate,7);renderTurnos();});
    $('turn-detail-close').addEventListener('click',function(){var d=$('turn-detail-dialog');if(d&&d.open)d.close();});
    $('turn-detail-dialog').addEventListener('click',function(e){if(e.target===this)this.close();});
    $('turn-detail-dialog').addEventListener('close',function(){var content=$('turn-detail-content');if(content)content.innerHTML='';});
    $('turn-calendar').addEventListener('click', function (e) {
      var btn = e.target.closest ? e.target.closest('button[data-turn-action]') : null;
      if (!btn) {
        var eventCard=e.target.closest?e.target.closest('[data-turn-event]'):null;
        if(eventCard){if(eventCard._turnRow)showTurnDetails(eventCard._turnRow);return;}
        var dayHead=e.target.closest?e.target.closest('.cal-day-head[data-date]'):null;
        if(dayHead){
          selectedTurnDate=dayHead.dataset.date;
          renderTurnos();
          var activeDay=$('turn-calendar').querySelector('.cal-day-head.is-selected');
          if(activeDay)activeDay.scrollIntoView({block:'nearest',inline:'nearest',behavior:'smooth'});
          return;
        }
        var area=e.target.closest?e.target.closest('.cal-slots[data-date]'):null;
        if(area){var rect=area.getBoundingClientRect(),y=Math.max(0,Math.min(rect.height,e.clientY-rect.top));
          var minute=Number(area.dataset.start)+Math.round((y/Number(area.dataset.px))/5)*5;openTurnCreateAt(area.dataset.date,minute);}
        return;
      }
      var action = btn.dataset.turnAction;
      if (action === 'cancel' && !window.confirm('¿Cancelar este turno?')) return;
      if (action === 'noshow' && !window.confirm('¿Marcar que el cliente no asistió?')) return;
      if (action === 'close-attended' && !window.confirm('¿Marcar que el cliente asistió y finalizar su turno?')) return;
      if (action === 'close-noshow' && !window.confirm('¿Marcar que el cliente no asistió?')) return;
      if (action === 'delete' && !window.confirm('¿Eliminar este turno? No se contará como ingreso.')) return;
      if (action === 'close-attended' || action === 'close-noshow') btn.dataset.attended = action === 'close-attended' ? '1' : '0';
      var queueAction = action === 'call' ? 'next'
        : (action === 'finish' ? 'done'
          : (action === 'attend' ? 'attend'
            : (action === 'noshow' ? 'noshow'
              : (action === 'close-attended' || action === 'close-noshow' ? 'close'
                : (action === 'delete' ? 'delete' : 'cancel')))));
      e.stopPropagation();
      handleTurnAction(queueAction, btn.dataset.barber, btn.dataset.code, btn);
    });
    $('turn-calendar').addEventListener('keydown',function(e){if((e.key==='Enter'||e.key===' ')&&e.target.matches('[data-turn-event]')){e.preventDefault();if(e.target._turnRow)showTurnDetails(e.target._turnRow);}});

    $('staff-notify-foot').addEventListener('click', function () {
      var notifyDialog = $('staff-notify-dialog');
      if (notifyDialog && notifyDialog.open) notifyDialog.close();
      setModule('inicio');
      var target = $('operations-card');
      if (target) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });

    $('refresh-btn').addEventListener('click', async function () {
      setBusy($('refresh-btn'), true);
      try { await loadAll(); toast('Datos actualizados.'); }
      catch (e) { handleError(e, 'No se pudieron actualizar los datos.'); }
      finally { setBusy($('refresh-btn'), false); }
    });

    var navs = document.querySelectorAll('.dash-nav-item');
    for (var i = 0; i < navs.length; i++) {
      navs[i].addEventListener('click', function () {
        setModule(this.getAttribute('data-module'));
        var panel = $('contenido-panel');
        if (panel) panel.focus();
      });
    }
    window.addEventListener('resize', updateNavPill);

    $('op-barber').addEventListener('change', function () {
      selectedBarberId = this.value;
      setText('op-error', '');
      renderOperations();
    });
    $('op-attend').addEventListener('click', function () { handleQueueAction('attend', this); });
    $('op-done').addEventListener('click', function () { handleQueueAction('done', this); });
    $('op-reset').addEventListener('click', function () { handleQueueAction('reset', this); });

    $('barber-form').addEventListener('submit', async function (e) {
      e.preventDefault();
      setText('barber-error', '');
      var name = $('barber-name').value.trim();
      if (!name) { $('barber-error').textContent = 'Escribe el nombre del barbero.'; $('barber-name').focus(); return; }
      var id = editingBarberId || slug(name) || ('b_' + Date.now().toString(36));
      var whatsapp = $('barber-whatsapp').value.replace(/\D/g, '');
      var email = $('barber-email').value.trim().toLowerCase();
      if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        setText('barber-error', 'Escribe un correo electrónico válido.');
        $('barber-email').focus();
        return;
      }
      var whatsappInstance = $('barber-whatsapp-instance').value.trim().toLowerCase() || nextWhatsAppInstance(id);
      var accessUser = $('barber-username').value.trim().toLowerCase() || whatsapp;
      var accessPass = $('barber-password').value;
      var barberModules = selectedBarberModules();
      var existingAccess = userForBarber(id);
      if (accessUser || accessPass) {
        if (!accessUser) { $('barber-error').textContent = 'Escribe el usuario del acceso.'; $('barber-username').focus(); return; }
        if ((!existingAccess || accessPass) && accessPass.length < 6) {
          setText('barber-error', 'La contraseña debe tener al menos 6 caracteres.');
          $('barber-password').focus();
          return;
        }
      }
      var next = configBarbers().slice();
      var existing = next.filter(function (b) { return b.id === id; })[0];
      var barber = {
        id: id,
        name: name,
        role: $('barber-role').value.trim(),
        photo: $('barber-photo').value.trim(),
        whatsapp: whatsapp,
        email: email,
        whatsappInstance: whatsappInstance,
        active: $('barber-active').checked
      };
      if (existing) next[next.indexOf(existing)] = barber;
      else next.push(barber);
      setBusy($('barber-save'), true);
      try {
        await saveConfig(configPayload({ barbers: next }));
        if (accessUser && (accessPass || accessUser !== (existingAccess ? existingAccess.username : ''))) {
          if (existingAccess) {
            var updated = await request(USERS_URL, {
              method: 'PUT',
              body: { token: session.token, id: existingAccess.id, username: accessUser, password: accessPass, name: name, barberId: id, modules: barberModules }
            });
            users = users.map(function (u) { return u.id === updated.user.id ? updated.user : u; });
          } else {
            var created = await request(USERS_URL, {
              method: 'POST',
              body: { token: session.token, username: accessUser, password: accessPass, name: name, barberId: id, modules: barberModules }
            });
            users.push(created.user);
          }
          renderBarberTable();
        } else if (existingAccess) {
          var moduleUpdate = await request(USERS_URL, { method: 'PUT', body: { token: session.token, id: existingAccess.id, username: existingAccess.username, name: name, barberId: id, modules: barberModules } });
          users = users.map(function (u) { return u.id === moduleUpdate.user.id ? moduleUpdate.user : u; });
        }
        closeBarberForm();
        toast(existing ? 'Barbero actualizado.' : 'Barbero registrado.');
      } catch (err) { handleError(err, 'No se pudo guardar el barbero.'); }
      finally { setBusy($('barber-save'), false); }
    });

    $('barber-new-btn').addEventListener('click', function () { openBarberForm(''); });
    $('barber-form-close').addEventListener('click', closeBarberForm);
    $('barber-cancel').addEventListener('click', closeBarberForm);
    $('barber-form-card').addEventListener('close', function () {
      resetBarberForm();
      document.body.classList.remove('has-modal');
    });
    $('barber-form-card').addEventListener('click', function (e) {
      if (e.target === this) this.close();
    });
    $('barber-search').addEventListener('input', function () {
      barberQuery = this.value || '';
      renderBarberTable();
    });
    $('barber-search-form').addEventListener('submit', function (e) {
      e.preventDefault();
      barberQuery = $('barber-search').value || '';
      renderBarberTable();
    });
    $('barber-access-remove').addEventListener('click', async function () {
      var id = this.dataset.id;
      var access = users.filter(function (u) { return u.id === id; })[0];
      if (!access || !window.confirm('¿Quitar el acceso al panel de ' + access.username + '?')) return;
      try {
        await request(USERS_URL + '?id=' + encodeURIComponent(id), { method: 'DELETE', headers: authHeaders() });
        users = users.filter(function (u) { return u.id !== id; });
        $('barber-username').value = '';
        $('barber-password').value = '';
        $('barber-access-remove').hidden = true;
        $('barber-access-remove').dataset.id = '';
        setText('barber-access-note', 'Este barbero no tiene acceso. Completa usuario y contraseña para crearlo.');
        renderBarberTable();
        toast('Acceso eliminado.');
      } catch (err) { handleError(err, 'No se pudo eliminar el acceso.'); }
    });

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
      if (btn.dataset.action === 'manage-access') { openBarberForm(id, true); return; }
      if (btn.dataset.action === 'edit-barber') { openBarberForm(id); return; }
      if (btn.dataset.action === 'deactivate-barber' || btn.dataset.action === 'activate-barber') {
        var target = configBarbers().filter(function (item) { return item.id === id; })[0];
        if (!target) return;
        var activate = btn.dataset.action === 'activate-barber';
        if (!activate && !window.confirm('¿Inactivar a ' + target.name + '? Su acceso al panel se conserva.')) return;
        var next = configBarbers().map(function (item) {
          return item.id === id ? Object.assign({}, item, { active: activate }) : item;
        });
        try {
          await saveConfig(configPayload({ barbers: next }));
          ensureSelection();
          toast(activate ? 'Barbero activado.' : 'Barbero inactivado. Su acceso se conserva.');
        } catch (err) { handleError(err, 'No se pudo cambiar el estado del barbero.'); }
      }
    });

    $('service-form').addEventListener('submit', async function (e) {
      e.preventDefault();
      setText('service-error', '');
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

    $('special-date-cancel').addEventListener('click', resetSpecialDateForm);
    $('special-date-form').addEventListener('submit', async function (e) {
      e.preventDefault();
      setText('special-date-error', '');
      var date = $('special-date-date').value;
      var percent = Number($('special-date-percent').value);
      var label = $('special-date-label').value.trim();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
        setText('special-date-error', 'Elige una fecha válida.');
        $('special-date-date').focus();
        return;
      }
      if (!Number.isFinite(percent) || percent <= 0 || percent > 200) {
        setText('special-date-error', 'El aumento debe ser mayor que 0 y máximo 200%.');
        $('special-date-percent').focus();
        return;
      }
      var id = editingSpecialDateId || date;
      var duplicate = specialDates().filter(function (rule) { return rule.date === date && rule.id !== id; })[0];
      if (duplicate) {
        setText('special-date-error', 'Ya hay un precio especial para esa fecha.');
        return;
      }
      var next = specialDates().filter(function (rule) { return rule.id !== id; });
      next.push({ id: id, date: date, percent: Math.round(percent), label: label });
      setBusy($('special-date-save'), true);
      try {
        await saveConfig(configPayload({ specialDates: next }));
        resetSpecialDateForm();
        toast('Precio especial guardado.');
      } catch (err) {
        setText('special-date-error', err.message || 'No se pudo guardar el precio especial.');
      } finally { setBusy($('special-date-save'), false); }
    });
    $('special-date-rows').addEventListener('click', async function (e) {
      var btn = e.target.closest ? e.target.closest('button[data-action]') : null;
      if (!btn) return;
      var id = btn.dataset.id;
      if (btn.dataset.action === 'edit-special') { editSpecialDate(id); return; }
      if (btn.dataset.action === 'delete-special') {
        if (!window.confirm('¿Eliminar este precio especial?')) return;
        var next = specialDates().filter(function (rule) { return rule.id !== id; });
        try {
          await saveConfig(configPayload({ specialDates: next }));
          resetSpecialDateForm();
          toast('Precio especial eliminado.');
        } catch (err) { handleError(err, 'No se pudo eliminar el precio especial.'); }
      }
    });

    $('unavailability-cancel').addEventListener('click', resetUnavailabilityForm);
    $('unavailability-full-day').addEventListener('change', syncUnavailabilityFullDay);
    $('unavailability-add-range').addEventListener('click', function () { addUnavailabilityRange(); });
    $('unavailability-form').addEventListener('submit', async function (e) {
      e.preventDefault();
      $('unavailability-error').textContent = '';
      var barberId = isBusiness() ? $('unavailability-barber').value : (currentUser().barberId || '');
      var fullDay = $('unavailability-full-day').checked;
      var ranges = fullDay ? [{ start: '00:00', end: '23:59' }] : readUnavailabilityRanges();
      var note = $('unavailability-note').value.trim();
      var weekdays = selectedWeekdays();
      var specificDate = $('unavailability-specific-date').value;
      if (!barberId) {
        $('unavailability-error').textContent = 'Selecciona un barbero.';
        return;
      }
      if (!specificDate && !weekdays.length) {
        $('unavailability-error').textContent = 'Selecciona al menos un día de la semana.';
        return;
      }
      if (!ranges.length || ranges.some(function (range) { return !range.start || !range.end; })) {
        $('unavailability-error').textContent = 'Completa los horarios bloqueados.';
        return;
      }
      if (ranges.some(function (range) { return range.end <= range.start; })) {
        $('unavailability-error').textContent = 'La hora final debe ser mayor que la inicial.';
        return;
      }
      for (var i = 0; i < ranges.length; i++) {
        for (var j = i + 1; j < ranges.length; j++) {
          if (ranges[i].start < ranges[j].end && ranges[j].start < ranges[i].end) {
            $('unavailability-error').textContent = 'Los horarios se cruzan entre sí.';
            return;
          }
        }
      }
      if ((specificDate ? 1 : weekdays.length) * ranges.length > 200) {
        $('unavailability-error').textContent = 'Puedes guardar máximo 200 bloqueos a la vez.';
        return;
      }
      var entries = [];
      var firstEntry = true;
      function pushEntry(date, day, range) {
        entries.push({
          id: firstEntry && editingUnavailabilityId ? editingUnavailabilityId : (barberId + '-' + (date || ('d' + day)) + '-' + range.start.replace(':', '')),
          barberId: barberId, date: date || '', day: date ? null : day,
          start: range.start, end: range.end, note: note
        });
        firstEntry = false;
      }
      if (specificDate) {
        ranges.forEach(function (range) { pushEntry(specificDate, null, range); });
      } else {
        weekdays.forEach(function (day) {
          ranges.forEach(function (range) { pushEntry('', day, range); });
        });
      }
      setBusy($('unavailability-save'), true);
      try {
        var data = await request('/api/unavailability', {
          method: 'POST',
          body: { token: session.token, action: 'save', entries: entries }
        });
        unavailabilityEntries = Array.isArray(data.entries) ? data.entries : [];
        resetUnavailabilityForm();
        renderUnavailability();
        toast('Bloqueo guardado.');
      } catch (err) {
        $('unavailability-error').textContent = err.message || 'No se pudo guardar el bloqueo.';
      } finally { setBusy($('unavailability-save'), false); }
    });
    $('unavailability-delete-all').addEventListener('click', async function () {
      var visible = visibleUnavailability();
      if (!visible.length) return;
      var question = isBusiness()
        ? '¿Eliminar TODOS los bloqueos programados de todos los barberos? Esta acción no se puede deshacer.'
        : '¿Eliminar TODOS tus bloqueos programados? Esta acción no se puede deshacer.';
      if (!window.confirm(question)) return;
      var button = $('unavailability-delete-all');
      setBusy(button, true);
      try {
        var data = await request('/api/unavailability', {
          method: 'POST',
          body: { token: session.token, action: 'delete_all' }
        });
        unavailabilityEntries = Array.isArray(data.entries) ? data.entries : [];
        resetUnavailabilityForm();
        renderUnavailability();
        toast('Todos los bloqueos programados fueron eliminados.');
      } catch (err) { handleError(err, 'No se pudieron eliminar los bloqueos.'); }
      finally { setBusy(button, false); }
    });
    $('unavailability-rows').addEventListener('click', async function (e) {
      var btn = e.target.closest ? e.target.closest('button[data-action]') : null;
      if (!btn) return;
      var id = btn.dataset.id;
      if (btn.dataset.action === 'edit-unavailability') { editUnavailability(id); return; }
      if (btn.dataset.action === 'delete-unavailability') {
        if (!window.confirm('¿Eliminar este bloqueo?')) return;
        try {
          var data = await request('/api/unavailability', { method: 'POST', body: { token: session.token, action: 'delete', id: id } });
          unavailabilityEntries = Array.isArray(data.entries) ? data.entries : [];
          resetUnavailabilityForm();
          renderUnavailability();
          toast('Bloqueo eliminado.');
        } catch (err) { handleError(err, 'No se pudo eliminar el bloqueo.'); }
      }
    });

    $('wa-barber').addEventListener('change', function () {
      waBarberId = this.value;
      loadWhatsAppStatus();
    });
    $('wa-refresh').addEventListener('click', function () { loadWhatsAppStatus(); loadWaChats(); });
    $('wa-chats-refresh').addEventListener('click', loadWaChats);
    $('wa-chat-back').addEventListener('click', closeWaChat);
    $('wa-chat-form').addEventListener('submit', async function (e) {
      e.preventDefault();
      if (!waOpenChat) return;
      var input = $('wa-chat-input');
      var message = input.value.trim();
      if (!message) return;
      setText('wa-chat-error', '');
      $('wa-chat-send').disabled = true;
      try {
        await request('/api/whatsapp-send', { method: 'POST', body: { token: session.token, barberId: waOpenChat.barberId, to: waOpenChat.phone, message: message } });
        input.value = '';
        await loadWaChats();
        input.focus();
      } catch (err) {
        setText('wa-chat-error', err.message || 'No se pudo enviar el mensaje.');
      } finally {
        $('wa-chat-send').disabled = false;
      }
    });
    var waTabs = document.querySelectorAll('.wa-tab');
    for (var wt = 0; wt < waTabs.length; wt++) {
      waTabs[wt].addEventListener('click', function () {
        var name = this.getAttribute('data-wa-tab');
        var tabs = document.querySelectorAll('.wa-tab');
        for (var k = 0; k < tabs.length; k++) {
          var active = tabs[k] === this;
          tabs[k].classList.toggle('is-active', active);
          tabs[k].setAttribute('aria-selected', active ? 'true' : 'false');
        }
        $('wa-panel-chat').hidden = name !== 'chat';
        $('wa-panel-connect').hidden = name !== 'connect';
        if (name === 'chat') { loadWaChats(); updatePhoneClock(); }
      });
    }
    var frameSwatches = document.querySelectorAll('.wa-frame-swatch');
    for (var fs = 0; fs < frameSwatches.length; fs++) {
      frameSwatches[fs].addEventListener('click', function () {
        var color = this.getAttribute('data-color');
        applyFrameColor(color);
        try { window.localStorage.setItem('turniqo_iphone_frame', color); } catch (e) {}
      });
    }
    $('wa-connect').addEventListener('click', async function () {
      var btn = this;
      $('wa-connect-error').textContent = '';
      setBusy(btn, true);
      try {
        var data = await request('/api/whatsapp-instance', { method: 'POST', body: { token: session.token, barberId: waBarberId, action: 'connect' } });
        if (data.qr) {
          $('wa-qr').src = String(data.qr).indexOf('data:') === 0 ? data.qr : 'data:image/png;base64,' + data.qr;
          $('wa-qr-box').hidden = false;
        }
        $('wa-pairing').textContent = data.pairingCode ? 'Código de vinculación: ' + data.pairingCode : '';
        setText('wa-status', 'Escanea el QR desde el WhatsApp del barbero.');
        loadWhatsAppStatus();
      } catch (err) {
        $('wa-connect-error').textContent = err.message || 'No se pudo conectar WhatsApp.';
      } finally { setBusy(btn, false); }
    });
    $('wa-restart').addEventListener('click', async function () {
      var btn = this;
      setBusy(btn, true);
      $('wa-connect-error').textContent = '';
      try {
        await request('/api/whatsapp-instance', { method: 'POST', body: { token: session.token, barberId: waBarberId, action: 'restart' } });
        toast('Instancia reiniciada.');
        loadWhatsAppStatus();
      } catch (err) {
        $('wa-connect-error').textContent = err.message || 'No se pudo reiniciar la instancia.';
      } finally { setBusy(btn, false); }
    });
    $('wa-webhook').addEventListener('click', async function () {
      var btn = this;
      setBusy(btn, true);
      try {
        var data = await request('/api/whatsapp-instance', { method: 'POST', body: { token: session.token, barberId: waBarberId, action: 'webhook' } });
        toast('Webhook configurado en ' + (data.webhookUrl || 'la instancia.'));
      } catch (err) {
        $('wa-connect-error').textContent = err.message || 'No se pudo configurar el webhook.';
      } finally { setBusy(btn, false); }
    });

    $('config-logo-file').addEventListener('change', async function () {
      var file = this.files && this.files[0];
      this.value = '';
      if (!file) return;
      try {
        setConfigLogo(await resizeLogo(file));
        setText('config-error', '');
      } catch (err) {
        setText('config-error', err.message || 'No se pudo cargar el logo.');
      }
    });
    $('config-logo-clear').addEventListener('click', function () { setConfigLogo('/logo.png'); });
    $('config-phone').addEventListener('input', function () {
      this.value = this.value.replace(/[^\d+\s()-]/g, '');
    });
    $('turn-create-phone').addEventListener('input', function () {
      this.value = this.value.replace(/[^\d+\s-]/g, '');
    });
    $('barber-whatsapp').addEventListener('input', function () {
      this.value = this.value.replace(/[^\d+\s-]/g, '');
    });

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
      setText('config-error', '');
      var name = $('config-name').value.trim();
      if (!name) { $('config-error').textContent = 'Escribe el nombre visible del negocio.'; $('config-name').focus(); return; }
      var schedule = readScheduleForm();
      var invalid = schedule.days.filter(function (d) {
        return !d.closed && (!d.open || !d.close || d.open === d.close);
      })[0];
      if (invalid) {
        setText('config-error', 'Cada día abierto necesita hora de apertura y cierre distintas.');
        var row = document.querySelector('#schedule-days .schedule-row[data-day="' + invalid.day + '"]');
        var target = row && row.querySelector('input[data-open]');
        if (target) target.focus();
        return;
      }
      setBusy($('config-save'), true);
      try {
        await saveConfig(configPayload({
          businessName: name,
          phone: $('config-phone').value.trim(),
          address: $('config-address').value.trim(),
          logo: $('config-logo').value.trim() || '/logo.png',
          schedule: schedule
        }));
        toast('Configuración guardada.');
      } catch (err) {
        setText('config-error', err.message || 'No se pudo guardar la configuración.');
        handleError(err, 'No se pudo guardar la configuración.');
      } finally { setBusy($('config-save'), false); }
    });

    var periodBtns = document.querySelectorAll('.chart-period');
    for (var cp = 0; cp < periodBtns.length; cp++) {
      periodBtns[cp].addEventListener('click', function () {
        chartPeriod = toInt(this.getAttribute('data-days')) || 7;
        var btns = document.querySelectorAll('.chart-period');
        for (var k = 0; k < btns.length; k++) btns[k].classList.toggle('is-active', btns[k] === this);
        renderChart();
      });
    }

    $('report-range').addEventListener('change', function () {
      reportPage = 1;
      $('report-date-range').hidden = this.value !== 'custom';
      renderReports();
    });
    $('report-from').addEventListener('change', function () { reportPage = 1; renderReports(); });
    $('report-to').addEventListener('change', function () { reportPage = 1; renderReports(); });
    $('report-barber').addEventListener('change', function () { reportPage = 1; renderReports(); });
    $('report-export').addEventListener('click', function () {
      var rows = reportTurnRows();
      if (!rows.length) { setText('report-error', 'No hay turnos para exportar.'); return; }
      setText('report-error', '');
      var win = window.open('', '_blank');
      if (!win) { setText('report-error', 'Permite las ventanas emergentes para exportar el PDF.'); return; }

      var filters = reportFilters();
      var range = $('report-range').value;
      var periodLabel = range === 'custom'
        ? 'Del ' + ($('report-from').value || 'inicio') + ' al ' + ($('report-to').value || 'hoy')
        : (range === 'month' ? 'Mes actual' : (range === 'all' ? 'Todo el historial' : 'Últimos ' + toInt(range) + ' días'));
      var barberLabel = filters.barber && filters.barber !== 'all'
        ? 'Barbero: ' + ((getBarber(filters.barber) || {}).name || filters.barber)
        : 'Todos los barberos';
      var dateFmt = new Intl.DateTimeFormat('es-CO', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'America/Bogota' });
      var logo = new URL(config.logo || 'logo.png', window.location.href).href;

      var total = 0;
      var attended = 0;
      var bodyRows = rows.map(function (item) {
        var owner = getBarber(item.barberId);
        if (item.status === 'finalizado') { attended++; total += toInt(item.price); }
        return '<tr>' +
          '<td>#' + toInt(item.number) + '</td>' +
          '<td>' + escapeHtml(item.updatedAt ? dateFmt.format(new Date(item.updatedAt)) : '') + '</td>' +
          '<td>' + escapeHtml(item.client || '') + '</td>' +
          '<td>' + escapeHtml(item.barberName || (owner ? owner.name : '') || item.barberId || '') + '</td>' +
          '<td>' + escapeHtml(item.service || '') + '</td>' +
          '<td class="num">' + (toInt(item.price) ? escapeHtml(money(item.price)) : '') + '</td>' +
          '<td>' + escapeHtml(historyStatus(item.status)[0]) + '</td>' +
        '</tr>';
      }).join('');

      var doc = '<!doctype html><html lang="es"><head><meta charset="utf-8"><title>Reporte de turnos - Turniqo</title><style>' +
        '@page { margin: 14mm; }' +
        'body { margin: 0; color: #1b1814; font-family: "Segoe UI", Arial, sans-serif; }' +
        '.watermark { position: fixed; inset: 0; z-index: -1; display: grid; place-items: center; }' +
        '.watermark img { width: 60%; max-width: 420px; opacity: .07; filter: grayscale(1); }' +
        'header { display: flex; align-items: center; gap: 14px; margin-bottom: 16px; }' +
        'header img { height: 42px; }' +
        'h1 { margin: 0; font-size: 20px; }' +
        'header p { margin: 2px 0 0; color: #6b6b6b; font-size: 12px; }' +
        '.summary { display: flex; gap: 26px; margin-bottom: 14px; font-size: 13px; }' +
        '.summary strong { font-size: 15px; }' +
        'table { width: 100%; border-collapse: collapse; font-size: 11px; }' +
        'th, td { padding: 6px; border-bottom: 1px solid #e6e0d6; text-align: left; }' +
        'th { background: #faf8f4; font-size: 10px; text-transform: uppercase; letter-spacing: .04em; }' +
        'td.num, th.num { text-align: right; white-space: nowrap; }' +
        'footer { margin-top: 16px; color: #8a8f8c; font-size: 10px; }' +
        '</style></head><body>' +
        '<div class="watermark"><img src="' + logo + '" alt=""></div>' +
        '<header><img src="' + logo + '" alt="Turniqo"><div><h1>Reporte de turnos</h1><p>' + escapeHtml(periodLabel) + ' · ' + escapeHtml(barberLabel) + '</p></div></header>' +
        '<div class="summary"><span>Atendidos: <strong>' + attended + '</strong></span><span>Total: <strong>' + escapeHtml(money(total)) + '</strong></span><span>Generado: ' + escapeHtml(new Date().toLocaleString('es-CO', { timeZone: 'America/Bogota' })) + '</span></div>' +
        '<table><thead><tr><th>Turno</th><th>Fecha</th><th>Cliente</th><th>Barbero</th><th>Servicio</th><th class="num">Valor</th><th>Estado</th></tr></thead><tbody>' + bodyRows + '</tbody></table>' +
        '<footer>Turniqo · ' + escapeHtml(config.businessName || '') + '</footer>' +
        '</body></html>';

      win.document.write(doc);
      win.document.close();
      win.focus();
      window.setTimeout(function () { win.print(); }, 400);
    });

    if ($('clients-search')) $('clients-search').addEventListener('input', function () { moduleTablePages.clients = 1; drawClients(); });
    if ($('finance-filter')) $('finance-filter').addEventListener('click', renderFinance);
    if ($('loyalty-rules-form')) $('loyalty-rules-form').addEventListener('submit', async function (e) {
      e.preventDefault();
      setText('loyalty-rules-error', '');
      var rules = [];
      for (var i = 1; i <= 5; i++) {
        var points = String($('loyalty-rule-points-' + i).value || '').trim();
        var discount = String($('loyalty-rule-discount-' + i).value || '').trim();
        if (!points && !discount) continue;
        if (!points || !discount) { setText('loyalty-rules-error', 'Completa los puntos y el descuento de cada fila que utilices.'); return; }
        rules.push({ points: Number(points), discount: Number(discount) });
      }
      if (!rules.length) { setText('loyalty-rules-error', 'Configura al menos una recompensa.'); return; }
      var button = $('loyalty-rules-form').querySelector('button[type="submit"]');
      setBusy(button, true);
      try {
        await request('/api/business-tools', { method: 'POST', headers: authHeaders(), body: { action: 'loyalty-rules-save', rules: rules } });
        toast('Configuración guardada.');
        await renderLoyalty();
      } catch (err) {
        setText('loyalty-rules-error', err.message || 'No se pudieron guardar las reglas.');
      } finally { setBusy(button, false); }
    });
    if ($('finance-expense-form')) $('finance-expense-form').addEventListener('submit', async function (e) {
      e.preventDefault(); setText('finance-error', '');
      var button = $('expense-submit'); setBusy(button, true);
      try {
        await request('/api/business-tools', { method: 'POST', headers: authHeaders(), body: { action: 'expense-add', description: $('expense-description').value, category: $('expense-category').value, amount: $('expense-amount').value } });
        $('finance-expense-form').reset(); await renderFinance();
      } catch (err) { setText('finance-error', err.message || 'No se pudo guardar el gasto.'); }
      finally { setBusy(button, false); }
    });
    if ($('finance-expense-rows')) $('finance-expense-rows').addEventListener('click', async function (e) {
      var button = e.target.closest('[data-expense-delete]'); if (!button) return;
      if (!window.confirm('¿Eliminar este gasto del registro?')) return;
      try { await request('/api/business-tools', { method: 'POST', headers: authHeaders(), body: { action: 'expense-delete', id: button.dataset.expenseDelete } }); await renderFinance(); }
      catch (err) { setText('finance-error', err.message || 'No se pudo eliminar el gasto.'); }
    });
    if ($('audit-refresh')) $('audit-refresh').addEventListener('click', renderAudit);

    document.addEventListener('visibilitychange', function () {
      if (!session) return;
      if (document.hidden) stopPolling();
      else {
        request(QUEUE_URL, { headers: authHeaders() }).then(function (data) {
          state = normalizeState(data);
          renderDynamic();
        }).catch(function () {});
        startPolling();
      }
    });
  }

  function init() {
    // Nunca conservar credenciales que hayan llegado por query string.
    try {
      var accessUrl = new URL(window.location.href);
      var hadCredentials = accessUrl.searchParams.has('username') || accessUrl.searchParams.has('password');
      if (hadCredentials) {
        accessUrl.searchParams.delete('username');
        accessUrl.searchParams.delete('password');
        window.history.replaceState(window.history.state, '', accessUrl.pathname + accessUrl.search + accessUrl.hash);
      }
    } catch (e) {}
    bindMembershipEvents();
    bindEvents();
    try {
      var recoveryUrl = new URL(window.location.href);
      passwordResetToken = recoveryUrl.searchParams.get('reset') || '';
      if (passwordResetToken) {
        recoveryUrl.searchParams.delete('reset');
        window.history.replaceState(window.history.state, '', recoveryUrl.pathname + recoveryUrl.search + recoveryUrl.hash);
        showRecoveryScreen('reset');
      }
    } catch (e) {}
    setUnavailabilityRanges();
    applySidebarState(isSidebarCollapsed(), false);
    var clockTimeEl = $('dash-clock-time');
    var clockDateEl = $('dash-clock-date');
    if (clockTimeEl || clockDateEl) {
      var timeFmt = new Intl.DateTimeFormat('es-CO', { hour: 'numeric', minute: '2-digit', second: '2-digit', hour12: true, timeZone: 'America/Bogota' });
      var shortDateFmt = new Intl.DateTimeFormat('es-CO', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'America/Bogota' });
      var tickClock = function () {
        var now = new Date();
        if (clockTimeEl) clockTimeEl.textContent = timeFmt.format(now);
        if (clockDateEl) clockDateEl.textContent = shortDateFmt.format(now);
      };
      tickClock();
      window.setInterval(tickClock, 1000);
    }
    var saved = readSession();
    if (passwordResetToken) {
      showLogin('');
      showRecoveryScreen('reset');
      return;
    }
    if (!saved) { showLogin(''); return; }
    session = saved;
    window.dispatchEvent(new Event('turniqo:session'));
    showDashboard();
    loadAll().catch(function (e) { handleError(e, 'No se pudo cargar el panel.'); });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
