/** Cloudflare Pages Function: /api/unavailability (bloqueos por barbero). */
import { verifyToken } from '../session.js';
import { readUnavailability, writeUnavailability, normalizeEntry } from '../unavailability-store.js';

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
  if (!session) return json({ error: 'Inicia sesión para ver la disponibilidad.' }, 401);
  if (session.role !== 'negocio' && !session.barberId) return json({ error: 'La cuenta de barbero no tiene un perfil asignado.' }, 403);
  const data = await readUnavailability(env);
  const entries = session.role === 'negocio'
    ? data.entries
    : data.entries.filter((entry) => entry.barberId === session.barberId);
  return json({ entries }, 200);
}

export async function onRequestPost(context) {
  const { request, env } = context;
  if (!env.TURNOS_KV) return json({ error: 'Falta el binding TURNOS_KV.' }, 500);
  const body = await request.json().catch(() => ({}));
  const session = await verifyToken(tokenFrom(request, body), env);
  if (!session) return json({ error: 'Inicia sesión para cambiar tu disponibilidad.' }, 401);
  const isBarber = session.role !== 'negocio';
  if (isBarber && !session.barberId) return json({ error: 'La cuenta de barbero no tiene un perfil asignado.' }, 403);
  const action = String(body.action || 'save');

  const current = await readUnavailability(env);

  if (action === 'save') {
    const input = Array.isArray(body.entries) ? body.entries : [body.entry];
    const cleaned = input.map(normalizeEntry).filter(Boolean);
    if (!cleaned.length) return json({ error: 'Revisa la fecha y las horas: la salida debe ser mayor que la entrada.' }, 400);
    if (isBarber && cleaned.some((entry) => entry.barberId !== session.barberId)) {
      return json({ error: 'Solo puedes bloquearte a ti mismo.' }, 403);
    }
    const entries = current.entries.filter((item) => !cleaned.some((entry) =>
      item.id === entry.id || (item.barberId === entry.barberId && item.date === entry.date && item.start === entry.start)
    ));
    entries.push(...cleaned);
    const saved = await writeUnavailability(env, { entries });
    return json({ entries: isBarber ? saved.entries.filter((item) => item.barberId === session.barberId) : saved.entries }, 200);
  }

  if (action === 'delete_all') {
    const remaining = isBarber
      ? current.entries.filter((item) => item.barberId !== session.barberId)
      : [];
    const saved = await writeUnavailability(env, { entries: remaining });
    return json({ entries: isBarber ? saved.entries.filter((item) => item.barberId === session.barberId) : saved.entries, deleted: current.entries.length - saved.entries.length }, 200);
  }

  if (action === 'delete') {
    const id = String(body.id || '');
    const target = current.entries.find((item) => item.id === id);
    if (!target) return json({ error: 'Bloqueo no encontrado.' }, 404);
    if (isBarber && target.barberId !== session.barberId) return json({ error: 'Solo puedes quitar tus propios bloqueos.' }, 403);
    const saved = await writeUnavailability(env, { entries: current.entries.filter((item) => item.id !== id) });
    return json({ entries: isBarber ? saved.entries.filter((item) => item.barberId === session.barberId) : saved.entries }, 200);
  }

  return json({ error: 'Acción inválida.' }, 400);
}
