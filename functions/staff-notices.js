/** Avisos del equipo guardados en un solo documento de KV para la campana del panel. */
const NOTICES_KEY = 'staff_notices_v1';
const READ_KEY = 'staff_read_state_v1';
const MAX_NOTICES = 80;
const TTL_SECONDS = 60 * 60 * 24 * 7;

function clean(value, max = 120) {
  return String(value || '').replace(/\s+/g, ' ').trim().slice(0, max);
}

function positiveInt(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? Math.floor(number) : 0;
}

async function readNotices(env) {
  try {
    const raw = await env.TURNOS_KV.get(NOTICES_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

async function listStaffNotices(env) {
  if (!env || !env.TURNOS_KV) return [];
  const notices = await readNotices(env);
  return notices.slice().sort((a, b) => String(b.at).localeCompare(String(a.at)));
}

function buildNotice(notice) {
  if (!notice) return null;
  const parsed = notice.at ? new Date(notice.at) : new Date();
  const at = Number.isNaN(parsed.getTime()) ? new Date().toISOString() : parsed.toISOString();
  const id = String(Date.parse(at)).padStart(13, '0') + '_' + Math.random().toString(36).slice(2, 6);
  return {
    id,
    at,
    type: clean(notice.type, 20) || 'info',
    actor: notice.actor === 'equipo' ? 'equipo' : 'cliente',
    barberId: clean(notice.barberId, 40),
    code: clean(notice.code, 24).toUpperCase(),
    number: positiveInt(notice.number),
    newNumber: positiveInt(notice.newNumber),
    client: clean(notice.client, 60),
    phone: clean(notice.phone, 20),
    service: clean(notice.service, 60),
    price: positiveInt(notice.price),
    minutesLeft: positiveInt(notice.minutesLeft)
  };
}

async function addStaffNotices(env, list) {
  if (!env || !env.TURNOS_KV || !Array.isArray(list)) return [];
  const built = list.map(buildNotice).filter(Boolean);
  if (!built.length) return [];
  const notices = await readNotices(env);
  await env.TURNOS_KV.put(NOTICES_KEY, JSON.stringify(built.concat(notices).slice(0, MAX_NOTICES)));
  return built;
}

async function addStaffNotice(env, notice) {
  const list = await addStaffNotices(env, [notice]);
  return list[0] || null;
}

async function readSeenState(env) {
  try {
    const parsed = JSON.parse((await env.TURNOS_KV.get(READ_KEY)) || '{}');
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

async function markStaffSeen(env, scope) {
  const state = await readSeenState(env);
  state[scope] = new Date().toISOString();
  await env.TURNOS_KV.put(READ_KEY, JSON.stringify(state));
  return state[scope];
}

async function clearStaffNotices(env) {
  await env.TURNOS_KV.delete(NOTICES_KEY);
}

async function removeStaffNotices(env, matcher) {
  const notices = await readNotices(env);
  const next = notices.filter((notice) => !matcher(notice));
  if (next.length !== notices.length) await env.TURNOS_KV.put(NOTICES_KEY, JSON.stringify(next));
  return notices.length - next.length;
}

export {
  NOTICES_KEY as STAFF_NOTICE_KEY,
  READ_KEY as STAFF_READ_KEY,
  addStaffNotice,
  addStaffNotices,
  listStaffNotices,
  readSeenState,
  markStaffSeen,
  clearStaffNotices,
  removeStaffNotices
};
