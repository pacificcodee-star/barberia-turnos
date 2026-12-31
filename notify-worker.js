/**
 * Worker programado: revisa la fila cada minuto y envía push
 * cuando faltan 15 minutos (o cuando ya llegó el turno).
 */
import { addStaffNotice, addStaffNotices } from './functions/staff-notices.js';
import { businessDayKey, collectLeftovers, clearLeftovers } from './functions/queue-day.js';
import { recordTurn, recordTurns } from './functions/turn-history.js';
import { notifyWhatsApp, sendWhatsApp, turnThanksMessage, turnConfirmRequestMessage, turnNoShowMessage } from './functions/whatsapp.js';
import { businessParts } from './functions/business-time.js';
import { readClientSubs, writeClientSubs, readStaffSubs, writeStaffSubs, readStaffEvents, writeStaffEvents } from './functions/push-store.js';

const STATE_KEY = 'queue_state_v2';
const CONFIG_KEY = 'admin_config_v1';
const VAPID_PUBLIC_KEY = 'BG5jmpLSqdVbdfCmN2DSF70DPG_WSQx3bHSFPIfM6qSwm67vLuee_gPx27-XFcw8XGG2H0ln2___kjPq21Yxmeg';
const VAPID_SUBJECT = 'https://turniqo.site';
const MINUTES_PER_TURN = 15;
const SERVICE_MINUTES = {
  'Corte': 20,
  'Corte + barba': 35,
  'Barba': 15,
  'Cejas / perfilado': 10
};
const encoder = new TextEncoder();

export default {
  async scheduled(event, env, ctx) {
    ctx.waitUntil((async () => {
      try {
        await withTurnLock(env, async () => {
          await runBusinessDayRollover(env);
          await runConfirmPrompt(env);
          await runConfirmTimeout(env);
          await runApproachTimeout(env);
          await runAutoDone(env);
          await runAutoAttend(env);
        });
      } catch (error) { console.error('Mantenimiento de la fila', error); }
      try { await runStaffEvents(env); } catch (error) { console.error('Avisos del equipo', error); }
      try { await run(env); } catch (error) { console.error('Avisos de turnos', error); }
      try { await runWhatsAppOutbox(env); } catch (error) { console.error('Reintento de WhatsApp', error); }
    })());
  },
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const auth = request.headers.get('Authorization') || '';
    const authorized = !!env.NOTIFY_SECRET && auth === 'Bearer ' + env.NOTIFY_SECRET;
    if (request.method === 'POST' && url.pathname === '/wake') {
      if (!authorized) return new Response('forbidden', { status: 403 });
      ctx.waitUntil(runStaffEvents(env));
      return new Response('ok');
    }
    if (request.method === 'POST' && url.pathname === '/next-number') {
      if (!authorized) return new Response('forbidden', { status: 403 });
      if (!env.TURN_COUNTER) return new Response('no counter', { status: 503 });
      const body = await request.json().catch(() => ({}));
      const id = env.TURN_COUNTER.idFromName('global');
      const stub = env.TURN_COUNTER.get(id);
      const target = 'https://counter/next?barberId=' + encodeURIComponent(String(body.barberId || '')) +
        '&day=' + encodeURIComponent(String(body.day || '')) +
        '&floor=' + encodeURIComponent(String(body.floor || 0));
      const response = await stub.fetch(target, { method: 'GET' });
      const data = await response.json().catch(() => ({}));
      return new Response(JSON.stringify({ number: Number(data.number) || 0 }), {
        status: response.ok ? 200 : 503,
        headers: { 'Content-Type': 'application/json' }
      });
    }
    if (request.method === 'POST' && (url.pathname === '/queue-lock' || url.pathname === '/queue-unlock')) {
      if (!authorized) return new Response('forbidden', { status: 403 });
      if (!env.TURN_COUNTER) return new Response('no counter', { status: 503 });
      const body = await request.json().catch(() => ({}));
      const stub = env.TURN_COUNTER.get(env.TURN_COUNTER.idFromName('global'));
      const locking = url.pathname === '/queue-lock';
      const target = 'https://counter/' + (locking ? 'lock' : 'unlock') +
        '?token=' + encodeURIComponent(String(body.token || '')) +
        (locking ? '&lease=' + encodeURIComponent(String(body.lease || 15000)) : '');
      const response = await stub.fetch(target, { method: 'GET' });
      return new Response(response.body, {
        status: response.status,
        headers: { 'Content-Type': 'application/json' }
      });
    }
    return new Response('barberia-turnos-notify ok');
  }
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
  // Notificaciones del navegador desactivadas: no se envía nada.
  return 'skip';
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
  for (const [barberId, barber] of Object.entries(state.barbers)) {
    if (!barber) continue;
    if (String(barber.currentCode || '').toUpperCase() === code && barber.currentNumber > 0) {
      return { type: 'current', barber, barberId };
    }
    const waiting = Array.isArray(barber.waiting) ? barber.waiting : [];
    const index = waiting.findIndex((item) => String(item && item.code || '').toUpperCase() === code);
    if (index >= 0) return { type: 'waiting', index, barber, barberId };
  }
  return null;
}

