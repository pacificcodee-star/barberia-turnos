/** Cloudflare Pages Function: /api/config (lectura pública, escritura solo negocio). */
import { verifyToken } from '../session.js';
import { readConfig, writeConfig } from '../config-store.js';
import { isEvolutionConfigured, ensureInstance, deleteInstance, setInstanceWebhook } from '../whatsapp.js';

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

function webhookUrlFor(env, instance) {
  const base = String(env.APP_URL || 'https://turniqo.site').replace(/\/+$/, '');
  return base + '/api/whatsapp-webhook?instance=' + encodeURIComponent(instance);
}

/** Igual que nextWhatsAppInstance del panel: barberia_2, barberia_3, ... sin repetir. */
function nextWhatsAppInstance(barbers, excludeId, used) {
  for (let i = 2; i < 50; i++) {
    const name = 'barberia_' + i;
    if (!used.has(name) && !barbers.some((b) => String(b.id) !== String(excludeId) && String(b.whatsappInstance || '').toLowerCase() === name)) {
      return name;
    }
  }
  return '';
}

/** Crea/elimina instancias de Evolution para que haya exactamente una por barbero. */
async function syncEvolutionInstances(env, previousBarbers, nextBarbers) {
  if (!isEvolutionConfigured(env)) return;
  const prevMap = new Map();
  (previousBarbers || []).forEach((barber) => {
    const instance = String(barber.whatsappInstance || '').trim().toLowerCase();
    if (instance) prevMap.set(instance, String(barber.id));
  });
  const nextMap = new Map();
  (nextBarbers || []).forEach((barber) => {
    const instance = String(barber.whatsappInstance || '').trim().toLowerCase();
    if (instance) nextMap.set(instance, String(barber.id));
  });
  const tasks = [];
  // Instancias que ya no pertenecen a ningún barbero -> borrar
  for (const [instance, owner] of prevMap.entries()) {
    if (nextMap.get(instance) !== owner) {
      tasks.push(deleteInstance(env, instance).catch(() => null));
    }
  }
  // Instancias nuevas (barbero creado o instancia reasignada) -> crear y configurar webhook
  for (const [instance, owner] of nextMap.entries()) {
    if (prevMap.get(instance) !== owner) {
      tasks.push(
        ensureInstance(env, instance)
          .then((res) => (res.ok ? setInstanceWebhook(env, instance, webhookUrlFor(env, instance)) : null))
          .catch(() => null)
      );
    }
  }
  await Promise.allSettled(tasks);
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

  // Cada barbero recibe una instancia única; nunca se comparten entre barberos.
  const barbers = (Array.isArray(incoming.barbers) ? incoming.barbers : []).map((barber) => Object.assign({}, barber));
  const used = new Set();
  for (const barber of barbers) {
    let instance = String(barber.whatsappInstance || '').trim().toLowerCase();
    if (!instance || used.has(instance)) {
      instance = nextWhatsAppInstance(barbers, barber.id, used);
    }
    barber.whatsappInstance = instance;
    if (instance) used.add(instance);
  }
  const payload = Object.assign({}, incoming, { barbers });

  const previous = await readConfig(env);
  const config = await writeConfig(env, payload);
  await syncEvolutionInstances(env, previous.barbers || [], config.barbers || []);
  return json(config, 200);
}
