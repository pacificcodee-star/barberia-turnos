/**
 * Cloudflare Pages Function: /api/staff-notify
 * Guarda la suscripción push del equipo (negocio y barberos) en KV.
 * Solo se puede usar con una sesión válida del panel.
 */
import { verifyToken } from '../session.js';
import { readStaffSubs, writeStaffSubs } from '../push-store.js';

const encoder = new TextEncoder();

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

async function subscriptionId(endpoint) {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(endpoint));
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 32);
}

function readSubscription(sub) {
  const endpoint = String((sub && sub.endpoint) || '');
  const p256dh = String((sub && sub.keys && sub.keys.p256dh) || '');
  const auth = String((sub && sub.keys && sub.keys.auth) || '');
  if (!/^https:\/\//.test(endpoint) || !p256dh || !auth) return null;
  return { endpoint, keys: { p256dh, auth } };
}

export async function onRequestPost(context) {
  const { request, env } = context;
  if (!env.TURNOS_KV) return json({ error: 'Falta el binding TURNOS_KV.' }, 500);
  const body = await request.json().catch(() => ({}));
  const session = await verifyToken(tokenFrom(request, body), env);
  if (!session) return json({ error: 'Inicia sesión para activar los avisos.' }, 401);

  const sub = readSubscription(body && body.subscription);
  if (!sub) return json({ error: 'Suscripción de notificaciones inválida.' }, 400);

  const id = await subscriptionId(sub.endpoint);
  const subs = await readStaffSubs(env);
  subs[id] = {
    id,
    endpoint: sub.endpoint,
    keys: sub.keys,
    role: session.role === 'negocio' ? 'negocio' : 'barbero',
    barberId: session.barberId || '',
    username: session.username || '',
    createdAt: new Date().toISOString()
  };
  await writeStaffSubs(env, subs);
  return json({ ok: true, id }, 200);
}

export async function onRequestDelete(context) {
  const { request, env } = context;
  if (!env.TURNOS_KV) return json({ error: 'Falta el binding TURNOS_KV.' }, 500);
  const body = await request.json().catch(() => ({}));
  const session = await verifyToken(tokenFrom(request, body), env);
  if (!session) return json({ error: 'Inicia sesión para desactivar los avisos.' }, 401);

  const endpoint = String((body && body.endpoint) || new URL(request.url).searchParams.get('endpoint') || '');
  if (!endpoint) return json({ ok: true }, 200);
  const id = await subscriptionId(endpoint);
  const subs = await readStaffSubs(env);
  delete subs[id];
  await writeStaffSubs(env, subs);
  return json({ ok: true }, 200);
}
