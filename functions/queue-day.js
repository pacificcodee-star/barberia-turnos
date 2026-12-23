/** Día operativo de la barbería: cambia a las 5:00 a. m. (hora de Colombia). */
import { businessParts } from './business-time.js';

const DAY_START_MINUTES = 5 * 60;

function businessDayKey(value) {
  const now = businessParts(value || new Date());
  if (now.minutes >= DAY_START_MINUTES) return now.dateKey;
  const date = new Date(now.dateKey + 'T12:00:00Z');
  date.setUTCDate(date.getUTCDate() - 1);
  return date.toISOString().slice(0, 10);
}

function fullName(item) {
  return String(((item && item.name) || '') + ' ' + ((item && item.lastName) || '')).replace(/\s+/g, ' ').trim();
}

function collectLeftovers(state, dayKey) {
  const leftovers = [];
  const isFuture = (item) => {
    const at = Date.parse((item && item.scheduledAt) || '');
    return Number.isFinite(at) && !!dayKey && businessDayKey(new Date(at)) > dayKey;
  };
  Object.entries(state.barbers || {}).forEach(([barberId, barber]) => {
    if (!barber) return;
    if (barber.currentNumber > 0) {
      leftovers.push({
        barberId, kind: 'current', number: barber.currentNumber, code: barber.currentCode || '',
        client: fullName({ name: barber.currentName, lastName: barber.currentLastName }),
        phone: barber.currentPhone || '', service: barber.currentService || ''
      });
    }
    (barber.waiting || []).forEach((item) => {
      if (isFuture(item)) return;
      leftovers.push({
        barberId, kind: 'waiting', number: item.number, code: item.code || '',
        client: fullName(item), phone: item.phone || '', service: item.service || ''
      });
    });
  });
  return leftovers;
}

function clearLeftovers(state, key) {
  state.businessDay = key;
  let globalMax = 0;
  Object.keys(state.barbers || {}).forEach((id) => {
    const barber = state.barbers[id];
    if (!barber) return;
    // Las citas de días siguientes se conservan y mantienen su numeración.
    barber.waiting = (barber.waiting || []).filter((item) => {
      const at = Date.parse((item && item.scheduledAt) || '');
      return Number.isFinite(at) && businessDayKey(new Date(at)) > key;
    });
    barber.lastNumber = barber.waiting.reduce((max, item) => Math.max(max, Number(item.number) || 0), 0);
    globalMax = Math.max(globalMax, barber.lastNumber);
    barber.servedCount = 0;
    barber.currentNumber = 0;
    barber.currentName = '';
    barber.currentLastName = '';
    barber.currentPhone = '';
    barber.currentService = '';
    barber.currentDuration = 0;
    barber.currentStartedAt = '';
    barber.currentCode = '';
    barber.currentStatus = '';
  });
  state.lastNumber = globalMax;
  return state;
}

export { DAY_START_MINUTES, businessDayKey, collectLeftovers, clearLeftovers };