export { encryptPayload, vapidToken, findTurn, estimatedMinutesLeft, runStaffEvents, runMilestones, runAutoDone, runAutoAttend, runBusinessDayRollover, runWhatsAppOutbox, runConfirmTimeout, runConfirmPrompt, runApproachTimeout };

async function run(env) {
  if (!env.TURNOS_KV) return;
  const raw = await env.TURNOS_KV.get(STATE_KEY);
  if (!raw) return;
  let state;
  try { state = JSON.parse(raw); } catch { return; }

  const subs = await readClientSubs(env);
  let changed = false;
  for (const [code, sub] of Object.entries(subs)) {
    const found = findTurn(state, String(code || sub.code || '').toUpperCase());
    if (!found) { delete subs[code]; changed = true; continue; }

    const minutesLeft = found.type === 'current' ? 0 : estimatedMinutesLeft(found.barber, found.index);
    if (minutesLeft > MINUTES_PER_TURN) {
      if (sub.notifiedSoon) { sub.notifiedSoon = false; changed = true; }
      continue;
    }
    // Si es el primero y el barbero está libre, ya se le pidió confirmar al sacar el turno.
    if (found.type === 'waiting' && found.index === 0 && found.barber.currentNumber === 0) continue;

    const turnCode = sub.code || code;
    const payload = found.type === 'current'
      ? { title: '¡Es tu turno!', body: 'Pasa con tu barbero.', tag: 'turno-' + turnCode, url: '/turno?code=' + turnCode }
      : { title: 'Faltan ' + minutesLeft + ' minutos para tu turno', body: 'Tu turno está por llegar. Prepárate.', tag: 'turno-' + turnCode, url: '/turno?code=' + turnCode };

    if (found.type === 'current' && sub.notifiedNow) continue;
    if (found.type === 'waiting' && sub.notifiedSoon) continue;

    const result = await sendPush(sub, payload, env);
    if (result === 'gone') { delete subs[code]; changed = true; continue; }
    if (result !== 'sent') continue;

    if (found.type === 'current') sub.notifiedNow = true;
    else sub.notifiedSoon = true;
    sub.lastNotifiedAt = new Date().toISOString();
    changed = true;
  }
  if (changed) await writeClientSubs(env, subs);

  await runMilestones(env, state);
}

