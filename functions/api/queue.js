/**
 * Cloudflare Pages Function: /api/queue
 * Cola de turnos por barbero (compartida con KV).
 * Binding KV: TURNOS_KV
 * Env opcional: ADMIN_PIN / AUTH_SECRET (para validar sesión del panel)
 */

import { verifySession } from '../auth-token.js';
import { readConfig } from '../config-store.js';
import { addStaffNotice, addStaffNotices, removeStaffNotices, listStaffNotices } from '../staff-notices.js';
import { businessDayKey, collectLeftovers, clearLeftovers } from '../queue-day.js';
import { recordTurn, readHistory, removeTurnHistory } from '../turn-history.js';
import { businessParts } from '../business-time.js';
import { readUnavailability } from '../unavailability-store.js';
import { notifyWhatsApp, sendWhatsAppMedia, turnQrUrl, turnJoinedMessage, turnBarberNewTurnMessage, turnCancelledMessage, turnRenewedMessage, turnApproachMessage, turnApproachNextMessage, turnCalledMessage, turnNoShowMessage, turnThanksMessage, loyaltyRewardMessage } from '../whatsapp.js';
import { addStaffEvent, readClientSubs, writeClientSubs, readStaffEvents, writeStaffEvents } from '../push-store.js';


const STATE_KEY = 'queue_state_v2';

// Las respuestas de la API nunca deben devolver la cola ni las ventas de otros barberos.
function scopeQueuePayload(value, session) {
  if (!value || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((item) => scopeQueuePayload(item, session));
  const result = { ...value };
  if (result.barbers && typeof result.barbers === 'object' && session.role === 'barbero') {
    const own = {};
    if (session.barberId && result.barbers[session.barberId]) own[session.barberId] = result.barbers[session.barberId];
    result.barbers = own;
    if (Array.isArray(result.sales)) result.sales = result.sales.filter((sale) => sale && sale.barberId === session.barberId);
  }
  for (const key of Object.keys(result)) {
    if (key !== 'barbers' && key !== 'sales') result[key] = scopeQueuePayload(result[key], session);
  }
  return result;
}

async function maybeSendLoyaltyReward(env, code, config) {
  if (!env.TURNOS_KV || !code) return;
  const history = await readHistory(env);
  const turn = history.find((item) => item && (item.code === code || item.id === code) && item.status === 'finalizado');
  if (!turn || !turn.barberId || !turn.phone || !turn.client) return;
  const digits = String(turn.phone).replace(/\D/g, '').slice(-10);
  const normalize = (value) => String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
  if (digits.length !== 10) return;
  const visits = history.filter((item) => item && item.status === 'finalizado' && item.barberId === turn.barberId && String(item.phone || '').replace(/\D/g, '').slice(-10) === digits && normalize(item.client) === normalize(turn.client)).length;
  const points = visits * 2;
  let loyaltyRules = [{ points: 20, discount: 20 }];
  try {
    const rawRules = await env.TURNOS_KV.get('business_loyalty_rules_v1');
    const parsedRules = rawRules ? JSON.parse(rawRules) : null;
    if (Array.isArray(parsedRules) && parsedRules.length) {
      const validRules = parsedRules.filter((rule) => Number.isInteger(Number(rule.points)) && Number(rule.points) > 0 && Number.isInteger(Number(rule.discount)) && Number(rule.discount) >= 1 && Number(rule.discount) <= 100).sort((a, b) => Number(a.points) - Number(b.points));
      if (validRules.length) loyaltyRules = validRules;
    }
  } catch {}
  const identity = (turn.barberId + '_' + digits + '_' + normalize(turn.client)).replace(/[^a-z0-9_-]/g, '_').slice(0, 100);
  const prefix = 'loyalty_reward_' + identity + '_';
  const listed = await env.TURNOS_KV.list({ prefix });
  const existingRewards = [];
  for (const entry of (listed.keys || [])) {
    const raw = await env.TURNOS_KV.get(entry.name);
    if (!raw) continue;
    try {
      const reward = JSON.parse(raw);
      if (reward.barberId === turn.barberId && String(reward.phone || '').replace(/\D/g, '').slice(-10) === digits && normalize(reward.client) === normalize(turn.client)) {
        existingRewards.push({ key: entry.name, reward });
      }
    } catch {}
  }

  // Si WhatsApp falló al desbloquear una recompensa, reintentar en una finalización posterior.
  // No se consume en este mismo turno: el cliente debe conocer primero el beneficio.
  const failedReward = existingRewards
    .filter((entry) => !entry.reward.sent && entry.reward.status !== 'utilizada' &&
      Number(entry.reward.milestonePoints || entry.reward.pointsAtUnlock || entry.reward.points) <= points)
    .sort((a, b) => String(a.reward.createdAt || '').localeCompare(String(b.reward.createdAt || '')))[0];
  if (failedReward) {
    const barber = (config.barbers || []).find((item) => item.id === turn.barberId) || {};
    const retryResult = await notifyWhatsApp(env, turn.phone, loyaltyRewardMessage({
      name: turn.client,
      points: Number(failedReward.reward.milestonePoints || failedReward.reward.pointsAtUnlock || failedReward.reward.points),
      discount: Number(failedReward.reward.discount) || 20,
      businessName: config.businessName
    }), { type: 'loyalty_reward', barberId: turn.barberId, instance: barber.whatsappInstance || '' });
    failedReward.reward.sent = !!retryResult.ok;
    failedReward.reward.lastAttemptAt = new Date().toISOString();
    failedReward.reward.sendAttempts = (Number(failedReward.reward.sendAttempts) || 1) + 1;
    await env.TURNOS_KV.put(failedReward.key, JSON.stringify(failedReward.reward), { expirationTtl: 31536000 });
    return;
  }

  // El siguiente turno finalizado consume automáticamente una recompensa ya enviada.
  // No se consume una recompensa creada por la misma finalización (ni en reintentos).
  const pending = existingRewards
    .filter((entry) => entry.reward.status !== 'utilizada' && entry.reward.sent && entry.reward.createdByTurnCode !== code)
    .sort((a, b) => String(a.reward.createdAt || '').localeCompare(String(b.reward.createdAt || '')))[0];
  if (pending) {
    pending.reward.status = 'utilizada';
    pending.reward.usedAt = new Date().toISOString();
    pending.reward.usedBy = turn.barberName || 'Barbero';
    pending.reward.usedByTurnCode = code;
    await env.TURNOS_KV.put(pending.key, JSON.stringify(pending.reward), { expirationTtl: 31536000 });
  }

  // Cada umbral configurado habilita su recompensa. Si hay una pendiente, se espera
  // hasta que el cliente la use para habilitar el siguiente tramo.
  const hasPending = existingRewards.some((entry) => entry.reward.status !== 'utilizada');
  if (hasPending) return;
  const earnedMilestones = existingRewards.reduce((max, entry) => {
    const fromRecord = Number(entry.reward.milestonePoints || entry.reward.pointsAtUnlock) || 0;
    const fromKey = Number((entry.key.match(/_(\d+)$/) || [])[1]) || 0;
    return Math.max(max, fromRecord, fromKey);
  }, 0);
  let nextRule = loyaltyRules.find((rule) => Number(rule.points) > earnedMilestones && points >= Number(rule.points));
  let nextMilestone = nextRule ? Number(nextRule.points) : 0;
  if (!nextRule) {
    const firstRule = loyaltyRules[0];
    const recurringMilestone = earnedMilestones + Number(firstRule.points);
    if (points < recurringMilestone) return;
    nextRule = firstRule;
    nextMilestone = recurringMilestone;
  }
  const discount = Number(nextRule.discount);
  const rewardKey = prefix + nextMilestone;
  if (await env.TURNOS_KV.get(rewardKey)) return;
  const barber = (config.barbers || []).find((item) => item.id === turn.barberId) || {};
  const result = await notifyWhatsApp(env, turn.phone, loyaltyRewardMessage({ name: turn.client, points: nextMilestone, discount, businessName: config.businessName }), { type: 'loyalty_reward', barberId: turn.barberId, instance: barber.whatsappInstance || '' });
  await env.TURNOS_KV.put(rewardKey, JSON.stringify({
    id: rewardKey, barberId: turn.barberId, barberName: barber.name || turn.barberName || '',
    client: turn.client, phone: turn.phone, pointsAtUnlock: nextMilestone, points: nextMilestone,
    milestonePoints: nextMilestone, discount, status: 'pendiente', sent: !!result.ok,
    createdAt: new Date().toISOString(), createdByTurnCode: code
  }), { expirationTtl: 31536000 });
}
const SERVICE_MINUTES = {
  'Corte': 20,
  'Corte + barba': 35,
  'Barba': 15,
  'Cejas / perfilado': 10
};

const DEFAULT_BARBER = () => ({
  lastNumber: 0,
  currentNumber: 0,
  currentName: '',
  currentLastName: '',
  currentPhone: '',
  currentService: '',
  currentDuration: 0,
  currentStartedAt: '',
  currentScheduledAt: '',
  currentCode: '',
  currentStatus: '',
  approachAt: '',
  servedCount: 0,
  waiting: [],
  noShowBlocks: []
});

const DEFAULT_STATE = {
  lastNumber: 0,
  barbers: {},
  sales: [],
  businessDay: ''
};

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store, no-cache, must-revalidate',
      'Pragma': 'no-cache'
    }
  });
}

function toInt(v) {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0;
}

function cleanName(name) {
  return String(name || '').replace(/\s+/g, ' ').trim().slice(0, 40);
}

function cleanId(id) {
  return String(id || '').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 40);
}

function serviceDuration(service, explicit, config) {
  const n = toInt(explicit);
  if (n > 0) return Math.min(n, 180);
  const configured = config && Array.isArray(config.services)
    ? config.services.find((item) => item && item.name === String(service || '').trim())
    : null;
  if (configured) return serviceDuration(configured.name, configured.duration);
  return SERVICE_MINUTES[String(service || '').trim()] || 15;
}

/** Minutos estimados hasta atender al turno en la posición indicada. */
function estimatedWaitMinutes(barber, waitingIndex) {
  if (!barber) return 0;
  let ms = 0;
  if (barber.currentNumber > 0) {
    const duration = serviceDuration(barber.currentService, barber.currentDuration) * 60000;
    const started = Date.parse(barber.currentStartedAt || '');
    const elapsed = Number.isFinite(started) ? Math.max(0, Date.now() - started) : 0;
    ms += Math.max(0, duration - elapsed);
  }
  const waiting = Array.isArray(barber.waiting) ? barber.waiting : [];
  for (let i = 0; i < waitingIndex; i++) {
    ms += serviceDuration(waiting[i] && waiting[i].service, waiting[i] && waiting[i].duration) * 60000;
  }
  return Math.ceil(ms / 60000);
}

/** Hora del negocio (12 h) que resulta de sumar minutos al momento actual. */
function attentionTimeLabel(minutes) {
  const parts = businessParts(new Date(Date.now() + Math.max(0, Number(minutes) || 0) * 60000));
  let hour = Math.floor(parts.minutes / 60);
  const suffix = hour >= 12 ? 'p. m.' : 'a. m.';
  hour = hour % 12 || 12;
  return hour + ':' + String(parts.minutes % 60).padStart(2, '0') + ' ' + suffix;
}

/** Convierte una hora local del negocio (minutos desde medianoche) a ISO UTC. */
function businessIso(dateKey, minutes) {
  const parts = String(dateKey || '').split('-').map((value) => Number(value));
  if (parts.length !== 3 || !parts[0]) return '';
  const dayOffset = Math.floor(minutes / 1440);
  const rest = ((minutes % 1440) + 1440) % 1440;
  const date = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2] + dayOffset, Math.floor(rest / 60) + 5, rest % 60));
  return date.toISOString();
}

function timeLabel12(minutes) {
  const h = Math.floor(minutes / 60) % 24;
  const m = minutes % 60;
  const h12 = h % 12 || 12;
  return h12 + ':' + String(m).padStart(2, '0') + (h >= 12 ? ' p. m.' : ' a. m.');
}

