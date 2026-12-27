/**
 * Cloudflare Pages Function: /api/auth
 * Login profesional con usuario y contraseña hasheada.
 * El rol viene del usuario: no se selecciona en el formulario.
 */
import { signSession } from '../auth-token.js';
import { readUsers, verifyPassword } from '../auth-store.js';
import { readConfig } from '../config-store.js';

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
  let user = users.find((u) => u.username === username);
  // El barbero también puede entrar con el número de WhatsApp que tiene en su ficha.
  if (!user) {
    const digits = username.replace(/\D/g, '');
    if (digits) {
      const cfg = await readConfig(env);
      const barber = (cfg.barbers || []).find((b) => String(b.whatsapp || '').replace(/\D/g, '') === digits);
      if (barber) user = users.find((u) => u.role === 'barbero' && u.barberId === barber.id);
    }
  }
  if (!user || !(await verifyPassword(password, user))) {
    return json({ error: 'Usuario o contraseña incorrectos.' }, 401);
  }

  // Un barbero inactivo no puede iniciar sesión.
  if (user.role === 'barbero') {
    const cfg = await readConfig(env);
    const barber = (cfg.barbers || []).find((b) => b.id === user.barberId);
    if (barber && barber.active === false) {
      return json({ error: 'Tu acceso está inactivo. Pide al negocio que active tu perfil para entrar.' }, 403);
    }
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
      barberId: user.barberId || '',
      modules: Array.isArray(user.modules) ? user.modules : ['turnos', 'indisponibilidad', 'whatsapp', 'reportes', 'fidelizacion']
    }
  }, 200);
}
