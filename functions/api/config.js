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
  const { env } = context;
  if (!env.TURNOS_KV) return json({ error: 'Falta el binding TURNOS_KV.' }, 500);
  return json(await readConfig(env), 200);
}

export async function onRequestPost(context) {
  const { request, env } = context;
  if (!env.TURNOS_KV) return json({ error: 'Falta el binding TURNOS_KV.' }, 500);
  const body = await request.json().catch(() => ({}));
  const session = await verifyToken(body.token, env);
  if (!session || session.role !== 'negocio') return json({ error: 'Solo el negocio puede editar la configuración.' }, 403);
  const config = await writeConfig(env, body.config || body);
  return json(config, 200);
}
