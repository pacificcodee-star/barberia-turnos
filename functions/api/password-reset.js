/** Recuperación segura de contraseña para cuentas de barberos. */
import { readUsers, writeUsers, hashPassword } from '../auth-store.js';
import { readConfig } from '../config-store.js';

const TOKEN_PREFIX = 'password_reset_';
const TOKEN_TTL = 1800;
const RATE_TTL = 60;

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store, no-cache, must-revalidate',
    'Pragma': 'no-cache'
  }});
}

function cleanEmail(value) {
  return String(value || '').trim().toLowerCase().slice(0, 120);
}

function validEmail(value) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

function hex(bytes) {
  return Array.from(new Uint8Array(bytes)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function digest(value) {
  return hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)));
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[char]);
}

async function sendResetEmail(env, email, name, link) {
  const apiKey = String(env.BREVO_API_KEY || '');
  const senderEmail = String(env.BREVO_SENDER_EMAIL || '');
  const senderName = String(env.BREVO_SENDER_NAME || 'Turniqo');
  if (!apiKey || !senderEmail) throw new Error('BREVO_NOT_CONFIGURED');
  const safeName = escapeHtml(name || 'barbero');
  const safeLink = escapeHtml(link);
  const response = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: { 'accept': 'application/json', 'api-key': apiKey, 'content-type': 'application/json' },
    body: JSON.stringify({
      sender: { name: senderName, email: senderEmail },
      to: [{ email }],
      subject: 'Recupera tu contraseña de Turniqo',
      textContent: 'Hola ' + (name || 'barbero') + '. Recibimos una solicitud para cambiar tu contraseña. Abre este enlace dentro de los próximos 30 minutos: ' + link + '. Si no solicitaste este cambio, ignora este correo.',
      htmlContent: '<div style="font-family:Arial,sans-serif;max-width:560px;margin:auto;color:#18231f"><h2>Recupera tu contraseña</h2><p>Hola ' + safeName + '.</p><p>Recibimos una solicitud para cambiar la contraseña de tu acceso de barbero a Turniqo.</p><p><a href="' + safeLink + '" style="display:inline-block;padding:12px 20px;background:#176b4b;color:#fff;text-decoration:none;border-radius:8px">Crear nueva contraseña</a></p><p>Este enlace vence en 30 minutos y solo se puede utilizar una vez.</p><p>Si no solicitaste este cambio, ignora este correo.</p></div>'
    })
  });
  if (!response.ok) {
    const detail = await response.text().catch(() => '');
    throw new Error('BREVO_SEND_FAILED: ' + response.status + ' ' + detail.slice(0, 300));
  }
}

export async function onRequestPost(context) {
  const { request, env } = context;
  let body;
  try { body = await request.json(); } catch { return json({ error: 'Solicitud inválida.' }, 400); }
  const action = String(body.action || '');

  if (action === 'request') {
    const email = cleanEmail(body.email);
    if (!validEmail(email)) return json({ error: 'Escribe un correo válido.' }, 400);
    if (!env.BREVO_API_KEY || !env.BREVO_SENDER_EMAIL) {
      return json({ error: 'La recuperación está preparada, pero falta configurar el envío de correo.' }, 503);
    }

    const emailHash = await digest(email);
    const rateKey = 'password_reset_rate_' + emailHash;
    if (await env.TURNOS_KV.get(rateKey)) {
      return json({ ok: true, message: 'Si el correo está registrado para un barbero, recibirás un enlace de recuperación.' });
    }

    const config = await readConfig(env);
    const barber = (config.barbers || []).find((item) => cleanEmail(item.email) === email);
    if (!barber) {
      await env.TURNOS_KV.put(rateKey, '1', { expirationTtl: RATE_TTL });
      return json({ ok: true, message: 'Si el correo está registrado para un barbero, recibirás un enlace de recuperación.' });
    }

    const users = await readUsers(env);
    const user = users.find((item) => item.role === 'barbero' && item.barberId === barber.id);
    if (!user) {
      await env.TURNOS_KV.put(rateKey, '1', { expirationTtl: RATE_TTL });
      return json({ ok: true, message: 'Si el correo está registrado para un barbero, recibirás un enlace de recuperación.' });
    }

    const tokenBytes = crypto.getRandomValues(new Uint8Array(32));
    const token = hex(tokenBytes);
    const tokenHash = await digest(token);
    await env.TURNOS_KV.put(TOKEN_PREFIX + tokenHash, JSON.stringify({
      userId: user.id, barberId: barber.id, createdAt: Date.now()
    }), { expirationTtl: TOKEN_TTL });
    await env.TURNOS_KV.put(rateKey, '1', { expirationTtl: RATE_TTL });

    const baseUrl = String(env.APP_URL || new URL(request.url).origin).replace(/\/$/, '');
    const link = baseUrl + '/acceso?reset=' + encodeURIComponent(token);
    try {
      await sendResetEmail(env, email, barber.name || user.name, link);
    } catch (error) {
      await env.TURNOS_KV.delete(TOKEN_PREFIX + tokenHash);
      await env.TURNOS_KV.delete(rateKey);
      console.error('Password reset email error:', error.message);
      return json({ error: error.message === 'BREVO_NOT_CONFIGURED'
        ? 'La recuperación está preparada, pero falta configurar el envío de correo.'
        : 'No se pudo enviar el correo de recuperación. Inténtalo más tarde.' }, 503);
    }
    return json({ ok: true, message: 'Si el correo está registrado para un barbero, recibirás un enlace de recuperación.' });
  }

  if (action === 'confirm') {
    const token = String(body.token || '');
    const password = String(body.password || '');
    if (!/^[a-f0-9]{64}$/i.test(token)) return json({ error: 'El enlace no es válido o ya venció.' }, 400);
    if (password.length < 8 || password.length > 120) return json({ error: 'La contraseña debe tener entre 8 y 120 caracteres.' }, 400);

    const tokenHash = await digest(token);
    const tokenKey = TOKEN_PREFIX + tokenHash;
    const raw = await env.TURNOS_KV.get(tokenKey);
    if (!raw) return json({ error: 'El enlace no es válido o ya venció. Solicita uno nuevo.' }, 400);
    let reset;
    try { reset = JSON.parse(raw); } catch { reset = null; }
    if (!reset || !reset.userId || !reset.barberId) {
      await env.TURNOS_KV.delete(tokenKey);
      return json({ error: 'El enlace no es válido o ya venció. Solicita uno nuevo.' }, 400);
    }

    const users = await readUsers(env);
    const index = users.findIndex((item) => item.id === reset.userId && item.role === 'barbero' && item.barberId === reset.barberId);
    if (index < 0) {
      await env.TURNOS_KV.delete(tokenKey);
      return json({ error: 'No se encontró el acceso de barbero asociado a este enlace.' }, 404);
    }

    const credentials = await hashPassword(password);
    users[index] = { ...users[index], ...credentials };
    await writeUsers(env, users);
    await env.TURNOS_KV.delete(tokenKey);

    const keys = await env.TURNOS_KV.list({ prefix: TOKEN_PREFIX });
    for (const item of (keys.keys || [])) {
      if (item.name === tokenKey) continue;
      const value = await env.TURNOS_KV.get(item.name);
      if (!value) continue;
      try {
        const saved = JSON.parse(value);
        if (saved.userId === reset.userId) await env.TURNOS_KV.delete(item.name);
      } catch { await env.TURNOS_KV.delete(item.name); }
    }
    return json({ ok: true, message: 'Tu contraseña fue actualizada. Ya puedes iniciar sesión.' });
  }

  return json({ error: 'Acción no válida.' }, 400);
}