/** Avisa al equipo cuando un turno en espera está a 15 minutos o menos. */
async function runMilestones(env, state) {
  const upcoming = [];
  for (const [barberId, barber] of Object.entries(state.barbers || {})) {
    (Array.isArray(barber.waiting) ? barber.waiting : []).forEach((item, index) => {
      const minutesLeft = estimatedMinutesLeft(barber, index);
      if (minutesLeft <= MINUTES_PER_TURN) {
        upcoming.push({ barberId, item, minutesLeft, skipReminder: index === 0 && barber.currentNumber === 0 });
      }
    });
  }
  if (!upcoming.length) return;

  const MILESTONE_KEY = 'staff_milestone_seen_v1';
  let seen = {};
  try { seen = JSON.parse((await env.TURNOS_KV.get(MILESTONE_KEY)) || '{}') || {}; } catch { seen = {}; }
  const cutoff = Date.now() - 2 * 86400000;
  Object.keys(seen).forEach((key) => { if (Number(seen[key]) < cutoff) delete seen[key]; });

  let barberNames = {};
  let barberInstances = {};
  let businessAddress = '';
  let businessName = '';
  try {
    const cfg = JSON.parse((await env.TURNOS_KV.get(CONFIG_KEY)) || '{}');
    businessAddress = cfg.address || '';
    businessName = cfg.businessName || '';
    (cfg.barbers || []).forEach((barber) => {
      barberNames[barber.id] = barber.name;
      barberInstances[barber.id] = barber.whatsappInstance || '';
    });
  } catch { barberNames = {}; barberInstances = {}; businessAddress = ''; }

  let changed = false;
  let stateChanged = false;
  for (const entry of upcoming) {
    if (entry.skipReminder) continue;
    const code = String(entry.item.code || '');
    if (!code || seen['soon:' + code]) continue;
    seen['soon:' + code] = Date.now();
    changed = true;
    const client = String((entry.item.name || '') + ' ' + (entry.item.lastName || '')).trim() || 'Cliente';
    await addStaffNotice(env, {
      type: 'soon', actor: 'cliente', barberId: entry.barberId, code,
      number: entry.item.number, client, service: entry.item.service || '', minutesLeft: entry.minutesLeft
    });
    await pushStaff(env, {
      title: 'Turno próximo',
      body: '#' + entry.item.number + ' ' + client + ' · faltan ' + entry.minutesLeft + ' min' + (barberNames[entry.barberId] ? ' · ' + barberNames[entry.barberId] : ''),
      tag: 'staff-soon-' + code,
      url: '/acceso'
    }, entry.barberId);
  }
  if (changed) await env.TURNOS_KV.put(MILESTONE_KEY, JSON.stringify(seen));
  if (stateChanged) await env.TURNOS_KV.put(STATE_KEY, JSON.stringify(state));
}

function specialPercentFor(config, date) {
  const key = businessParts(date).dateKey;
  const rule = (config.specialDates || []).find((item) => item && item.date === key);
  return rule ? Math.min(Number(rule.percent) || 0, 200) : 0;
}

/** Tras 10 minutos de haber avisado que se acerque, empieza a correr el servicio. */
async function runApproachTimeout(env) {
  if (!env.TURNOS_KV) return;
  const raw = await env.TURNOS_KV.get(STATE_KEY);
  if (!raw) return;
  let state;
  try { state = JSON.parse(raw); } catch { return; }
  const now = Date.now();
  let changed = false;
  for (const [barberId, barber] of Object.entries(state.barbers || {})) {
    if (!barber || barber.currentNumber <= 0 || barber.currentStatus !== 'acercandose' || barber.currentConfirmed === true) continue;
    const at = Date.parse(barber.approachAt || '');
    if (!Number.isFinite(at) || now - at < 10 * 60000) continue;
    barber.currentStatus = 'atendiendo';
    barber.currentStartedAt = new Date().toISOString();
    barber.approachAt = '';
    changed = true;
    await addStaffNotice(env, {
      type: 'attend', actor: 'equipo', barberId,
      number: barber.currentNumber, code: barber.currentCode,
      client: String((barber.currentName || '') + ' ' + (barber.currentLastName || '')).trim(),
      service: barber.currentService || ''
    });
    await recordTurn(env, { id: barber.currentCode, status: 'atendiendo', by: 'sistema' });
  }
  if (changed) await env.TURNOS_KV.put(STATE_KEY, JSON.stringify(state));
}

