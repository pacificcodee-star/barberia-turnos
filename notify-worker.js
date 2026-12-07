/**
 * Worker programado: revisa la fila cada minuto y envía push
 * cuando faltan 15 minutos (o cuando ya llegó el turno).
 */
const STATE_KEY = 'queue_state_v2';
const SUB_PREFIX = 'notify_sub_';
const STAFF_PREFIX = 'staff_push_';
const STAFF_EVENT_PREFIX = 'staff_event_';
const CONFIG_KEY = 'admin_config_v1';
const VAPID_PUBLIC_KEY = 'BG5jmpLSqdVbdfCmN2DSF70DPG_WSQx3bHSFPIfM6qSwm67vLuee_gPx27-XFcw8XGG2H0ln2___kjPq21Yxmeg';
const VAPID_SUBJECT = 'mailto:notificaciones@barberia-turnos.pages.dev';
const MINUTES_PER_TURN = 15;
const SERVICE_MINUTES = {
  'Corte': 20,
  'Corte y barba': 35,
  'Barba': 15,
  'Cejas / perfilado': 10
};
const encoder = new TextEncoder();

export default {
  async scheduled(event, env, ctx) { ctx.waitUntil(Promise.allSettled([run(env), runStaffEvents(env)])); },
  async fetch() { return new Response('barberia-turnos-notify ok'); }
};

