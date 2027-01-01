/** Envío de WhatsApp (Evolution API o Meta Cloud) y textos de cada aviso. */

function normalizePhone(value, country) {
  let digits = String(value || '').replace(/\D/g, '');
  if (!digits) return '';
  const prefix = String(country || '57').replace(/\D/g, '') || '57';
  if (digits.length === 10) digits = prefix + digits;
  return digits;
}

function whatsappDriver(env) {
  return String(env.WHATSAPP_DRIVER || (env.WHATSAPP_API_URL ? 'evolution' : (env.WHATSAPP_CLOUD_TOKEN ? 'cloud' : 'outbox')));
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

/** Envía una imagen (por ejemplo el QR del turno) por WhatsApp. */
async function sendWhatsAppMedia(env, phone, mediaUrl, caption, options) {
  const driver = whatsappDriver(env);
  if (!mediaUrl) return { ok: false, reason: 'empty' };
  const target = normalizePhone(phone, env.WHATSAPP_DEFAULT_COUNTRY);
  if (!target) return { ok: false, reason: 'empty' };
  if (driver === 'evolution') {
    const url = String(env.WHATSAPP_API_URL || '').replace(/\/+$/, '');
    const key = String(env.WHATSAPP_API_KEY || '');
    const instance = String((options && options.instance) || env.WHATSAPP_INSTANCE || 'barberia');
    if (!url || !key) return { ok: false, reason: 'not-configured' };
    const res = await fetch(url + '/message/sendMedia/' + encodeURIComponent(instance), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'apikey': key },
      body: JSON.stringify({ number: target, mediatype: 'image', media: mediaUrl, caption: caption || '' }),
      signal: AbortSignal.timeout ? AbortSignal.timeout(10000) : undefined
    });
    return { ok: res.ok, status: res.status, instance };
  }
  if (driver === 'cloud') {
    const token = String(env.WHATSAPP_CLOUD_TOKEN || '');
    const phoneNumberId = String(env.WHATSAPP_PHONE_NUMBER_ID || '');
    if (!token || !phoneNumberId) return { ok: false, reason: 'not-configured' };
    const image = { link: mediaUrl };
    if (caption) image.caption = caption;
    const res = await fetch('https://graph.facebook.com/v20.0/' + phoneNumberId + '/messages', {
      method: 'POST',
      headers: { 'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ messaging_product: 'whatsapp', to: target, type: 'image', image }),
      signal: AbortSignal.timeout ? AbortSignal.timeout(10000) : undefined
    });
    return { ok: res.ok, status: res.status };
  }
  return { ok: false, reason: 'not-configured' };
}

/** URL pública del QR que identifica al turno. */
function turnQrUrl(code) {
  const data = encodeURIComponent('TURNO:' + String(code || '').toUpperCase());
  return 'https://api.qrserver.com/v1/create-qr-code/?size=320x320&margin=0&data=' + data;
}

