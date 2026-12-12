/** Cloudflare Pages Function: /api/automation (pausar o activar la automatización). */
import { verifyToken } from '../session.js';
import { readAutomation, writeAutomation } from '../automation-store.js';

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }
  });
}

function tokenFrom(request, body) {
  const header = String(request.headers.get('Authorization') || '');
  if (/^Bearer\s+/i.test(header)) return header.replace(/^Bearer\s+/i, '').trim();
  return String((body && body.token) || '') || new URL(request.url).searchParams.get('token') || '';
}

export async function onRequestGet(context) {
  const { request, env } = context;
  const session = await verifyToken(tokenFrom(request), env);
  if (!session) return json({ error: 'Inicia sesión para ver la automatización.' }, 401);
  return json(await readAutomation(env), 200);
}

export async function onRequestPost(context) {
  const { request, env } = context;
  const body = await request.json().catch(() => ({}));
  const session = await verifyToken(tokenFrom(request, body), env);
  if (!session) return json({ error: 'Inicia sesión para cambiar la automatización.' }, 401);
  const saved = await writeAutomation(env, { paused: body.paused === true, by: session.username });
  return json(saved, 200);
}
