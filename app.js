/**
 * Turnos Turniqo - Cliente
 * Flujo: barbero -> servicio -> datos -> turno con código.
 */
(function () {
  'use strict';

  var API_URL = '/api/queue';
  var STORAGE_KEY = 'barberia_turnos_v2';
  var MY_TURN_KEY = 'barberia_mi_turno_v2';
  var PENDING_RENEWAL_KEY = 'barberia_renovacion_pendiente_v1';
  var POLL_MS = 5000;

  var CONFIG = {
    businessName: 'Turniqo',
    barbers: [
      { id: 'carlos', name: 'Carlos', role: 'Cortes clásicos y fade', photo: 'https://images.unsplash.com/photo-1503951914875-452162b0f3f1?auto=format&fit=crop&w=400&h=400&q=75', active: true },
      { id: 'miguel', name: 'Miguel', role: 'Barba y perfilado', photo: 'https://images.unsplash.com/photo-1621605815971-fbc98d665033?auto=format&fit=crop&w=400&h=400&q=75', active: true },
      { id: 'andres', name: 'Andrés', role: 'Corte moderno y tijera', photo: 'https://images.unsplash.com/photo-1599351431202-1e0f0137899a?auto=format&fit=crop&w=400&h=400&q=75', active: true }
    ],
    services: [
      { id: 'corte', name: 'Corte', description: 'Corte clásico o moderno', price: 25000, duration: 20 },
      { id: 'corte-barba', name: 'Corte + barba', description: 'Corte completo + barba', price: 35000, duration: 35 },
      { id: 'barba', name: 'Barba', description: 'Arreglo y perfilado', price: 15000, duration: 15 },
      { id: 'cejas', name: 'Cejas / perfilado', description: 'Detalle y acabado', price: 10000, duration: 10 }
    ],
    schedule: { days: [] }
  };
  var BARBERS = CONFIG.barbers.filter(function (b) { return b.active !== false; });
  var UNAVAILABILITY = [];

  var state = { lastNumber: 0, barbers: {} };
  var selectedBarberId = '';
  var pollTimer = null;
  var configPollTimer = null;
  var isSubmitting = false;
  var lastAnnouncedKey = '';
  var pendingConfirm = null;
  var pendingRenewal = null;
  var attendedCleared = '';

  // DOM
  var barberGrid = document.getElementById('barber-grid');
  var barberSelect = document.getElementById('barbero-select');
  var serviceInput = document.getElementById('servicio');
  var nameInput = document.getElementById('nombre');
  var lastNameInput = document.getElementById('apellido');
  var phoneInput = document.getElementById('whatsapp');
  var nameError = document.getElementById('nombre-error');
  var lastNameError = document.getElementById('apellido-error');
  var phoneError = document.getElementById('whatsapp-error');
  var barberError = document.getElementById('barbero-error');
  var serviceError = document.getElementById('servicio-error');
  var formError = document.getElementById('form-error');
  var form = document.getElementById('form-turno');
  var submitBtn = document.getElementById('btn-sacar');

  var paso2Sub = document.getElementById('paso2-sub');
  var serviceOptionsWrap = document.getElementById('service-options');
  var serviceOptionBtns = serviceOptionsWrap ? Array.prototype.slice.call(serviceOptionsWrap.querySelectorAll('.service-option')) : [];
  var summaryBarber = document.getElementById('summary-barber');
  var summaryService = document.getElementById('summary-service');
  var slotGrid = document.getElementById('slot-grid');
  var slotHint = document.getElementById('slot-hint');
  var slotTitle = document.querySelector('.slot-card .field-label');
  var slotError = document.getElementById('slot-error');
  var dayChips = document.getElementById('day-chips');
  var selectedSlot = null;
  var selectedDate = '';
  var slotRequest = 0;

  var ticketEmpty = document.getElementById('ticket-empty');
  var ticketResult = document.getElementById('ticket-resultado');
  var myNumberEl = document.getElementById('mi-numero');
  var myStatusEl = document.getElementById('mi-estado');
  var myStatusText = document.getElementById('mi-estado-texto');
  var myPositionEl = document.getElementById('mi-posicion');
  var myCodeEl = document.getElementById('mi-codigo');
  var btnCopyCode = document.getElementById('btn-copiar-codigo');
  var btnAnother = document.getElementById('btn-otro-turno');
  var btnCancelTurn = document.getElementById('btn-cancelar-turno');
  var btnReassignTurn = document.getElementById('btn-reasignar-turno');
  var btnConfirmTurn = document.getElementById('btn-confirmar-turno');
  var confirmModal = document.getElementById('confirm-modal');
  var confirmTitle = document.getElementById('confirm-title');
  var confirmMessage = document.getElementById('confirm-message');
  var confirmError = document.getElementById('confirm-error');
  var confirmYes = document.getElementById('confirm-yes');
  var confirmNo = document.getElementById('confirm-no');
  var specialModal = document.getElementById('special-modal');
  var specialMessage = document.getElementById('special-message');
  var specialClose = document.getElementById('special-close');
  var specialShown = false;
  var noticeModal = document.getElementById('notice-modal');
  var noticeTitle = document.getElementById('notice-title');
  var noticeMessage = document.getElementById('notice-message');
  var noticeClose = document.getElementById('notice-close');

  var lookupForm = document.getElementById('lookup-form');
  var lookupCodeInput = document.getElementById('lookup-code');
  var lookupResult = document.getElementById('lookup-result');
  var lookupResultBody = document.getElementById('lookup-result-body');
  var lookupClose = document.getElementById('lookup-close');
  var barberNext = document.getElementById('barber-next');
  var serviceNext = document.getElementById('service-next');
  var serviceBack = document.getElementById('service-back');
  var dataBack = document.getElementById('data-back');
  var summaryChange = document.getElementById('summary-change');
  var serviceTotal = document.getElementById('service-total');
  var totalSubtotal = document.getElementById('total-subtotal');
  var totalServicio = document.getElementById('total-servicio');
  var totalEstimado = document.getElementById('total-estimado');
  var stepSections = [document.getElementById('paso-barbero'), document.getElementById('paso-servicio'), document.getElementById('paso-datos')];
  var serviceFilter = 'all';

  // --- helpers ---
  function defaultBarberState() {
    return { lastNumber: 0, currentNumber: 0, currentName: '', currentLastName: '', currentPhone: '', currentService: '', currentDuration: 0, currentCode: '', currentStatus: '', servedCount: 0, waiting: [] };
  }
  function serviceDuration(service) {
    for (var i = 0; i < CONFIG.services.length; i++) {
      if (CONFIG.services[i].name === service) return toInt(CONFIG.services[i].duration) || 15;
    }
    for (var j = 0; j < serviceOptionBtns.length; j++) {
      if (serviceOptionBtns[j].dataset.service === service) return toInt(serviceOptionBtns[j].dataset.duration);
    }
    return 15;
  }
  function money(value) { return '$' + toInt(value).toLocaleString('es-CO'); }
  function nextBarberNumber(s, b) {
    var next = (toInt(b.lastNumber) || 0) + 1;
    b.lastNumber = next;
    s.lastNumber = Math.max(toInt(s.lastNumber), next);
    return next;
  }
  function toInt(v) { var n = Number(v); return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0; }
  function cleanCode(v) { return String(v || '').trim().toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 24); }
  function cleanPhone(v) {
    var digits = String(v || '').replace(/\D/g, '');
    if (!digits) return '';
    if (digits.indexOf('57') === 0 && digits.length > 10) digits = digits.slice(2);
    if (digits.length > 10) digits = digits.slice(-10);
    return '+57' + digits;
  }
  function isValidCoPhone(v) { return /^\+57\d{10}$/.test(String(v || '')); }
  function fullName(name, lastName) { return (String(name || '').trim() + ' ' + String(lastName || '').trim()).trim(); }
  function getBarber(id) { for (var i = 0; i < BARBERS.length; i++) if (BARBERS[i].id === id) return BARBERS[i]; return null; }
  function getBarberState(id) { return (state.barbers && state.barbers[id]) ? normalizeBarber(state.barbers[id]) : defaultBarberState(); }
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
    base.currentDuration = toInt(b.currentDuration) || serviceDuration(base.currentService);
    base.currentCode = typeof b.currentCode === 'string' ? cleanCode(b.currentCode) : '';
    base.currentStatus = typeof b.currentStatus === 'string' ? b.currentStatus : '';
    base.approachAt = typeof b.approachAt === 'string' ? b.approachAt : '';
    base.servedCount = toInt(b.servedCount);
    base.waiting = Array.isArray(b.waiting) ? b.waiting.map(function (item) {
      return {
        number: toInt(item.number),
        name: typeof item.name === 'string' ? item.name : 'Cliente',
        lastName: typeof item.lastName === 'string' ? item.lastName : '',
        phone: typeof item.phone === 'string' ? item.phone : '',
        service: typeof item.service === 'string' ? item.service : '',
        duration: toInt(item.duration) || serviceDuration(item.service),
        code: typeof item.code === 'string' ? cleanCode(item.code) : '',
        confirmed: item.confirmed === true,
        confirmRequestedAt: typeof item.confirmRequestedAt === 'string' ? item.confirmRequestedAt : '',
        scheduledAt: typeof item.scheduledAt === 'string' ? item.scheduledAt : '',
        notes: typeof item.notes === 'string' ? item.notes : '',
        joinedAt: typeof item.joinedAt === 'string' ? item.joinedAt : ''
      };
    }).filter(function (item) { return item.number > 0; }) : [];
    base.lastNumber = Math.max(toInt(b.lastNumber), base.currentNumber, base.servedCount);
    for (var i = 0; i < base.waiting.length; i++) base.lastNumber = Math.max(base.lastNumber, base.waiting[i].number);
    return base;
  }
  function escapeInitial(name) { var n = (name || '').trim(); return n ? n.charAt(0).toUpperCase() : '?'; }

  function loadLocal() {
    try { var raw = localStorage.getItem(STORAGE_KEY); return raw ? normalizeState(JSON.parse(raw)) : { lastNumber: 0, barbers: {} }; }
    catch (e) { return { lastNumber: 0, barbers: {} }; }
  }
  function saveLocal(s) { localStorage.setItem(STORAGE_KEY, JSON.stringify(s)); }
  function getMyTurn() {
    try {
      var raw = localStorage.getItem(MY_TURN_KEY); if (!raw) return null;
      var p = JSON.parse(raw);
      if (!p || typeof p.number !== 'number' || !p.barberId) return null;
      p.code = cleanCode(p.code);
      p.lastName = typeof p.lastName === 'string' ? p.lastName : '';
      p.phone = typeof p.phone === 'string' ? p.phone : '';
      p.duration = toInt(p.duration) || serviceDuration(p.service);
      return p;
    } catch (e) { return null; }
  }
  function setMyTurn(info) {
    localStorage.setItem(MY_TURN_KEY, JSON.stringify(info));
    window.dispatchEvent(new CustomEvent('barberia-turno', { detail: info }));
  }
  function clearMyTurn() {
    localStorage.removeItem(MY_TURN_KEY);
    window.dispatchEvent(new CustomEvent('barberia-turno', { detail: null }));
  }
  function loadPendingRenewal() {
    try {
      var raw = localStorage.getItem(PENDING_RENEWAL_KEY);
      if (!raw) return null;
      var value = JSON.parse(raw);
      return value && value.code && value.phone ? value : null;
    } catch (e) { return null; }
  }
  function savePendingRenewal(value) {
    pendingRenewal = value;
    if (value) localStorage.setItem(PENDING_RENEWAL_KEY, JSON.stringify(value));
    else localStorage.removeItem(PENDING_RENEWAL_KEY);
  }
  function clearPendingRenewal() { savePendingRenewal(null); }

  function setBusy(btn, busy) {
    if (!btn) return;
    if (busy) { btn.setAttribute('aria-busy', 'true'); btn.disabled = true; }
    else { btn.removeAttribute('aria-busy'); btn.disabled = false; syncFormState(); }
  }

  function makeClientCode(barberId, number) {
    var prefix = String(barberId || 'TR').slice(0, 2).toUpperCase();
    var rand = Math.random().toString(36).toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4);
    while (rand.length < 4) rand += '0';
    return prefix + '-' + String(number) + '-' + rand;
  }

  // --- API ---
  async function apiGet(code) {
    var url = API_URL + (code ? '?code=' + encodeURIComponent(code) : '');
    var res = await fetch(url, { method: 'GET', headers: { 'Accept': 'application/json' }, cache: 'no-store' });
    if (!res.ok) throw new Error('API error');
    return normalizeState(await res.json());
  }
  async function apiPostRaw(payload) {
    var res = await fetch(API_URL, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' }, body: JSON.stringify(payload), cache: 'no-store' });
    var data = await res.json().catch(function () { return {}; });
    if (!res.ok) { var err = new Error(data && data.error ? data.error : 'No se pudo completar la acción.'); err.status = res.status; throw err; }
    return data;
  }
  async function apiPost(payload) { return normalizeState(await apiPostRaw(payload)); }
  async function loadConfig() {
    try {
      var res = await fetch('/api/config', { method: 'GET', headers: { 'Accept': 'application/json' }, cache: 'no-store' });
      if (!res.ok) throw new Error('config');
      var data = await res.json();
      if (!data || !Array.isArray(data.barbers) || !Array.isArray(data.services)) return;
      CONFIG = data;
      BARBERS = data.barbers.filter(function (b) { return b.active !== false; });
      applyLogo();
      renderServices();
      renderSchedule();
      showSpecialNotice();
    } catch (e) {
      renderServices();
      renderSchedule();
    }
  }

  var DAY_LABELS = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];
  var DAY_ORDER = [1, 2, 3, 4, 5, 6, 0];

  function scheduleDays() {
    return CONFIG.schedule && Array.isArray(CONFIG.schedule.days) ? CONFIG.schedule.days : [];
  }

  function scheduleEntry(day) {
    var days = scheduleDays();
    for (var i = 0; i < days.length; i++) {
      if (days[i] && Number(days[i].day) === day) return days[i];
    }
    return null;
  }

  function timeToMinutes(value) {
    var parts = String(value || '').split(':');
    var h = Number(parts[0]);
    var m = Number(parts[1]);
    if (!Number.isFinite(h) || !Number.isFinite(m)) return 0;
    return h * 60 + m;
  }

  function businessParts(value) {
    var date = value instanceof Date ? value : new Date(value || Date.now());
    if (Number.isNaN(date.getTime())) return { day: 0, minutes: 0, dateKey: '' };
    var parts = new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/Bogota', weekday: 'short', year: 'numeric', month: '2-digit',
      day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false
    }).formatToParts(date);
    var get = function (type) {
      var found = parts.filter(function (part) { return part.type === type; })[0];
      return found ? found.value : '';
    };
    var weekdays = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
    var hour = Number(get('hour'));
    if (hour === 24) hour = 0;
    return {
      day: weekdays[get('weekday')],
      minutes: hour * 60 + Number(get('minute')),
      dateKey: get('year') + '-' + get('month') + '-' + get('day')
    };
  }

  function minutesUntilClose() {
    var now = businessParts(new Date());
    var entry = scheduleEntry(now.day);
    if (!entry) return Infinity;
    if (entry.closed) return 0;
    var open = timeToMinutes(entry.open);
    var close = timeToMinutes(entry.close);
    if (open === close) return 0;
    if (open < close) return now.minutes < open ? close - open : (now.minutes < close ? close - now.minutes : 0);
    if (now.minutes >= open) return close + 1440 - now.minutes;
    if (now.minutes < close) return close - now.minutes;
    return 0;
  }

  function isOpenNow() {
    var now = businessParts(new Date());
    var entry = scheduleEntry(now.day);
    if (!entry || entry.closed) return false;
    var open = timeToMinutes(entry.open);
    var close = timeToMinutes(entry.close);
    if (open === close) return false;
    // La disponibilidad solo se muestra dentro del horario real de atención.
    // También contempla jornadas que terminan después de medianoche.
    if (close > open) return now.minutes >= open && now.minutes < close;
    return now.minutes >= open || now.minutes < close;
  }

  function serviceTooLong(duration) {
    var now = businessParts(new Date());
    var entry = scheduleEntry(now.day);
    var nowMinutes = now.minutes;

    // Si estamos después de medianoche y la jornada anterior sigue abierta,
    // usar el horario del día operativo anterior, igual que la API.
    var previousDay = (now.day + 6) % 7;
    var previousEntry = scheduleEntry(previousDay);
    if (previousEntry && !previousEntry.closed) {
      var previousOpen = timeToMinutes(previousEntry.open);
      var previousClose = timeToMinutes(previousEntry.close);
      if (previousClose < previousOpen && now.minutes < previousClose) {
        entry = previousEntry;
        nowMinutes += 1440;
      }
    }

    if (!entry || entry.closed) return true;
    var open = timeToMinutes(entry.open);
    var close = timeToMinutes(entry.close);
    if (open === close) return true;
    if (close < open) close += 1440;

    // Debe existir al menos un inicio posible y el servicio completo debe
    // terminar antes o exactamente a la hora de cierre. La API aplica el mismo
    // margen de llegada de 5 minutos al generar los horarios.
    var minutes = Math.max(5, Number(duration) || 15);
    var earliest = Math.max(open, Math.ceil(nowMinutes + 5));
    return earliest + minutes > close;
  }

  // Bloqueos de hoy del barbero, unidos y ordenados por hora de inicio.
  function barberBlocksToday(barberId) {
    if (!barberId) return [];
    var now = businessParts(new Date());
    var blocks = (Array.isArray(UNAVAILABILITY) ? UNAVAILABILITY : []).filter(function (entry) {
      if (!entry || entry.barberId !== barberId) return false;
      return entry.date ? entry.date === now.dateKey : Number(entry.day) === now.day;
    }).map(function (entry) {
      return { start: timeToMinutes(entry.start), end: timeToMinutes(entry.end) };
    }).sort(function (a, b) { return a.start - b.start; });
    var merged = [];
    blocks.forEach(function (block) {
      var last = merged[merged.length - 1];
      if (last && block.start <= last.end) last.end = Math.max(last.end, block.end);
      else merged.push({ start: block.start, end: block.end });
    });
    return merged;
  }

  // Estado del barbero ahora mismo: bloqueado hasta cierta hora o minutos libres antes de su próximo bloqueo.
  function barberWindow(barberId) {
    var now = businessParts(new Date());
    var blocks = barberBlocksToday(barberId);
    var info = { blocked: false, availableAt: null, freeMinutes: null, nextBlockAt: null };
    for (var i = 0; i < blocks.length; i++) {
      var block = blocks[i];
      if (now.minutes >= block.start && now.minutes < block.end) {
        info.blocked = true;
        info.availableAt = block.end;
        return info;
      }
      if (block.start > now.minutes) {
        info.freeMinutes = block.start - now.minutes;
        info.nextBlockAt = block.start;
        return info;
      }
    }
    return info;
  }

  function barberUnavailableNow(barberId) {
    return barberWindow(barberId).blocked;
  }

  function timeLabel12(value) {
    var parts = String(value || '').split(':');
    var h = Number(parts[0]);
    var m = Number(parts[1]);
    if (!isFinite(h) || !isFinite(m)) return String(value || '');
    var suffix = h >= 12 ? 'p. m.' : 'a. m.';
    var h12 = h % 12 || 12;
    return h12 + ':' + (m < 10 ? '0' : '') + m + ' ' + suffix;
  }

  function minutesToLabel(minutes) {
    var total = Number(minutes);
    if (!isFinite(total) || total < 0) return '';
    var h = Math.floor(total / 60) % 24;
    var m = total % 60;
    return timeLabel12((h < 10 ? '0' : '') + h + ':' + (m < 10 ? '0' : '') + m);
  }

  function barberAvailabilityText(barberId) {
    var info = barberWindow(barberId);
    if (!info.blocked || info.availableAt === null) return '';
    if (info.availableAt >= 23 * 60 + 59) return 'hasta mañana';
    return 'hasta las ' + minutesToLabel(info.availableAt);
  }

  // El servicio no cabe antes del próximo bloqueo del barbero.
  function serviceBlockedByBarber(duration) {
    if (!selectedBarberId) return false;
    var info = barberWindow(selectedBarberId);
    if (info.blocked) return true;
    return info.freeMinutes !== null && Number(duration || 15) > info.freeMinutes;
  }

  async function loadUnavailability() {
    try {
      var res = await fetch('/api/unavailability', { headers: { 'Accept': 'application/json' }, cache: 'no-store' });
      if (!res.ok) return;
      var data = await res.json();
      UNAVAILABILITY = Array.isArray(data.entries) ? data.entries : [];
    } catch (e) { /* se conserva la última copia */ }
  }

  function joinDayNames(names) {
    if (!names.length) return '';
    if (names.length === 1) return names[0];
    if (names.length === 2) return names[0] + ' y ' + names[1];
    return names.slice(0, -1).join(', ') + ' y ' + names[names.length - 1];
  }

  function scheduleDaysLabel(days) {
    var names = days.map(function (d) { return DAY_LABELS[d]; });
    if (names.length <= 2) return joinDayNames(names);
    var contiguous = true;
    for (var i = 1; i < days.length; i++) {
      if (DAY_ORDER.indexOf(days[i]) !== DAY_ORDER.indexOf(days[i - 1]) + 1) { contiguous = false; break; }
    }
    return contiguous ? names[0] + ' a ' + names[names.length - 1] : joinDayNames(names);
  }

  function renderSchedule() {
    var el = document.getElementById('hero-schedule');
    if (!el) return;
    if (!scheduleDays().length) { el.hidden = true; return; }
    var groups = [];
    DAY_ORDER.forEach(function (day) {
      var entry = scheduleEntry(day);
      if (!entry) return;
      var key = entry.closed ? 'closed' : (entry.open + '-' + entry.close);
      var last = groups[groups.length - 1];
      if (last && last.key === key) last.days.push(day);
      else groups.push({ key: key, days: [day], entry: entry });
    });
    var open = isOpenNow();
    el.textContent = '';
    el.classList.toggle('is-closed', !open);

    var title = document.createElement('p');
    title.className = 'hero-schedule-title';
    var icon = document.createElement('span');
    icon.className = 'hero-schedule-icon';
    icon.setAttribute('aria-hidden', 'true');
    icon.innerHTML = '<svg viewBox="0 0 20 20" width="16" height="16" fill="none"><circle cx="10" cy="10" r="7" stroke="currentColor" stroke-width="1.5"/><path d="M10 6v4.5l3 1.7" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>';
    var titleText = document.createElement('span');
    titleText.textContent = 'Horario de atención';
    var status = document.createElement('span');
    status.className = 'hero-schedule-status';
    status.textContent = open ? 'Abierto ahora' : 'Cerrado ahora';
    title.appendChild(icon);
    title.appendChild(titleText);
    title.appendChild(status);

    var list = document.createElement('ul');
    list.className = 'hero-schedule-list';
    groups.forEach(function (group) {
      var li = document.createElement('li');
      var days = document.createElement('span');
      days.className = 'hero-schedule-days';
      days.textContent = scheduleDaysLabel(group.days);
      var hours = document.createElement('span');
      hours.className = 'hero-schedule-hours';
      hours.textContent = group.entry.closed ? 'Cerrado' : timeLabel12(group.entry.open) + ' – ' + timeLabel12(group.entry.close);
      li.appendChild(days);
      li.appendChild(hours);
      list.appendChild(li);
    });

    el.appendChild(title);
    el.appendChild(list);
    el.hidden = false;
  }

  function dateKey(value) {
    return businessParts(value).dateKey;
  }

  function specialRule() {
    var rules = Array.isArray(CONFIG.specialDates) ? CONFIG.specialDates : [];
    var key = dateKey(new Date());
    return rules.filter(function (item) { return item && item.date === key; })[0] || null;
  }

  function specialPercent() {
    var rule = specialRule();
    return rule ? Math.min(Number(rule.percent) || 0, 200) : 0;
  }

  function showSpecialNotice() {
    if (specialShown || !specialModal) return;
    var rule = specialRule();
    var percent = rule ? Math.min(Number(rule.percent) || 0, 200) : 0;
    if (!rule || !percent) return;
    specialShown = true;
    var date = new Date(rule.date + 'T00:00:00');
    var formatted = Number.isNaN(date.getTime())
      ? rule.date
      : new Intl.DateTimeFormat('es-CO', { weekday: 'long', day: '2-digit', month: 'long', year: 'numeric', timeZone: 'America/Bogota' }).format(date);
    if (specialMessage) {
      specialMessage.textContent = 'Hoy es ' + formatted + (rule.label ? ' (' + rule.label + ')' : '') +
        '. Los precios de los cortes suben un ' + percent + '% por ser fecha especial.';
    }
    specialModal.hidden = false;
    if (specialClose) specialClose.focus();
  }

  function closeSpecialNotice() {
    if (specialModal) specialModal.hidden = true;
  }

  function effectivePrice(base) {
    return Math.round((Number(base) || 0) * (1 + specialPercent() / 100));
  }

  function applyLogo() {
    var logo = CONFIG.logo || 'logo.png';
    ['brand-logo', 'footer-logo'].forEach(function (className) {
      var images = document.querySelectorAll('.' + className);
      for (var i = 0; i < images.length; i++) images[i].src = logo;
    });
  }

  function renderServices() {
    if (!serviceOptionsWrap) return;
    var previous = serviceInput.value;
    serviceOptionsWrap.innerHTML = '';
    CONFIG.services.forEach(function (item) {
      var finalPrice = effectivePrice(item.price);
      // La API de horarios es la autoridad para decidir si el servicio cabe
      // antes del cierre; no bloquearlo con una estimación distinta en el navegador.
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'service-option';
      btn.dataset.service = item.name;
      btn.dataset.price = money(finalPrice);
      btn.dataset.duration = String(item.duration || 15);
      btn.setAttribute('role', 'radio');
      btn.setAttribute('aria-checked', 'false');
      btn.disabled = !selectedBarberId;
      btn.innerHTML =
        '<span class="service-option-main">' +
          '<span class="service-option-name">' + escapeHtml(item.name) + '</span>' +
          '<span class="service-option-desc">' + escapeHtml(item.description || '') + '</span>' +
        '</span>' +
        '<span class="service-option-meta">' +
          '<span class="service-option-time">' + (item.duration || 15) + ' min</span>' +
          '<span class="service-option-price">' + escapeHtml(money(finalPrice)) + '</span>' +
        '</span>';
      serviceOptionsWrap.appendChild(btn);
    });
    serviceOptionBtns = Array.prototype.slice.call(serviceOptionsWrap.querySelectorAll('.service-option'));
    setService(previous);
    applyServiceFilter();
  }

  async function fetchState(code) {
    var mine = getMyTurn();
    var own = code || (mine && mine.code) || '';
    try { state = await apiGet(own); return state; } catch (e) { state = loadLocal(); return state; }
  }
  async function joinQueue(barberId, name, lastName, phone, service, code, scheduledAt, replaceCode) {
    // El servidor confirma el guardado en KV y devuelve el turno exacto creado.
    // Nunca se inventa un turno local si el servidor no confirma la operación.
    var response = await apiPostRaw({
      action: 'join',
      barberId: barberId,
      name: name,
      lastName: lastName,
      phone: phone,
      service: service,
      duration: serviceDuration(service),
      code: code,
      scheduledAt: scheduledAt || '',
      replaceCode: replaceCode || ''
    });
    state = normalizeState(response && response.state ? response.state : response);
    saveLocal(state);
    var savedTurn = response && response.turn ? response.turn : null;
    var savedBarber = state.barbers && state.barbers[barberId];
    if (!savedTurn && savedBarber && Array.isArray(savedBarber.waiting)) {
      savedTurn = savedBarber.waiting.find(function (item) { return cleanCode(item.code) === cleanCode(code); }) || null;
    }
    if (!savedTurn && savedBarber && cleanCode(savedBarber.currentCode) === cleanCode(code) && savedBarber.currentNumber > 0) {
      savedTurn = {
        number: savedBarber.currentNumber,
        name: savedBarber.currentName,
        lastName: savedBarber.currentLastName,
        phone: savedBarber.currentPhone,
        service: savedBarber.currentService,
        duration: savedBarber.currentDuration,
        code: savedBarber.currentCode,
        joinedAt: new Date().toISOString()
      };
    }
    if (!savedTurn || !savedTurn.number || cleanCode(savedTurn.code) !== cleanCode(code)) {
      throw new Error('El servidor no confirmó los datos del turno. Actualiza los horarios e inténtalo nuevamente.');
    }
    // No aceptar como confirmada una reserva cuyo horario devuelto no coincide
    // con el que el cliente eligió. El servidor conserva la hora canónica.
    if (scheduledAt) {
      var requestedTime = Date.parse(scheduledAt);
      var savedTime = Date.parse(savedTurn.scheduledAt || '');
      if (!Number.isFinite(requestedTime) || !Number.isFinite(savedTime) || Math.abs(requestedTime - savedTime) >= 60000) {
        throw new Error('El servidor no confirmó la hora seleccionada. Actualiza los horarios antes de volver a intentarlo.');
      }
    }
    return { state: state, turn: savedTurn };
  }

  function removeTurnFromState(s, barberId, code) {
    var b = s.barbers[barberId] || defaultBarberState();
    var needle = cleanCode(code);
    for (var i = 0; i < b.waiting.length; i++) {
      if (cleanCode(b.waiting[i].code) === needle) return b.waiting.splice(i, 1)[0];
    }
    if (cleanCode(b.currentCode) === needle && b.currentNumber > 0) {
      var item = {
        number: b.currentNumber, name: b.currentName, lastName: b.currentLastName,
        phone: b.currentPhone, service: b.currentService, duration: b.currentDuration, code: b.currentCode
      };
      b.currentNumber = 0;
      b.currentName = '';
      b.currentLastName = '';
      b.currentPhone = '';
      b.currentService = '';
      b.currentCode = '';
      b.currentStatus = '';
      return item;
    }
    s.barbers[barberId] = b;
    return null;
  }

  async function cancelMyTurn() {
    var mine = getMyTurn();
    if (!mine) return;
    setBusy(btnCancelTurn, true);
    try {
      state = await apiPost({ action: 'cancel', barberId: mine.barberId, code: mine.code });
      saveLocal(state);
    } catch (e) {
      if (e && e.status === 409) { closeConfirm(); showExpiredNotice(); setBusy(btnCancelTurn, false); return; }
      if (e && e.status) { showConfirmError(e.message); setBusy(btnCancelTurn, false); return; }
      var local = loadLocal();
      if (!removeTurnFromState(local, mine.barberId, mine.code)) {
        showConfirmError('No se pudo cancelar el turno. Intenta de nuevo.');
        setBusy(btnCancelTurn, false);
        return;
      }
      state = local;
      saveLocal(local);
    }
    clearMyTurn();
    closeConfirm();
    setBusy(btnCancelTurn, false);
    selectedBarberId = '';
    barberSelect.value = '';
    clearServiceSelection();
    nameInput.value = '';
    lastNameInput.value = '';
    phoneInput.value = '';
    clearFieldErrors();
    render();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  async function reassignMyTurn() {
    var mine = getMyTurn();
    if (!mine) return;
    setBusy(btnReassignTurn, true);
    // El turno anterior sigue activo hasta confirmar la nueva reserva.
    savePendingRenewal({ code: mine.code, name: mine.name || '', lastName: mine.lastName || '', phone: mine.phone || '', provisionalCode: '' });
    clearMyTurn();
    form.reset();
    clearServiceSelection();
    selectedSlot = null;
    selectedDate = '';
    selectedBarberId = '';
    barberSelect.value = '';
    nameInput.value = mine.name || '';
    lastNameInput.value = mine.lastName || '';
    phoneInput.value = String(mine.phone || '').replace(/\D/g, '').replace(/^57(?=\d{10}$)/, '');
    clearFieldErrors();
    resetDataScroll();
    closeConfirm();
    render();
    showStep(1, false);
    await loadSlots();
    window.scrollTo({ top: 0, behavior: 'smooth' });
    setBusy(btnReassignTurn, false);
  }

  function showConfirmError(msg) {
    if (!confirmError) return;
    confirmError.textContent = msg;
    confirmError.hidden = false;
  }
  function openConfirm(opts) {
    if (!confirmModal) return;
    pendingConfirm = opts.onConfirm;
    confirmTitle.textContent = opts.title;
    confirmMessage.textContent = opts.message;
    confirmYes.textContent = opts.confirmLabel || 'Sí, continuar';
    confirmError.hidden = true;
    confirmModal.hidden = false;
    confirmNo.focus();
  }
  function closeConfirm() {
    if (!confirmModal) return;
    confirmModal.hidden = true;
    pendingConfirm = null;
    confirmError.hidden = true;
  }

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
  function showExpiredNotice() {
    openNotice('Ups', 'Ya no se puede realizar esta acción, ha pasado el tiempo.');
    fetchState().then(render).catch(function () {});
  }

  // --- render ---
  function renderBarberSelect() {
    var current = barberSelect.value || selectedBarberId;
    if (barberSelect.options.length !== BARBERS.length + 1) {
      barberSelect.innerHTML = '<option value="">Selecciona un barbero</option>';
      BARBERS.forEach(function (b) {
        var opt = document.createElement('option');
        opt.value = b.id; opt.textContent = b.name; opt.disabled = barberUnavailableNow(b.id); barberSelect.appendChild(opt);
      });
    }
    Array.prototype.forEach.call(barberSelect.options, function (opt) {
      if (opt.value) opt.disabled = barberUnavailableNow(opt.value);
    });
    barberSelect.value = current || '';
    barberSelect.disabled = false;
  }

  function renderBarberCards() {
    barberGrid.innerHTML = '';
    BARBERS.forEach(function (b) {
      var bs = getBarberState(b.id);
      var isBusy = bs.currentNumber > 0;
      var waiting = bs.waiting.length;
      var windowInfo = barberWindow(b.id);
      var closedNow = !isOpenNow();
      // Un bloqueo de indisponibilidad impide elegir al barbero durante ese intervalo.
      // Estar atendiendo un turno no equivale a una indisponibilidad programada.
      var available = !windowInfo.blocked;
      var availabilityText = windowInfo.blocked
        ? 'No disponible · ' + barberAvailabilityText(b.id)
        : (isBusy ? 'Ocupado ahora · horarios futuros'
          : (closedNow ? 'Reservas por horario' : 'Disponible'));
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'barber-card';
      btn.setAttribute('aria-pressed', selectedBarberId === b.id ? 'true' : 'false');
      btn.dataset.barberId = b.id;
      btn.setAttribute('aria-label', !available ? b.name + ', ' + availabilityText.toLowerCase() : (selectedBarberId === b.id ? 'Seleccionado: ' : 'Seleccionar a ') + b.name);

      var head = document.createElement('div');
      head.className = 'barber-card-head';

      var photoWrap = document.createElement('div');
      photoWrap.className = 'barber-photo-wrap';
      if (b.photo) {
        var img = document.createElement('img');
        img.className = 'barber-photo';
        img.src = b.photo; img.alt = 'Foto de ' + b.name; img.loading = 'lazy'; img.width = 56; img.height = 56;
        img.addEventListener('error', function () {
          img.style.display = 'none';
          var fb = document.createElement('div'); fb.className = 'barber-photo-fallback'; fb.textContent = escapeInitial(b.name);
          photoWrap.appendChild(fb);
        });
        photoWrap.appendChild(img);
      } else {
        var fallback = document.createElement('div');
        fallback.className = 'barber-photo-fallback';
        fallback.setAttribute('aria-hidden', 'true');
        fallback.textContent = escapeInitial(b.name);
        photoWrap.appendChild(fallback);
      }

      var infoWrap = document.createElement('div');
      infoWrap.style.minWidth = '0'; infoWrap.style.flex = '1';
      var name = document.createElement('p'); name.className = 'barber-name'; name.textContent = b.name;
      var role = document.createElement('p'); role.className = 'barber-role'; role.textContent = b.role;
      infoWrap.appendChild(name); infoWrap.appendChild(role);

      var mark = document.createElement('span');
      mark.className = 'barber-selected-mark'; mark.setAttribute('aria-hidden', 'true');
      mark.innerHTML = selectedBarberId === b.id ? '<svg viewBox="0 0 16 16" width="12" height="12" fill="none"><path d="M3 8.5 6.5 12 13 4.5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>' : '';

      head.appendChild(photoWrap); head.appendChild(infoWrap); head.appendChild(mark);

      btn.setAttribute('aria-disabled', available ? 'false' : 'true');
      btn.disabled = !available;
      if (!available) btn.classList.add('is-unavailable');
      var meta = document.createElement('div');
      meta.className = 'barber-meta';
      // El estado "Disponible" solo se comunica mientras el negocio está abierto.
      // Fuera del horario no se muestra ningún texto de disponibilidad.
      if (windowInfo.blocked) {
        meta.innerHTML = '<span class="barber-availability is-busy"><span class="avail-dot" aria-hidden="true"></span><span>' + escapeHtml(availabilityText) + '</span></span>';
      } else if (isOpenNow()) {
        meta.innerHTML = '<span class="barber-availability ' + (isBusy ? 'is-busy' : '') + '"><span class="avail-dot" aria-hidden="true"></span><span>' + (isBusy ? 'Ocupado ahora · horarios futuros' : 'Disponible') + '</span></span>';
      }

      btn.appendChild(head); btn.appendChild(meta);
      btn.addEventListener('click', function () {
        if (barberUnavailableNow(b.id)) return;
        selectBarber(b.id, true);
      });
      barberGrid.appendChild(btn);
    });
  }

  function renderSelectedMini() {
    var b = getBarber(selectedBarberId);
    if (!paso2Sub) return;
    if (!b) {
      paso2Sub.textContent = 'Primero selecciona un barbero.';
      return;
    }
    paso2Sub.textContent = 'Selecciona el servicio para ' + b.name + '.';
  }

  function renderSummary() {
    var b = getBarber(selectedBarberId);
    if (summaryBarber) summaryBarber.textContent = b ? b.name : '—';
    var price = '';
    for (var i = 0; i < serviceOptionBtns.length; i++) {
      if (serviceOptionBtns[i].dataset.service === serviceInput.value) { price = serviceOptionBtns[i].dataset.price || ''; break; }
    }
    var duration = serviceInput.value ? serviceDuration(serviceInput.value) : 0;
    if (summaryService) summaryService.textContent = serviceInput.value
      ? (serviceInput.value + (price ? ' (' + price + ' · ' + duration + ' min)' : ' (' + duration + ' min)') + (selectedSlot ? ' · ' + selectedSlot.day + ' ' + selectedSlot.label : ' · Selecciona una hora'))
      : '—';
    updateStepState();
  }

  function selectedServicePrice() {
    for (var i = 0; i < serviceOptionBtns.length; i++) {
      if (serviceOptionBtns[i].dataset.service === serviceInput.value) {
        return toInt(String(serviceOptionBtns[i].dataset.price || '').replace(/[^0-9]/g, ''));
      }
    }
    return 0;
  }

  function updateStepState() {
    if (barberNext) barberNext.disabled = !selectedBarberId;
    if (serviceNext) serviceNext.disabled = !serviceInput.value || !selectedSlot;
    var price = selectedServicePrice();
    if (serviceTotal) serviceTotal.textContent = serviceInput.value
      ? '1 servicio seleccionado · ' + money(price) + (selectedSlot ? ' · ' + selectedSlot.label : '')
      : 'Sin servicio seleccionado';
    if (totalSubtotal) totalSubtotal.textContent = money(price);
    if (totalServicio) totalServicio.textContent = money(price);
    if (totalEstimado) totalEstimado.textContent = money(price);
  }

  function addDaysKey(key, days) {
    var parts = key.split('-').map(Number);
    return dateKey(new Date(parts[0], parts[1] - 1, parts[2] + days));
  }

  function dayLabelFor(key) {
    if (key === dateKey(new Date())) return 'Hoy';
    var parts = key.split('-').map(Number);
    return new Date(parts[0], parts[1] - 1, parts[2]).toLocaleDateString('es-CO', { weekday: 'short', day: 'numeric' });
  }

  function buildDayChips() {
    if (!dayChips) return;
    selectedDate = dateKey(new Date());
    dayChips.innerHTML = '';
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'day-chip is-active';
    btn.dataset.date = selectedDate;
    btn.setAttribute('aria-pressed', 'true');
    dayChips.hidden = true;
    dayChips.setAttribute('aria-hidden', 'true');
  }

  function selectSlot(btn) {
    selectedSlot = {
      iso: btn.dataset.iso,
      label: btn.dataset.label,
      day: dayLabelFor(selectedDate),
      barberId: selectedBarberId,
      service: serviceInput.value,
      date: selectedDate
    };
    var options = slotGrid.querySelectorAll('.slot-option');
    for (var i = 0; i < options.length; i++) {
      var active = options[i] === btn;
      options[i].classList.toggle('is-selected', active);
      options[i].setAttribute('aria-checked', active ? 'true' : 'false');
    }
    if (slotError) slotError.textContent = '';
    renderSummary();
    syncFormState();
  }

  function loadSlots() {
    if (!slotGrid) return;
    var requestId = ++slotRequest;
    if (!selectedDate) selectedDate = dateKey(new Date());
    // Mantener la hora elegida al refrescar datos en segundo plano.
    var preservedSlot = selectedSlot &&
      selectedSlot.barberId === selectedBarberId &&
      selectedSlot.service === serviceInput.value &&
      selectedSlot.date === selectedDate
      ? selectedSlot : null;
    if (slotTitle) {
      var chosenDuration = serviceInput.value ? serviceDuration(serviceInput.value) : 0;
      slotTitle.textContent = chosenDuration ? 'Hora de tu turno · ' + chosenDuration + ' min' : 'Hora de tu turno';
    }
    slotGrid.innerHTML = '';
    if (slotError) slotError.textContent = '';
    if (!selectedBarberId || !serviceInput.value) {
      if (slotHint) slotHint.textContent = !selectedBarberId ? 'Primero elige un barbero.' : 'Elige un servicio para ver los horarios.';
      updateStepState();
      return;
    }
    if (slotHint) slotHint.textContent = 'Cargando horarios...';
    apiPostRaw({ action: 'slots', barberId: selectedBarberId, service: serviceInput.value, duration: serviceDuration(serviceInput.value), date: selectedDate, replaceCode: pendingRenewal ? pendingRenewal.code : '' })
      .then(function (data) {
        if (requestId !== slotRequest) return;
        // La API devuelve la fecha operativa; después de medianoche puede
        // seguir siendo el día anterior hasta la hora de cierre del negocio.
        if (data && /^\d{4}-\d{2}-\d{2}$/.test(data.date) && data.date !== selectedDate) {
          selectedDate = data.date;
        }
        var slots = (data && data.slots) || [];
        if (!slots.length) {
          if (slotHint) slotHint.textContent = 'No quedan horarios disponibles para hoy con este barbero y servicio.';
          updateStepState();
          return;
        }
        if (slotHint) slotHint.textContent = 'Elige la hora para ' + dayLabelFor(selectedDate) + '.';
        var restoredSelection = false;
        slots.forEach(function (slot) {
          var btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'slot-option';
          btn.setAttribute('role', 'radio');
          btn.setAttribute('aria-checked', 'false');
          btn.dataset.iso = slot.iso;
          btn.dataset.label = slot.label;
          btn.textContent = slot.label;
          btn.addEventListener('click', function () { selectSlot(btn); });
          slotGrid.appendChild(btn);
          if (preservedSlot && slot.iso === preservedSlot.iso) {
            selectSlot(btn);
            restoredSelection = true;
          }
        });
        if (preservedSlot && !restoredSelection) {
          selectedSlot = null;
          if (slotError) slotError.textContent = 'La hora que habías elegido ya no está disponible. Selecciona otra para continuar.';
        }
        updateStepState();
      })
      .catch(function () {
        if (requestId !== slotRequest) return;
        if (slotHint) slotHint.textContent = 'No se pudieron cargar los horarios.';
        updateStepState();
      });
  }

  function showStep(step, scroll) {
    for (var i = 0; i < stepSections.length; i++) {
      if (!stepSections[i]) continue;
      stepSections[i].hidden = (i + 1) !== step;
    }
    if (scroll === false) return;
    var target = stepSections[step - 1];
    if (!target) return;
    var top = target.getBoundingClientRect().top + window.scrollY - 90;
    window.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
  }

  function serviceCategory(name) {
    var n = String(name || '').toLowerCase();
    if (n.indexOf('barba') >= 0 && n.indexOf('corte') >= 0) return 'combo';
    if (n.indexOf('barba') >= 0) return 'barba';
    if (n.indexOf('ceja') >= 0 || n.indexOf('perfil') >= 0 || n.indexOf('tratamiento') >= 0 || n.indexOf('mascarilla') >= 0 || n.indexOf('facial') >= 0) return 'tratamiento';
    return 'corte';
  }

  function applyServiceFilter() {
    for (var i = 0; i < serviceOptionBtns.length; i++) {
      var btn = serviceOptionBtns[i];
      btn.hidden = serviceFilter !== 'all' && serviceCategory(btn.dataset.service) !== serviceFilter;
    }
  }

  function setService(value) {
    var nextService = value || '';
    var serviceChanged = serviceInput.value !== nextService;
    serviceInput.value = nextService;
    if (serviceChanged) selectedSlot = null;
    for (var i = 0; i < serviceOptionBtns.length; i++) {
      var btn = serviceOptionBtns[i];
      var selected = btn.dataset.service === serviceInput.value;
      btn.setAttribute('aria-checked', selected ? 'true' : 'false');
      btn.classList.toggle('is-selected', selected);
    }
    serviceError.textContent = '';
    renderSummary();
    syncFormState();
    // Refrescar disponibilidad siempre; loadSlots restaura la hora si sigue libre.
    loadSlots();
  }

  function clearServiceSelection() {
    serviceInput.value = '';
    for (var i = 0; i < serviceOptionBtns.length; i++) {
      serviceOptionBtns[i].setAttribute('aria-checked', 'false');
      serviceOptionBtns[i].classList.remove('is-selected');
    }
  }

  function syncFormState() {
    var hasBarber = !!selectedBarberId;
    var selectedBtn = null;
    for (var k = 0; k < serviceOptionBtns.length; k++) {
      if (serviceOptionBtns[k].dataset.service === serviceInput.value) { selectedBtn = serviceOptionBtns[k]; break; }
    }
    var hasService = !!serviceInput.value;
    var ready = hasBarber && hasService;
    for (var i = 0; i < serviceOptionBtns.length; i++) {
      serviceOptionBtns[i].disabled = !hasBarber;
    }
    nameInput.disabled = !ready;
    lastNameInput.disabled = !ready;
    phoneInput.disabled = !ready;
    submitBtn.disabled = isSubmitting;
  }

  function clearClientFields() {
    selectedBarberId = '';
    barberSelect.value = '';
    clearServiceSelection();
    nameInput.value = '';
    lastNameInput.value = '';
    phoneInput.value = '';
    resetDataScroll();
    clearFieldErrors();
  }

  function clearFieldErrors() {
    nameError.textContent = '';
    lastNameError.textContent = '';
    phoneError.textContent = '';
    barberError.textContent = '';
    serviceError.textContent = '';
    formError.textContent = '';
    nameInput.removeAttribute('aria-invalid');
    lastNameInput.removeAttribute('aria-invalid');
    phoneInput.removeAttribute('aria-invalid');
    barberSelect.removeAttribute('aria-invalid');
    serviceInput.removeAttribute('aria-invalid');
  }

  function renderMyTurn() {
    if (!ticketResult || !ticketEmpty) return;
    var mine = getMyTurn();
    if (!mine) {
      ticketResult.hidden = true;
      ticketEmpty.hidden = false;
      return;
    }
    var barber = getBarber(mine.barberId);
    var bs = getBarberState(mine.barberId);

    ticketEmpty.hidden = true;
    ticketResult.hidden = false;
    myNumberEl.textContent = String(mine.number);
    myCodeEl.textContent = mine.code || '—';

    if (myStatusEl) myStatusEl.className = 'ticket-status';
    if (myPositionEl) myPositionEl.textContent = '';

    var waitingIndex = -1;
    var waitingItem = null;
    for (var i = 0; i < bs.waiting.length; i++) {
      if (bs.waiting[i].number === mine.number) { waitingIndex = i; waitingItem = bs.waiting[i]; break; }
    }
    var activeTurn = waitingIndex >= 0 || bs.currentNumber === mine.number;
    // Solo se bloquea cuando ya es su turno en la silla; confirmado y esperando todavía puede cancelar o renovar.
    var inChairTurn = bs.currentNumber === mine.number &&
      (bs.currentStatus === 'atendiendo' || bs.currentStatus === 'acercandose');
    if (btnCancelTurn) btnCancelTurn.hidden = !activeTurn || inChairTurn;
    if (btnReassignTurn) btnReassignTurn.hidden = !activeTurn || inChairTurn;
    if (btnConfirmTurn) btnConfirmTurn.hidden = !activeTurn || !waitingItem || waitingItem.confirmed === true || !waitingItem.confirmRequestedAt;

    if (bs.currentNumber === mine.number) {
      if (myStatusEl) myStatusEl.classList.add('is-ready');
      if (myStatusText) myStatusText.textContent = '¡Es tu turno! Pasa con ' + (barber ? barber.name : 'el barbero') + '.'; if (myPositionEl) myPositionEl.textContent = '¡Es tu turno! Pasa con ' + (barber ? barber.name : 'el barbero') + '.';
      announce('Es tu turno. Pasa con el barbero.');
    } else if (waitingIndex >= 0) {
      var ahead = waitingIndex;
      var aheadText = ahead === 0 ? 'Eres el siguiente. Prepárate.' : (ahead === 1 ? 'Hay 1 persona delante de ti.' : 'Hay ' + ahead + ' personas delante de ti.');
      if (myStatusText) myStatusText.textContent = waitingItem && waitingItem.confirmed ? 'Asistencia confirmada' : (waitingIndex === 0 ? 'Eres el siguiente' : 'Estás en la lista');
      if (myPositionEl) myPositionEl.textContent = aheadText;
    } else if (bs.lastNumber === 0 && bs.currentNumber === 0 && bs.waiting.length === 0 && bs.servedCount === 0) {
      if (myStatusText) myStatusText.textContent = 'La fila se reinició.';
      if (myPositionEl) myPositionEl.textContent = 'Si aún necesitas atención, saca un turno nuevo.';
    } else if (mine.number <= bs.lastNumber) {
      if (myStatusEl) myStatusEl.classList.add('is-done');
      if (myStatusText) myStatusText.textContent = 'Este turno ya fue finalizado.';
      if (myPositionEl) myPositionEl.textContent = 'Este turno ya fue finalizado. Gracias por tu visita.';
    } else {
      if (myStatusText) myStatusText.textContent = 'Tu turno ya no está en la fila.';
      if (myPositionEl) myPositionEl.textContent = 'Tu turno ya no está en la fila. Si aún necesitas atención, saca un turno nuevo.';
    }
  }

  function announce(msg) {
    // keep simple: no queue panel now
    lastAnnouncedKey = msg + '|' + selectedBarberId;
  }

  function scrollToStep(id) {
    var section = document.getElementById(id);
    if (!section || section.hidden) return;
    var top = section.getBoundingClientRect().top + window.scrollY - 90;
    window.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
  }

  function selectBarber(id, scroll) {
    if (barberUnavailableNow(id)) {
      renderBarberCards();
      return;
    }
    // Cada hora elegida pertenece al calendario del barbero que la ofreció.
    // Al cambiar de barbero se descarta para no trasladarla al otro calendario.
    if (selectedBarberId !== id) selectedSlot = null;
    selectedBarberId = id;
    barberSelect.value = id;
    clearFieldErrors();
    renderBarberCards();
    renderSelectedMini();
    renderSummary();
    syncFormState();
    renderMyTurn();
    loadSlots();
    if (scroll) scrollToStep('paso-servicio');
  }

  function findTurnByCode(code) {
    var needle = cleanCode(code);
    if (!needle) return null;
    for (var i = 0; i < BARBERS.length; i++) {
      var b = BARBERS[i];
      var bs = getBarberState(b.id);
      if (cleanCode(bs.currentCode) === needle && bs.currentNumber > 0) {
        return { type: 'current', barber: b, barberState: bs, number: bs.currentNumber, name: bs.currentName, lastName: bs.currentLastName, phone: bs.currentPhone, service: bs.currentService, duration: bs.currentDuration, code: bs.currentCode };
      }
      for (var j = 0; j < bs.waiting.length; j++) {
        var item = bs.waiting[j];
        if (cleanCode(item.code) === needle) {
          return { type: 'waiting', barber: b, barberState: bs, number: item.number, name: item.name, lastName: item.lastName, phone: item.phone, service: item.service, duration: item.duration, code: item.code, ahead: j, confirmed: item.confirmed === true, confirmRequestedAt: item.confirmRequestedAt || '', scheduledAt: item.scheduledAt || '' };
        }
      }
    }
    return null;
  }

  function renderLookupResult(code) {
    var result = findTurnByCode(code);
    lookupResult.hidden = false;
    if (!result) {
      lookupResultBody.innerHTML = '<p class="lookup-not-found">No se encontró un turno con el código <strong>' + escapeHtml(cleanCode(code)) + '</strong>. Verifica el código e intenta de nuevo.</p>';
      return;
    }
    var statusText = '';
    var statusClass = '';
    if (result.type === 'current') {
      statusText = '¡Es tu turno! Pasa con ' + escapeHtml(result.barber.name) + '.';
      statusClass = 'is-ready';
    } else {
      var ahead = result.ahead;
      statusText = ahead === 0 ? 'Eres el siguiente.' : (ahead === 1 ? 'Hay 1 persona delante de ti.' : 'Hay ' + ahead + ' personas delante de ti.');
    }
    var displayName = fullName(result.name, result.lastName) || result.name || 'Cliente';
    var scheduledAt = Date.parse(result.scheduledAt || '');
    var requestAt = Date.parse(result.confirmRequestedAt || '');
    var canConfirm = result.type === 'waiting' && !result.confirmed &&
      Number.isFinite(scheduledAt) && Number.isFinite(requestAt) &&
      Date.now() >= scheduledAt - 30 * 60000 && Date.now() < scheduledAt;
    var confirmationMarkup = result.type === 'waiting' && result.confirmed
      ? '<p class="ticket-status is-ready"><span>Asistencia confirmada.</span></p>'
      : (canConfirm
        ? '<button type="button" class="btn btn-primary btn-small" id="lookup-confirm-attendance" data-barber-id="' + escapeHtml(result.barber.id) + '" data-code="' + escapeHtml(result.code) + '">Confirmar mi asistencia</button>'
        : '');
    lookupResultBody.innerHTML =
      '<div class="lookup-found">' +
        '<div class="lookup-found-main">' +
          '<p class="ticket-number lookup-number"><span class="hash">#</span>' + result.number + '</p>' +
          '<p class="ticket-for">Con <span class="ticket-for-name">' + escapeHtml(result.barber.name) + '</span></p>' +
          '<p class="ticket-name">Nombre: ' + escapeHtml(displayName) + '</p>' +
          (result.phone ? '<p class="ticket-phone">WhatsApp: ' + escapeHtml(result.phone) + '</p>' : '') +
          (result.service ? '<p class="ticket-service">Servicio: ' + escapeHtml(result.service) + (result.duration ? ' · ' + result.duration + ' min' : '') + '</p>' : '') +
          '<div class="ticket-status ' + statusClass + '"><span>' + statusText + '</span></div>' +
        '</div>' +
        '<div class="lookup-found-code">' +
          '<p class="ticket-code-label">Código</p>' +
          '<p class="ticket-code">' + escapeHtml(result.code) + '</p>' +
          '<a class="btn btn-ghost btn-small" href="turno?code=' + encodeURIComponent(result.code) + '" target="_blank" rel="noopener">Abrir turno</a>' +
          confirmationMarkup +
        '</div>' +
      '</div>';
  }

  function escapeHtml(str) {
    return String(str || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  // --- events ---
  async function handleBookingSubmit(e) {
    if (e && typeof e.preventDefault === 'function') e.preventDefault();
    if (isSubmitting) return;
    clearFieldErrors();
    var bookingSlot = selectedSlot ? {
      iso: selectedSlot.iso,
      label: selectedSlot.label,
      barberId: selectedSlot.barberId,
      service: selectedSlot.service,
      date: selectedSlot.date
    } : null;
    var barberId = barberSelect.value;
    var name = nameInput.value.trim();
    var lastName = lastNameInput.value.trim();
    var phone = cleanPhone(phoneInput.value);
    var service = serviceInput.value;
    var ok = true;

    if (!barberId) {
      barberError.textContent = 'Selecciona un barbero (paso 1).';
      barberSelect.setAttribute('aria-invalid', 'true');
      ok = false;
    }
    if (!service) {
      serviceError.textContent = 'Selecciona un servicio (paso 2).';
      serviceInput.setAttribute('aria-invalid', 'true');
      if (ok) serviceInput.focus();
      ok = false;
    } else if (serviceTooLong(serviceDuration(service))) {
      serviceError.textContent = 'Ese servicio no alcanza antes del cierre. Elige uno más corto.';
      serviceInput.setAttribute('aria-invalid', 'true');
      if (ok) serviceInput.focus();
      ok = false;
    }
    if (!name) {
      nameError.textContent = 'Escribe tu nombre.';
      nameInput.setAttribute('aria-invalid', 'true');
      if (ok) nameInput.focus();
      ok = false;
    } else if (name.length < 2) {
      nameError.textContent = 'El nombre es muy corto.';
      nameInput.setAttribute('aria-invalid', 'true');
      if (ok) nameInput.focus();
      ok = false;
    }
    if (!lastName) {
      lastNameError.textContent = 'Escribe tu apellido.';
      lastNameInput.setAttribute('aria-invalid', 'true');
      if (ok) lastNameInput.focus();
      ok = false;
    } else if (lastName.length < 2) {
      lastNameError.textContent = 'El apellido es muy corto.';
      lastNameInput.setAttribute('aria-invalid', 'true');
      if (ok) lastNameInput.focus();
      ok = false;
    }
    if (!phone || !isValidCoPhone(phone)) {
      phoneError.textContent = 'Escribe un WhatsApp válido de 10 dígitos.';
      phoneInput.setAttribute('aria-invalid', 'true');
      if (ok) phoneInput.focus();
      ok = false;
    }
    if (service && (!bookingSlot || bookingSlot.barberId !== barberId || bookingSlot.service !== service || bookingSlot.date !== selectedDate)) {
      if (slotError) slotError.textContent = 'Elige nuevamente la hora de tu turno para este servicio.';
      selectedSlot = null;
      ok = false;
    }
    if (!ok) return;

    isSubmitting = true;
    setBusy(submitBtn, true);
    formError.textContent = '';

    try {
      // Revalidar contra el servidor justo antes de crear la reserva. Esto evita
      // confirmar con una selección antigua o con una hora que dejó de estar libre.
      var freshSlots = await apiPostRaw({
        action: 'slots', barberId: barberId, service: service, date: bookingSlot.date
      });
      var currentSlot = (freshSlots && Array.isArray(freshSlots.slots) ? freshSlots.slots : [])
        .find(function (slot) { return slot && slot.iso === bookingSlot.iso; });
      if (!currentSlot) {
        selectedSlot = null;
        if (slotError) slotError.textContent = 'Ese horario ya no está disponible. Selecciona una nueva hora antes de confirmar.';
        loadSlots();
        showStep(2);
        return;
      }
      var provisional = pendingRenewal && pendingRenewal.provisionalCode
        ? pendingRenewal.provisionalCode
        : makeClientCode(barberId, getBarberState(barberId).lastNumber + 1);
      if (pendingRenewal && !pendingRenewal.provisionalCode) {
        pendingRenewal.provisionalCode = provisional;
        savePendingRenewal(pendingRenewal);
      }
      var booking = await joinQueue(barberId, name, lastName, phone, service, provisional, currentSlot.iso, pendingRenewal ? pendingRenewal.code : '');
      var savedTurn = booking.turn;
      clearPendingRenewal();
      var myNumber = savedTurn.number;
      var myCode = savedTurn.code || provisional;
      var myPhone = savedTurn.phone || phone;
      setMyTurn({
        number: myNumber,
        name: savedTurn.name || name,
        lastName: savedTurn.lastName || lastName,
        phone: myPhone,
        service: savedTurn.service || service,
        duration: savedTurn.duration || serviceDuration(service),
        barberId: barberId,
        barberName: (getBarber(barberId) || {}).name || '',
        code: myCode,
        scheduledAt: savedTurn.scheduledAt || bookingSlot.iso,
        joinedAt: savedTurn.joinedAt || new Date().toISOString()
      });
      form.reset();
      clearServiceSelection();
      resetDataScroll();
      barberSelect.value = barberId;
      selectedBarberId = barberId;
      render();
      openNotice('Turno registrado con éxito', 'Tu turno #' + myNumber + ' quedó registrado. Código: ' + myCode + '.', startAnotherTurn);
      var ticketSection = document.getElementById('paso-ticket');
      if (ticketSection) { ticketSection.scrollIntoView({ behavior: 'smooth', block: 'start' }); }
    } catch (err) {
      formError.textContent = err && err.message ? err.message : 'No se pudo sacar el turno. Intenta de nuevo.';
    } finally {
      isSubmitting = false;
      setBusy(submitBtn, false);
    }
  }

  // Nunca permitir una navegación nativa del formulario: el flujo es SPA.
  if (form) {
    form.addEventListener('submit', function (e) { e.preventDefault(); }, true);
    form.addEventListener('submit', handleBookingSubmit);
  }
  if (submitBtn) {
    submitBtn.type = 'button';
    submitBtn.addEventListener('click', function (e) {
      e.preventDefault();
      handleBookingSubmit(e);
    });
  }

  if (serviceOptionsWrap) {
    serviceOptionsWrap.addEventListener('click', function (e) {
      var btn = e.target.closest ? e.target.closest('.service-option') : null;
      if (!btn || btn.disabled) return;
      setService(btn.dataset.service || '');
      scrollToStep('paso-servicio');
    });
  }

  function bindFilter(buttons, attr, onPick) {
    for (var i = 0; i < buttons.length; i++) {
      buttons[i].addEventListener('click', function () {
        for (var j = 0; j < buttons.length; j++) {
          var active = buttons[j] === this;
          buttons[j].classList.toggle('is-active', active);
          buttons[j].setAttribute('aria-pressed', active ? 'true' : 'false');
        }
        onPick(this.getAttribute(attr) || 'all');
      });
    }
  }
  bindFilter(document.querySelectorAll('[data-service-filter]'), 'data-service-filter', function (value) { serviceFilter = value; applyServiceFilter(); });
  buildDayChips();

  if (barberNext) barberNext.addEventListener('click', function () { if (selectedBarberId) showStep(2); });
  if (serviceBack) serviceBack.addEventListener('click', function () { showStep(1); });
  if (serviceNext) serviceNext.addEventListener('click', function () { if (serviceInput.value && selectedSlot) showStep(3); });
  if (dataBack) dataBack.addEventListener('click', function () { showStep(2); });
  if (summaryChange) summaryChange.addEventListener('click', function () { showStep(1); });
  nameInput.addEventListener('input', function () { nameError.textContent = ''; nameInput.removeAttribute('aria-invalid'); });
  lastNameInput.addEventListener('input', function () { lastNameError.textContent = ''; lastNameInput.removeAttribute('aria-invalid'); });
  phoneInput.addEventListener('input', function () {
    phoneError.textContent = ''; phoneInput.removeAttribute('aria-invalid');
    var digits = phoneInput.value.replace(/\D/g, '');
    if (digits.indexOf('57') === 0 && digits.length > 10) digits = digits.slice(2);
    phoneInput.value = digits.slice(0, 10);
  });
  // Al completar los datos, acercar el botón de confirmar sin que el cliente tenga que buscar.
  var dataComplete = false;
  function resetDataScroll() { dataComplete = false; }
  function maybeScrollToSubmit() {
    if (dataComplete) return;
    if (!nameInput.value.trim() || !lastNameInput.value.trim() || !isValidCoPhone(cleanPhone(phoneInput.value))) return;
    dataComplete = true;
    if (submitBtn) submitBtn.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }
  [nameInput, lastNameInput, phoneInput].forEach(function (el) { el.addEventListener('input', maybeScrollToSubmit); });
  barberSelect.addEventListener('change', function () {
    barberError.textContent = ''; barberSelect.removeAttribute('aria-invalid');
    if (barberSelect.value) selectBarber(barberSelect.value, false);
    else { selectedBarberId = ''; selectedSlot = null; loadSlots(); }
  });

  function startAnotherTurn() {
    clearPendingRenewal();
    var mine = getMyTurn();
    var keepBarber = mine ? mine.barberId : selectedBarberId;
    clearMyTurn();
    clearFieldErrors();
    form.reset();
    clearServiceSelection();
    resetDataScroll();
    if (keepBarber) { selectedBarberId = keepBarber; barberSelect.value = keepBarber; }
    else { selectedBarberId = ''; }
    render();
    showStep(1, false);
    loadSlots();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  if (btnAnother) btnAnother.addEventListener('click', startAnotherTurn);

  if (btnCancelTurn) {
    btnCancelTurn.addEventListener('click', function () {
      var mine = getMyTurn();
      if (!mine) return;
      openConfirm({
        title: '¿Cancelar tu turno?',
        message: 'Tu turno se quitará de la fila. Si aún necesitas atención, saca uno nuevo desde el paso 1.',
        confirmLabel: 'Sí, cancelar',
        onConfirm: cancelMyTurn
      });
    });
  }
  if (btnConfirmTurn) {
    btnConfirmTurn.addEventListener('click', async function () {
      var mine = getMyTurn();
      if (!mine) return;
      setBusy(btnConfirmTurn, true);
      try {
        state = await apiPost({ action: 'confirm', barberId: mine.barberId, code: mine.code });
        saveLocal(state);
        render();
      } catch (e) {
        if (formError) formError.textContent = e && e.message ? e.message : 'No se pudo confirmar la asistencia.';
      } finally { setBusy(btnConfirmTurn, false); }
    });
  }
  if (btnReassignTurn) {
    btnReassignTurn.addEventListener('click', function () {
      var mine = getMyTurn();
      if (!mine) return;
      openConfirm({
        title: '¿Renovar tu turno?',
        message: 'Volverás a elegir barbero, servicio y horario. Tu turno actual seguirá activo hasta que confirmes la nueva reserva.',
        confirmLabel: 'Sí, renovar',
        onConfirm: reassignMyTurn
      });
    });
  }
  if (confirmYes) confirmYes.addEventListener('click', function () { if (pendingConfirm) pendingConfirm(); });
  if (confirmNo) confirmNo.addEventListener('click', closeConfirm);
  if (confirmModal) confirmModal.addEventListener('click', function (e) { if (e.target === confirmModal) closeConfirm(); });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && confirmModal && !confirmModal.hidden) closeConfirm();
    if (e.key === 'Escape' && specialModal && !specialModal.hidden) closeSpecialNotice();
    if (e.key === 'Escape' && noticeModal && !noticeModal.hidden) closeNotice();
  });
  if (specialClose) specialClose.addEventListener('click', closeSpecialNotice);
  if (specialModal) specialModal.addEventListener('click', function (e) { if (e.target === specialModal) closeSpecialNotice(); });
  if (noticeClose) noticeClose.addEventListener('click', closeNotice);
  if (noticeModal) noticeModal.addEventListener('click', function (e) { if (e.target === noticeModal) closeNotice(); });

  if (btnCopyCode) {
    btnCopyCode.addEventListener('click', async function () {
      var mine = getMyTurn();
      if (!mine || !mine.code) return;
      try {
        await navigator.clipboard.writeText(mine.code);
        btnCopyCode.textContent = 'Copiado';
        setTimeout(function () { btnCopyCode.textContent = 'Copiar código'; }, 1600);
      } catch (e) {
        lookupCodeInput.value = mine.code;
        btnCopyCode.textContent = 'Cópialo manualmente';
        setTimeout(function () { btnCopyCode.textContent = 'Copiar código'; }, 1600);
      }
    });
  }

  if (lookupForm) {
    lookupForm.addEventListener('submit', async function (e) {
      e.preventDefault();
      var code = cleanCode(lookupCodeInput.value);
      if (!code) { lookupCodeInput.focus(); return; }
      await fetchState(code);
      renderLookupResult(code);
      lookupResult.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  }
  if (lookupResultBody) {
    lookupResultBody.addEventListener('click', async function (e) {
      var button = e.target && e.target.closest ? e.target.closest('#lookup-confirm-attendance') : null;
      if (!button || button.disabled) return;
      var code = cleanCode(button.dataset.code);
      var barberId = button.dataset.barberId || '';
      if (!code || !barberId) return;
      button.disabled = true;
      button.textContent = 'Confirmando...';
      try {
        await apiPostRaw({ action: 'confirm', barberId: barberId, code: code });
        await fetchState(code);
        renderLookupResult(code);
      } catch (error) {
        button.disabled = false;
        button.textContent = 'Confirmar mi asistencia';
        var message = document.createElement('p');
        message.className = 'field-error';
        message.setAttribute('role', 'alert');
        message.textContent = error && error.message ? error.message : 'No se pudo confirmar la asistencia. Inténtalo nuevamente.';
        button.insertAdjacentElement('afterend', message);
      }
    });
  }
  if (lookupClose) {
    lookupClose.addEventListener('click', function () {
      lookupResult.hidden = true;
      lookupResultBody.innerHTML = '';
      lookupCodeInput.value = '';
    });
  }

  // Aviso de sin conexión.
  var offlineScreen = document.getElementById('offline-screen');
  function syncOffline() {
    if (!offlineScreen) return;
    offlineScreen.hidden = navigator.onLine !== false;
  }
  window.addEventListener('online', syncOffline);
  window.addEventListener('offline', syncOffline);
  var offlineRetry = document.getElementById('offline-retry');
  if (offlineRetry) {
    offlineRetry.addEventListener('click', function () {
      if (navigator.onLine !== false) syncOffline();
      else window.location.reload();
    });
  }
  syncOffline();

  function startPolling() {
    stopPolling();
    pollTimer = window.setInterval(async function () {
      if (document.hidden) return;
      try { await fetchState(); render(); } catch (e) {}
    }, POLL_MS);
    configPollTimer = window.setInterval(function () {
      if (document.hidden || isSubmitting) return;
      Promise.all([loadConfig(), loadUnavailability()]).then(render).catch(function () {});
    }, 15000);
  }
  function stopPolling() {
    if (pollTimer) { window.clearInterval(pollTimer); pollTimer = null; }
    if (configPollTimer) { window.clearInterval(configPollTimer); configPollTimer = null; }
  }
  document.addEventListener('visibilitychange', function () {
    if (document.hidden) { stopPolling(); }
    else {
      Promise.all([fetchState(), loadConfig(), loadUnavailability()]).then(render).catch(function () {});
      startPolling();
    }
  });

  function render() {
    var mine = getMyTurn();
    if (mine && attendedCleared !== mine.code) {
      var mineState = getBarberState(mine.barberId);
      var stillActive = mineState.currentNumber === mine.number || mineState.waiting.some(function (item) { return item.number === mine.number; });
      if (!stillActive && mineState.lastNumber >= mine.number) {
        attendedCleared = mine.code;
        clearClientFields();
      }
    }
    renderBarberSelect();
    renderBarberCards();
    renderSelectedMini();
    renderSummary();
    renderMyTurn();
    syncFormState();
  }

  async function init() {
    await Promise.all([loadConfig(), loadUnavailability()]);
    pendingRenewal = loadPendingRenewal();
    var mine = getMyTurn();
    if (pendingRenewal) {
      nameInput.value = pendingRenewal.name || '';
      lastNameInput.value = pendingRenewal.lastName || '';
      phoneInput.value = String(pendingRenewal.phone || '').replace(/\D/g, '').replace(/^57(?=\d{10}$)/, '');
      selectedBarberId = '';
      barberSelect.value = '';
      clearServiceSelection();
      selectedSlot = null;
      selectedDate = '';
      showStep(1, false);
    } else if (mine && mine.barberId && getBarber(mine.barberId)) {
      selectedBarberId = mine.barberId;
    }
    await fetchState();
    render();
    if (selectedBarberId) barberSelect.value = selectedBarberId;
    startPolling();
    if (window.turniqoLoader) window.turniqoLoader.hide();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();

