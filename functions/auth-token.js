/** Firma y verificación de sesiones para el panel (/acceso). */
const encoder = new TextEncoder();

function bytesToB64u(bytes) {
  let bin = '';
  for (const byte of bytes) bin += String.fromCharCode(byte);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function b64uToBytes(value) {
  const base64 = (value + '='.repeat((4 - (value.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(base64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function hmacKey(secret) {
  return crypto.subtle.importKey('raw', encoder.encode(String(secret || '1234')), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}

export async function signSession(payload, secret) {
  const body = bytesToB64u(encoder.encode(JSON.stringify(payload)));
  const key = await hmacKey(secret);
  const signature = new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(body)));
  return body + '.' + bytesToB64u(signature);
}

export async function verifySession(token, secret) {
  const parts = String(token || '').split('.');
  if (parts.length !== 2) return null;
  const key = await hmacKey(secret);
  const valid = await crypto.subtle.verify('HMAC', key, b64uToBytes(parts[1]), encoder.encode(parts[0]));
  if (!valid) return null;
  try {
    const payload = JSON.parse(new TextDecoder().decode(b64uToBytes(parts[0])));
    if (!payload || !payload.role || Number(payload.exp) <= Date.now()) return null;
    return payload;
  } catch {
    return null;
  }
}
