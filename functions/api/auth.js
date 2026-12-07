/**
 * Cloudflare Pages Function: /api/auth
 * Login por rol: negocio o barbero.
 */
import { signSession } from '../auth-token.js';

const VALID_ROLES = new Set(['negocio', 'barbero']);
const VALID_BARBERS = new Set(['carlos', 'miguel', 'andres']);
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

function cleanId(id) {
  return String(id || '').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 40);
}

export async function onRequestPost(context) {
  const { request, env } = context;
  let body;
  try { body = await request.json(); } catch { return json({ error: 'Solicitud inválida.' }, 400); }

  const role = String((body && body.role) || '').trim().toLowerCase();
  const barberId = cleanId(body && body.barberId);
  const pin = String((body && body.pin) || '');

  if (!VALID_ROLES.has(role)) return json({ error: 'Selecciona un tipo de acceso.' }, 400);
  if (role === 'barbero' && !VALID_BARBERS.has(barberId)) return json({ error: 'Selecciona un barbero válido.' }, 400);
  if (!pin) return json({ error: 'Ingresa el PIN.' }, 400);

  const businessPin = String(env.BUSINESS_PIN || env.ADMIN_PIN || '1234');
  const barberPin = String(env.BARBER_PIN || env.ADMIN_PIN || '1234');
  const expected = role === 'negocio' ? businessPin : barberPin;
  if (pin !== expected) return json({ error: 'PIN incorrecto.' }, 401);

  const now = Date.now();
  const expiresAt = now + SESSION_HOURS * 60 * 60 * 1000;
  const secret = String(env.AUTH_SECRET || expected);
  const token = await signSession({
    role,
    barberId: role === 'barbero' ? barberId : '',
    iat: now,
    exp: expiresAt
  }, secret);

  return json({ token, role, barberId: role === 'barbero' ? barberId : '', expiresAt }, 200);
}
