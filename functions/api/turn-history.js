/** Cloudflare Pages Function: /api/turn-history (historial real de turnos). */
import { verifyToken } from '../session.js';
import { listHistory } from '../turn-history.js';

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
  const turns = await listHistory(env, {
    barberId: session.role === 'negocio' ? '' : session.barberId,
    limit: 100
  });
  return json({ turns }, 200);
}
