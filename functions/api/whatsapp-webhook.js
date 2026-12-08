/** Cloudflare Pages Function: /api/whatsapp-webhook (eventos de Evolution API).
 *  Cada instancia (barberia_2, barberia_3...) usa una URL distinta. */
const EVENTS_KEY = 'whatsapp_webhook_v1';
const STATE_KEY = 'whatsapp_connection_v1';

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }
  });
}

function summarize(event, data) {
  if (!data || typeof data !== 'object') return '';
  if (/connection/i.test(event)) return String(data.state || data.status || '');
  if (/qrcode/i.test(event)) return 'QR actualizado';
  if (/messages/i.test(event)) {
    const remote = data.key && data.key.remoteJid ? String(data.key.remoteJid).split('@')[0] : '';
    const text = data.message && (data.message.conversation || (data.message.extendedTextMessage && data.message.extendedTextMessage.text));
    return [data.pushName || '', remote ? '+' + remote : '', String(text || '').slice(0, 80)].filter(Boolean).join(' · ');
  }
  return '';
}

export async function onRequestPost(context) {
  const { request, env } = context;
  if (!env.TURNOS_KV) return json({ error: 'Falta el binding TURNOS_KV.' }, 500);
  const url = new URL(request.url);
  const instance = String(url.searchParams.get('instance') || '').toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 40);

  const apiKey = String(request.headers.get('apikey') || '');
  const secret = String(request.headers.get('x-webhook-secret') || '');
  const expectedKey = String(env.WHATSAPP_API_KEY || '');
  const expectedSecret = String(env.WHATSAPP_WEBHOOK_SECRET || '');
  const authorized = (expectedSecret && secret === expectedSecret) || (expectedKey && apiKey === expectedKey);
  if (!authorized) return json({ error: 'Webhook no autorizado.' }, 401);

  const body = await request.json().catch(() => ({}));
  const event = String(body.event || body.type || 'unknown').slice(0, 40);
  const data = body.data || {};
  const entry = {
    at: new Date().toISOString(),
    instance: instance || String(body.instance || '').slice(0, 40),
    event,
    summary: summarize(event, data)
  };

  let events = [];
  try { events = JSON.parse((await env.TURNOS_KV.get(EVENTS_KEY)) || '[]'); } catch { events = []; }
  if (!Array.isArray(events)) events = [];
  events.unshift(entry);
  await env.TURNOS_KV.put(EVENTS_KEY, JSON.stringify(events.slice(0, 100)));

  if (/connection/i.test(event) && entry.instance) {
    let states = {};
    try { states = JSON.parse((await env.TURNOS_KV.get(STATE_KEY)) || '{}'); } catch { states = {}; }
    if (!states || typeof states !== 'object') states = {};
    states[entry.instance] = { state: String(data.state || data.status || 'unknown'), at: entry.at };
    await env.TURNOS_KV.put(STATE_KEY, JSON.stringify(states));
  }

  return json({ ok: true }, 200);
}