/** Cierra los turnos cuyo tiempo de servicio ya terminó y envía el agradecimiento. */
async function runAutoDone(env) {
  if (!env.TURNOS_KV) return;
  const raw = await env.TURNOS_KV.get(STATE_KEY);
  if (!raw) return;
  let state;
  try { state = JSON.parse(raw); } catch { return; }
  const config = JSON.parse((await env.TURNOS_KV.get(CONFIG_KEY)) || '{}');
  const now = Date.now();
  let changed = false;

  for (const [barberId, barber] of Object.entries(state.barbers || {})) {
    if (!barber || barber.currentNumber <= 0 ||
        (barber.currentStatus !== 'atendiendo' && !(barber.currentStatus === 'acercandose' && barber.currentConfirmed === true))) continue;
    // Si el cliente confirmó y el turno aún está en acercamiento, el bloque
    // reservado termina en scheduledAt + duración. Si ya inició la atención,
    // se respeta el inicio real para no cerrar antes de tiempo.
    const started = Date.parse(barber.currentStartedAt || barber.currentScheduledAt || '');
    const configuredService = (config.services || []).find((item) => item.name === barber.currentService);
    const duration = (Number(barber.currentDuration) || (configuredService && Number(configuredService.duration)) || 15) * 60000;
    if (!Number.isFinite(started) || now - started < duration) continue;

    const service = (config.services || []).find((item) => item.name === barber.currentService);
    const barberMeta = (config.barbers || []).find((item) => item.id === barberId) || {};
    const percent = specialPercentFor(config, new Date());
    const price = service ? Math.round((Number(service.price) || 0) * (1 + percent / 100)) : 0;
    const client = String((barber.currentName || '') + ' ' + (barber.currentLastName || '')).replace(/\s+/g, ' ').trim();

    if (!Array.isArray(state.sales)) state.sales = [];
    state.sales.unshift({
      id: 's_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6),
      barberId,
      barberName: barberMeta.name || barberId,
      service: barber.currentService,
      price,
      duration: barber.currentDuration || (service ? service.duration : 0),
      number: barber.currentNumber,
      code: barber.currentCode,
      client,
      at: new Date().toISOString()
    });
    state.sales = state.sales.slice(0, 5000);

    if (barber.currentPhone) {
      await notifyWhatsApp(env, barber.currentPhone, turnThanksMessage({
        businessName: config.businessName,
        name: client
      }), { type: 'thanks', code: barber.currentCode, instance: barberMeta.whatsappInstance || '' });
    }
    if (barber.currentCode) await recordTurn(env, { id: barber.currentCode, status: 'finalizado', price, by: 'sistema' });
    await addStaffNotice(env, {
      type: 'done', actor: 'equipo', barberId,
      number: barber.currentNumber, code: barber.currentCode,
      client, service: barber.currentService, price
    });
    await pushStaff(env, {
      title: 'Turno finalizado',
      body: '#' + barber.currentNumber + ' ' + (client || 'Cliente') + (price ? ' · $' + price.toLocaleString('es-CO') : ''),
      tag: 'staff-done-' + (barber.currentCode || Date.now()),
      url: '/acceso'
    }, barberId);

    barber.servedCount += 1;
    barber.currentNumber = 0;
    barber.currentName = '';
    barber.currentLastName = '';
    barber.currentPhone = '';
    barber.currentService = '';
    barber.currentDuration = 0;
    barber.currentStartedAt = '';
    barber.currentScheduledAt = '';
    barber.currentCode = '';
    barber.currentConfirmed = false;
    barber.currentStatus = '';
    barber.approachAt = '';
    changed = true;
  }

  if (changed) await env.TURNOS_KV.put(STATE_KEY, JSON.stringify(state));
}

