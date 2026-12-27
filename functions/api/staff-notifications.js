/** Cloudflare Pages Function: /api/staff-notifications (campana del equipo). */
import { verifyToken } from '../session.js';
import { listStaffNotices, readSeenState, markStaffSeen, clearStaffNotices } from '../staff-notices.js';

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

function tokenFrom(request, body) {
  const header = String(request.headers.get('Authorization') || '');
  if (/^Bearer\s+/i.test(header)) return header.replace(/^Bearer\s+/i, '').trim();
  return String((body && body.token) || '') || new URL(request.url).searchParams.get('token') || '';
}

function scopeFor(session) {
  return session.role === 'negocio' ? 'negocio' : 'barbero:' + String(session.barberId || '');
}

export async function onRequestGet(context) {
  const { request, env } = context;
  if (!env.TURNOS_KV) return json({ error: 'Falta el binding TURNOS_KV.' }, 500);
  const session = await verifyToken(tokenFrom(request), env);
  if (!session) return json({ error: 'Inicia sesión para ver los avisos.' }, 401);

  if (session.role !== 'negocio' && !session.barberId) return json({ error: 'La cuenta de barbero no tiene un perfil asignado.' }, 403);
  const notices = (await listStaffNotices(env)).filter((notice) => {
    if (session.role === 'negocio') return true;
    return notice.barberId === session.barberId;
  });
  const seen = await readSeenState(env);
  const readAt = seen[scopeFor(session)] || '';
  const unread = notices.filter((notice) => !readAt || String(notice.at) > readAt).length;
  return json({
    notifications: notices.slice(0, 30),
    unread,
    readAt,
    realtime: !!(env.NOTIFY_WAKE_URL && env.NOTIFY_SECRET)
  });
}

export async function onRequestPost(context) {
  const { request, env } = context;
  if (!env.TURNOS_KV) return json({ error: 'Falta el binding TURNOS_KV.' }, 500);
  const body = await request.json().catch(() => ({}));
  const session = await verifyToken(tokenFrom(request, body), env);
  if (!session) return json({ error: 'Inicia sesión para gestionar los avisos.' }, 401);
  if (session.role !== 'negocio' && !session.barberId) return json({ error: 'La cuenta de barbero no tiene un perfil asignado.' }, 403);

  const action = String((body && body.action) || 'seen');
  if (action === 'seen') {
    await markStaffSeen(env, scopeFor(session));
    return json({ ok: true });
  }
  if (action === 'clear') {
    if (session.role !== 'negocio') return json({ error: 'Solo el negocio puede borrar todos los avisos.' }, 403);
    await clearStaffNotices(env);
    return json({ ok: true });
  }
  return json({ error: 'Acción inválida.' }, 400);
}