function shiftDateKey(dateKey, days) {
  const parts = String(dateKey || '').split('-').map(Number);
  if (parts.length !== 3 || !parts[0]) return '';
  const date = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2] + Number(days || 0)));
  return date.getUTCFullYear() + '-' + String(date.getUTCMonth() + 1).padStart(2, '0') + '-' + String(date.getUTCDate()).padStart(2, '0');
}

function scheduleForDate(config, dateKey) {
  const todayKey = businessParts().dateKey;
  const key = String(dateKey || todayKey);
  const parts = businessParts(new Date(key + 'T12:00:00Z'));
  const activeSchedule = (config && config.schedule) || {};
  const days = Array.isArray(activeSchedule.days) ? activeSchedule.days : [];
  const entry = days.find((item) => Number(item.day) === parts.day);
  if (!entry || entry.closed) return null;
  const open = timeToMinutes(entry.open);
  const closeAt = timeToMinutes(entry.close);
  if (closeAt === open) return null;
  // Si el cierre es después de medianoche, se expresa como minutos del día
  // siguiente para que los turnos puedan terminar hasta esa hora.
  const close = closeAt < open ? closeAt + 1440 : closeAt;
  const isToday = key === todayKey;
  const currentMinutes = businessParts().minutes;
  const isOvernightContinuation = close > 1440 && shiftDateKey(key, 1) === todayKey && currentMinutes < closeAt;
  // Antes de abrir se muestran los horarios desde la apertura.
  // Durante una jornada abierta se parte de la hora actual.
  // Si ya pasó el cierre de hoy, se bloquean todos los horarios restantes.
  // La continuación después de medianoche pertenece al día operativo anterior.
  let nowMinutes = 0;
  if (isToday && currentMinutes >= open && currentMinutes < closeAt && close > 1440) {
    nowMinutes = currentMinutes;
  } else if (isToday && close > 1440 && currentMinutes >= closeAt && currentMinutes < open) {
    nowMinutes = close;
  } else if (isToday && close <= 1440 && currentMinutes >= close) {
    nowMinutes = close;
  } else if (isToday && currentMinutes >= open && currentMinutes < close) {
    nowMinutes = currentMinutes;
  } else if (isOvernightContinuation && close > 1440 && currentMinutes < closeAt) {
    nowMinutes = currentMinutes + 1440;
  }
  return { open, close, nowMinutes, dateKey: key, closeAt };
}

function businessDateForTimestamp(config, timestamp) {
  const parts = businessParts(new Date(timestamp));
  const sameDay = scheduleForDate(config, parts.dateKey);
  if (sameDay && parts.minutes >= sameDay.open && parts.minutes < sameDay.close) return parts.dateKey;
  const previousKey = shiftDateKey(parts.dateKey, -1);
  const previous = scheduleForDate(config, previousKey);
  const previousMinutes = parts.minutes + 1440;
  if (previous && previous.close > 1440 && previousMinutes >= previous.open && previousMinutes < previous.close) return previousKey;
  return parts.dateKey;
}

function minutesOnBusinessDate(timestamp, dateKey, config) {
  const parts = businessParts(new Date(timestamp));
  if (parts.dateKey === String(dateKey)) return parts.minutes;
  if (parts.dateKey === shiftDateKey(dateKey, 1)) {
    const schedule = scheduleForDate(config, dateKey);
    if (schedule && schedule.close > 1440) return parts.minutes + 1440;
  }
  return null;
}

function barberBusyRanges(barber, dateKey, config, excludedCode) {
  const ranges = [];
  if (!barber) return ranges;
  const excluded = cleanCode(excludedCode);
  if (barber.currentNumber > 0 && (!excluded || cleanCode(barber.currentCode) !== excluded)) {
    // La hora real solo reemplaza la reservada cuando el servicio ya está
    // marcado como atendiendo. Llamar/promover un turno no inicia su duración.
    const started = barber.currentStatus === 'atendiendo'
      ? Date.parse(barber.currentStartedAt || '') : NaN;
    const scheduled = Date.parse(barber.currentScheduledAt || '');
    const start = Number.isFinite(started)
      ? minutesOnBusinessDate(started, dateKey, config)
      : (Number.isFinite(scheduled)
        ? minutesOnBusinessDate(scheduled, dateKey, config)
        : (String(dateKey) === businessParts().dateKey ? businessParts().minutes : null));
    if (start !== null) ranges.push({ start, end: start + serviceDuration(barber.currentService, barber.currentDuration, config) });
  }
  (barber.waiting || []).forEach((item) => {
    if (excluded && cleanCode(item.code) === excluded) return;
    const at = Date.parse(item.scheduledAt || '');
    if (!Number.isFinite(at)) return;
    const start = minutesOnBusinessDate(at, dateKey, config);
    if (start === null) return;
    ranges.push({ start, end: start + serviceDuration(item.service, item.duration, config) });
  });
  // Un no-show conserva ocupado el horario original; solo se libera si se elimina el turno.
  (barber.noShowBlocks || []).forEach((item) => {
    const at = Date.parse(item.scheduledAt || '');
    if (!Number.isFinite(at)) return;
    const start = minutesOnBusinessDate(at, dateKey, config);
    if (start === null) return;
    ranges.push({ start, end: start + serviceDuration(item.service, item.duration, config) });
  });
  return ranges;
}

/** Horarios libres de una fecha para un barbero y una duración. */
async function historyBusyRanges(env, barberId, dateKey, config, excludedCode) {
  // El historial es una segunda fuente de reservas: evita que una cita desaparezca
  // del calendario si la cola se lee desde una réplica KV todavía desactualizada.
  const inactive = new Set(['cancelado', 'cancelada', 'renovado', 'finalizado']);
  const history = await readHistory(env);
  const excluded = cleanCode(excludedCode);
  return history.filter((item) => {
    if (!item || (excluded && cleanCode(item.code || item.id) === excluded) || item.barberId !== barberId || !item.scheduledAt || inactive.has(String(item.status || '').toLowerCase())) return false;
    const at = Date.parse(item.scheduledAt);
    return Number.isFinite(at) && businessDateForTimestamp(config, at) === String(dateKey);
  }).map((item) => {
    const at = Date.parse(item.scheduledAt);
    const start = minutesOnBusinessDate(at, dateKey, config);
    if (start === null) return null;
    return { start, end: start + serviceDuration(item.service, item.duration, config) };
  }).filter((range) => range && Number.isFinite(range.start) && Number.isFinite(range.end));
}

function availableSlots(barber, duration, config, dateKey, additionalBusy, excludedCode) {
  const key = String(dateKey || businessParts().dateKey);
  const schedule = scheduleForDate(config, key);
  const minutes = Math.max(5, toInt(duration) || 15);
  if (!schedule) return [];
  const busy = barberBusyRanges(barber, key, config, excludedCode).concat(Array.isArray(additionalBusy) ? additionalBusy : []);
  // Cada opción avanza según la duración del servicio seleccionado.
  // Si el barbero está libre ahora, se exige una anticipación de 5 minutos.
  // Si está atendiendo un servicio que cubre el momento actual, el siguiente
  // turno puede comenzar 1 minuto después de que ese servicio termine.
  const now = schedule.nowMinutes;
  const active = busy.filter((range) => range.start <= now && range.end > now);
  const earliest = active.length
    ? Math.max(schedule.open, Math.max(...active.map((range) => range.end)) + 1)
    : Math.max(schedule.open, Math.ceil(now + 5));
  const slots = [];
  let start = earliest;
  while (start + minutes <= schedule.close) {
    const end = start + minutes;
    const conflicts = busy.filter((range) => start < range.end && end > range.start);
    if (conflicts.length) {
      // Mantener un minuto entre servicios ya reservados y el siguiente.
      const busyUntil = Math.max(...conflicts.map((range) => range.end));
      start = Math.max(start + 1, busyUntil + 1);
      continue;
    }
    slots.push({ minutes: start, label: timeLabel12(start), endLabel: timeLabel12(end), iso: businessIso(key, start) });
    start += minutes;
  }
  return slots;
}

function timeToMinutes(value) {
  const parts = String(value || '').split(':');
  const hours = Number(parts[0]);
  const minutes = Number(parts[1]);
  return Number.isFinite(hours) && Number.isFinite(minutes) ? hours * 60 + minutes : 0;
}

function minutesUntilClose(config, date) {
  const days = config && config.schedule && Array.isArray(config.schedule.days) ? config.schedule.days : [];
  const now = businessParts(date || new Date());
  const entry = days.find((item) => Number(item.day) === now.day);
  if (!entry) return Infinity;
  if (entry.closed) return 0;
  const open = timeToMinutes(entry.open);
  const close = timeToMinutes(entry.close);
  if (open === close) return 0;
  if (open < close) return now.minutes >= open && now.minutes < close ? close - now.minutes : 0;
  if (now.minutes >= open) return close + 1440 - now.minutes;
  if (now.minutes < close) return close - now.minutes;
  return 0;
}

function dateKey(value) {
  return businessParts(value || new Date()).dateKey;
}

function specialPercent(config, date) {
  const rules = config && Array.isArray(config.specialDates) ? config.specialDates : [];
  const key = dateKey(date || new Date());
  const rule = rules.find((item) => item && item.date === key);
  return rule ? Math.min(toInt(rule.percent), 200) : 0;
}

async function sendWhatsApp(context, env, to, message, meta) {
  if (!to || !message) return { ok: false, reason: 'empty' };
  const task = notifyWhatsApp(env, to, message, meta);
  if (context && typeof context.waitUntil === 'function') { context.waitUntil(task); return; }
  await task;
}

async function sendMedia(context, env, to, mediaUrl, caption) {
  if (!to || !mediaUrl) return;
  const task = sendWhatsAppMedia(env, to, mediaUrl, caption).catch(() => ({ ok: false }));
  if (context && typeof context.waitUntil === 'function') { context.waitUntil(task); return; }
  await task;
}

async function notifyApproach(context, env, barberId, config, turn) {
  if (!turn || !turn.phone) return;
  const barberMeta = (config.barbers || []).find((item) => item.id === barberId) || {};
  const name = String((turn.name || '') + ' ' + (turn.lastName || '')).trim();
  await sendWhatsApp(context, env, turn.phone, turnApproachNextMessage({
    name: name,
    businessName: config.businessName,
    address: config.address,
    barber: barberMeta.name || '',
    service: turn.service,
    number: turn.number,
    code: turn.code
  }), { type: 'approach', code: turn.code, instance: barberMeta.whatsappInstance || '' });
  await recordStaffEvent(env, {
    type: 'approach', barberId, code: turn.code, number: turn.number,
    name: name, service: turn.service, notifyStaff: false, notifyClient: true,
    message: 'Ya puedes acercarte a ' + (config.businessName || 'la barbería') + '.'
  });
  wakeNotifier(context, env);
}

async function notifyNextTurn(context, env, barberId, barber, config, excludeCode) {
  const next = barber && Array.isArray(barber.waiting) ? barber.waiting[0] : null;
  if (!next) return;
  if (excludeCode && cleanCode(next.code) === cleanCode(excludeCode)) return;
  await notifyApproach(context, env, barberId, config, next);
}

function promoteConfirmed(barber) {
  if (!barber || barber.currentNumber > 0) return null;
  const first = (barber.waiting || [])[0];
  if (!first || first.confirmed !== true) return null;
  const at = Date.parse(first.scheduledAt || '');
  if (Number.isFinite(at) && at > Date.now()) return null;
  barber.waiting.shift();
  barber.currentNumber = first.number;
  barber.currentName = first.name || '';
  barber.currentLastName = first.lastName || '';
  barber.currentPhone = first.phone || '';
  barber.currentService = first.service || '';
  barber.currentDuration = serviceDuration(first.service, first.duration);
  barber.currentStartedAt = '';
  barber.currentScheduledAt = first.scheduledAt || '';
  barber.currentCode = first.code || '';
  barber.currentStatus = 'acercandose';
  barber.approachAt = new Date().toISOString();
  return first;
}

