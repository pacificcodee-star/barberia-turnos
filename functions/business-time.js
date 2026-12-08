/** Hora del negocio: Colombia (America/Bogota), sin depender del dispositivo. */
const BUSINESS_TIME_ZONE = 'America/Bogota';
const WEEKDAYS = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

function businessParts(date, timeZone) {
  const value = date instanceof Date ? date : new Date(date || Date.now());
  if (Number.isNaN(value.getTime())) return { day: 0, minutes: 0, dateKey: '' };
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: timeZone || BUSINESS_TIME_ZONE,
    weekday: 'short',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  }).formatToParts(value);
  const get = (type) => (parts.find((part) => part.type === type) || {}).value;
  let hour = Number(get('hour'));
  if (hour === 24) hour = 0;
  return {
    day: WEEKDAYS[get('weekday')],
    minutes: hour * 60 + Number(get('minute')),
    dateKey: get('year') + '-' + get('month') + '-' + get('day')
  };
}

export { BUSINESS_TIME_ZONE, businessParts };
