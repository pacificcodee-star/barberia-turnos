/**
 * Cloudflare Pages Function: /api/queue
 *
 * Cola de turnos compartida para la barbería.
 * Requiere un binding de KV llamado TURNOS_KV.
 *
 * GET  /api/queue        -> devuelve el estado
 * POST /api/queue        -> acciones:
 *   { action: "join",  name, service }
 *   { action: "next",  pin }
 *   { action: "done",  pin }
 *   { action: "reset", pin }
 *
 * Variable de entorno opcional: ADMIN_PIN (por defecto "1234")
 */

const DEFAULT_STATE = {
  lastNumber: 0,
  currentNumber: 0,
  currentName: '',
  currentService: '',
  servedCount: 0,
  waiting: []
};

const STATE_KEY = 'queue_state';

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

function normalizeState(s) {
  const base = structuredClone(DEFAULT_STATE);
  if (!s || typeof s !== 'object') return base;
  base.lastNumber = toInt(s.lastNumber);
  base.currentNumber = toInt(s.currentNumber);
  base.currentName = typeof s.currentName === 'string' ? s.currentName.slice(0, 60) : '';
  base.currentService = typeof s.currentService === 'string' ? s.currentService.slice(0, 60) : '';
  base.servedCount = toInt(s.servedCount);
  base.waiting = Array.isArray(s.waiting)
    ? s.waiting
        .map((item) => ({
          number: toInt(item && item.number),
          name: typeof (item && item.name) === 'string' ? item.name.slice(0, 60) : 'Cliente',
          service: typeof (item && item.service) === 'string' ? item.service.slice(0, 60) : '',
          joinedAt: typeof (item && item.joinedAt) === 'string' ? item.joinedAt : ''
        }))
        .filter((item) => item.number > 0)
    : [];
  return base;
}

function toInt(v) {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0;
}

function cleanName(name) {
  return String(name || '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 40);
}

function cleanService(service) {
  const allowed = new Set(['', 'Corte', 'Corte y barba', 'Barba', 'Cejas / perfilado', 'Otro']);
  const s = String(service || '').trim().slice(0, 40);
  return allowed.has(s) ? s : (s ? 'Otro' : '');
}

async function readState(env) {
  const raw = await env.TURNOS_KV.get(STATE_KEY);
  if (!raw) return structuredClone(DEFAULT_STATE);
  try {
    return normalizeState(JSON.parse(raw));
  } catch {
    return structuredClone(DEFAULT_STATE);
  }
}

async function writeState(env, state) {
  await env.TURNOS_KV.put(STATE_KEY, JSON.stringify(state));
}

function requirePin(body, env) {
  const expected = String(env.ADMIN_PIN || '1234');
  const got = String((body && body.pin) || '');
  return got && got === expected;
}

export async function onRequestGet(context) {
  const { env } = context;
  if (!env.TURNOS_KV) {
    return json({ error: 'Falta el binding TURNOS_KV. Configúralo en Cloudflare.' }, 500);
  }
  const state = await readState(env);
  return json(state, 200);
}

export async function onRequestPost(context) {
  const { request, env } = context;

  if (!env.TURNOS_KV) {
    return json({ error: 'Falta el binding TURNOS_KV. Configúralo en Cloudflare.' }, 500);
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: 'Solicitud inválida.' }, 400);
  }

  const action = String((body && body.action) || '').trim();
  const state = await readState(env);

  if (action === 'join') {
    const name = cleanName(body.name);
    const service = cleanService(body.service);

    if (!name) {
      return json({ error: 'Escribe tu nombre para sacar un turno.' }, 400);
    }
    if (name.length < 2) {
      return json({ error: 'El nombre es muy corto.' }, 400);
    }

    // Evitar duplicado accidental: mismo nombre como último en espera reciente
    const lastWaiting = state.waiting[state.waiting.length - 1];
    if (lastWaiting && lastWaiting.name.toLowerCase() === name.toLowerCase()) {
      // Permitir pero no bloquear: solo devolvemos el estado actual si fue hace segundos? 
      // Mejor permitir (puede haber dos "Carlos").
    }

    const nextNumber = state.lastNumber + 1;
    const entry = {
      number: nextNumber,
      name,
      service,
      joinedAt: new Date().toISOString()
    };
    state.lastNumber = nextNumber;
    state.waiting.push(entry);

    await writeState(env, state);
    return json(state, 200);
  }

  // Acciones protegidas
  if (action === 'next' || action === 'done' || action === 'reset') {
    if (!requirePin(body, env)) {
      return json({ error: 'PIN incorrecto.' }, 401);
    }
  }

  if (action === 'next') {
    if (state.currentNumber > 0) {
      // cerrar el actual automáticamente
      state.servedCount += 1;
      state.currentNumber = 0;
      state.currentName = '';
      state.currentService = '';
    }
    if (state.waiting.length === 0) {
      // nada que hacer
      await writeState(env, state);
      return json(state, 200);
    }
    const next = state.waiting.shift();
    state.currentNumber = next.number;
    state.currentName = next.name;
    state.currentService = next.service || '';
    await writeState(env, state);
    return json(state, 200);
  }

  if (action === 'done') {
    if (state.currentNumber > 0) {
      state.servedCount += 1;
    }
    state.currentNumber = 0;
    state.currentName = '';
    state.currentService = '';
    await writeState(env, state);
    return json(state, 200);
  }

  if (action === 'reset') {
    const fresh = structuredClone(DEFAULT_STATE);
    await writeState(env, fresh);
    return json(fresh, 200);
  }

  return json({ error: 'Acción no reconocida.' }, 400);
}
