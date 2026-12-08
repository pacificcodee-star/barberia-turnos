/** Suscripciones push y eventos del equipo en documentos únicos de KV.
 *  Evita list(): Cloudflare limita las operaciones list por día. */
const CLIENT_SUBS_KEY = 'notify_subs_v1';
const STAFF_SUBS_KEY = 'staff_push_v1';
const STAFF_EVENTS_KEY = 'staff_events_v1';

async function readJson(env, key, fallback) {
  try {
    const raw = await env.TURNOS_KV.get(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

async function writeJson(env, key, value) {
  await env.TURNOS_KV.put(key, JSON.stringify(value));
}

async function readClientSubs(env) {
  const data = await readJson(env, CLIENT_SUBS_KEY, {});
  return data && typeof data === 'object' && !Array.isArray(data) ? data : {};
}

async function writeClientSubs(env, subs) {
  await writeJson(env, CLIENT_SUBS_KEY, subs || {});
}

async function readStaffSubs(env) {
  const data = await readJson(env, STAFF_SUBS_KEY, {});
  return data && typeof data === 'object' && !Array.isArray(data) ? data : {};
}

async function writeStaffSubs(env, subs) {
  await writeJson(env, STAFF_SUBS_KEY, subs || {});
}

async function readStaffEvents(env) {
  const data = await readJson(env, STAFF_EVENTS_KEY, []);
  return Array.isArray(data) ? data : [];
}

async function writeStaffEvents(env, events) {
  if (!events || !events.length) {
    await env.TURNOS_KV.delete(STAFF_EVENTS_KEY);
    return;
  }
  await writeJson(env, STAFF_EVENTS_KEY, events.slice(-100));
}

async function addStaffEvent(env, event) {
  const events = await readStaffEvents(env);
  events.push(Object.assign({
    id: Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6),
    at: new Date().toISOString()
  }, event));
  await writeStaffEvents(env, events);
}

export {
  CLIENT_SUBS_KEY,
  STAFF_SUBS_KEY,
  STAFF_EVENTS_KEY,
  readClientSubs,
  writeClientSubs,
  readStaffSubs,
  writeStaffSubs,
  readStaffEvents,
  writeStaffEvents,
  addStaffEvent
};
