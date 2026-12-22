/** Envío de WhatsApp (Evolution API o Meta Cloud) y textos de cada aviso. */

function normalizePhone(value, country) {
  let digits = String(value || '').replace(/\D/g, '');
  if (!digits) return '';
  const prefix = String(country || '57').replace(/\D/g, '') || '57';
  if (digits.length === 10) digits = prefix + digits;
  return digits;
}

/** Sticker (WebP en /sticker) que acompaña a cada tipo de mensaje. */
const MESSAGE_STICKERS = {
  join: 'turno-registrado.webp',
  renew: 'turno-renovado.webp',
  cancel: 'turno-cancelado.webp',
  confirm_request: 'confirmar-asistencia.webp',
  confirm_soon: 'confirma-tu-turno.webp',
  approach: 'turno-proximo.webp',
  called: 'es-tu-turno.webp',
  noshow: 'no-asistio.webp',
  thanks: 'gracias.webp'
};

function whatsappDriver(env) {
  return String(env.WHATSAPP_DRIVER || (env.WHATSAPP_API_URL ? 'evolution' : (env.WHATSAPP_CLOUD_TOKEN ? 'cloud' : 'outbox')));
}

/** URL pública del sticker para un tipo de mensaje (vacía si no tiene). */
function stickerUrlFor(env, type) {
  const file = MESSAGE_STICKERS[String(type || '')];
  if (!file) return '';
  const base = String(env.STICKER_BASE_URL || env.APP_URL || 'https://turniqo.site').replace(/\/+$/, '');
  return base + '/sticker/' + file;
}

async function sendWhatsApp(env, phone, message, options) {
  const driver = whatsappDriver(env);

  if (driver === 'evolution') {
    const url = String(env.WHATSAPP_API_URL || '').replace(/\/+$/, '');
    const key = String(env.WHATSAPP_API_KEY || '');
    const instance = String((options && options.instance) || env.WHATSAPP_INSTANCE || 'barberia');
    if (!url || !key) return { ok: false, reason: 'not-configured' };
    const res = await fetch(url + '/message/sendText/' + encodeURIComponent(instance), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'apikey': key },
      body: JSON.stringify({ number: phone, text: message }),
      signal: AbortSignal.timeout ? AbortSignal.timeout(10000) : undefined
    });
    return { ok: res.ok, status: res.status, instance };
  }

  if (driver === 'cloud') {
    const token = String(env.WHATSAPP_CLOUD_TOKEN || '');
    const phoneNumberId = String(env.WHATSAPP_PHONE_NUMBER_ID || '');
    if (!token || !phoneNumberId) return { ok: false, reason: 'not-configured' };
    const res = await fetch('https://graph.facebook.com/v20.0/' + phoneNumberId + '/messages', {
      method: 'POST',
      headers: { 'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ messaging_product: 'whatsapp', to: phone, type: 'text', text: { body: message } }),
      signal: AbortSignal.timeout ? AbortSignal.timeout(10000) : undefined
    });
    return { ok: res.ok, status: res.status };
  }

  return { ok: false, reason: 'not-configured' };
}

/** Envía un sticker. Solo Evolution API: Meta Cloud no soporta stickers. */
async function sendSticker(env, phone, sticker, options) {
  if (whatsappDriver(env) !== 'evolution') return { ok: false, reason: 'unsupported' };
  const base = String(env.WHATSAPP_API_URL || '').replace(/\/+$/, '');
  const key = String(env.WHATSAPP_API_KEY || '');
  const instance = String((options && options.instance) || env.WHATSAPP_INSTANCE || 'barberia');
  if (!base || !key || !sticker) return { ok: false, reason: 'not-configured' };
  const res = await fetch(base + '/message/sendSticker/' + encodeURIComponent(instance), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'apikey': key },
    body: JSON.stringify({ number: phone, sticker }),
    signal: AbortSignal.timeout ? AbortSignal.timeout(10000) : undefined
  });
  return { ok: res.ok, status: res.status, instance };
}

