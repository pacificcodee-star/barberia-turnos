/** Cloudflare Pages Function: /api/whatsapp-instance (conexión de WhatsApp por barbero). */
import { verifyToken } from '../session.js';
import { readConfig } from '../config-store.js';
import { isEvolutionConfigured, instanceState, connectInstance, restartInstance, setInstanceWebhook } from '../whatsapp.js';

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
  const barber = (config.barbers || []).find((item) => item.id === id) || null;
  return { config, barber, id };
}

function webhookUrlFor(env, instance) {
  const base = String(env.APP_URL || 'https://turniqo.site').replace(/\/+$/, '');
  return base + '/api/whatsapp-webhook?instance=' + encodeURIComponent(instance);
}

export async function onRequestGet(context) {
  const { request, env } = context;
  const session = await verifyToken(tokenFrom(request), env);
  if (!session) return json({ error: 'Inicia sesión para ver WhatsApp.' }, 401);
  const { barber, id } = await resolveBarber(env, session, new URL(request.url).searchParams.get('barberId'));
  if (!barber) return json({ error: 'Barbero no encontrado.' }, 404);
  const instance = barber.whatsappInstance || '';
  const configured = isEvolutionConfigured(env);
  return json({
    barber: { id: barber.id, name: barber.name, whatsapp: barber.whatsapp || '' },
    instance,
    configured,
    state: configured && instance ? await instanceState(env, instance) : null,
    webhookUrl: instance ? webhookUrlFor(env, instance) : ''
  }, 200);
}

export async function onRequestPost(context) {
  const { request, env } = context;
  const body = await request.json().catch(() => ({}));
  const session = await verifyToken(tokenFrom(request, body), env);
  if (!session) return json({ error: 'Inicia sesión para conectar WhatsApp.' }, 401);
  const { barber } = await resolveBarber(env, session, body.barberId);
  if (!barber) return json({ error: 'Barbero no encontrado.' }, 404);
  const instance = barber.whatsappInstance || '';
  if (!instance) return json({ error: 'Este barbero no tiene una instancia de WhatsApp asignada.' }, 400);
  if (!isEvolutionConfigured(env)) return json({ error: 'Falta configurar Evolution API en el servidor.' }, 503);

  const action = String(body.action || 'connect');
  if (action === 'connect') {
    const result = await connectInstance(env, instance);
    if (!result.ok && result.error) result.error = 'Evolution: ' + result.error;
    return json(result, result.ok ? 200 : 502);
  }
  if (action === 'restart') {
    const result = await restartInstance(env, instance);
    if (!result.ok && result.error) result.error = 'Evolution: ' + result.error;
    return json(result, result.ok ? 200 : 502);
  }
  if (action === 'webhook') {
    const url = webhookUrlFor(env, instance);
    const result = await setInstanceWebhook(env, instance, url);
    return json({ ok: result.ok, webhookUrl: url, status: result.status }, result.ok ? 200 : 502);
  }
  return json({ error: 'Acción inválida.' }, 400);
}
