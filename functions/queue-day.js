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

function collectLeftovers(state) {
  const leftovers = [];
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
  state.lastNumber = 0;
  Object.keys(state.barbers || {}).forEach((id) => {
    const barber = state.barbers[id];
    if (!barber) return;
    barber.lastNumber = 0;
    barber.servedCount = 0;
    barber.waiting = [];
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
  return state;
}

export { DAY_START_MINUTES, businessDayKey, collectLeftovers, clearLeftovers };
