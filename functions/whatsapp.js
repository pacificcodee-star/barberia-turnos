/** Envío de WhatsApp (Evolution API o Meta Cloud) y textos de cada aviso. */

function normalizePhone(value, country) {
  let digits = String(value || '').replace(/\D/g, '');
  if (!digits) return '';
  const prefix = String(country || '57').replace(/\D/g, '') || '57';
  if (digits.length === 10) digits = prefix + digits;
  return digits;
}

async function sendWhatsApp(env, phone, message) {
  const driver = String(env.WHATSAPP_DRIVER || (env.WHATSAPP_API_URL ? 'evolution' : (env.WHATSAPP_CLOUD_TOKEN ? 'cloud' : 'outbox')));

  if (driver === 'evolution') {
    const url = String(env.WHATSAPP_API_URL || '').replace(/\/+$/, '');
    const key = String(env.WHATSAPP_API_KEY || '');
    const instance = String(env.WHATSAPP_INSTANCE || 'barberia');
    if (!url || !key) return { ok: false, reason: 'not-configured' };
    const res = await fetch(url + '/message/sendText/' + encodeURIComponent(instance), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'apikey': key },
      body: JSON.stringify({ number: phone, text: message })
    });
    return { ok: res.ok, status: res.status };
  }

  if (driver === 'cloud') {
    const token = String(env.WHATSAPP_CLOUD_TOKEN || '');
    const phoneNumberId = String(env.WHATSAPP_PHONE_NUMBER_ID || '');
    if (!token || !phoneNumberId) return { ok: false, reason: 'not-configured' };
    const res = await fetch('https://graph.facebook.com/v20.0/' + phoneNumberId + '/messages', {
      method: 'POST',
      headers: { 'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ messaging_product: 'whatsapp', to: phone, type: 'text', text: { body: message } })
    });
    return { ok: res.ok, status: res.status };
  }

  return { ok: false, reason: 'not-configured' };
}

/** Envía el mensaje; si no hay canal, lo deja en la bandeja de pendientes de KV. */
async function notifyWhatsApp(env, to, message, meta) {
  const phone = normalizePhone(to, env.WHATSAPP_DEFAULT_COUNTRY);
  if (!phone || !message) return { ok: false, reason: 'empty' };
  let result;
  try { result = await sendWhatsApp(env, phone, message); } catch (error) { result = { ok: false, error: error.message }; }
  if (!result.ok && env.TURNOS_KV) {
    const key = 'whatsapp_pending_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
    await env.TURNOS_KV.put(key, JSON.stringify({
      to: phone, message, at: new Date().toISOString(), meta: meta || {},
      reason: result.reason || result.status || 'error'
    }), { expirationTtl: 604800 });
  }
  return result;
}

function turnJoinedMessage(data) {
  return 'Hola ' + (data.name || '') + ', tu turno #' + data.number + ' en ' + (data.businessName || 'Turniqo') +
    ' quedó registrado. Tiempo estimado de espera: ~' + data.wait + ' min. Te avisaremos cuando falten 15 minutos.';
}

function turnCancelledMessage(data) {
  return 'Hola ' + (data.name || '') + ', tu turno #' + data.number + ' fue cancelado.';
}

function turnRenewedMessage(data) {
  return 'Hola ' + (data.name || '') + ', renovamos tu turno. Nuevo número: #' + data.newNumber +
    '. Tiempo estimado de espera: ~' + data.wait + ' min.';
}

function turnReminderMessage(data) {
  return 'Faltan 15 minutos para tu turno #' + data.number + '. Confirma tu asistencia aquí: ' + data.url;
}

function turnThanksMessage(data) {
  return 'Muchas gracias por asistir a ' + (data.businessName || 'Turniqo') + (data.name ? ', ' + data.name : '') + '. ¡Te esperamos pronto!';
}

export {
  normalizePhone,
  sendWhatsApp,
  notifyWhatsApp,
  turnJoinedMessage,
  turnCancelledMessage,
  turnRenewedMessage,
  turnReminderMessage,
  turnThanksMessage
};