/** Envía el mensaje; si no hay canal, lo deja en la bandeja de pendientes de KV. */
async function notifyWhatsApp(env, to, message, meta) {
  const phone = normalizePhone(to, env.WHATSAPP_DEFAULT_COUNTRY);
  if (!phone || !message) return { ok: false, reason: 'empty' };
  // El sticker va primero para que en el chat quede encima del texto.
  const sticker = stickerUrlFor(env, meta && meta.type);
  if (sticker) {
    try { await sendSticker(env, phone, sticker, { instance: meta && meta.instance }); }
    catch (error) { /* el sticker no bloquea el mensaje */ }
  }
  let result = { ok: false };
  for (let attempt = 0; attempt < 3; attempt++) {
    try { result = await sendWhatsApp(env, phone, message, { instance: meta && meta.instance }); }
    catch (error) { result = { ok: false, error: error.message }; }
    if (result.ok) break;
    if (result.reason === 'not-configured') break;
    const status = Number(result.status) || 0;
    if (status >= 400 && status < 500 && status !== 429) break;
    if (attempt < 2) await new Promise((resolve) => setTimeout(resolve, attempt === 0 ? 1000 : 3000));
  }
  if (!result.ok && env.TURNOS_KV) {
    const key = 'whatsapp_pending_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
    await env.TURNOS_KV.put(key, JSON.stringify({
      to: phone, message, at: new Date().toISOString(), meta: meta || {},
      nextAt: Date.now() + 30000,
      reason: result.reason || result.status || 'error'
    }), { expirationTtl: 604800 });
  }
  return result;
}

const DEFAULT_BUSINESS_NAME = 'URBAN AFRO STYLES BARBERSHOP';

function businessNameOf(data) {
  return String((data && data.businessName) || DEFAULT_BUSINESS_NAME);
}

/** Pie común de los mensajes: agradecimiento + nombre del negocio. */
function messageFooter(data) {
  return '_¡Gracias por tu preferencia! • ' + businessNameOf(data) + '_';
}

function turnJoinedMessage(data) {
  return '💈 *CONFIRMACIÓN DE TURNO*\n\n' +
    '💈 ¡Hola, ' + (data.name || 'cliente') + '!\n\n' +
    '✅ Tu turno *#' + data.number + '* en *' + businessNameOf(data) + '* quedó registrado.\n' +
    '✂️ Servicio: *' + (data.service || 'Por definir') + '*\n' +
    '🔑 Código del turno: *' + (data.code || '') + '*\n\n' +
    '📲 Te avisaremos cuando tu turno esté cerca.\n\n' +
    messageFooter(data);
}

function turnCancelledMessage(data) {
  return '💈 *TURNO CANCELADO*\n\n' +
    '❌ Hola, ' + (data.name || 'cliente') + '.\n\n' +
    'Tu turno *#' + data.number + '* fue cancelado correctamente.\n' +
    'Si aún necesitas atención, puedes sacar un turno nuevo desde la página de la barbería.\n\n' +
    messageFooter(data);
}

function turnRenewedMessage(data) {
  return '💈 *TURNO RENOVADO*\n\n' +
    '🔄 Hola, ' + (data.name || 'cliente') + '.\n\n' +
    '✅ Tu turno fue renovado correctamente.\n' +
    '🔢 Nuevo número: *#' + data.newNumber + '*\n' +
    '🔑 Código del turno: *' + (data.code || '') + '*\n\n' +
    '📲 Te avisaremos cuando tu turno esté cerca.\n\n' +
    messageFooter(data);
}

function turnApproachMessage(data) {
  return '💈 *ASISTENCIA CONFIRMADA*\n\n' +
    '✅ ¡Gracias por confirmar!\n\n' +
    '📍 Ya puedes acercarte a *' + businessNameOf(data) + '*:\n' +
    (data.address || 'la barbería') + '\n\n' +
    '💈 Te atenderá: *' + (data.barber || 'tu barbero') + '*\n' +
    '✂️ Servicio: *' + (data.service || 'por definir') + '*\n' +
    (data.number ? '🔢 Turno: *#' + data.number + '*\n' : '') +
    (data.code ? '🔑 Código: *' + data.code + '*\n' : '') +
    '\n¡Te esperamos! 🙌\n\n' +
    messageFooter(data);
}