/** Si el barbero está libre, pide confirmación al primero de la fila. */
async function runConfirmPrompt(env) {
  if (!env.TURNOS_KV) return;
  const raw = await env.TURNOS_KV.get(STATE_KEY);
  if (!raw) return;
  let state;
  try { state = JSON.parse(raw); } catch { return; }
  let config = {};
  try { config = JSON.parse((await env.TURNOS_KV.get(CONFIG_KEY)) || '{}'); } catch { config = {}; }
  const now = Date.now();
  const windowMs = 30 * 60000;
  let changed = false;
  for (const [barberId, barber] of Object.entries(state.barbers || {})) {
    if (!barber || !Array.isArray(barber.waiting)) continue;
    for (const item of barber.waiting) {
      if (!item || item.confirmed === true || item.confirmRequestedAt || !item.phone) continue;
      const scheduledAt = Date.parse(item.scheduledAt || '');
      if (!Number.isFinite(scheduledAt)) continue;
      const remaining = scheduledAt - now;
      if (remaining <= 0 || remaining > windowMs) continue;
      item.confirmRequestedAt = new Date().toISOString();
      changed = true;
      const barberMeta = (config.barbers || []).find((entry) => entry.id === barberId) || {};
      const name = String((item.name || '') + ' ' + (item.lastName || '')).trim();
      const url = String(env.APP_URL || 'https://turniqo.site').replace(/\/+$/, '') + '/turno?code=' + encodeURIComponent(item.code || '');
      await notifyWhatsApp(env, item.phone, turnConfirmRequestMessage({
        name, businessName: config.businessName, address: config.address,
        barber: barberMeta.name || '', service: item.service, number: item.number,
        code: item.code, url
      }), { type: 'confirm_request', code: item.code, instance: barberMeta.whatsappInstance || '' });
    }
  }
  if (changed) await env.TURNOS_KV.put(STATE_KEY, JSON.stringify(state));
}

/** Si el cliente no confirma en 15 minutos, el turno pasa a no asistió. */
async function runConfirmTimeout(env) {
  if (!env.TURNOS_KV) return;
  const raw = await env.TURNOS_KV.get(STATE_KEY);
  if (!raw) return;
  let state;
  try { state = JSON.parse(raw); } catch { return; }
  const now = Date.now();
  let config = {};
  try { config = JSON.parse((await env.TURNOS_KV.get(CONFIG_KEY)) || '{}'); } catch { config = {}; }
  const removed = [];
  for (const [barberId, barber] of Object.entries(state.barbers || {})) {
    if (!barber || !Array.isArray(barber.waiting)) continue;
    barber.waiting = barber.waiting.filter((item) => {
      if (!item || item.confirmed === true) return true;
      const scheduledAt = Date.parse(item.scheduledAt || '');
      if (!Number.isFinite(scheduledAt) || scheduledAt > now) return true;
      if (item.scheduledAt && !Array.isArray(barber.noShowBlocks)) barber.noShowBlocks = [];
      if (item.scheduledAt && !barber.noShowBlocks.some((block) => String(block.code || '').toUpperCase() === String(item.code || '').toUpperCase())) {
        barber.noShowBlocks.push({
          code: item.code || '', scheduledAt: item.scheduledAt,
          service: item.service || '', duration: Number(item.duration) || 0
        });
        barber.noShowBlocks = barber.noShowBlocks.slice(-1000);
      }
      removed.push({ barberId, item });
      return false;
    });
  }
  if (!removed.length) return;
  await env.TURNOS_KV.put(STATE_KEY, JSON.stringify(state));
  await addStaffNotices(env, removed.map(({ barberId, item }) => ({
    type: 'noshow', actor: 'sistema', barberId, number: item.number, code: item.code,
    client: String((item.name || '') + ' ' + (item.lastName || '')).trim(),
    service: item.service || ''
  })));
  await recordTurns(env, removed.map(({ item }) => ({
    id: item.code || '', status: 'no_asistio', by: 'sistema'
  })).filter((entry) => entry.id));
  for (const { barberId, item } of removed) {
    const barberMeta = (config.barbers || []).find((entry) => entry.id === barberId) || {};
    const client = String((item.name || '') + ' ' + (item.lastName || '')).trim() || 'cliente';
    await notifyWhatsApp(env, item.phone, turnNoShowMessage({
      name: client, number: item.number, businessName: config.businessName
    }), { type: 'noshow', code: item.code, instance: barberMeta.whatsappInstance || '' });
  }
}

