/** Contraseñas hasheadas con PBKDF2-SHA-256 (Web Crypto). */
const encoder = new TextEncoder();

const ITERATIONS = 100000;
const USERS_KEY = 'admin_users_v1';

// Cuenta principal del negocio: solo se guarda el hash PBKDF2-SHA-256.
const ROOT_USER = {
  id: 'root',
  username: 'root',
  name: 'Administración',
  role: 'negocio',
  barberId: '',
  salt: '09543cd636c41155920a7224622a53aa',
  hash: 'dc260d388e531afb4ed18d307bf8652fda85a162c29f9c22143d335597a5bf95',
  iterations: ITERATIONS,
  createdAt: '2026-12-07T00:00:00.000Z'
};

function hex(bytes) {
  return Array.from(new Uint8Array(bytes)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

function fromHex(value) {
  const s = String(value || '');
  if (!s || s.length % 2) return new Uint8Array();
  const out = new Uint8Array(s.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(s.slice(i * 2, i * 2 + 2), 16);
  return out;
}

async function derive(password, saltHex, iterations) {
  const key = await crypto.subtle.importKey('raw', encoder.encode(String(password || '')), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: fromHex(saltHex), iterations: toInt(iterations) || ITERATIONS, hash: 'SHA-256' },
    key,
    256
  );
  return hex(bits);
}

function toInt(v) {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

function equalHex(a, b) {
  const x = String(a || '');
  const y = String(b || '');
  if (x.length !== y.length) return false;
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x.charCodeAt(i) ^ y.charCodeAt(i);
  return diff === 0;
}

async function hashPassword(password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return {
    salt: hex(salt),
    hash: await derive(password, hex(salt), ITERATIONS),
    iterations: ITERATIONS
  };
}

async function verifyPassword(password, user) {
  if (!user || !user.salt || !user.hash) return false;
  const candidate = await derive(password, user.salt, user.iterations);
  return equalHex(candidate, user.hash);
}

function cleanUser(u) {
  if (!u || typeof u !== 'object') return null;
  const username = String(u.username || '').trim().toLowerCase().replace(/[^a-z0-9_.-]/g, '').slice(0, 40);
  if (!username) return null;
  const role = String(u.role || 'barbero').trim().toLowerCase() === 'negocio' ? 'negocio' : 'barbero';
  return {
    id: String(u.id || username),
    username,
    name: String(u.name || username).slice(0, 60),
    role,
    barberId: role === 'barbero' ? String(u.barberId || '').slice(0, 40) : '',
    modules: role === 'barbero' ? (Array.isArray(u.modules) ? Array.from(new Set(u.modules.filter((item) => ['turnos', 'indisponibilidad', 'whatsapp', 'reportes', 'fidelizacion', 'membresia'].includes(String(item))))) : ['turnos', 'indisponibilidad', 'whatsapp', 'reportes', 'fidelizacion']) : [],
    salt: String(u.salt || ''),
    hash: String(u.hash || ''),
    iterations: toInt(u.iterations) || ITERATIONS,
    createdAt: typeof u.createdAt === 'string' ? u.createdAt : new Date().toISOString()
  };
}

async function readUsers(env) {
  const raw = await env.TURNOS_KV.get(USERS_KEY);
  let list = [];
  if (raw) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) list = parsed.map(cleanUser).filter(Boolean);
    } catch { /* migrar */ }
  }
  // La cuenta principal vive en el código: migra hashes antiguos y evita
  // iteraciones no soportadas por el runtime de Cloudflare.
  const rootIndex = list.findIndex((u) => u.id === ROOT_USER.id || u.username === ROOT_USER.username);
  if (rootIndex >= 0) {
    const saved = list[rootIndex];
    if (saved.salt !== ROOT_USER.salt || saved.hash !== ROOT_USER.hash || Number(saved.iterations) !== ROOT_USER.iterations) {
      list[rootIndex] = ROOT_USER;
      await env.TURNOS_KV.put(USERS_KEY, JSON.stringify(list));
    }
  } else {
    list.unshift(ROOT_USER);
    await env.TURNOS_KV.put(USERS_KEY, JSON.stringify(list));
  }
  return list;
}

async function writeUsers(env, users) {
  await env.TURNOS_KV.put(USERS_KEY, JSON.stringify(users.map(cleanUser).filter(Boolean)));
}

export { ROOT_USER, USERS_KEY, hashPassword, verifyPassword, readUsers, writeUsers, cleanUser };
