/** Cloudflare Pages Function: /api/whatsapp-chats (ver y eliminar chats de WhatsApp). */
import { verifyToken } from '../session.js';
import { readChats, writeChats } from '../whatsapp-chats-store.js';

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

export async function onRequestGet(context) {
  const { request, env } = context;
  if (!env.TURNOS_KV) return json({ error: 'Falta el binding TURNOS_KV.' }, 500);
  const session = await verifyToken(tokenFrom(request), env);
  if (!session) return json({ error: 'Inicia sesión para ver los chats.' }, 401);
  const allowed = (chat) => session.role === 'negocio' || chat.barberId === session.barberId;
  const data = await readChats(env);

  const id = String(new URL(request.url).searchParams.get('id') || '');
  if (id) {
    const chat = data.chats[id];
    if (!chat || !allowed(chat)) return json({ error: 'Chat no encontrado.' }, 404);
    return json({ chat }, 200);
  }

  const chats = Object.values(data.chats)
    .filter(allowed)
    .map((chat) => ({
      id: chat.id,
      barberId: chat.barberId,
      phone: chat.phone,
      name: chat.name,
      updatedAt: chat.updatedAt,
      count: chat.messages.length,
      last: chat.messages.length ? chat.messages[chat.messages.length - 1] : null
    }));
  return json({ chats }, 200);
}

export async function onRequestPost(context) {
  const { request, env } = context;
  if (!env.TURNOS_KV) return json({ error: 'Falta el binding TURNOS_KV.' }, 500);
  const body = await request.json().catch(() => ({}));
  const session = await verifyToken(tokenFrom(request, body), env);
  if (!session) return json({ error: 'Inicia sesión para gestionar los chats.' }, 401);

  if (String(body.action || '') !== 'delete') return json({ error: 'Acción inválida.' }, 400);
  const id = String(body.id || '');
  const data = await readChats(env);
  const chat = data.chats[id];
  if (!chat) return json({ error: 'Chat no encontrado.' }, 404);
  if (session.role !== 'negocio' && chat.barberId !== session.barberId) {
    return json({ error: 'Solo puedes eliminar tus propios chats.' }, 403);
  }
  delete data.chats[id];
  const saved = await writeChats(env, data);
  return json({ ok: true, chats: Object.keys(saved.chats).length }, 200);
}