/** Reintenta los WhatsApp que fallaron, con espera creciente. */
async function runWhatsAppOutbox(env) {
  if (!env.TURNOS_KV || typeof env.TURNOS_KV.list !== 'function') return;
  const list = await env.TURNOS_KV.list({ prefix: 'whatsapp_pending_' });
  const now = Date.now();
  for (const key of (list.keys || []).slice(0, 50)) {
    const raw = await env.TURNOS_KV.get(key.name);
    if (!raw) continue;
    let pending;
    try { pending = JSON.parse(raw); } catch { await env.TURNOS_KV.delete(key.name); continue; }
    // La bandeja debe reintentar cualquier mensaje creado por notifyWhatsApp.
    // No filtrar por tipo: los nuevos eventos también deben poder recuperarse.
    if (!pending.to || !pending.message) { await env.TURNOS_KV.delete(key.name); continue; }
    if (pending.nextAt && Number(pending.nextAt) > now) continue;
    const at = Date.parse(pending.at || '');
    if (Number.isFinite(at) && now - at > 7 * 86400000) { await env.TURNOS_KV.delete(key.name); continue; }

    const result = await sendWhatsApp(env, pending.to, pending.message, { instance: pending.meta && pending.meta.instance });
    if (result.ok) { await env.TURNOS_KV.delete(key.name); continue; }

    pending.attempts = (Number(pending.attempts) || 0) + 1;
    pending.nextAt = now + Math.min(3600, 30 * Math.pow(2, Math.min(pending.attempts - 1, 7))) * 1000;
    pending.lastError = String(result.reason || result.status || 'error');
    await env.TURNOS_KV.put(key.name, JSON.stringify(pending));
  }
}

async function withTurnLock(env, fn) {
  if (!env.TURN_COUNTER) return fn();
  const stub = env.TURN_COUNTER.get(env.TURN_COUNTER.idFromName('global'));
  const token = crypto.randomUUID();
  let locked = false;
  try {
    const response = await stub.fetch('https://counter/lock?token=' + encodeURIComponent(token) + '&lease=20000');
    locked = response.ok;
  } catch (error) { /* se ejecuta sin candado si el servicio no responde */ }
  try { return await fn(); }
  finally {
    if (locked) {
      try { await stub.fetch('https://counter/unlock?token=' + encodeURIComponent(token)); } catch (error) {}
    }
  }
}

/** A las 5 a. m. cierra el día anterior: lo que quedó sin atender pasa a no asistió. */
async function runBusinessDayRollover(env) {
  if (!env.TURNOS_KV) return;
  const raw = await env.TURNOS_KV.get(STATE_KEY);
  if (!raw) return;
  let state;
  try { state = JSON.parse(raw); } catch { return; }
  let config = {};
  try { config = JSON.parse((await env.TURNOS_KV.get(CONFIG_KEY)) || '{}'); } catch { config = {}; }
  const key = businessDayKey(new Date(), config);
  if (!state.businessDay) {
    state.businessDay = key;
    await env.TURNOS_KV.put(STATE_KEY, JSON.stringify(state));
    return;
  }
  if (state.businessDay === key) return;
  const leftovers = collectLeftovers(state, key, config);
  clearLeftovers(state, key, config);
  await env.TURNOS_KV.put(STATE_KEY, JSON.stringify(state));
  if (leftovers.length) {
    await addStaffNotices(env, leftovers.map((item) => ({
      type: 'noshow', actor: 'equipo', barberId: item.barberId,
      number: item.number, code: item.code, client: item.client, service: item.service
    })));
    await recordTurns(env, leftovers.map((item) => ({
      id: item.code || (item.barberId + '-' + item.number),
      day: key, barberId: item.barberId, number: item.number, code: item.code,
      client: item.client, phone: item.phone, service: item.service,
      status: 'no_asistio', by: 'sistema'
    })));
    for (const item of leftovers) {
      const barberMeta = (config.barbers || []).find((entry) => entry.id === item.barberId) || {};
      await notifyWhatsApp(env, item.phone, turnNoShowMessage({
        name: item.client || 'cliente', number: item.number, businessName: config.businessName
      }), { type: 'noshow', code: item.code, instance: barberMeta.whatsappInstance || '' });
    }
  }
}