function turnConfirmRequestMessage(data) {
  return '💈 *CONFIRMA TU ASISTENCIA*\n\n' +
    '💈 Hola, ' + (data.name || 'cliente') + '.\n\n' +
    '✅ Tu barbero está disponible.\n' +
    '📍 Confirma tu asistencia para atenderte en *' + businessNameOf(data) + '*:\n' +
    (data.address || 'la barbería') + '\n\n' +
    '💈 Barbero: *' + (data.barber || '') + '*\n' +
    '✂️ Servicio: *' + (data.service || '') + '*\n' +
    '🔢 Turno: *#' + data.number + '*\n' +
    '🔑 Código: *' + (data.code || '') + '*\n\n' +
    '👉 Confirma aquí:\n' + data.url + '\n\n' +
    messageFooter(data);
}

function turnConfirmSoonMessage(data) {
  return '💈 *TU TURNO ESTÁ CERCA*\n\n' +
    '⏳ Hola, ' + (data.name || 'cliente') + '.\n\n' +
    'Tu turno *#' + data.number + '* está cerca.\n\n' +
    '📍 Acércate a: *' + (data.address || 'la barbería') + '*\n' +
    '💈 Barbero: *' + (data.barber || '') + '*\n' +
    '✂️ Servicio: *' + (data.service || '') + '*\n\n' +
    '✅ Confirma tu asistencia aquí:\n' + data.url + '\n\n' +
    messageFooter(data);
}

function turnCalledMessage(data) {
  return '💈 *¡ES TU TURNO!*\n\n' +
    '🔔 ¡Pasa ya, ' + (data.name || 'cliente') + '!\n\n' +
    '💈 Te atenderá: *' + (data.barber || 'tu barbero') + '*\n' +
    '🔢 Turno: *#' + data.number + '*\n\n' +
    '📍 ' + businessNameOf(data) +
    (data.address ? '\n' + data.address : '') + '\n\n' +
    messageFooter(data);
}

function turnNoShowMessage(data) {
  return '💈 *TURNO NO ASISTIDO*\n\n' +
    '⚠️ Hola, ' + (data.name || 'cliente') + '.\n\n' +
    'Tu turno *#' + data.number + '* no pudo ser atendido porque no se confirmó a tiempo.\n' +
    'Puedes sacar uno nuevo cuando quieras.\n\n' +
    messageFooter(data);
}

function turnApproachNextMessage(data) {
  return '💈 *TU TURNO ESTÁ PRÓXIMO*\n\n' +
    '🔔 ¡Hola, ' + (data.name || 'cliente') + '!\n\n' +
    'Ya puedes acercarte a *' + businessNameOf(data) + '*.\n' +
    '📍 ' + (data.address || 'la barbería') + '\n\n' +
    '💈 Te atenderá: *' + (data.barber || 'tu barbero') + '*\n' +
    '✂️ Servicio: *' + (data.service || 'por definir') + '*\n' +
    '🔢 Turno: *#' + data.number + '*\n' +
    '🔑 Código: *' + (data.code || '') + '*\n\n' +
    messageFooter(data);
}

function turnThanksMessage(data) {
  return '💈 *GRACIAS POR TU VISITA*\n\n' +
    '¡Muchas gracias por visitarnos! 💈\n\n' +
    'En *' + businessNameOf(data).toUpperCase() + '* agradecemos tu confianza y preferencia. Fue un placer atenderte.\n\n' +
    'Esperamos que hayas disfrutado de tu experiencia. ¡Te esperamos pronto para seguir dándote el mejor estilo! 🔥✂️';
}

function evolutionConfig(env) {
  return {
    url: String(env.WHATSAPP_API_URL || '').replace(/\/+$/, ''),
    key: String(env.WHATSAPP_API_KEY || '')
  };
}

