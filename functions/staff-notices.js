/** Avisos del equipo guardados en KV para la campana del panel. */
const PREFIX = 'staff_notice_';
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

async function addStaffNotice(env, notice) {
  if (!env || !env.TURNOS_KV || !notice) return null;
  const parsed = notice.at ? new Date(notice.at) : new Date();
  const at = Number.isNaN(parsed.getTime()) ? new Date().toISOString() : parsed.toISOString();
  const id = String(Date.parse(at)).padStart(13, '0') + '_' + Math.random().toString(36).slice(2, 6);
  const data = {
    id,
    at,
    type: clean(notice.type, 20) || 'info',
    actor: notice.actor === 'equipo' ? 'equipo' : 'cliente',
    barberId: clean(notice.barberId, 40),
    code: clean(notice.code, 24).toUpperCase(),
    number: positiveInt(notice.number),
    newNumber: positiveInt(notice.newNumber),
    client: clean(notice.client, 60),
    service: clean(notice.service, 60),
    price: positiveInt(notice.price),
    minutesLeft: positiveInt(notice.minutesLeft)
  };
  await env.TURNOS_KV.put(PREFIX + id, JSON.stringify(data), { expirationTtl: TTL_SECONDS });
  const list = await env.TURNOS_KV.list({ prefix: PREFIX });
  if (list.keys.length > MAX_NOTICES) {
    for (const key of list.keys.slice(0, list.keys.length - MAX_NOTICES)) {
      await env.TURNOS_KV.delete(key.name);
    }
  }
  return data;
}

async function listStaffNotices(env) {
  if (!env || !env.TURNOS_KV) return [];
  const list = await env.TURNOS_KV.list({ prefix: PREFIX });
  const notices = [];
  // Las claves ordenan por fecha: basta leer las últimas para la campana.
  for (const key of list.keys.slice(-20)) {
    const raw = await env.TURNOS_KV.get(key.name);
    if (!raw) continue;
    try { notices.push(JSON.parse(raw)); } catch { /* ignorar aviso inválido */ }
  }
  return notices.sort((a, b) => String(b.at).localeCompare(String(a.at)));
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
  const list = await env.TURNOS_KV.list({ prefix: PREFIX });
  for (const key of list.keys) await env.TURNOS_KV.delete(key.name);
}

export {
  PREFIX as STAFF_NOTICE_PREFIX,
  READ_KEY as STAFF_READ_KEY,
  addStaffNotice,
  listStaffNotices,
  readSeenState,
  markStaffSeen,
  clearStaffNotices
};