/** Si el primero de la fila confirmó y la silla está libre, pasa a atendiendo. */
async function runAutoAttend(env) {
  if (!env.TURNOS_KV) return;
  const raw = await env.TURNOS_KV.get(STATE_KEY);
  if (!raw) return;
  let state;
  try { state = JSON.parse(raw); } catch { return; }
  let config = {};
  try { config = JSON.parse((await env.TURNOS_KV.get(CONFIG_KEY)) || '{}'); } catch { config = {}; }
  let changed = false;
  for (const [barberId, barber] of Object.entries(state.barbers || {})) {
    if (!barber || barber.currentNumber > 0) continue;
    const first = (Array.isArray(barber.waiting) ? barber.waiting : [])[0];
    if (!first || first.confirmed !== true) continue;
    var firstAt = Date.parse(first.scheduledAt || '');
    if (Number.isFinite(firstAt) && firstAt > Date.now()) continue;
    barber.waiting.shift();
    barber.currentNumber = first.number;
    barber.currentName = first.name || '';
    barber.currentLastName = first.lastName || '';
    barber.currentPhone = first.phone || '';
    barber.currentService = first.service || '';
    barber.currentDuration = Number(first.duration) || 15;
    barber.currentStartedAt = '';
    barber.currentScheduledAt = first.scheduledAt || '';
    barber.currentCode = first.code || '';
    barber.currentConfirmed = first.confirmed === true;
    barber.currentStatus = 'acercandose';
    barber.approachAt = new Date().toISOString();
    changed = true;
    await recordTurn(env, { id: first.code, status: 'atendiendo', by: 'sistema' });
    await addStaffNotice(env, {
      type: 'attend', actor: 'equipo', barberId,
      number: first.number, code: first.code,
      client: String((first.name || '') + ' ' + (first.lastName || '')).trim(),
      service: first.service || ''
    });
    const barberMeta = (config.barbers || []).find((item) => item.id === barberId) || {};
    await pushClient(env, {
      type: 'approach',
      code: first.code,
      message: 'Ya puedes acercarte a ' + (config.businessName || 'la barbería') + '.'
    });
  }
  if (changed) await env.TURNOS_KV.put(STATE_KEY, JSON.stringify(state));
}

async function pushStaff(env, payload, barberId) {
  const subs = await readStaffSubs(env);
  let changed = false;
  for (const [id, sub] of Object.entries(subs)) {
    if (!sub) { delete subs[id]; changed = true; continue; }
    if (sub.role === 'barbero' && sub.barberId && barberId && sub.barberId !== barberId) continue;
    const result = await sendPush(sub, payload, env);
    if (result === 'gone') { delete subs[id]; changed = true; }
  }
  if (changed) await writeStaffSubs(env, subs);
}

async function pushClient(env, eventData) {
  if (!eventData.code) return;
  const code = String(eventData.code).toUpperCase();
  const subs = await readClientSubs(env);
  const sub = subs[code];
  if (!sub) return;
  let payload = null;
  if (eventData.type === 'call') payload = { title: '¡Es tu turno!', body: 'Pasa con tu barbero.', tag: 'turno-' + code, url: '/turno?code=' + code };
  if (eventData.type === 'cancel') payload = { title: 'Tu turno fue cancelado', body: 'El negocio canceló tu turno.', tag: 'turno-' + code, url: '/turno?code=' + code };
  if (eventData.type === 'delete') payload = { title: 'Tu turno fue eliminado', body: 'El negocio eliminó tu turno.', tag: 'turno-' + code, url: '/turno?code=' + code };
  if (eventData.type === 'approach') payload = { title: 'Ya puedes acercarte', body: eventData.message || 'Acércate al negocio.', tag: 'turno-' + code, url: '/turno?code=' + code };
  if (!payload) return;
  const result = await sendPush(sub, payload, env);
  if (result === 'gone') { delete subs[code]; await writeClientSubs(env, subs); return; }
  if (result !== 'sent') return;
  if (eventData.type === 'call') {
    sub.notifiedNow = true;
    sub.lastNotifiedAt = new Date().toISOString();
    await writeClientSubs(env, subs);
  }
  if (eventData.type === 'cancel' || eventData.type === 'delete') { delete subs[code]; await writeClientSubs(env, subs); }
}

