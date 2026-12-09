/** Bloqueos de disponibilidad por barbero, guardados en Cloudflare KV. */
const UNNAVAILABILITY_KEY = 'barber_unavailability_v1';

function cleanId(value) {
  return String(value || '').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 60);
}

function cleanDate(value) {
  const date = String(value || '').trim().slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : '';
}

function cleanTime(value) {
  const time = String(value || '').trim();
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(time) ? time : '';
}

function normalizeEntry(item) {
  if (!item || typeof item !== 'object') return null;
  const barberId = cleanId(item.barberId);
  const date = cleanDate(item.date);
  const dayNumber = Number(item.day);
  const day = Number.isInteger(dayNumber) && dayNumber >= 0 && dayNumber <= 6 ? dayNumber : null;
  const start = cleanTime(item.start);
  const end = cleanTime(item.end);
  if (!barberId || !start || !end || end <= start) return null;
  if (!date && day === null) return null;
  return {
    id: cleanId(item.id) || cleanId(barberId + '-' + (date || ('d' + day)) + '-' + start),
    barberId,
    date,
    day: date ? null : day,
    start,
    end,
    note: String(item.note || '').replace(/\s+/g, ' ').trim().slice(0, 80)
  };
}

function normalizeUnavailability(data) {
  const src = data && typeof data === 'object' ? data : {};
  const list = Array.isArray(src) ? src : (Array.isArray(src.entries) ? src.entries : []);
  const used = new Set();
  const entries = [];
  list.forEach((item) => {
    const clean = normalizeEntry(item);
    if (!clean || used.has(clean.id)) return;
    used.add(clean.id);
    entries.push(clean);
  });
  entries.sort((a, b) => ((b.date || ('d' + b.day)) + b.start).localeCompare((a.date || ('d' + a.day)) + a.start));
  return { entries: entries.slice(0, 200) };
}

async function readUnavailability(env) {
  if (!env || !env.TURNOS_KV) return { entries: [] };
  const raw = await env.TURNOS_KV.get(UNNAVAILABILITY_KEY);
  if (!raw) return { entries: [] };
  try { return normalizeUnavailability(JSON.parse(raw)); } catch { return { entries: [] }; }
}

async function writeUnavailability(env, data) {
  const clean = normalizeUnavailability(data);
  await env.TURNOS_KV.put(UNNAVAILABILITY_KEY, JSON.stringify(clean));
  return clean;
}

export { UNNAVAILABILITY_KEY, normalizeEntry, normalizeUnavailability, readUnavailability, writeUnavailability };