function cleanService(service) {
  return String(service || '').replace(/\s+/g, ' ').trim().slice(0, 40);
}

function cleanNotes(value) {
  return String(value || '').replace(/\s+/g, ' ').trim().slice(0, 200);
}

function cleanCode(code) {
  return String(code || '').trim().toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 24);
}

function cleanPhone(phone) {
  let digits = String(phone || '').replace(/\D/g, '');
  if (!digits) return '';
  // quitar prefijo 57 si ya viene, para normalizar
  if (digits.startsWith('57') && digits.length > 10) digits = digits.slice(2);
  // quedarnos con los últimos 10 dígitos (móvil CO)
  if (digits.length > 10) digits = digits.slice(-10);
  return '+57' + digits;
}

function isValidCoPhone(phone) {
  return /^\+57\d{10}$/.test(String(phone || ''));
}

function makeCode(barberId, number) {
  const rand = Array.from(crypto.getRandomValues(new Uint8Array(4))).map((b) => b.toString(16).padStart(2, '0')).join('').toUpperCase();
  const prefix = (barberId || 'T').slice(0, 2).toUpperCase();
  return prefix + '-' + String(number) + '-' + rand;
}

async function codeAttemptsExceeded(env, request) {
  const ip = String(request.headers.get('cf-connecting-ip') || 'local').replace(/[^a-zA-Z0-9:._-]/g, '').slice(0, 60);
  const window = Math.floor(Date.now() / 600000);
  const key = 'rate_code_' + ip + '_' + window;
  const count = (Number(await env.TURNOS_KV.get(key)) || 0) + 1;
  await env.TURNOS_KV.put(key, String(count), { expirationTtl: 1200 });
  return count > 10;
}

function normalizeBarber(b) {
  const base = DEFAULT_BARBER();
  if (!b || typeof b !== 'object') return base;
  base.currentNumber = toInt(b.currentNumber);
  base.currentName = typeof b.currentName === 'string' ? b.currentName.slice(0, 60) : '';
  base.currentLastName = typeof b.currentLastName === 'string' ? b.currentLastName.slice(0, 60) : '';
  base.currentPhone = typeof b.currentPhone === 'string' ? b.currentPhone.slice(0, 20) : '';
  base.currentService = typeof b.currentService === 'string' ? b.currentService.slice(0, 60) : '';
  base.currentDuration = toInt(b.currentDuration);
  base.currentStartedAt = typeof b.currentStartedAt === 'string' ? b.currentStartedAt : '';
  base.currentScheduledAt = typeof b.currentScheduledAt === 'string' ? b.currentScheduledAt : '';
  base.currentCode = typeof b.currentCode === 'string' ? cleanCode(b.currentCode) : '';
  base.currentStatus = typeof b.currentStatus === 'string' ? b.currentStatus.slice(0, 20) : '';
  base.approachAt = typeof b.approachAt === 'string' ? b.approachAt : '';
  base.servedCount = toInt(b.servedCount);
  base.noShowBlocks = Array.isArray(b.noShowBlocks) ? b.noShowBlocks.slice(-1000).map((item) => ({
    code: cleanCode(item && item.code),
    scheduledAt: typeof (item && item.scheduledAt) === 'string' ? item.scheduledAt : '',
    service: typeof (item && item.service) === 'string' ? item.service.slice(0, 60) : '',
    duration: toInt(item && item.duration)
  })).filter((item) => item.scheduledAt) : [];
  base.waiting = Array.isArray(b.waiting)
    ? b.waiting.map((item) => ({
        number: toInt(item && item.number),
        name: typeof (item && item.name) === 'string' ? item.name.slice(0, 60) : 'Cliente',
        lastName: typeof (item && item.lastName) === 'string' ? item.lastName.slice(0, 60) : '',
        phone: typeof (item && item.phone) === 'string' ? item.phone.slice(0, 20) : '',
        service: typeof (item && item.service) === 'string' ? item.service.slice(0, 60) : '',
        duration: toInt(item && item.duration),
        code: typeof (item && item.code) === 'string' ? cleanCode(item.code) : '',
        confirmed: !!(item && item.confirmed === true),
        confirmRequestedAt: typeof (item && item.confirmRequestedAt) === 'string' ? item.confirmRequestedAt : '',
        scheduledAt: typeof (item && item.scheduledAt) === 'string' ? item.scheduledAt : '',
        notes: typeof (item && item.notes) === 'string' ? item.notes.slice(0, 200) : '',
        joinedAt: typeof (item && item.joinedAt) === 'string' ? item.joinedAt : ''
      })).filter((item) => item.number > 0)
    : [];
  base.lastNumber = Math.max(toInt(b.lastNumber), base.currentNumber, base.servedCount);
  for (const item of base.waiting) base.lastNumber = Math.max(base.lastNumber, item.number);
  return base;
}

function normalizeState(s) {
  const base = { lastNumber: 0, barbers: {}, sales: [], businessDay: '' };
  if (!s || typeof s !== 'object') return base;
  base.lastNumber = toInt(s.lastNumber);
  base.businessDay = typeof s.businessDay === 'string' ? s.businessDay.slice(0, 10) : '';
  base.sales = Array.isArray(s.sales) ? s.sales.slice(0, 5000).map((item) => ({
    id: typeof (item && item.id) === 'string' ? item.id.slice(0, 40) : '',
    barberId: cleanId(item && item.barberId),
    barberName: typeof (item && item.barberName) === 'string' ? item.barberName.slice(0, 60) : '',
    service: typeof (item && item.service) === 'string' ? item.service.slice(0, 60) : '',
    price: toInt(item && item.price),
    duration: toInt(item && item.duration),
    number: toInt(item && item.number),
    code: cleanCode(item && item.code),
    client: typeof (item && item.client) === 'string' ? item.client.slice(0, 80) : '',
    at: typeof (item && item.at) === 'string' ? item.at : ''
  })).filter((item) => item.price >= 0) : [];
  if (s.barbers && typeof s.barbers === 'object') {
    for (const [k, v] of Object.entries(s.barbers)) {
      const id = cleanId(k);
      if (id) base.barbers[id] = normalizeBarber(v);
    }
  }
  // Migración suave desde v1 (estado global)
  if (!Object.keys(base.barbers).length && (toInt(s.currentNumber) > 0 || Array.isArray(s.waiting) || toInt(s.lastNumber) > 0)) {
    base.barbers['general'] = normalizeBarber({
      currentNumber: s.currentNumber,
      currentName: s.currentName,
      currentService: s.currentService,
      servedCount: s.servedCount,
      waiting: s.waiting
    });
    base.barbers['general'].lastNumber = Math.max(base.barbers['general'].lastNumber, toInt(s.lastNumber));
    base.lastNumber = toInt(s.lastNumber);
  }
  return base;
}

async function rolloverDay(env, state) {
  const config = await readConfig(env);
  const key = businessDayKey(new Date(), config);
  if (!state.businessDay) { state.businessDay = key; return state; }
  if (state.businessDay === key) return state;
  const leftovers = collectLeftovers(state, key, config);
  clearLeftovers(state, key, config);
  await env.TURNOS_KV.put(STATE_KEY, JSON.stringify(state));
  if (leftovers.length) {
    await addStaffNotices(env, leftovers.map((item) => ({
      type: 'noshow', actor: 'equipo', barberId: item.barberId,
      number: item.number, code: item.code, client: item.client, service: item.service
    })));
  }
  return state;
}

async function readState(env) {
  // Leer v2; si no existe, intentar migrar v1
  const raw = await env.TURNOS_KV.get(STATE_KEY);
  if (raw) {
    try { return await rolloverDay(env, normalizeState(JSON.parse(raw))); } catch { return await rolloverDay(env, { lastNumber: 0, barbers: {}, sales: [], businessDay: '' }); }
  }
  const legacy = await env.TURNOS_KV.get('queue_state');
  if (legacy) {
    try {
      const migrated = normalizeState(JSON.parse(legacy));
      await env.TURNOS_KV.put(STATE_KEY, JSON.stringify(migrated));
      return await rolloverDay(env, migrated);
    } catch { /* ignore */ }
  }
  return await rolloverDay(env, { lastNumber: 0, barbers: {}, sales: [], businessDay: '' });
}

async function writeState(env, state) {
  await env.TURNOS_KV.put(STATE_KEY, JSON.stringify(state));
}

function ensureBarber(state, barberId) {
  if (!state.barbers[barberId]) state.barbers[barberId] = DEFAULT_BARBER();
  return state.barbers[barberId];
}

// Cada barbero lleva su propia numeración; el global se mantiene solo para compatibilidad.
function nextBarberNumber(state, barber) {
  const next = (toInt(barber.lastNumber) || 0) + 1;
  barber.lastNumber = next;
  state.lastNumber = Math.max(toInt(state.lastNumber), next);
  return next;
}

// Quita un turno por código (en espera o siendo atendido) y devuelve sus datos.
function removeTurn(state, barberId, code) {
  const barber = state.barbers[barberId];
  if (!barber) return null;

  const index = barber.waiting.findIndex((item) => cleanCode(item.code) === code);
  if (index >= 0) return { item: barber.waiting.splice(index, 1)[0] };

  if (cleanCode(barber.currentCode) === code && barber.currentNumber > 0) {
    const item = {
      number: barber.currentNumber,
      name: barber.currentName,
      lastName: barber.currentLastName,
      phone: barber.currentPhone,
      service: barber.currentService,
      duration: barber.currentDuration,
      code: barber.currentCode,
      scheduledAt: barber.currentScheduledAt || '',
      joinedAt: ''
    };
    barber.currentNumber = 0;
    barber.currentName = '';
    barber.currentLastName = '';
    barber.currentPhone = '';
    barber.currentService = '';
    barber.currentDuration = 0;
    barber.currentStartedAt = '';
    barber.currentScheduledAt = '';
    barber.currentCode = '';
    barber.currentStatus = '';
    barber.approachAt = '';
    return { item };
  }
  return null;
}

// Deja un aviso para que el worker lo envíe al equipo (nuevo, cancelado o renovado).
async function recordStaffEvent(env, event) {
  await addStaffEvent(env, event);
}

function notifyBase(env) {
  return String(env.NOTIFY_WAKE_URL || '').replace(/\/wake\/?$/, '');
}

async function acquireQueueLock(env) {
  const base = notifyBase(env);
  const secret = String(env.NOTIFY_SECRET || '');
  if (!base || !secret) return '';
  const token = crypto.randomUUID();
  const deadline = Date.now() + 6000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(base + '/queue-lock', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + secret },
        body: JSON.stringify({ token: token, lease: 15000 })
      });
      if (res.ok) return token;
    } catch (e) { return ''; }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  return '';
}

async function releaseQueueLock(env, token) {
  if (!token) return;
  const base = notifyBase(env);
  const secret = String(env.NOTIFY_SECRET || '');
  if (!base || !secret) return;
  try {
    await fetch(base + '/queue-unlock', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + secret },
      body: JSON.stringify({ token: token })
    });
  } catch (e) { /* el candado vence solo */ }
}

// Pide el número al contador atómico del worker; si no está disponible, usa KV.
async function reserveTurnNumber(context, env, barberId, day, floor) {
  const wake = String(env.NOTIFY_WAKE_URL || '');
  const secret = String(env.NOTIFY_SECRET || '');
  if (!wake || !secret) return 0;
  const base = wake.replace(/\/wake\/?$/, '');
  try {
    const res = await fetch(base + '/next-number', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + secret },
      body: JSON.stringify({ barberId: barberId, day: day || '', floor: toInt(floor) })
    });
    if (!res.ok) return 0;
    const data = await res.json().catch(() => ({}));
    const number = toInt(data.number);
    return number > 0 ? number : 0;
  } catch (e) {
    return 0;
  }
}

// Despierta al worker para enviar el push de inmediato; si falla, el cron lo recoge.
function wakeNotifier(context, env) {
  const url = String(env.NOTIFY_WAKE_URL || '');
  const secret = String(env.NOTIFY_SECRET || '');
  if (!url || !secret) return;
  const task = fetch(url, {
    method: 'POST',
    headers: { 'Authorization': 'Bearer ' + secret }
  }).catch(() => {});
  if (context && typeof context.waitUntil === 'function') context.waitUntil(task);
}

