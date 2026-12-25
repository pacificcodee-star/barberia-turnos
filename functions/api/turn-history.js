/** Cloudflare Pages Function: /api/turn-history (historial real de turnos). */
import { verifyToken } from '../session.js';
import { listHistory, readHistory } from '../turn-history.js';

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }
  });
}

function tokenFrom(request) {
  const header = String(request.headers.get('Authorization') || '');
  if (/^Bearer\s+/i.test(header)) return header.replace(/^Bearer\s+/i, '').trim();
  return new URL(request.url).searchParams.get('token') || '';
}

export async function onRequestGet(context) {
  const { request, env } = context;
  if (!env.TURNOS_KV) return json({ error: 'Falta el binding TURNOS_KV.' }, 500);
  const session = await verifyToken(tokenFrom(request), env);
  if (!session) return json({ error: 'Inicia sesión para ver el historial.' }, 401);
  const scope = session.role === 'negocio' ? '' : session.barberId;
  const turns = await listHistory(env, { barberId: scope, limit: 1000 });

  // Clientes frecuentes: se agrupan por número de celular sobre todo el historial.
  const all = await readHistory(env);
  const byPhone = new Map();
  all.forEach((item) => {
    if (!item || !['atendido', 'finalizado'].includes(String(item.status || '').toLowerCase())) return;
    if (scope && item.barberId !== scope) return;
    const phone = String(item.phone || '').replace(/\D/g, '').slice(-10);
    if (!phone) return;
    const entry = byPhone.get(phone) || { phone, name: '', count: 0, total: 0, lastAt: '' };
    entry.count += 1;
    entry.total += Number(item.price) || 0;
    const at = String(item.updatedAt || '');
    if (item.client && at >= entry.lastAt) { entry.name = item.client; entry.lastAt = at; }
    byPhone.set(phone, entry);
  });
  const clients = Array.from(byPhone.values())
    .sort((a, b) => b.count - a.count || b.total - a.total)
    .slice(0, 30);

  return json({ turns, clients }, 200);
}
