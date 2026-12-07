/** Contraseñas hasheadas con PBKDF2-SHA-256 (Web Crypto). */
const encoder = new TextEncoder();

const ITERATIONS = 120000;
const USERS_KEY = 'admin_users_v1';

// Cuenta principal del negocio: solo se guarda el hash PBKDF2-SHA-256.
const ROOT_USER = {
  id: 'root',
  username: 'root',
  name: 'Administración',
  role: 'negocio',
  barberId: '',
  salt: '58f9b47289a05be390df27185af97519',
  hash: '318b18dbb380c441198de163d8c429cec15f9e49872563b429d8f5084056ecbf',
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
    salt: String(u.salt || ''),
    hash: String(u.hash || ''),
    iterations: toInt(u.iterations) || ITERATIONS,
    createdAt: typeof u.createdAt === 'string' ? u.createdAt : new Date().toISOString()
  };
}

async function readUsers(env) {
  const raw = await env.TURNOS_KV.get(USERS_KEY);
  if (raw) {
    try {
      const parsed = JSON.parse(raw);
      const list = Array.isArray(parsed) ? parsed.map(cleanUser).filter(Boolean) : [];
      if (list.length) return list;
    } catch { /* migrar */ }
  }
  const seeded = [ROOT_USER];
  await env.TURNOS_KV.put(USERS_KEY, JSON.stringify(seeded));
  return seeded;
}

async function writeUsers(env, users) {
  await env.TURNOS_KV.put(USERS_KEY, JSON.stringify(users.map(cleanUser).filter(Boolean)));
}

export { ROOT_USER, USERS_KEY, hashPassword, verifyPassword, readUsers, writeUsers, cleanUser };