function tokenFrom(request) {
  const header = String(request.headers.get('Authorization') || '');
  if (/^Bearer\s+/i.test(header)) return header.replace(/^Bearer\s+/i, '').trim();
  return new URL(request.url).searchParams.get('token') || '';
}

async function staffSession(token, env) {
  if (!token) return null;
  try { return await verifySession(String(token), String(env.AUTH_SECRET || env.ADMIN_PIN || '1234')); } catch { return null; }
}

async function requireAuth(body, env) {
  const token = String((body && body.token) || '');
  if (!token) return false;
  const secret = String(env.AUTH_SECRET || env.ADMIN_PIN || '1234');
  let session;
  try { session = await verifySession(token, secret); } catch { return false; }
  if (!session) return false;
  if (session.role === 'barbero' && cleanId(body && body.barberId) !== cleanId(session.barberId)) return false;
  return true;
}


/**
 * Finaliza automáticamente turnos con asistencia confirmada cuando termina
 * el bloque reservado (hora programada + duración). Es idempotente: nunca
 * duplica ventas y solo procesa turnos confirmados.
 */
async function autoCompleteConfirmedTurns(env, state) {
  const config = await readConfig(env);
  const history = await readHistory(env);
  const now = Date.now();
  let changed = false;
  const completed = [];

  async function finish(barberId, barber, item) {
    const code = cleanCode(item.code);
    if (!code) return;
    const prior = history.find((entry) =>
      cleanCode(entry.code || entry.id) === code && entry.barberId === barberId
    );
    const service = (config.services || []).find((entry) => entry.name === item.service);
    const scheduledAt = Date.parse(item.scheduledAt || (prior && prior.scheduledAt) || '');
    const priceDate = Number.isFinite(scheduledAt) ? new Date(scheduledAt) : new Date();
    const price = toInt(item.price) || toInt(prior && prior.price) ||
      (service ? Math.round(toInt(service.price) * (1 + specialPercent(config, priceDate) / 100)) : 0);
    const existing = (state.sales || []).find((sale) =>
      cleanCode(sale.code) === code && sale.barberId === barberId
    );
    if (!existing) {
      if (!Array.isArray(state.sales)) state.sales = [];
      const barberMeta = (config.barbers || []).find((entry) => entry.id === barberId) || {};
      state.sales.unshift({
        id: 's_auto_' + code,
        barberId,
        barberName: barberMeta.name || prior && prior.barberName || barberId,
        service: item.service || '',
        price,
        duration: serviceDuration(item.service, item.duration, config),
        number: toInt(item.number),
        code,
        client: String(item.client || item.name || 'Cliente').trim(),
        at: new Date().toISOString()
      });
      state.sales = state.sales.slice(0, 5000);
      barber.servedCount = toInt(barber.servedCount) + 1;
    }
    await recordTurn(env, {
      id: code, code, barberId, status: 'finalizado', price, by: 'sistema'
    });
    completed.push({ barberId, number: toInt(item.number), code, client: item.client || item.name || 'Cliente', service: item.service || '', price });
    changed = true;
  }

  for (const [barberId, barber] of Object.entries(state.barbers || {})) {
    if (!barber) continue;
    const waiting = Array.isArray(barber.waiting) ? barber.waiting : [];
    for (let index = waiting.length - 1; index >= 0; index--) {
      const item = waiting[index];
      if (!item || item.confirmed !== true) continue;
      const scheduled = Date.parse(item.scheduledAt || '');
      const duration = serviceDuration(item.service, item.duration, config);
      if (!Number.isFinite(scheduled) || now < scheduled + duration * 60000) continue;
      waiting.splice(index, 1);
      await finish(barberId, barber, {
        number: item.number, code: item.code, name: item.name,
        client: [item.name, item.lastName].filter(Boolean).join(' '),
        service: item.service, duration: item.duration, price: item.price,
        scheduledAt: item.scheduledAt
      });
    }

    if (toInt(barber.currentNumber) > 0 &&
        (barber.currentStatus === 'acercandose' || barber.currentStatus === 'atendiendo')) {
      const scheduled = Date.parse(barber.currentScheduledAt || '');
      const duration = serviceDuration(barber.currentService, barber.currentDuration, config);
      const started = Date.parse(barber.currentStartedAt || '');
      const dueFrom = Number.isFinite(started) ? Math.max(scheduled || started, started) : scheduled;
      if (Number.isFinite(dueFrom) && now >= dueFrom + duration * 60000) {
        await finish(barberId, barber, {
          number: barber.currentNumber, code: barber.currentCode,
          client: [barber.currentName, barber.currentLastName].filter(Boolean).join(' '),
          service: barber.currentService, duration: barber.currentDuration,
          phone: barber.currentPhone, scheduledAt: barber.currentScheduledAt
        });
        barber.currentNumber = 0;
        barber.currentName = '';
        barber.currentLastName = '';
        barber.currentPhone = '';
        barber.currentService = '';
        barber.currentDuration = 0;
        barber.currentStartedAt = '';
        barber.currentScheduledAt = '';
        barber.currentCode = '';
        barber.currentStatus = '';
        barber.approachAt = '';
      }
    }
  }

  if (changed) {
    await writeState(env, state);
    for (const item of completed) {
      try { await addStaffNotice(env, Object.assign({ type: 'done', actor: 'sistema' }, item)); } catch {}
      try { await maybeSendLoyaltyReward(env, item.code, config); } catch {}
    }
  }
  return changed;
}

export async function onRequestGet(context) {
  const { request, env } = context;
  if (!env.TURNOS_KV) return json({ error: 'Falta el binding TURNOS_KV.' }, 500);
  const session = await staffSession(tokenFrom(request), env);
  let state;
  if (session) {
    if (session.role === 'barbero' && !session.barberId) return json({ error: 'La cuenta de barbero no tiene un perfil asignado.' }, 403);
    const lock = await acquireQueueLock(env);
    try {
      state = await readState(env);
      await autoCompleteConfirmedTurns(env, state);
    } finally {
      await releaseQueueLock(env, lock);
    }
    return json(scopeQueuePayload(state, session), 200);
  }
  state = await readState(env);

  // Vista pública: sin ventas, teléfonos ni códigos de otros clientes.
  const code = cleanCode(new URL(request.url).searchParams.get('code'));
  const publicState = { lastNumber: state.lastNumber, businessDay: state.businessDay, sales: [], barbers: {} };
  Object.keys(state.barbers || {}).forEach((id) => {
    const barber = state.barbers[id];
    const mine = code && cleanCode(barber.currentCode) === code;
    const clean = {
      lastNumber: barber.lastNumber,
      currentNumber: barber.currentNumber,
      currentStatus: barber.currentStatus,
      currentService: barber.currentService,
      currentDuration: barber.currentDuration,
      currentStartedAt: barber.currentStartedAt,
      servedCount: barber.servedCount,
      waiting: (barber.waiting || []).map((item) => {
        const own = code && cleanCode(item.code) === code;
        return {
          number: item.number,
          name: item.name,
          lastName: own ? item.lastName : '',
          phone: own ? item.phone : '',
          service: item.service,
          duration: item.duration,
          code: own ? item.code : '',
          confirmed: item.confirmed === true,
          confirmRequestedAt: own ? (item.confirmRequestedAt || '') : '',
          scheduledAt: item.scheduledAt || '',
          joinedAt: item.joinedAt
        };
      })
    };
    if (mine) {
      clean.currentCode = barber.currentCode;
      clean.currentName = barber.currentName;
      clean.currentLastName = barber.currentLastName;
      clean.currentPhone = barber.currentPhone;
    }
    publicState.barbers[id] = clean;
  });
  return json(publicState, 200);
}

export async function onRequestPost(context) {
  const lock = await acquireQueueLock(context.env);
  try {
    const body = await context.request.clone().json().catch(() => ({}));
    const session = await staffSession(tokenFrom(context.request) || String(body.token || ''), context.env);
    if (session && session.role === 'barbero' && !session.barberId) {
      return json({ error: 'La cuenta de barbero no tiene un perfil asignado.' }, 403);
    }
    const response = await handleQueuePost(context);
    if (!session || session.role !== 'barbero') return response;
    const payload = await response.clone().json().catch(() => null);
    if (payload === null) return response;
    return json(scopeQueuePayload(payload, session), response.status);
  } finally {
    await releaseQueueLock(context.env, lock);
  }
}

