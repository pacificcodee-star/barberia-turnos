/** Día operativo: cambia al llegar la hora de cierre configurada (hora de Colombia).
 * Si no hay un horario válido para ese día, conserva el cambio de jornada de las 5:00 a. m.
 */
import { businessParts } from './business-time.js';

const DAY_START_MINUTES = 5 * 60;

function timeToMinutes(value) {
  const match = String(value || '').match(/^([01]\d|2[0-3]):([0-5]\d)$/);
  return match ? Number(match[1]) * 60 + Number(match[2]) : -1;
}

function addCalendarDay(dateKey) {
  const date = new Date(String(dateKey || '') + 'T12:00:00Z');
  if (Number.isNaN(date.getTime())) return '';
  date.setUTCDate(date.getUTCDate() + 1);
  return date.toISOString().slice(0, 10);
}

function businessDayKey(value, config) {
  const now = businessParts(value || new Date());
  if (!now.dateKey) return '';
  const days = config && config.schedule && Array.isArray(config.schedule.days) ? config.schedule.days : [];
  const entry = days.find((item) => Number(item.day) === now.day);
  const previousKey = new Date(now.dateKey + 'T12:00:00Z');
  previousKey.setUTCDate(previousKey.getUTCDate() - 1);
  const previousDateKey = previousKey.toISOString().slice(0, 10);
  const previousParts = businessParts(new Date(previousDateKey + 'T12:00:00-05:00'));
  const previousEntry = days.find((item) => Number(item.day) === previousParts.day);

  // Después de medianoche, una jornada nocturna sigue perteneciendo al día
  // en que abrió, incluso si el día calendario actual tiene otro horario.
  if (previousEntry && !previousEntry.closed) {
    const previousOpen = timeToMinutes(previousEntry.open);
    const previousClose = timeToMinutes(previousEntry.close);
    if (previousOpen >= 0 && previousClose >= 0 && previousClose < previousOpen && now.minutes < previousClose) {
      return previousDateKey;
    }
  }

  if (entry && entry.closed) return now.dateKey;
  const open = entry ? timeToMinutes(entry.open) : -1;
  const close = entry ? timeToMinutes(entry.close) : -1;

  if (open >= 0 && close >= 0 && close < open) {
    // La jornada nocturna comienza hoy, continúa tras medianoche y termina
    // exactamente al llegar al cierre configurado.
    if (now.minutes >= open) return now.dateKey;
    if (now.minutes < close) return previousDateKey;
    return now.dateKey;
  }

  if (open < 0 || close < 0 || close === open) {
    if (now.minutes >= DAY_START_MINUTES) return now.dateKey;
    return previousDateKey;
  }

  // Al alcanzar el cierre, la jornada operativa siguiente queda preparada.
  if (now.minutes >= close) return addCalendarDay(now.dateKey);
  return now.dateKey;
}

function fullName(item) {
  return String(((item && item.name) || '') + ' ' + ((item && item.lastName) || '')).replace(/\s+/g, ' ').trim();
}

function collectLeftovers(state, dayKey, config) {
  const leftovers = [];
  const isFuture = (item) => {
    const at = Date.parse((item && item.scheduledAt) || '');
    return Number.isFinite(at) && !!dayKey && businessDayKey(new Date(at), config) >= dayKey;
  };
  Object.entries(state.barbers || {}).forEach(([barberId, barber]) => {
    if (!barber) return;
    if (barber.currentNumber > 0 && barber.currentConfirmed !== true) {
      leftovers.push({
        barberId, kind: 'current', number: barber.currentNumber, code: barber.currentCode || '',
        client: fullName({ name: barber.currentName, lastName: barber.currentLastName }),
        phone: barber.currentPhone || '', service: barber.currentService || ''
      });
    }
    (barber.waiting || []).forEach((item) => {
      if (item && item.confirmed === true) return;
      if (isFuture(item)) return;
      leftovers.push({
        barberId, kind: 'waiting', number: item.number, code: item.code || '',
        client: fullName(item), phone: item.phone || '', service: item.service || ''
      });
    });
  });
  return leftovers;
}

function clearLeftovers(state, key, config) {
  state.businessDay = key;
  let globalMax = 0;
  Object.keys(state.barbers || {}).forEach((id) => {
    const barber = state.barbers[id];
    if (!barber) return;
    // Se conservan las reservas cuya jornada operativa comienza en la nueva fecha.
    barber.waiting = (barber.waiting || []).filter((item) => {
      if (item && item.confirmed === true) return true;
      const at = Date.parse((item && item.scheduledAt) || '');
      return Number.isFinite(at) && businessDayKey(new Date(at), config) >= key;
    });
    // La nueva jornada siempre reinicia la numeración. Las reservas futuras
    // se conservan y se renumeran en el mismo orden para evitar duplicados.
    barber.waiting.forEach((item, index) => {
      item.number = index + 1;
    });
    barber.lastNumber = barber.waiting.length;
    globalMax = Math.max(globalMax, barber.lastNumber);
    barber.servedCount = 0;
    if (barber.currentNumber > 0 && barber.currentConfirmed === true) {
      globalMax = Math.max(globalMax, Number(barber.lastNumber) || 0);
      return;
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
  });
  state.lastNumber = globalMax;
  return state;
}

export { DAY_START_MINUTES, businessDayKey, collectLeftovers, clearLeftovers };
