/** Cloudflare Pages Function: /api/users (altas de usuarios barbero; contraseñas hasheadas). */
import { verifyToken } from '../session.js';
import { readUsers, writeUsers, hashPassword, cleanUser } from '../auth-store.js';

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

function publicUser(u) {
  return {
    id: u.id,
    username: u.username,
    name: u.name,
    role: u.role,
    barberId: u.barberId,
    createdAt: u.createdAt
  };
}

function tokenFrom(request) {
  const header = String(request.headers.get('Authorization') || '');
  if (/^Bearer\s+/i.test(header)) return header.replace(/^Bearer\s+/i, '').trim();
  return new URL(request.url).searchParams.get('token') || '';
}

export async function onRequestGet(context) {
  const { request, env } = context;
  const session = await verifyToken(tokenFrom(request), env);
  if (!session || session.role !== 'negocio') return json({ error: 'Solo el negocio puede ver usuarios.' }, 403);
  const users = await readUsers(env);
  return json({ users: users.map(publicUser) }, 200);
}

export async function onRequestPost(context) {
  const { request, env } = context;
  const body = await request.json().catch(() => ({}));
  const session = await verifyToken(body.token, env);
  if (!session || session.role !== 'negocio') return json({ error: 'Solo el negocio puede crear usuarios.' }, 403);

  const username = String(body.username || '').trim().toLowerCase().replace(/[^a-z0-9_.-]/g, '').slice(0, 40);
  const password = String(body.password || '');
  if (!username || password.length < 6) return json({ error: 'Usuario y contraseña de al menos 6 caracteres.' }, 400);

  const users = await readUsers(env);
  if (users.some((u) => u.username === username)) return json({ error: 'Ese usuario ya existe.' }, 409);

  const hashed = await hashPassword(password);
  const user = cleanUser({
    id: 'u_' + Date.now().toString(36),
    username,
    name: body.name || username,
    role: 'barbero',
    barberId: String(body.barberId || '').slice(0, 40),
    ...hashed
  });
  users.push(user);
  await writeUsers(env, users);
  return json({ user: publicUser(user) }, 200);
}

export async function onRequestDelete(context) {
  const { request, env } = context;
  const url = new URL(request.url);
  const session = await verifyToken(tokenFrom(request), env);
  if (!session || session.role !== 'negocio') return json({ error: 'Solo el negocio puede eliminar usuarios.' }, 403);
  const id = String(url.searchParams.get('id') || '');
  if (id === 'root') return json({ error: 'No se puede eliminar el usuario root.' }, 400);
  const users = await readUsers(env);
  const next = users.filter((u) => u.id !== id);
  if (next.length === users.length) return json({ error: 'Usuario no encontrado.' }, 404);
  await writeUsers(env, next);
  return json({ ok: true }, 200);
}