function b64uToBytes(b64u) {
  const base64 = (b64u + '='.repeat((4 - (b64u.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(base64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
function bytesToB64u(bytes) {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function concatBytes(...arrays) {
  const len = arrays.reduce((n, a) => n + a.length, 0);
  const out = new Uint8Array(len);
  let o = 0;
  for (const a of arrays) { out.set(a, o); o += a.length; }
  return out;
}

async function hkdf(salt, ikm, info, length) {
  const key = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits(
    { name: 'HKDF', hash: 'SHA-256', salt: salt, info: info }, key, length * 8
  ));
}

async function encryptPayload(subscription, payload) {
  const uaPublic = b64uToBytes(subscription.keys.p256dh);
  const authSecret = b64uToBytes(subscription.keys.auth);

  const ecdh = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const asPublic = new Uint8Array(await crypto.subtle.exportKey('raw', ecdh.publicKey));
  const uaKey = await crypto.subtle.importKey('raw', uaPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: uaKey }, ecdh.privateKey, 256));

  const keyInfo = concatBytes(encoder.encode('WebPush: info\0'), uaPublic, asPublic);
  const ikm = await hkdf(shared, authSecret, keyInfo, 32);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdf(salt, ikm, encoder.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(salt, ikm, encoder.encode('Content-Encoding: nonce\0'), 12);

  const aes = await crypto.subtle.importKey('raw', cek, { name: 'AES-GCM' }, false, ['encrypt']);
  const plain = concatBytes(encoder.encode(JSON.stringify(payload)), new Uint8Array([2]));
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, aes, plain));

  const header = new Uint8Array(16 + 4 + 1 + asPublic.length);
  header.set(salt, 0);
  new DataView(header.buffer).setUint32(16, 4096, false);
  header[20] = asPublic.length;
  header.set(asPublic, 21);
  return concatBytes(header, cipher);
}

async function vapidToken(audience, privateKeyB64) {
  const now = Math.floor(Date.now() / 1000);
  const head = bytesToB64u(encoder.encode(JSON.stringify({ alg: 'ES256', typ: 'JWT' })));
  const body = bytesToB64u(encoder.encode(JSON.stringify({ aud: audience, exp: now + 43200, sub: VAPID_SUBJECT })));
  const unsigned = head + '.' + body;
  const key = await crypto.subtle.importKey(
    'pkcs8', b64uToBytes(privateKeyB64), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']
  );
  const sig = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, encoder.encode(unsigned)));
  return unsigned + '.' + bytesToB64u(sig);
}

async function sendPush(sub, payload, env) {
  if (!env.VAPID_PRIVATE_KEY) { console.error('Falta VAPID_PRIVATE_KEY'); return 'error'; }
  const audience = new URL(sub.endpoint).origin;
  const token = await vapidToken(audience, env.VAPID_PRIVATE_KEY);
  const body = await encryptPayload(sub, payload);
  const res = await fetch(sub.endpoint, {
    method: 'POST',
    headers: {
      'Authorization': 'vapid t=' + token + ', k=' + VAPID_PUBLIC_KEY,
      'Content-Type': 'application/octet-stream',
      'Content-Encoding': 'aes128gcm',
      'TTL': '86400',
      'Urgency': 'high'
    },
    body
  });
  if (res.status === 404 || res.status === 410) return 'gone';
  if (!res.ok) { console.error('Push fallido', res.status, await res.text()); return 'error'; }
  return 'sent';
}

function serviceDuration(service, explicit) {
  const n = Number(explicit);
  if (Number.isFinite(n) && n > 0) return Math.min(Math.floor(n), 180);
  return SERVICE_MINUTES[String(service || '').trim()] || 15;
}

function estimatedMinutesLeft(barber, waitingIndex) {
  const now = Date.now();
  let ms = 0;
  if (barber.currentNumber > 0) {
    const duration = serviceDuration(barber.currentService, barber.currentDuration) * 60000;
    const started = Date.parse(barber.currentStartedAt || '');
    const elapsed = Number.isFinite(started) ? Math.max(0, now - started) : 0;
    ms += Math.max(0, duration - elapsed);
  }
  const waiting = Array.isArray(barber.waiting) ? barber.waiting : [];
  for (let i = 0; i < waitingIndex; i++) {
    ms += serviceDuration(waiting[i] && waiting[i].service, waiting[i] && waiting[i].duration) * 60000;
  }
  return Math.ceil(ms / 60000);
}

function findTurn(state, code) {
  if (!state || !state.barbers) return null;
  for (const barber of Object.values(state.barbers)) {
    if (!barber) continue;
    if (String(barber.currentCode || '').toUpperCase() === code && barber.currentNumber > 0) {
      return { type: 'current', barber };
    }
    const waiting = Array.isArray(barber.waiting) ? barber.waiting : [];
    const index = waiting.findIndex((item) => String(item && item.code || '').toUpperCase() === code);
    if (index >= 0) return { type: 'waiting', index, barber };
  }
  return null;
}

export { encryptPayload, vapidToken, findTurn, estimatedMinutesLeft, runStaffEvents };

async function run(env) {
  if (!env.TURNOS_KV) return;
  const raw = await env.TURNOS_KV.get(STATE_KEY);
  if (!raw) return;
  let state;
  try { state = JSON.parse(raw); } catch { return; }

  const list = await env.TURNOS_KV.list({ prefix: SUB_PREFIX });
  for (const key of list.keys) {
    const stored = await env.TURNOS_KV.get(key.name);
    if (!stored) continue;
    let sub;
    try { sub = JSON.parse(stored); } catch { continue; }

    const found = findTurn(state, String(sub.code || '').toUpperCase());
    if (!found) { await env.TURNOS_KV.delete(key.name); continue; }

    const minutesLeft = found.type === 'current' ? 0 : estimatedMinutesLeft(found.barber, found.index);
    if (minutesLeft > MINUTES_PER_TURN) {
      if (sub.notifiedSoon) { sub.notifiedSoon = false; await env.TURNOS_KV.put(key.name, JSON.stringify(sub)); }
      continue;
    }

    const payload = found.type === 'current'
      ? { title: '¡Es tu turno!', body: 'Pasa con tu barbero.', tag: 'turno-' + sub.code, url: '/turno?code=' + sub.code }
      : { title: 'Faltan ' + minutesLeft + ' minutos para tu turno', body: 'Tu turno está por llegar. Prepárate.', tag: 'turno-' + sub.code, url: '/turno?code=' + sub.code };

    if (found.type === 'current' && sub.notifiedNow) continue;
    if (found.type === 'waiting' && sub.notifiedSoon) continue;

    const result = await sendPush(sub, payload, env);
    if (result === 'gone') { await env.TURNOS_KV.delete(key.name); continue; }
    if (result !== 'sent') continue;

    if (found.type === 'current') sub.notifiedNow = true;
    else sub.notifiedSoon = true;
    sub.lastNotifiedAt = new Date().toISOString();
    await env.TURNOS_KV.put(key.name, JSON.stringify(sub));
  }

}

/** Envía al equipo los avisos de turnos nuevos, cancelados y renovados. */
async function runStaffEvents(env) {
  const events = await env.TURNOS_KV.list({ prefix: STAFF_EVENT_PREFIX });
  if (!events.keys.length) return;
  const staff = await env.TURNOS_KV.list({ prefix: STAFF_PREFIX });

  let barberNames = {};
  try {
    const cfg = JSON.parse((await env.TURNOS_KV.get(CONFIG_KEY)) || '{}');
    (cfg.barbers || []).forEach((barber) => { barberNames[barber.id] = barber.name; });
  } catch { barberNames = {}; }

  for (const key of events.keys.slice(0, 30)) {
    const stored = await env.TURNOS_KV.get(key.name);
    if (!stored) continue;
    let eventData;
    try { eventData = JSON.parse(stored); } catch { await env.TURNOS_KV.delete(key.name); continue; }

    const barberName = barberNames[eventData.barberId] || '';
    for (const staffKey of staff.keys) {
      const staffStored = await env.TURNOS_KV.get(staffKey.name);
      if (!staffStored) continue;
      let sub;
      try { sub = JSON.parse(staffStored); } catch { continue; }
      if (sub.role === 'barbero' && sub.barberId && sub.barberId !== eventData.barberId) continue;

      let title = 'Nuevo turno en la fila';
      let body = '#' + eventData.number + ' ' + (eventData.name || 'Cliente') + ' · ' + (eventData.service || 'Servicio');
      if (eventData.type === 'cancel') title = 'Turno cancelado';
      if (eventData.type === 'renew') {
        title = 'Turno renovado';
        body = '#' + eventData.number + ' → #' + eventData.newNumber + ' ' + (eventData.name || 'Cliente');
      }
      if (barberName) body += ' · ' + barberName;

      const result = await sendPush(sub, {
        title,
        body,
        tag: 'staff-' + (eventData.type || 'join') + '-' + (eventData.code || Date.now()),
        url: '/acceso'
      }, env);
      if (result === 'gone') await env.TURNOS_KV.delete(staffKey.name);
    }
    await env.TURNOS_KV.delete(key.name);
  }
}