function isEvolutionConfigured(env) {
  const cfg = evolutionConfig(env);
  return !!(cfg.url && cfg.key);
}

async function evolutionRequest(env, method, path, body) {
  const cfg = evolutionConfig(env);
  if (!cfg.url || !cfg.key) return { ok: false, reason: 'not-configured' };
  const res = await fetch(cfg.url + path, {
    method: method,
    headers: { 'Content-Type': 'application/json', 'apikey': cfg.key },
    body: body ? JSON.stringify(body) : undefined
  });
  const data = await res.json().catch(() => null);
  return { ok: res.ok, status: res.status, data: data };
}

// Texto del error que devuelve Evolution API, para mostrarlo en el panel.
function evolutionError(response) {
  const data = response && response.data;
  if (!data) return '';
  const detail = data.response && data.response.message;
  if (Array.isArray(detail)) return detail.join(' ');
  return String(detail || data.message || data.error || '');
}

async function ensureInstance(env, instance) {
  const list = await evolutionRequest(env, 'GET', '/instance/fetchInstances');
  if (list.ok && Array.isArray(list.data) && list.data.some((item) => (item.name || item.instanceName) === instance)) {
    return { ok: true, created: false };
  }
  const created = await evolutionRequest(env, 'POST', '/instance/create', {
    instanceName: instance,
    integration: 'WHATSAPP-BAILEYS',
    qrcode: true
  });
  return { ok: created.ok || created.status === 409, created: true, data: created.data };
}

async function instanceState(env, instance) {
  const response = await evolutionRequest(env, 'GET', '/instance/connectionState/' + encodeURIComponent(instance));
  if (!response.ok) return null;
  return (response.data && response.data.instance && response.data.instance.state) || 'unknown';
}

async function connectInstance(env, instance) {
  const ensured = await ensureInstance(env, instance);
  if (!ensured.ok) return { ok: false, reason: 'instance', state: null, qr: null, error: evolutionError(ensured) };
  const response = await evolutionRequest(env, 'GET', '/instance/connect/' + encodeURIComponent(instance));
  if (!response.ok) return { ok: false, reason: 'connect', state: null, qr: null, status: response.status, error: evolutionError(response) };
  const data = response.data || {};
  return {
    ok: true,
    state: (data.instance && data.instance.state) || 'connecting',
    qr: data.base64 || null,
    pairingCode: data.pairingCode || null
  };
}

// Reinicia la instancia: suele destrabar conexiones que no muestran el QR.
async function restartInstance(env, instance) {
  const response = await evolutionRequest(env, 'POST', '/instance/restart/' + encodeURIComponent(instance));
  return { ok: response.ok, status: response.status, error: response.ok ? '' : evolutionError(response) };
}

async function setInstanceWebhook(env, instance, url) {
  const cfg = evolutionConfig(env);
  const headers = { apikey: cfg.key };
  if (env.WHATSAPP_WEBHOOK_SECRET) headers['x-webhook-secret'] = String(env.WHATSAPP_WEBHOOK_SECRET);
  return evolutionRequest(env, 'POST', '/webhook/set/' + encodeURIComponent(instance), {
    webhook: {
      enabled: true,
      url: url,
      events: ['MESSAGES_UPSERT', 'CONNECTION_UPDATE', 'QRCODE_UPDATED', 'SEND_MESSAGE'],
      byEvents: false,
      base64: false,
      headers: headers
    }
  });
}

export {
  normalizePhone,
  sendWhatsApp,
  sendSticker,
  stickerUrlFor,
  MESSAGE_STICKERS,
  evolutionConfig,
  isEvolutionConfigured,
  evolutionRequest,
  ensureInstance,
  instanceState,
  connectInstance,
  restartInstance,
  setInstanceWebhook,
  notifyWhatsApp,
  turnJoinedMessage,
  turnCancelledMessage,
  turnRenewedMessage,
  turnApproachMessage,
  turnApproachNextMessage,
  turnConfirmRequestMessage,
  turnConfirmSoonMessage,
  turnCalledMessage,
  turnNoShowMessage,
  turnThanksMessage
};
