/**
 * Cloudflare Pages Function: /api/notify
 * Guarda la suscripción push del cliente, vinculada al código de su turno.
 */
import { readClientSubs, writeClientSubs } from '../push-store.js';

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }
  });
}

function cleanCode(v) {
  return String(v || '').trim().toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 24);
}
function cleanId(v) {
  return String(v || '').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 40);
}

export async function onRequestPost(context) {
  const { request, env } = context;
  if (!env.TURNOS_KV) return json({ error: 'Falta el binding TURNOS_KV.' }, 500);

  let body;
  try { body = await request.json(); } catch { return json({ error: 'Solicitud inválida.' }, 400); }

  const code = cleanCode(body && body.code);
  const action = String((body && body.action) || 'subscribe');

  if (action === 'unsubscribe') {
    if (!code) return json({ ok: true });
    const subs = await readClientSubs(env);
    delete subs[code];
    await writeClientSubs(env, subs);
    return json({ ok: true });
  }

  if (!code) return json({ error: 'Falta el código del turno.' }, 400);
  const sub = body && body.subscription;
  const endpoint = String((sub && sub.endpoint) || '');
  const p256dh = String((sub && sub.keys && sub.keys.p256dh) || '');
  const auth = String((sub && sub.keys && sub.keys.auth) || '');

  if (!/^https:\/\//.test(endpoint) || !p256dh || !auth) {
    return json({ error: 'Suscripción de notificaciones inválida.' }, 400);
  }

  const subs = await readClientSubs(env);
  subs[code] = {
    code,
    barberId: cleanId(body.barberId),
    endpoint,
    keys: { p256dh, auth },
    notifiedSoon: false,
    notifiedNow: false,
    createdAt: new Date().toISOString()
  };
  await writeClientSubs(env, subs);

  return json({ ok: true });
}
