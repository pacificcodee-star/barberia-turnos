/**
 * Cloudflare Pages Function: /api/auth
 * Login profesional con usuario y contraseña hasheada.
 * El rol viene del usuario: no se selecciona en el formulario.
 */
import { signSession } from '../auth-token.js';
import { readUsers, verifyPassword } from '../auth-store.js';

const SESSION_HOURS = 12;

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

export async function onRequestPost(context) {
  const { request, env } = context;
  let body;
  try { body = await request.json(); } catch { return json({ error: 'Solicitud inválida.' }, 400); }

  const username = String((body && body.username) || '').trim().toLowerCase();
  const password = String((body && body.password) || '');
  if (!username || !password) return json({ error: 'Ingresa tu usuario y contraseña.' }, 400);

  const users = await readUsers(env);
  const user = users.find((u) => u.username === username);
  if (!user || !(await verifyPassword(password, user))) {
    return json({ error: 'Usuario o contraseña incorrectos.' }, 401);
  }

  const now = Date.now();
  const expiresAt = now + SESSION_HOURS * 60 * 60 * 1000;
  const secret = String(env.AUTH_SECRET || env.ADMIN_PIN || '1234');
  const token = await signSession({
    role: user.role,
    barberId: user.barberId || '',
    userId: user.id,
    username: user.username,
    iat: now,
    exp: expiresAt
  }, secret);

  return json({
    token,
    expiresAt,
    user: {
      id: user.id,
      username: user.username,
      name: user.name,
      role: user.role,
      barberId: user.barberId || ''
    }
  }, 200);
}
