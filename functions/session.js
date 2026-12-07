import { verifySession } from './auth-token.js';

function secretFor(env) {
  return String(env.AUTH_SECRET || env.ADMIN_PIN || '1234');
}

async function verifyToken(token, env) {
  try { return await verifySession(String(token || ''), secretFor(env)); }
  catch { return null; }
}

export { verifyToken };