/** Envía al equipo los avisos de turnos nuevos, cancelados, renovados o llamados. */
async function runStaffEvents(env) {
  const events = await readStaffEvents(env);
  if (!events.length) return;

  let barberNames = {};
  try {
    const cfg = JSON.parse((await env.TURNOS_KV.get(CONFIG_KEY)) || '{}');
    (cfg.barbers || []).forEach((barber) => { barberNames[barber.id] = barber.name; });
  } catch { barberNames = {}; }

  for (const eventData of events.slice(0, 30)) {
    if (eventData.notifyStaff !== false) {
      const barberName = barberNames[eventData.barberId] || '';
      let title = 'Nuevo turno en la fila';
      let body = '#' + eventData.number + ' ' + (eventData.name || 'Cliente') + ' · ' + (eventData.service || 'Servicio');
      if (eventData.type === 'cancel') title = 'Turno cancelado';
      if (eventData.type === 'call') title = 'Turno llamado';
      if (eventData.type === 'attend') title = 'Cliente en atención';
      if (eventData.type === 'noshow') title = 'Cliente no asistió';
      if (eventData.type === 'done') {
        title = 'Turno finalizado';
        body = '#' + eventData.number + ' ' + (eventData.name || 'Cliente') + (eventData.price ? ' · $' + Number(eventData.price).toLocaleString('es-CO') : '');
      }
      if (eventData.type === 'renew') {
        title = 'Turno renovado';
        body = '#' + eventData.number + ' → #' + eventData.newNumber + ' ' + (eventData.name || 'Cliente');
      }
      if (barberName) body += ' · ' + barberName;
      await pushStaff(env, {
        title,
        body,
        tag: 'staff-' + (eventData.type || 'join') + '-' + (eventData.code || Date.now()),
        url: '/acceso'
      }, eventData.barberId);
    }
    if (eventData.notifyClient) await pushClient(env, eventData);
  }
  await writeStaffEvents(env, events.slice(30));
}

/** Contador atómico de turnos por barbero y día. */
export class TurnCounter {
  constructor(state, env) {
    this.state = state;
    this.env = env;
  }

  async fetch(request) {
    const url = new URL(request.url);

    if (url.pathname === '/lock') {
      const token = String(url.searchParams.get('token') || '');
      const lease = Math.max(1000, Number(url.searchParams.get('lease')) || 15000);
      const now = Date.now();
      const current = await this.state.storage.get('lock');
      if (current && current.token && now - Number(current.at) < Number(current.lease || 15000)) {
        return new Response(JSON.stringify({ acquired: false }), { status: 409, headers: { 'Content-Type': 'application/json' } });
      }
      await this.state.storage.put('lock', { token, at: now, lease });
      return new Response(JSON.stringify({ acquired: true }), { headers: { 'Content-Type': 'application/json' } });
    }

    if (url.pathname === '/unlock') {
      const token = String(url.searchParams.get('token') || '');
      const current = await this.state.storage.get('lock');
      if (current && current.token === token) await this.state.storage.delete('lock');
      return new Response(JSON.stringify({ ok: true }), { headers: { 'Content-Type': 'application/json' } });
    }

    const barberId = String(url.searchParams.get('barberId') || 'general').slice(0, 60);
    const day = String(url.searchParams.get('day') || '').slice(0, 20);
    const floor = Math.max(0, Math.floor(Number(url.searchParams.get('floor')) || 0));
    const key = 'counter:' + day + ':' + barberId;
    let current = Number(await this.state.storage.get(key)) || 0;
    current = Math.max(current, floor) + 1;
    await this.state.storage.put(key, current);
    return new Response(JSON.stringify({ number: current }), { headers: { 'Content-Type': 'application/json' } });
  }
}