/** Envía el mensaje; si no hay canal, lo deja en la bandeja de pendientes de KV. */
async function notifyWhatsApp(env, to, message, meta) {
  const phone = normalizePhone(to, env.WHATSAPP_DEFAULT_COUNTRY);
  if (!phone || !message) return { ok: false, reason: 'empty' };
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

function formatMessageMoney(value) {
  return '$' + Math.max(0, Math.round(Number(value) || 0)).toLocaleString('es-CO');
}

function turnJoinedMessage(data) {
  const price = Math.max(0, Math.round(Number(data.price) || 0));
  const surcharge = Math.round(price * 0.20);
  const noShowTotal = price + surcharge;

  const details = [
    '*DETALLES DE TU TURNO*',
    '🔢 Número de turno: *#' + data.number + '*',
    '✂️ Servicio: *' + (data.service || 'Por definir') + '*',
    '💰 Precio del servicio: *' + formatMessageMoney(price) + '*',
    '🔑 Código de confirmación: *' + (data.code || '') + '*'
  ];

  if (data.slot) {
    details.push('📅 Fecha: *' + data.slot + (data.slotEnd ? ' – ' + data.slotEnd : '') + '*');
  }
  if (data.notes) {
    details.push('📝 Nota: ' + data.notes);
  }

  const attendancePolicy = [
    '*POLÍTICA DE INASISTENCIA*',
    'Si no te presentas a tu turno, deberás pagar el valor del servicio más un 20% adicional.',
    '💈 Precio del servicio: *' + formatMessageMoney(price) + '*',
    '➕ Recargo del 20%: *' + formatMessageMoney(surcharge) + '*',
    '💰 *TOTAL EN CASO DE INASISTENCIA: ' + formatMessageMoney(noShowTotal) + '*'
  ].join('\n');

  return [
    '*¡TU TURNO HA SIDO REGISTRADO!*',
    '¡Hola, ' + (data.name || 'cliente') + '! 👋',
    'Tu turno fue registrado correctamente en *' + businessNameOf(data) + '*.',
    details.join('\n'),
    '*RECOMENDACIONES*',
    '⏰ Llega *15 minutos antes* de la hora programada para tu servicio.',
    '*CONFIRMACIÓN DE ASISTENCIA*',
    '📲 30 minutos antes de tu turno recibirás un mensaje de WhatsApp para confirmar tu asistencia. Por favor, responde ese mensaje.',
    attendancePolicy,
    messageFooter(data)
  ].join('\n\n');
}
function loyaltyRewardMessage(data) {
  const discount = Math.max(1, Math.min(100, Number(data.discount) || 20));
  return `*¡FELICITACIONES, ${(data.name || 'CLIENTE').toUpperCase()}!*

Has alcanzado *${data.points} puntos* en nuestro programa de fidelización gracias a tus visitas y a tu confianza.

*¡Has desbloqueado un ${discount} % DE DESCUENTO en tu próximo servicio!*

Queremos premiar tu fidelidad y agradecerte por elegirnos.

*IMPORTANTE:* Cuando vengas a tu próximo servicio, debes mostrar este mensaje de WhatsApp a tu barbero para que pueda validar y aplicar tu descuento.

¡Disfruta tu recompensa!

${data.businessName || DEFAULT_BUSINESS_NAME}`;
}
function turnBarberNewTurnMessage(data) {
  return '*NUEVO TURNO REGISTRADO*\n\n' +
    'Cliente: *' + (data.name || 'Cliente') + '*\n' +
    'Turno: *#' + data.number + '*\n' +
    'Servicio: *' + (data.service || 'Por definir') + '*\n' +
    (data.slot ? 'Hora: *' + data.slot + '*\n' : '') +
    (data.code ? 'Código: *' + data.code + '*\n' : '') +
    '\n*RESUMEN DE TU AGENDA*\n' +
    'Clientes pendientes por atender: *' + (Number(data.pendingCount) || 0) + '*\n' +
    (data.currentNumber ? 'Turno actualmente en atención: *#' + data.currentNumber + '*\n' : 'No tienes un turno en atención.\n') +
    '\n' + (data.businessName || DEFAULT_BUSINESS_NAME);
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
    'Hola, ' + (data.name || 'cliente') + '.\n\n' +
    'Tu nueva reserva quedó confirmada.\n' +
    '🔢 Nuevo número: *#' + data.newNumber + '*\n' +
    (data.date ? '📅 Fecha: *' + data.date + '*\n' : '') +
    (data.slot ? '🕒 Hora: *' + data.slot + (data.slotEnd ? ' - ' + data.slotEnd : '') + '*\n' : '') +
    (data.barber ? '💈 Barbero: *' + data.barber + '*\n' : '') +
    (data.service ? '✂️ Servicio: *' + data.service + '*\n' : '') +
    '🔑 Código del turno: *' + (data.code || '') + '*\n\n' +
    messageFooter(data);
}

function turnApproachMessage(data) {
  return '💈 *ASISTENCIA CONFIRMADA*\n\n' +
    '¡Hola, ' + (data.name || 'cliente') + '!\n\n' +
    'Tu asistencia ha sido confirmada correctamente.\n\n' +
    'Te esperamos en *' + businessNameOf(data) + '* para brindarte una excelente experiencia.\n\n' +
    (data.address ? '📍 ' + data.address + '\n\n' : '') +
    '_¡Gracias por confiar en nosotros!_';
}
function turnConfirmRequestMessage(data) {
  return '*CONFIRMACIÓN DE ASISTENCIA*\n\n' +
    '¡Hola, ' + (data.name || 'cliente') + '!\n\n' +
    'Tu turno en *' + businessNameOf(data) + '* está registrado. Queremos confirmar que asistirás a la hora que reservaste.\n\n' +
    (data.date ? '📅 *Fecha:* ' + data.date + '\n' : '') +
    (data.slot ? '🕒 *Hora:* ' + data.slot + '\n' : '') +
    '💈 *Barbero:* ' + (data.barber || '') + '\n' +
    '✂️ *Servicio:* ' + (data.service || '') + '\n\n' +
    'Para confirmar tu asistencia, ingresa aquí:\n\n' +
    '👉 ' + (data.url || '') + '\n\n' +
    'Por favor, confirma para que podamos preparar tu atención.\n\n' +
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
  return '💈 *TURNO MARCADO COMO NO ASISTIDO*\n\n' +
    'Hola, ' + (data.name || 'cliente') + '.\n\n' +
    'Registramos que no te presentaste al turno *#' + data.number + '*.\n' +
    'Si todavía necesitas el servicio, puedes reservar un nuevo turno desde nuestra página.\n\n' +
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
  return '¡Muchas gracias por visitarnos! 💈\n\n' +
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

async function deleteInstance(env, instance) {
  if (!instance) return { ok: true, skipped: true };
  // Cerrar sesión primero (best-effort); Evolution puede devolver error si ya estaba desconectada.
  await evolutionRequest(env, 'DELETE', '/instance/logout/' + encodeURIComponent(instance));
  const response = await evolutionRequest(env, 'DELETE', '/instance/delete/' + encodeURIComponent(instance));
  return { ok: response.ok || response.status === 404, status: response.status, error: response.ok ? '' : evolutionError(response) };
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
  sendWhatsAppMedia,
  turnQrUrl,
  evolutionConfig,
  isEvolutionConfigured,
  evolutionRequest,
  ensureInstance,
  deleteInstance,
  instanceState,
  connectInstance,
  restartInstance,
  setInstanceWebhook,
  notifyWhatsApp,
  turnJoinedMessage,
  loyaltyRewardMessage,
  turnBarberNewTurnMessage,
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