async function handleQueuePost(context) {
  const { request, env } = context;
  if (!env.TURNOS_KV) return json({ error: 'Falta el binding TURNOS_KV.' }, 500);

  let body;
  try { body = await request.json(); } catch { return json({ error: 'Solicitud inválida.' }, 400); }

  const action = String((body && body.action) || '').trim();
  const barberId = cleanId(body && body.barberId);
  const state = await readState(env);

  // Horarios disponibles para una cita (público).
  if (action === 'slots') {
    if (!barberId) return json({ error: 'Selecciona un barbero.' }, 400);
    const staff = body.token ? await requireAuth(body, env) : false;
    const config = await readConfig(env);
    const service = cleanService(body.service);
    const configuredService = (config.services || []).find((item) => item && item.name === service) || {};
    const duration = serviceDuration(service, configuredService.duration, config);
    const barber = state.barbers[barberId] || null;
    const calendarToday = businessParts().dateKey;
    const currentBusinessDate = businessDateForTimestamp(config, Date.now());
    const requestedDate = /^\d{4}-\d{2}-\d{2}$/.test(String(body.date || '')) ? String(body.date) : calendarToday;
    if (!staff && requestedDate !== calendarToday && requestedDate !== currentBusinessDate) return json({ error: 'Solo puedes sacar turnos para hoy.' }, 400);
    if (staff && requestedDate < calendarToday) return json({ error: 'Esa fecha ya pasó. Elige otra.' }, 400);
    const date = staff ? requestedDate : currentBusinessDate;
    const replaceCode = cleanCode(body.replaceCode);
    const historicalBusy = await historyBusyRanges(env, barberId, date, config, replaceCode);
    const slots = availableSlots(barber, duration, config, date, historicalBusy, replaceCode);
    const day = businessParts(new Date(date + 'T12:00:00-05:00')).day;
    const schedule = scheduleForDate(config, date);
    const blocks = (await readUnavailability(env)).entries.filter((entry) => {
      if (entry.barberId !== barberId) return false;
      return entry.date ? (entry.date === date || entry.date === calendarToday) : Number(entry.day) === day;
    });
    const blockRange = (entry) => {
      let start = timeToMinutes(entry.start);
      let end = timeToMinutes(entry.end);
      if (schedule && schedule.close > 1440) {
        if (start < schedule.open) start += 1440;
        if (end < schedule.open || end <= start) end += 1440;
      } else if (end <= start) {
        end += 1440;
      }
      return { start, end };
    };
    const available = slots.filter((slot) => {
      const end = slot.minutes + duration;
      return !blocks.some((entry) => {
        const range = blockRange(entry);
        return slot.minutes < range.end && end > range.start;
      });
    });
    return json({ date, slots: available, duration }, 200);
  }

  if (action === 'join') {
    if (!barberId) return json({ error: 'Selecciona un barbero.' }, 400);
    const staff = body.token ? await requireAuth(body, env) : false;
    const name = cleanName(body.name);
    const lastName = cleanName(body.lastName);
    const phone = cleanPhone(body.phone);
    const service = cleanService(body.service);
    const config = await readConfig(env);
    if (!config.services.some((item) => item.name === service)) return json({ error: 'Ese servicio ya no está disponible.' }, 400);
    if (!name) return json({ error: 'Escribe tu nombre para sacar un turno.' }, 400);
    if (name.length < 2) return json({ error: 'El nombre es muy corto.' }, 400);
    if (!staff && !lastName) return json({ error: 'Escribe tu apellido.' }, 400);
    if (!staff && lastName.length < 2) return json({ error: 'El apellido es muy corto.' }, 400);
    if (!staff && (!phone || !isValidCoPhone(phone))) return json({ error: 'Escribe un WhatsApp válido (10 dígitos). Se guardará con +57.' }, 400);

    const configured = config.services.find((item) => item.name === service) || {};
    // Usar la duración oficial evita que una página desactualizada calcule otros horarios.
    const duration = serviceDuration(service, configured.duration, config);
    const requestedCode = cleanCode(body.code);
    if (requestedCode) {
      let existingTurn = null;
      let existingBarberId = '';
      let existingStatus = 'pendiente';
      Object.entries(state.barbers || {}).some(([ownerId, owner]) => {
        const waitingItem = (owner.waiting || []).find((item) => cleanCode(item.code) === requestedCode);
        if (waitingItem) {
          existingTurn = waitingItem;
          existingBarberId = ownerId;
          return true;
        }
        if (cleanCode(owner.currentCode) === requestedCode && owner.currentNumber > 0) {
          existingStatus = owner.currentStatus === 'atendiendo' ? 'atendiendo' : 'llamado';
          existingTurn = {
            number: owner.currentNumber,
            name: owner.currentName,
            lastName: owner.currentLastName,
            phone: owner.currentPhone,
            service: owner.currentService,
            duration: owner.currentDuration,
            code: owner.currentCode,
            scheduledAt: ''
          };
          existingBarberId = ownerId;
          return true;
        }
        return false;
      });
      if (existingTurn) {
        const ownerMeta = (config.barbers || []).find((item) => item.id === existingBarberId) || {};
        await recordTurn(env, {
          id: requestedCode, day: state.businessDay, barberId: existingBarberId,
          barberName: ownerMeta.name || '', number: existingTurn.number,
          code: requestedCode,
          client: String((existingTurn.name || '') + ' ' + (existingTurn.lastName || '')).trim(),
          phone: existingTurn.phone || '', service: existingTurn.service || '',
          duration: existingTurn.duration || duration,
          scheduledAt: existingTurn.scheduledAt || '',
          status: existingStatus, by: staff ? 'equipo' : 'cliente'
        });
        return json(Object.assign({}, state, { turn: existingTurn }), 200);
      }
    }

    const requestedAt = Date.parse(body.scheduledAt || '');
    if (!staff && !Number.isFinite(requestedAt)) return json({ error: 'Elige la hora de tu cita.' }, 400);

    const barber = ensureBarber(state, barberId);
    const slotDate = Number.isFinite(requestedAt) ? businessParts(new Date(requestedAt)).dateKey : '';
    const slotBusinessDate = Number.isFinite(requestedAt) ? businessDateForTimestamp(config, requestedAt) : '';
    if (!staff && slotBusinessDate !== businessDateForTimestamp(config, Date.now())) return json({ error: 'Solo puedes sacar turnos para hoy.' }, 400);
    if (staff && slotBusinessDate && slotBusinessDate < businessParts().dateKey) return json({ error: 'Esa fecha ya pasó. Elige otra.' }, 400);
    let slot = null;
    if (Number.isFinite(requestedAt)) {
      if (staff) {
        const schedule = scheduleForDate(config, slotBusinessDate);
        const startMinutes = minutesOnBusinessDate(requestedAt, slotBusinessDate, config);
        const endMinutes = startMinutes === null ? null : startMinutes + duration;
        // La validación del panel aplica el mismo horario extendido y la misma disponibilidad.
        const historicalBusy = await historyBusyRanges(env, barberId, slotBusinessDate, config, body.replaceCode);
        const clash = barberBusyRanges(barber, slotBusinessDate, config, body.replaceCode).concat(historicalBusy)
          .some((range) => startMinutes !== null && startMinutes < range.end && endMinutes > range.start);
        if (!schedule || startMinutes === null || startMinutes < schedule.open || endMinutes > schedule.close ||
            (slotBusinessDate === businessParts().dateKey && requestedAt < Date.now() - 60000) || clash)
          return json({ error: 'Esa hora no está disponible para el barbero o queda fuera del horario del negocio.' }, 409);
        slot = { minutes: startMinutes, label: timeLabel12(startMinutes), endLabel: timeLabel12(endMinutes), iso: new Date(requestedAt).toISOString() };
      } else {
        const historicalBusy = await historyBusyRanges(env, barberId, slotBusinessDate, config, body.replaceCode);
        slot = availableSlots(barber, duration, config, slotBusinessDate, historicalBusy, body.replaceCode)
          .find((item) => Math.abs(Date.parse(item.iso) - requestedAt) < 60000) || null;
      }
      if (!slot) return json({ error: 'Esa hora ya no está disponible. Elige otra hora.' }, 400);
      const blockDay = businessParts(new Date(slotBusinessDate + 'T12:00:00-05:00')).day;
      const blockSchedule = scheduleForDate(config, slotBusinessDate);
      const blocks = (await readUnavailability(env)).entries.filter((entry) => {
        if (entry.barberId !== barberId) return false;
        return entry.date ? (entry.date === slotBusinessDate || entry.date === slotDate) : Number(entry.day) === blockDay;
      });
      const startMinutes = slot.minutes, endMinutes = startMinutes + duration;
      const blocked = blocks.some((entry) => {
        let blockStart = timeToMinutes(entry.start);
        let blockEnd = timeToMinutes(entry.end);
        if (blockSchedule && blockSchedule.close > 1440) {
          if (blockStart < blockSchedule.open) blockStart += 1440;
          if (blockEnd < blockSchedule.open || blockEnd <= blockStart) blockEnd += 1440;
        } else if (blockEnd <= blockStart) {
          blockEnd += 1440;
        }
        return startMinutes < blockEnd && endMinutes > blockStart;
      });
      if (blocked) return json({ error: 'Ese horario no está disponible para este barbero. Elige otra hora.' }, 409);
    }
    const replaceCode = cleanCode(body.replaceCode);
    let replacedTurn = null;
    let replacedBarberId = '';
    let replacedPromoted = null;
    if (replaceCode) {
      let oldOwner = null;
      let oldItem = null;
      for (const [ownerId, owner] of Object.entries(state.barbers || {})) {
        const waitingItem = (owner.waiting || []).find((entry) => cleanCode(entry.code) === replaceCode);
        if (waitingItem) { oldOwner = owner; oldItem = waitingItem; replacedBarberId = ownerId; break; }
        if (cleanCode(owner.currentCode) === replaceCode && owner.currentNumber > 0) {
          oldOwner = owner;
          oldItem = { number: owner.currentNumber, name: owner.currentName, lastName: owner.currentLastName,
            phone: owner.currentPhone, service: owner.currentService, duration: owner.currentDuration,
            code: owner.currentCode, scheduledAt: owner.currentScheduledAt || '' };
          replacedBarberId = ownerId;
          break;
        }
      }
      if (!oldOwner || !oldItem) return json({ error: 'No encontramos el turno anterior. Actualiza la página e inténtalo de nuevo.' }, 409);
      if (cleanPhone(oldItem.phone) !== phone) return json({ error: 'Los datos del cliente no coinciden con el turno que intentas renovar.' }, 403);
      if (oldOwner.currentNumber > 0 && cleanCode(oldOwner.currentCode) === replaceCode &&
          (oldOwner.currentStatus === 'atendiendo' || oldOwner.currentStatus === 'acercandose')) {
        return json({ error: 'Tu turno ya está siendo atendido. No se puede renovar.' }, 409);
      }
      const removed = removeTurn(state, replacedBarberId, replaceCode);
      if (!removed) return json({ error: 'No se pudo liberar el turno anterior. Inténtalo nuevamente.' }, 409);
      replacedTurn = removed.item;
      replacedPromoted = promoteConfirmed(state.barbers[replacedBarberId]);
    }

    const reservedNumber = await reserveTurnNumber(context, env, barberId, state.businessDay, barber.lastNumber);
    const nextNumber = reservedNumber || nextBarberNumber(state, barber);
    if (reservedNumber) {
      barber.lastNumber = Math.max(toInt(barber.lastNumber), reservedNumber);
      state.lastNumber = Math.max(toInt(state.lastNumber), reservedNumber);
    }
    const code = requestedCode || makeCode(barberId, nextNumber);
    const turnDate = slotBusinessDate || state.businessDay;
    const turnPrice = Math.round(toInt(configured.price) * (1 + specialPercent(config, new Date(turnDate + 'T12:00:00-05:00')) / 100));
    const joinedItem = {
      number: nextNumber,
      name,
      lastName,
      phone,
      service,
      duration,
      price: turnPrice,
      code,
      confirmed: false,
      confirmRequestedAt: '',
      scheduledAt: slot ? slot.iso : '',
      notes: cleanNotes(body.notes),
      joinedAt: new Date().toISOString()
    };
    barber.waiting.push(joinedItem);
    barber.waiting.sort((a, b) => (Date.parse(a.scheduledAt || '') || 0) - (Date.parse(b.scheduledAt || '') || 0) || ((a.number || 0) - (b.number || 0)));
    // La escritura confirmada por KV es el punto de persistencia.
    // No hacer una lectura inmediata: Cloudflare KV es eventualmente consistente
    // y puede devolver brevemente una versión anterior aunque el put haya terminado.
    // El turno que acabamos de construir es la respuesta canónica de esta operación.
    await writeState(env, state);

    // La reserva ya está guardada. Los servicios externos y el historial no deben
    // convertir una reserva válida en un error de confirmación para el cliente.
    const fullClientName = String(name + ' ' + lastName).trim();
    if (replacedTurn) {
      try { await recordTurn(env, { id: replaceCode, status: 'renovado', by: staff ? 'equipo' : 'cliente' }); }
      catch (error) { console.error('JOIN_REPLACED_HISTORY_FAILED', replaceCode, error); }
    } else {
      try {
        await addStaffNotice(env, { type: 'join', actor: staff ? 'equipo' : 'cliente', barberId, number: nextNumber, code, client: fullClientName, service });
      } catch (error) { console.error('JOIN_STAFF_NOTICE_FAILED', code, error); }
      try {
        await recordStaffEvent(env, { type: 'join', barberId, number: nextNumber, code, name: fullClientName, service, notifyStaff: !staff, notifyClient: false });
      } catch (error) { console.error('JOIN_STAFF_EVENT_FAILED', code, error); }
    }
    try { wakeNotifier(context, env); }
    catch (error) { console.error('JOIN_NOTIFIER_WAKE_FAILED', code, error); }

    const joinBarber = (config.barbers || []).find((item) => item.id === barberId) || {};
    const joinInstance = joinBarber.whatsappInstance || '';
    try {
      await recordTurn(env, {
        id: code, day: slotBusinessDate || state.businessDay, barberId, barberName: joinBarber.name || '',
        number: nextNumber, code, client: fullClientName, phone,
        service, duration, price: turnPrice, scheduledAt: joinedItem.scheduledAt, status: 'pendiente', by: staff ? 'equipo' : 'cliente'
      });
    } catch (error) { console.error('JOIN_HISTORY_FAILED', code, error); }
    try {
      await sendWhatsApp(context, env, phone, turnJoinedMessage({
        name: fullClientName, number: nextNumber, businessName: config.businessName, service, code,
        slot: slot ? slot.label : '', slotEnd: slot ? slot.endLabel : '', duration, notes: joinedItem.notes,
        price: turnPrice
      }), { type: 'join', code, instance: joinInstance });
    } catch (error) { console.error('JOIN_WHATSAPP_FAILED', code, error); }
    if (replacedPromoted) {
      try { await notifyApproach(context, env, replacedBarberId, config, replacedPromoted); }
      catch (error) { console.error('JOIN_PROMOTED_NOTIFY_FAILED', code, error); }
    }

    return json(Object.assign({}, state, { turn: joinedItem }), 200);
  }

  // El cliente confirma que asistirá al turno.
  if (action === 'confirm') {
    if (!barberId) return json({ error: 'Falta el barbero.' }, 400);
    const code = cleanCode(body.code);
    if (!code) return json({ error: 'Falta el código del turno.' }, 400);
    const barber = ensureBarber(state, barberId);
    const config = await readConfig(env);
    const waiting = barber.waiting.find((item) => cleanCode(item.code) === code);
    let number = 0;
    let client = '';
    let service = '';
    let phone = '';
    let inChair = false;
    if (waiting) {
      if (waiting.confirmed === true) return json(state, 200);
      const scheduledAt = Date.parse(waiting.scheduledAt || '');
      const confirmRequestedAt = Date.parse(waiting.confirmRequestedAt || '');
      const now = Date.now();
      if (!Number.isFinite(scheduledAt) || !Number.isFinite(confirmRequestedAt) || now < scheduledAt - 30 * 60000 || now >= scheduledAt) {
        return json({ error: Number.isFinite(scheduledAt) && now > scheduledAt ? 'El tiempo para confirmar tu asistencia ya terminó.' : 'La confirmación estará disponible 30 minutos antes de tu cita.' }, 409);
      }
      waiting.confirmed = true;
      waiting.confirmedAt = new Date().toISOString();
      number = waiting.number;
      client = String((waiting.name || '') + ' ' + (waiting.lastName || '')).trim();
      service = waiting.service || '';
      phone = waiting.phone || '';
      // Si es el primero de la fila y no hay nadie en la silla, pasa de una vez a atendiendo.
      if (barber.waiting[0] === waiting && barber.currentNumber === 0 && scheduledAt <= now) {
        barber.waiting.shift();
        barber.currentNumber = waiting.number;
        barber.currentName = waiting.name || '';
        barber.currentLastName = waiting.lastName || '';
        barber.currentPhone = waiting.phone || '';
        barber.currentService = waiting.service || '';
        barber.currentDuration = serviceDuration(waiting.service, waiting.duration);
        barber.currentStartedAt = '';
        barber.currentScheduledAt = waiting.scheduledAt || '';
        barber.currentCode = waiting.code || '';
        barber.currentStatus = 'acercandose';
        barber.approachAt = new Date().toISOString();
        inChair = true;
      }
    } else if (cleanCode(barber.currentCode) === code && barber.currentNumber > 0) {
      return json({ error: 'La hora de tu turno ya llegó. Ya no puedes confirmar la asistencia.' }, 409);
    } else {
      if (await codeAttemptsExceeded(env, request)) return json({ error: 'Demasiados intentos. Espera unos minutos.' }, 429);
      return json({ error: 'No encontramos ese turno.' }, 404);
    }
    await writeState(env, state);
    wakeNotifier(context, env);
    // La confirmación del cliente solo genera un WhatsApp para el propio cliente.
    const barberMeta = (config.barbers || []).find((item) => item.id === barberId) || {};
    await sendWhatsApp(context, env, phone, turnApproachMessage({
      name: client,
      businessName: config.businessName,
      address: config.address,
      barber: barberMeta.name || '',
      service: service,
      number: number,
      code: code
    }), { type: 'approach', code, instance: barberMeta.whatsappInstance || '' });
    return json(state, 200);
  }

  // El cliente puede cancelar o mover su propio turno usando su código.
  if (action === 'cancel' || action === 'reassign') {
    if (!barberId) return json({ error: 'Falta el barbero.' }, 400);
    const staff = body.token ? await requireAuth(body, env) : false;
    const oldCode = cleanCode(body.code);
    const requestedNew = cleanCode(body.newCode);
    if (!oldCode) return json({ error: 'Falta el código del turno.' }, 400);

    const owner = state.barbers[barberId];
    const currentMatch = owner && cleanCode(owner.currentCode) === oldCode && owner.currentNumber > 0;
    // Ya es su turno cuando está en la silla (acercándose o siendo atendido).
    // Si solo está confirmado y esperando, todavía puede cancelar.
    const inChair = currentMatch && (owner.currentStatus === 'atendiendo' || owner.currentStatus === 'acercandose');
    if (!staff && inChair) {
      return json({ error: 'Ya es tu turno. Para cancelar, avisa al barbero.' }, 409);
    }

    const found = removeTurn(state, barberId, oldCode);
    if (!found) {
      if (action === 'reassign' && requestedNew) {
        let existing = null;
        for (const owner of Object.values(state.barbers || {})) {
          const item = (owner.waiting || []).find((turn) => cleanCode(turn.code) === requestedNew);
          if (item) { existing = item; break; }
        }
        if (existing) return json({ state, number: existing.number, code: requestedNew }, 200);
      }
      if (action === 'cancel') {
        const already = (state.sales || []).some((sale) => cleanCode(sale.code) === oldCode) ||
          (await listStaffNotices(env)).some((notice) => cleanCode(notice.code) === oldCode);
        if (already) return json(state, 200);
      }
      if (await codeAttemptsExceeded(env, request)) return json({ error: 'Demasiados intentos. Espera unos minutos.' }, 429);
      return json({ error: 'No encontramos ese turno.' }, 404);
    }
    const promoted = promoteConfirmed(state.barbers[barberId]);

    if (action === 'cancel') {
      await writeState(env, state);
      await recordTurn(env, { id: oldCode, status: 'cancelado', by: staff ? 'equipo' : 'cliente' });
      const client = String((found.item.name || '') + ' ' + (found.item.lastName || '')).trim();
      await addStaffNotice(env, { type: 'cancel', actor: staff ? 'equipo' : 'cliente', barberId, number: found.item.number, code: oldCode, client, phone: found.item.phone || '', service: found.item.service || '' });
      await recordStaffEvent(env, { type: 'cancel', barberId, number: found.item.number, code: oldCode, name: client, service: found.item.service || '', notifyStaff: true, notifyClient: !!staff });
      wakeNotifier(context, env);
      const cancelConfig = await readConfig(env);
      const cancelInstance = ((cancelConfig.barbers || []).find((item) => item.id === barberId) || {}).whatsappInstance || '';
      await sendWhatsApp(context, env, found.item.phone, turnCancelledMessage({ name: String((found.item.name || 'Cliente') + ' ' + (found.item.lastName || '')).trim(), number: found.item.number, businessName: cancelConfig.businessName }), { type: 'cancel', code: oldCode, instance: cancelInstance });
      if (promoted) await notifyApproach(context, env, barberId, cancelConfig, promoted);
      return json(state, 200);
    }

    const barber = ensureBarber(state, barberId);
    const reservedNumber = await reserveTurnNumber(context, env, barberId, state.businessDay, barber.lastNumber);
    const nextNumber = reservedNumber || nextBarberNumber(state, barber);
    if (reservedNumber) {
      barber.lastNumber = Math.max(toInt(barber.lastNumber), reservedNumber);
      state.lastNumber = Math.max(toInt(state.lastNumber), reservedNumber);
    }
    const newCode = requestedNew || makeCode(barberId, nextNumber);
    const item = found.item;
    barber.waiting.push({
      number: nextNumber,
      name: item.name || 'Cliente',
      lastName: item.lastName || '',
      phone: item.phone || '',
      service: item.service || '',
      duration: serviceDuration(item.service, body.duration || item.duration),
      code: newCode,
      joinedAt: new Date().toISOString()
    });
    await writeState(env, state);
    const renewClient = String((found.item.name || '') + ' ' + (found.item.lastName || '')).trim();
    await recordTurn(env, { id: oldCode, status: 'renovado', by: staff ? 'equipo' : 'cliente' });
    await recordTurn(env, {
      id: newCode, day: state.businessDay, barberId, number: nextNumber, code: newCode,
      client: renewClient, phone: item.phone, service: item.service,
      duration: serviceDuration(item.service, item.duration), status: 'pendiente', by: staff ? 'equipo' : 'cliente'
    });
    // Migrar la suscripción de notificaciones al código nuevo.
    const subs = await readClientSubs(env);
    if (subs[oldCode]) {
      const sub = subs[oldCode];
      delete subs[oldCode];
      sub.code = newCode;
      sub.notifiedSoon = false;
      sub.notifiedNow = false;
      subs[newCode] = sub;
      await writeClientSubs(env, subs);
    }
    if (promoted) {
      const promotedConfig = await readConfig(env);
      await notifyApproach(context, env, barberId, promotedConfig, promoted);
    }
    return json({ state: state, number: nextNumber, code: newCode }, 200);
  }

  // El barbero escanea el QR del cliente: marca asistencia y arranca el servicio.
  if (action === 'attendance') {
    if (!(await requireAuth(body, env))) return json({ error: 'Inicia sesión en /acceso para marcar la asistencia.' }, 401);
    const code = cleanCode(body.code);
    if (!code) return json({ error: 'Falta el código del turno.' }, 400);
    const config = await readConfig(env);
    if ((state.sales || []).some((sale) => cleanCode(sale.code) === code)) {
      return json({ error: 'Este cliente ya asistió.' }, 409);
    }
    const attendanceSession = await staffSession(String(body.token || ''), env);
    const barberEntries = Object.entries(state.barbers || {}).filter(([ownerId]) =>
      !attendanceSession || attendanceSession.role !== 'barbero' || ownerId === attendanceSession.barberId
    );
    for (const [barberId, barber] of barberEntries) {
      if (!barber) continue;
      const barberMeta = (config.barbers || []).find((item) => item.id === barberId) || {};
      if (cleanCode(barber.currentCode) === code && barber.currentNumber > 0) {
        if (barber.currentStatus === 'atendiendo') {
          return json({ error: 'Este cliente ya asistió.' }, 409);
        }
        barber.currentStatus = 'atendiendo';
        if (!barber.currentStartedAt) barber.currentStartedAt = new Date().toISOString();
        await writeState(env, state);
        await addStaffNotice(env, {
          type: 'attend', actor: 'equipo', barberId,
          number: barber.currentNumber, code: barber.currentCode,
          client: String((barber.currentName || '') + ' ' + (barber.currentLastName || '')).trim(),
          service: barber.currentService || ''
        });
        return json({
          ok: true, barberName: barberMeta.name || barberId,
          number: barber.currentNumber,
          client: String((barber.currentName || '') + ' ' + (barber.currentLastName || '')).trim(),
          service: barber.currentService || '', status: 'atendiendo', state
        }, 200);
      }
      const index = (barber.waiting || []).findIndex((item) => cleanCode(item.code) === code);
      if (index >= 0) {
        if (barber.currentNumber > 0) return json({ error: 'El barbero ya está atendiendo a otro cliente. Termina ese turno primero.' }, 409);
        const item = barber.waiting.splice(index, 1)[0];
        barber.currentNumber = item.number;
        barber.currentName = item.name || '';
        barber.currentLastName = item.lastName || '';
        barber.currentPhone = item.phone || '';
        barber.currentService = item.service || '';
        barber.currentDuration = serviceDuration(item.service, item.duration);
        barber.currentStartedAt = new Date().toISOString();
        barber.currentScheduledAt = item.scheduledAt || '';
        barber.currentCode = item.code || '';
        barber.currentStatus = 'atendiendo';
        barber.approachAt = '';
        await writeState(env, state);
        await addStaffNotice(env, {
          type: 'attend', actor: 'equipo', barberId,
          number: item.number, code: item.code,
          client: String((item.name || '') + ' ' + (item.lastName || '')).trim(),
          service: item.service || ''
        });
        return json({
          ok: true, barberName: barberMeta.name || barberId,
          number: item.number,
          client: String((item.name || '') + ' ' + (item.lastName || '')).trim(),
          service: item.service || '', status: 'atendiendo', state
        }, 200);
      }
    }
    return json({ error: 'No encontramos un turno con ese código.' }, 404);
  }

  if (action === 'next' || action === 'attend' || action === 'done' || action === 'noshow' || action === 'close' || action === 'set-attendance' || action === 'delete' || action === 'reset') {
    if (!(await requireAuth(body, env))) return json({ error: 'Inicia sesión en /acceso para gestionar la fila.' }, 401);
    if (action === 'reset' && body && body.barberId === 'all') {
      const tokenSession = await verifySession(String(body.token || ''), String(env.AUTH_SECRET || env.ADMIN_PIN || '1234')).catch(() => null);
      if (!tokenSession || tokenSession.role !== 'negocio') return json({ error: 'Solo el acceso de negocio puede reiniciar todas las filas.' }, 403);
    }
  }

  if (action === 'next') {
    if (!barberId) return json({ error: 'Falta el barbero.' }, 400);
    const barber = ensureBarber(state, barberId);
    if (barber.currentNumber > 0) return json({ error: 'Finaliza el turno actual antes de llamar al siguiente.' }, 409);
    const expectedCode = cleanCode(body.code);
    if (expectedCode && (!barber.waiting.length || cleanCode(barber.waiting[0].code) !== expectedCode)) {
      return json({ error: 'Ese turno ya cambió. Actualiza la página.' }, 409);
    }
    if (!barber.waiting.length) return json({ error: 'No hay turnos en espera.' }, 409);
    let called = null;
    if (barber.waiting.length > 0) {
      const next = barber.waiting.shift();
      called = next;
      barber.currentNumber = next.number;
      barber.currentName = next.name;
      barber.currentLastName = next.lastName || '';
      barber.currentPhone = next.phone || '';
      barber.currentService = next.service || '';
      barber.currentDuration = serviceDuration(next.service, next.duration);
      barber.currentStartedAt = next.confirmed ? new Date().toISOString() : '';
      barber.currentScheduledAt = next.scheduledAt || '';
      barber.currentCode = next.code || '';
      barber.currentStatus = next.confirmed ? 'atendiendo' : 'llamado';
    }
    await writeState(env, state);
    if (called) {
      const calledClient = String((called.name || '') + ' ' + (called.lastName || '')).trim();
      const callConfig = await readConfig(env);
      const callBarber = (callConfig.barbers || []).find((item) => item.id === barberId) || {};
      await addStaffNotice(env, { type: 'call', actor: 'equipo', barberId, number: barber.currentNumber, code: barber.currentCode, client: calledClient, service: called.service || '' });
      await recordStaffEvent(env, { type: 'call', barberId, number: barber.currentNumber, code: barber.currentCode, name: calledClient, service: called.service || '', notifyStaff: true, notifyClient: true });
      wakeNotifier(context, env);
      await sendWhatsApp(context, env, called.phone, turnCalledMessage({
        name: calledClient,
        number: barber.currentNumber,
        barber: callBarber.name || '',
        businessName: callConfig.businessName,
        address: callConfig.address
      }), { type: 'called', code: barber.currentCode, instance: callBarber.whatsappInstance || '' });
    }
    return json(state, 200);
  }

  if (action === 'attend') {
    if (!barberId) return json({ error: 'Falta el barbero.' }, 400);
    const barber = ensureBarber(state, barberId);
    if (barber.currentNumber <= 0) return json({ error: 'No hay un turno llamado.' }, 400);
    if (barber.currentStatus === 'atendiendo') return json({ error: 'El turno ya está en atención.' }, 409);
    if (cleanCode(body.code) && cleanCode(barber.currentCode) !== cleanCode(body.code)) return json({ error: 'Ese turno ya cambió. Actualiza la página.' }, 409);
    barber.currentStatus = 'atendiendo';
    barber.currentStartedAt = new Date().toISOString();
    await writeState(env, state);
    const attendingClient = String(barber.currentName + ' ' + barber.currentLastName).replace(/\s+/g, ' ').trim();
    await addStaffNotice(env, {
      type: 'attend', actor: 'equipo', barberId,
      number: barber.currentNumber, code: barber.currentCode,
      client: attendingClient, service: barber.currentService
    });
    wakeNotifier(context, env);
    return json(state, 200);
  }

  if (action === 'noshow') {
    if (!barberId) return json({ error: 'Falta el barbero.' }, 400);
    const barber = ensureBarber(state, barberId);
    if (barber.currentNumber <= 0) return json({ error: 'No hay un turno en atención.' }, 400);
    if (barber.currentStatus === 'atendiendo') return json({ error: 'El turno está en atención; usa Finalizar.' }, 409);
    if (cleanCode(body.code) && cleanCode(barber.currentCode) !== cleanCode(body.code)) return json({ error: 'Ese turno ya cambió. Actualiza la página.' }, 409);
    const missedHistory = (await readHistory(env)).find((item) => cleanCode(item.code || item.id) === cleanCode(barber.currentCode));
    const missed = {
      number: barber.currentNumber,
      code: barber.currentCode,
      client: String(barber.currentName + ' ' + barber.currentLastName).replace(/\s+/g, ' ').trim(),
      service: barber.currentService,
      phone: barber.currentPhone || '',
      scheduledAt: barber.currentScheduledAt || (missedHistory && missedHistory.scheduledAt) || '',
      duration: barber.currentDuration || (missedHistory && missedHistory.duration) || 0
    };
    if (missed.scheduledAt && !barber.noShowBlocks.some((item) => cleanCode(item.code) === cleanCode(missed.code))) {
      barber.noShowBlocks.push({ code: missed.code, scheduledAt: missed.scheduledAt, service: missed.service, duration: missed.duration });
      barber.noShowBlocks = barber.noShowBlocks.slice(-1000);
    }
    barber.currentNumber = 0;
    barber.currentName = '';
    barber.currentLastName = '';
    barber.currentPhone = '';
    barber.currentService = '';
    barber.currentDuration = 0;
    barber.currentStartedAt = '';
    barber.currentCode = '';
    barber.currentStatus = '';
    barber.approachAt = '';
    const promoted = promoteConfirmed(barber);
    await writeState(env, state);
    if (missed.code) await recordTurn(env, { id: missed.code, status: 'no_asistio', by: 'equipo' });
    await addStaffNotice(env, Object.assign({ type: 'noshow', actor: 'equipo', barberId }, missed));
    wakeNotifier(context, env);
    const noShowConfig = await readConfig(env);
    const noShowBarber = (noShowConfig.barbers || []).find((item) => item.id === barberId) || {};
    await sendWhatsApp(context, env, missed.phone, turnNoShowMessage({ name: missed.client, number: missed.number, businessName: noShowConfig.businessName }), { type: 'noshow', code: missed.code, instance: noShowBarber.whatsappInstance || '' });
    if (promoted) await notifyApproach(context, env, barberId, noShowConfig, promoted);
    return json(state, 200);
  }

  if (action === 'delete') {
    let code = cleanCode(body.code);
    let number = toInt(body.number);
    let targetBarberId = barberId;
    const saleId = String(body.saleId || '').slice(0, 40);
    if (!code && !number && !saleId) return json({ error: 'Falta el turno a eliminar.' }, 400);

    const salesBefore = Array.isArray(state.sales) ? state.sales.slice() : [];
    const selectedSale = saleId ? salesBefore.find((sale) => sale && sale.id === saleId) : null;
    if (selectedSale) {
      code = code || cleanCode(selectedSale.code);
      number = number || toInt(selectedSale.number);
      targetBarberId = targetBarberId || selectedSale.barberId || '';
    }

    let promoted = null;
    let removedQueue = false;
    const barber = state.barbers[targetBarberId] || null;
    if (barber && !code && number) {
      const waitingMatch = (barber.waiting || []).find((item) => toInt(item.number) === number);
      if (waitingMatch) code = cleanCode(waitingMatch.code);
      else if (toInt(barber.currentNumber) === number) code = cleanCode(barber.currentCode);
    }
    if (barber && code) {
      barber.noShowBlocks = (barber.noShowBlocks || []).filter((item) => cleanCode(item.code) !== code);
      const found = removeTurn(state, targetBarberId, code);
      if (found) { removedQueue = true; promoted = promoteConfirmed(barber); }
    }

    state.sales = salesBefore.filter((sale) => {
      if (!sale) return false;
      if (saleId && sale.id === saleId) return false;
      if (code && cleanCode(sale.code) === code) return false;
      if (number && toInt(sale.number) === number && (!targetBarberId || sale.barberId === targetBarberId)) return false;
      return true;
    });
    const removedSales = salesBefore.filter((sale) => state.sales.indexOf(sale) < 0);
    removedSales.forEach((sale) => {
      const owner = state.barbers[sale.barberId];
      if (owner) owner.servedCount = Math.max(0, toInt(owner.servedCount) - 1);
    });

    const historyRemoved = await removeTurnHistory(env, { code, barberId: targetBarberId, number });
    const noticesRemoved = await removeStaffNotices(env, (notice) => {
      if (!notice) return false;
      if (code && cleanCode(notice.code) === code) return true;
      return !!(number && toInt(notice.number) === number && (!targetBarberId || notice.barberId === targetBarberId));
    });

    if (code) {
      const subs = await readClientSubs(env);
      if (Object.prototype.hasOwnProperty.call(subs, code)) {
        delete subs[code];
        await writeClientSubs(env, subs);
      }
      const events = await readStaffEvents(env);
      const keptEvents = events.filter((event) => !event || cleanCode(event.code) !== code);
      if (keptEvents.length !== events.length) await writeStaffEvents(env, keptEvents);
    }

    const removed = !!(removedQueue || historyRemoved || noticesRemoved || removedSales.length);
    if (!removed && !selectedSale) return json({ error: 'No encontramos ese turno.' }, 404);
    await writeState(env, state);

    if (promoted) {
      const deleteConfig = await readConfig(env);
      await notifyApproach(context, env, targetBarberId, deleteConfig, promoted);
    }
    return json(state, 200);
  }
  if (action === 'done') {
    if (!barberId) return json({ error: 'Falta el barbero.' }, 400);
    const barber = ensureBarber(state, barberId);
    let doneNotice = null;
    let thanks = null;
    let approach = null;
    let doneConfig = null;
    if (barber.currentNumber <= 0) return json({ error: 'No hay un turno en atención.' }, 400);
    if (barber.currentStatus === 'llamado' || barber.currentStatus === 'acercandose') return json({ error: 'Primero marca Atender cuando el cliente llegue.' }, 409);
    if (cleanCode(body.code) && cleanCode(barber.currentCode) !== cleanCode(body.code)) return json({ error: 'Ese turno ya cambió. Actualiza la página.' }, 409);
    if (barber.currentNumber > 0) {
      const config = await readConfig(env);
      doneConfig = config;
      const priced = config.services.find((item) => item.name === barber.currentService);
      const barberMeta = config.barbers.find((item) => item.id === barberId);
      const turnCode = cleanCode(barber.currentCode);
      const existingSale = (state.sales || []).find((sale) => cleanCode(sale.code) === turnCode && sale.barberId === barberId);
      const history = await readHistory(env);
      const historyRecord = history.find((item) => cleanCode(item.code || item.id) === turnCode && item.barberId === barberId);
      const finalPrice = existingSale
        ? toInt(existingSale.price)
        : (toInt(historyRecord && historyRecord.price) || (priced ? Math.round(toInt(priced.price) * (1 + specialPercent(config, new Date()) / 100)) : 0));
      if (!Array.isArray(state.sales)) state.sales = [];
      if (!existingSale) {
        state.sales.unshift({
          id: 's_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6),
          barberId,
          barberName: barberMeta ? barberMeta.name : barberId,
          service: barber.currentService,
          price: finalPrice,
          duration: barber.currentDuration || (priced ? priced.duration : 0),
          number: barber.currentNumber,
          code: barber.currentCode,
          client: String(barber.currentName + ' ' + barber.currentLastName).replace(/\s+/g, ' ').trim(),
          at: new Date().toISOString()
        });
        state.sales = state.sales.slice(0, 5000);
      }
      doneNotice = {
        number: barber.currentNumber,
        code: barber.currentCode,
        client: String(barber.currentName + ' ' + barber.currentLastName).replace(/\s+/g, ' ').trim(),
        service: barber.currentService,
        price: finalPrice
      };
      thanks = { phone: barber.currentPhone, name: doneNotice.client, code: doneNotice.code, businessName: config.businessName, instance: (barberMeta && barberMeta.whatsappInstance) || '' };
      barber.servedCount += 1;
      barber.currentNumber = 0;
      barber.currentName = '';
      barber.currentLastName = '';
      barber.currentPhone = '';
      barber.currentService = '';
      barber.currentDuration = 0;
      barber.currentStartedAt = '';
      barber.currentScheduledAt = '';
      barber.currentCode = '';
      barber.currentStatus = '';
      barber.approachAt = '';
      const promoted = promoteConfirmed(barber);
      if (promoted) approach = { turn: promoted, config: config };
    }
    await writeState(env, state);
    if (doneNotice) {
      if (doneNotice.code) {
        await recordTurn(env, { id: doneNotice.code, status: 'finalizado', price: doneNotice.price, by: 'equipo' });
        await maybeSendLoyaltyReward(env, doneNotice.code, config);
      }
      await addStaffNotice(env, Object.assign({ type: 'done', actor: 'equipo', barberId }, doneNotice));
      wakeNotifier(context, env);
    }
    if (thanks) await sendWhatsApp(context, env, thanks.phone, turnThanksMessage({ businessName: thanks.businessName, name: thanks.name }), { type: 'thanks', code: thanks.code, instance: thanks.instance });
    if (approach) await notifyApproach(context, env, barberId, approach.config, approach.turn);
    return json(state, 200);
  }

  // El equipo puede confirmar la asistencia de un turno desde el módulo Turnos.
  if (action === 'staff-confirm') {
    if (!barberId) return json({ error: 'Falta el barbero.' }, 400);
    if (!(await requireAuth(body, env))) return json({ error: 'No tienes permiso para confirmar este turno.' }, 401);
    const code = cleanCode(body.code);
    if (!code) return json({ error: 'Falta el código del turno.' }, 400);
    const barber = ensureBarber(state, barberId);
    const item = (barber.waiting || []).find((turn) => cleanCode(turn.code) === code);
    if (!item) return json({ error: 'No encontramos ese turno en espera.' }, 404);
    if (item.confirmed === true) return json(state, 200);
    item.confirmed = true;
    item.confirmedAt = new Date().toISOString();
    await writeState(env, state);
    wakeNotifier(context, env);
    const config = await readConfig(env);
    const barberMeta = (config.barbers || []).find((entry) => entry.id === barberId) || {};
    const clientName = String((item.name || '') + ' ' + (item.lastName || '')).replace(/\s+/g, ' ').trim();
    await sendWhatsApp(context, env, item.phone, turnApproachMessage({
      name: clientName || 'cliente',
      businessName: config.businessName,
      address: config.address,
      barber: barberMeta.name || '',
      service: item.service || '',
      number: item.number,
      code
    }), { type: 'approach', code, instance: barberMeta.whatsappInstance || '' });
    return json(state, 200);
  }

  // Corrección posterior del estado de asistencia desde el historial, sin duplicar ventas.
  if (action === 'set-attendance') {
    if (!(await requireAuth(body, env))) return json({ error: 'Inicia sesión para corregir la asistencia.' }, 401);
    const code = cleanCode(body.code);
    if (!code || !barberId) return json({ error: 'Falta el código del turno o el barbero.' }, 400);
    const attended = body.attended === true || body.attended === 'true' || body.attended === 1 || body.attended === '1';
    const records = await readHistory(env);
    const record = records.find((item) => cleanCode(item.code || item.id) === code && item.barberId === barberId);
    if (!record) return json({ error: 'No encontramos el turno en el historial.' }, 404);
    const config = await readConfig(env);
    const existingIndex = (state.sales || []).findIndex((sale) => cleanCode(sale.code) === code && sale.barberId === barberId);
    let attendanceThanks = null;
    if (attended) {
      const service = (config.services || []).find((entry) => entry.name === record.service);
      const finalPrice = existingIndex >= 0
        ? toInt(state.sales[existingIndex].price)
        : (toInt(record.price) || (service ? Math.round(toInt(service.price) * (1 + specialPercent(config, new Date(record.day + 'T12:00:00-05:00')) / 100)) : 0));
      if (existingIndex < 0) {
        const barberMeta = (config.barbers || []).find((entry) => entry.id === barberId) || {};
        attendanceThanks = {
          phone: record.phone || record.clientPhone || '',
          name: record.client || 'cliente',
          businessName: config.businessName,
          instance: barberMeta.whatsappInstance || ''
        };
        if (!Array.isArray(state.sales)) state.sales = [];
        state.sales.unshift({
          id: 's_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6),
          barberId, barberName: record.barberName || barberMeta.name || barberId,
          service: record.service || '', price: finalPrice, duration: serviceDuration(record.service, record.duration),
          number: record.number, code, client: record.client || 'Cliente',
          at: new Date().toISOString()
        });
        state.sales = state.sales.slice(0, 5000);
        const barberState = ensureBarber(state, barberId);
        barberState.servedCount = toInt(barberState.servedCount) + 1;
      }
      await recordTurn(env, { id: code, code, barberId, status: 'finalizado', price: finalPrice, by: 'equipo' });
      await maybeSendLoyaltyReward(env, code, config);
    } else {
      if (existingIndex >= 0) {
        state.sales.splice(existingIndex, 1);
        const barberState = ensureBarber(state, barberId);
        barberState.servedCount = Math.max(0, toInt(barberState.servedCount) - 1);
      }
      const wasAlreadyNoShow = String(record.status || '').toLowerCase() === 'no_asistio';
      await recordTurn(env, { id: code, code, barberId, status: 'no_asistio', by: 'equipo' });
      const barberMeta = (config.barbers || []).find((entry) => entry.id === barberId) || {};
      const clientPhone = record.phone || record.clientPhone || '';
      if (!wasAlreadyNoShow && clientPhone) {
        await sendWhatsApp(context, env, clientPhone, turnNoShowMessage({
          name: record.client || 'cliente', number: record.number, businessName: config.businessName
        }), { type: 'noshow', code, instance: barberMeta.whatsappInstance || '' });
      }
    }
    await writeState(env, state);
    if (attendanceThanks && attendanceThanks.phone) {
      await sendWhatsApp(context, env, attendanceThanks.phone, turnThanksMessage({ businessName: attendanceThanks.businessName, name: attendanceThanks.name }), { type: 'thanks', code, instance: attendanceThanks.instance });
    }
    wakeNotifier(context, env);
    return json(state, 200);
  }

  // Cierre manual de un turno en espera: primero se persiste el estado y la venta.
  // Las tareas auxiliares (historial, avisos y WhatsApp) nunca deben impedir el cierre.
  if (action === 'close') {
    if (!barberId) return json({ error: 'Falta el barbero.' }, 400);
    if (!(await requireAuth(body, env))) return json({ error: 'Inicia sesión para registrar la asistencia del cliente.' }, 401);
    const code = cleanCode(body.code);
    if (!code) return json({ error: 'Falta el código del turno.' }, 400);
    const attended = body.attended === true || body.attended === 'true' || body.attended === 1 || body.attended === '1';
    const barber = ensureBarber(state, barberId);
    const index = (barber.waiting || []).findIndex((turn) => cleanCode(turn.code) === code);
    if (index < 0) {
      const existingSale = (state.sales || []).find((sale) => sale && cleanCode(sale.code) === code && sale.barberId === barberId);
      const previousHistory = await readHistory(env).catch(() => []);
      const previousRecord = previousHistory.find((turn) => cleanCode(turn.code || turn.id) === code && turn.barberId === barberId);
      if ((attended && existingSale) || (!attended && previousRecord && previousRecord.status === 'no_asistio')) {
        return json(state, 200);
      }
      return json({ error: 'No encontramos ese turno en espera. Actualiza el panel.' }, 404);
    }

    const item = barber.waiting.splice(index, 1)[0];
    if (!Array.isArray(barber.noShowBlocks)) barber.noShowBlocks = [];
    if (!attended && item.scheduledAt && !barber.noShowBlocks.some((block) => cleanCode(block.code) === code)) {
      barber.noShowBlocks.push({ code: item.code, scheduledAt: item.scheduledAt, service: item.service, duration: item.duration });
      barber.noShowBlocks = barber.noShowBlocks.slice(-1000);
    }

    const closeConfig = await readConfig(env);
    const closeClient = [item.name, item.lastName].filter(Boolean).join(' ').trim();
    let closeThanks = null;
    let finalPrice = 0;

    if (attended) {
      const priced = (closeConfig.services || []).find((entry) => entry.name === item.service);
      const history = await readHistory(env).catch(() => []);
      const historyRecord = history.find((turn) => cleanCode(turn.code || turn.id) === code && turn.barberId === barberId);
      const existingSale = (state.sales || []).find((sale) => sale && cleanCode(sale.code) === code && sale.barberId === barberId);
      const bookedPrice = toInt(item.price) || toInt(historyRecord && historyRecord.price);
      const scheduledDate = item.scheduledAt || (historyRecord && historyRecord.scheduledAt) || '';
      const priceDate = scheduledDate
        ? new Date(scheduledDate)
        : new Date(String((historyRecord && historyRecord.day) || businessParts().dateKey) + 'T12:00:00-05:00');
      finalPrice = existingSale
        ? toInt(existingSale.price)
        : (bookedPrice || (priced ? Math.round(toInt(priced.price) * (1 + specialPercent(closeConfig, priceDate) / 100)) : 0));
      const barberMeta = (closeConfig.barbers || []).find((entry) => entry.id === barberId) || {};
      closeThanks = { phone: item.phone || '', name: closeClient, businessName: closeConfig.businessName, instance: barberMeta.whatsappInstance || '' };
      if (!existingSale) {
        if (!Array.isArray(state.sales)) state.sales = [];
        state.sales.unshift({
          id: 's_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6),
          barberId,
          barberName: barberMeta.name || barberId,
          service: item.service || '',
          price: finalPrice,
          duration: serviceDuration(item.service, item.duration),
          number: item.number,
          code: item.code,
          client: closeClient,
          at: new Date().toISOString()
        });
        state.sales = state.sales.slice(0, 5000);
      }
    }

    // Punto de confirmación: la cola y, si asistió, la venta quedan guardadas antes
    // de ejecutar integraciones que pueden fallar de forma independiente.
    await writeState(env, state);

    if (attended) {
      if (item.code) {
        try {
          await recordTurn(env, { id: item.code, code: item.code, barberId, status: 'finalizado', price: finalPrice, by: 'equipo' });
          await maybeSendLoyaltyReward(env, item.code, closeConfig);
        } catch {}
      }
      try {
        await addStaffNotice(env, { type: 'done', actor: 'equipo', barberId, number: item.number, code: item.code, client: closeClient, service: item.service || '', price: finalPrice });
      } catch {}
    } else {
      if (item.code) {
        try { await recordTurn(env, { id: item.code, code: item.code, barberId, status: 'no_asistio', by: 'equipo' }); } catch {}
      }
      try {
        await addStaffNotice(env, { type: 'noshow', actor: 'equipo', barberId, number: item.number, code: item.code, client: closeClient, phone: item.phone || '', service: item.service || '' });
      } catch {}
    }

    if (!attended && item.phone) {
      const barberMeta = (closeConfig.barbers || []).find((entry) => entry.id === barberId) || {};
      try {
        await sendWhatsApp(context, env, item.phone, turnNoShowMessage({
          name: closeClient || 'cliente', number: item.number, businessName: closeConfig.businessName
        }), { type: 'noshow', code, instance: barberMeta.whatsappInstance || '' });
      } catch {}
    }
    if (closeThanks && closeThanks.phone) {
      try {
        await sendWhatsApp(context, env, closeThanks.phone, turnThanksMessage({ businessName: closeThanks.businessName, name: closeThanks.name }), { type: 'thanks', code, instance: closeThanks.instance });
      } catch {}
    }
    try { wakeNotifier(context, env); } catch {}
    return json(state, 200);
  }

  if (action === 'reset') {
    if (barberId === 'all') {
      const fresh = { lastNumber: 0, barbers: {}, sales: Array.isArray(state.sales) ? state.sales : [] };
      await writeState(env, fresh);
      return json(fresh, 200);
    }
    if (!barberId) return json({ error: 'Falta el barbero.' }, 400);
    state.barbers[barberId] = DEFAULT_BARBER();
    await writeState(env, state);
    return json(state, 200);
  }

  return json({ error: 'Acción no reconocida.' }, 400);
}
