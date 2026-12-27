/** Cloudflare Pages Function: /api/config (lectura pública, escritura solo negocio). */
import { verifyToken } from '../session.js';
import { readConfig, writeConfig } from '../config-store.js';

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

export async function onRequestGet(context) {
  const { request, env } = context;
  if (!env.TURNOS_KV) return json({ error: 'Falta el binding TURNOS_KV.' }, 500);
  const config = await readConfig(env);
  const header = String(request.headers.get('Authorization') || '');
  const token = /^Bearer\s+/i.test(header)
    ? header.replace(/^Bearer\s+/i, '').trim()
    : new URL(request.url).searchParams.get('token') || '';
  const session = token ? await verifyToken(token, env) : null;
  if (session && session.role === 'negocio') return json(config, 200);
  if (session) {
    if (session.role !== 'negocio' && !session.barberId) return json({ error: 'La cuenta de barbero no tiene un perfil asignado.' }, 403);
    return json(Object.assign({}, config, {
      barbers: (config.barbers || [])
        .filter((barber) => session.role === 'negocio' || barber.id === session.barberId)
        .map((barber) => {
          const copy = Object.assign({}, barber);
          delete copy.email;
          return copy;
        })
    }), 200);
  }
  // Público: sin números de WhatsApp, correos ni instancias internas del equipo.
  return json(Object.assign({}, config, {
    barbers: (config.barbers || []).map((barber) => {
      const copy = Object.assign({}, barber);
      delete copy.whatsapp;
      delete copy.email;
      delete copy.whatsappInstance;
      return copy;
    })
  }), 200);
}

export async function onRequestPost(context) {
  const { request, env } = context;
  if (!env.TURNOS_KV) return json({ error: 'Falta el binding TURNOS_KV.' }, 500);
  const body = await request.json().catch(() => ({}));
  const session = await verifyToken(body.token, env);
  if (!session || session.role !== 'negocio') return json({ error: 'Solo el negocio puede editar la configuración.' }, 403);
  const incoming = body.config || body;
  const emails = (Array.isArray(incoming.barbers) ? incoming.barbers : [])
    .map((barber) => String((barber && barber.email) || '').trim().toLowerCase())
    .filter(Boolean);
  if (emails.some((email) => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) {
    return json({ error: 'Uno de los correos de los barberos no es válido.' }, 400);
  }
  if (new Set(emails).size !== emails.length) {
    return json({ error: 'Cada barbero debe tener un correo de recuperación diferente.' }, 409);
  }
  const config = await writeConfig(env, incoming);
  return json(config, 200);
}
