/** Cloudflare Pages Function: /api/whatsapp-send (mensajes manuales del barbero). */
import { verifyToken } from '../session.js';
import { readConfig } from '../config-store.js';
import { sendWhatsApp, normalizePhone } from '../whatsapp.js';
import { appendChatMessage } from '../whatsapp-chats-store.js';

const LOG_KEY = 'whatsapp_log_v1';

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

async function resolveBarber(env, session, requestedId) {
  const config = await readConfig(env);
  const id = session.role === 'negocio'
    ? String(requestedId || (config.barbers[0] || {}).id || '')
    : String(session.barberId || '');
  return (config.barbers || []).find((item) => item.id === id) || null;
}

async function readLog(env) {
  try {
    const raw = await env.TURNOS_KV.get(LOG_KEY);
    const list = raw ? JSON.parse(raw) : [];
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

export async function onRequestGet(context) {
  const { request, env } = context;
  const session = await verifyToken(tokenFrom(request), env);
  if (!session) return json({ error: 'Inicia sesión para ver los mensajes.' }, 401);
  const log = await readLog(env);
  const list = session.role === 'negocio'
    ? log
    : log.filter((item) => item.barberId === session.barberId);
  return json({ messages: list.slice(0, 20) }, 200);
}

export async function onRequestPost(context) {
  const { request, env } = context;
  const body = await request.json().catch(() => ({}));
  const session = await verifyToken(tokenFrom(request, body), env);
  if (!session) return json({ error: 'Inicia sesión para enviar WhatsApp.' }, 401);
  if (!env.TURNOS_KV) return json({ error: 'Falta el binding TURNOS_KV.' }, 500);

  const barber = await resolveBarber(env, session, body.barberId);
  if (!barber) return json({ error: 'Barbero no encontrado.' }, 404);
  if (!barber.whatsappInstance) return json({ error: 'Este barbero no tiene una instancia de WhatsApp asignada.' }, 400);

  const to = normalizePhone(body.to, env.WHATSAPP_DEFAULT_COUNTRY);
  const message = String(body.message || '').replace(/\s+/g, ' ').trim().slice(0, 800);
  if (to.length < 10) return json({ error: 'Escribe un número de WhatsApp válido.' }, 400);
  if (!message) return json({ error: 'Escribe el mensaje.' }, 400);

  const result = await sendWhatsApp(env, to, message, { instance: barber.whatsappInstance });
  const entry = {
    id: Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6),
    at: new Date().toISOString(),
    barberId: barber.id,
    instance: barber.whatsappInstance,
    to,
    message,
    ok: !!result.ok,
    status: result.status || 0,
    reason: result.reason || ''
  };
  const log = await readLog(env);
  log.unshift(entry);
  await env.TURNOS_KV.put(LOG_KEY, JSON.stringify(log.slice(0, 200)));

  if (result.ok) {
    await appendChatMessage(env, { barberId: barber.id, phone: to, dir: 'out', text: message });
  }

  if (!result.ok) {
    return json({ error: result.reason === 'not-configured' ? 'WhatsApp no está configurado en Cloudflare.' : 'No se pudo enviar el mensaje.', entry }, 502);
  }
  return json({ ok: true, entry }, 200);
}
