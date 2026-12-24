/** Historial de turnos en un solo documento de KV. */
const HISTORY_KEY = 'turn_history_v1';
const MAX_RECORDS = 1000;

function clean(value, max = 120) {
  return String(value || '').replace(/\s+/g, ' ').trim().slice(0, max);
}

function positiveInt(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? Math.floor(number) : 0;
}

async function readHistory(env) {
  try {
    const raw = await env.TURNOS_KV.get(HISTORY_KEY);
    const list = raw ? JSON.parse(raw) : [];
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

async function writeHistory(env, list) {
  await env.TURNOS_KV.put(HISTORY_KEY, JSON.stringify((list || []).slice(0, MAX_RECORDS)));
}

function buildRecord(turn, status, now) {
  return {
    id: clean(turn.id, 80),
    day: clean(turn.day, 10),
    barberId: clean(turn.barberId, 40),
    barberName: clean(turn.barberName, 60),
    number: positiveInt(turn.number),
    code: clean(turn.code, 24).toUpperCase(),
    client: clean(turn.client, 80),
    phone: clean(turn.phone, 20),
    service: clean(turn.service, 60),
    duration: positiveInt(turn.duration),
    scheduledAt: clean(turn.scheduledAt, 40),
    price: positiveInt(turn.price),
    status: clean(status, 20) || 'pendiente',
    createdAt: now,
    updatedAt: now,
    events: [{ status: clean(status, 20) || 'pendiente', at: now, by: clean(turn.by, 20) || 'sistema' }]
  };
}

async function recordTurns(env, turns) {
  const list = await readHistory(env);
  const byId = new Map(list.map((item) => [item.id, item]));
  const now = new Date().toISOString();
  (Array.isArray(turns) ? turns : []).forEach((turn) => {
    if (!turn) return;
    const id = clean(turn.id || turn.code || (turn.barberId + '-' + turn.number + '-' + turn.day), 80);
    if (!id) return;
    const status = clean(turn.status, 20);
    const existing = byId.get(id);
    if (existing) {
      if (status) existing.status = status;
      existing.updatedAt = now;
      if (turn.price != null) existing.price = positiveInt(turn.price);
      if (turn.scheduledAt) existing.scheduledAt = clean(turn.scheduledAt, 40);
      if (turn.phone) existing.phone = clean(turn.phone, 20);
      if (turn.code) existing.code = clean(turn.code, 24).toUpperCase();
      if (turn.barberName) existing.barberName = clean(turn.barberName, 60);
      existing.events = (existing.events || []).concat([{ status: status || existing.status, at: now, by: clean(turn.by, 20) || 'sistema' }]).slice(-20);
    } else {
      byId.set(id, buildRecord(Object.assign({ id }, turn), status, now));
    }
  });
  const next = Array.from(byId.values()).sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
  await writeHistory(env, next);
  return next;
}

async function recordTurn(env, turn) {
  const saved = await recordTurns(env, [turn]);
  return (saved || [])[0] || null;
}

async function removeTurnHistory(env, filter) {
  const code = clean(filter && filter.code, 24).toUpperCase();
  const barberId = clean(filter && filter.barberId, 40);
  const number = positiveInt(filter && filter.number);
  const list = await readHistory(env);
  const next = list.filter((item) => {
    if (!item) return false;
    if (code && clean(item.code || item.id, 24).toUpperCase() === code) return false;
    if (!code && number && positiveInt(item.number) === number && (!barberId || clean(item.barberId, 40) === barberId)) return false;
    return true;
  });
  const removed = list.length - next.length;
  if (removed) await writeHistory(env, next);
  return removed;
}

async function listHistory(env, filter) {
  const list = await readHistory(env);
  const owner = filter && filter.barberId;
  return list.filter((item) => !owner || item.barberId === owner).slice(0, (filter && filter.limit) || 100);
}

export { HISTORY_KEY, readHistory, writeHistory, recordTurn, recordTurns, listHistory, removeTurnHistory };
