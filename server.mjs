/**
 * Servidor Node para alojar Turniqo fuera de Cloudflare (VPS / Hostinger).
 * Reutiliza las mismas Functions, guarda el estado en un archivo JSON y corre
 * las tareas del worker cada minuto. Sin dependencias externas.
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 3000);
const DATA_DIR = process.env.DATA_DIR || path.join(ROOT, 'data');
const DATA_FILE = path.join(DATA_DIR, 'kv.json');
fs.mkdirSync(DATA_DIR, { recursive: true });

// ---------------------------------------------------------------------------
// Almacenamiento KV en un archivo JSON (serializado por un candado en proceso)
// ---------------------------------------------------------------------------
let kvStore = {};
let kvExpires = {};
try {
  const saved = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
  kvStore = saved.store || {};
  kvExpires = saved.expires || {};
} catch { /* primera ejecución */ }

function persistKv() {
  const tmp = DATA_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify({ store: kvStore, expires: kvExpires }));
  fs.renameSync(tmp, DATA_FILE);
}

const TURNOS_KV = {
  async get(key) {
    if (kvExpires[key] && kvExpires[key] < Date.now()) {
      delete kvStore[key];
      delete kvExpires[key];
      persistKv();
      return null;
    }
    return Object.prototype.hasOwnProperty.call(kvStore, key) ? kvStore[key] : null;
  },
  async put(key, value, options) {
    kvStore[key] = String(value);
    if (options && options.expirationTtl) kvExpires[key] = Date.now() + Number(options.expirationTtl) * 1000;
    else delete kvExpires[key];
    persistKv();
  },
  async delete(key) {
    delete kvStore[key];
    delete kvExpires[key];
    persistKv();
  },
  async list(options) {
    const prefix = options && options.prefix ? options.prefix : '';
    const keys = Object.keys(kvStore)
      .filter((key) => key.startsWith(prefix))
      .sort()
      .map((name) => ({ name }));
    return { keys };
  }
};

// Un solo proceso: serializa las escrituras igual que el Durable Object.
let lockChain = Promise.resolve();
function withLock(task) {
  const run = lockChain.then(task, task);
  lockChain = run.catch(() => {});
  return run;
}
function waitUntil(promise) {
  Promise.resolve(promise).catch(() => {});
}

const env = {
  TURNOS_KV,
  AUTH_SECRET: process.env.AUTH_SECRET || 'turniqo-local-secret',
  ADMIN_PIN: process.env.ADMIN_PIN || '',
  APP_URL: process.env.APP_URL || ('http://127.0.0.1:' + PORT),
  WHATSAPP_API_URL: process.env.WHATSAPP_API_URL || '',
  WHATSAPP_API_KEY: process.env.WHATSAPP_API_KEY || '',
  WHATSAPP_INSTANCE: process.env.WHATSAPP_INSTANCE || '',
  WHATSAPP_DEFAULT_COUNTRY: process.env.WHATSAPP_DEFAULT_COUNTRY || '57',
  WHATSAPP_CLOUD_TOKEN: process.env.WHATSAPP_CLOUD_TOKEN || '',
  WHATSAPP_PHONE_NUMBER_ID: process.env.WHATSAPP_PHONE_NUMBER_ID || '',
  WHATSAPP_WEBHOOK_SECRET: process.env.WHATSAPP_WEBHOOK_SECRET || '',
  VAPID_PRIVATE_KEY: process.env.VAPID_PRIVATE_KEY || '',
  VAPID_PUBLIC_KEY: process.env.VAPID_PUBLIC_KEY || '',
  NOTIFY_SECRET: process.env.NOTIFY_SECRET || '',
  NOTIFY_WAKE_URL: process.env.NOTIFY_WAKE_URL || ''
};

// ---------------------------------------------------------------------------
// Rutas API: los mismos handlers de Cloudflare
// ---------------------------------------------------------------------------
const handlers = {};
async function load(route, file, methods) {
  const mod = await import(pathToFileURL(path.join(ROOT, 'functions', 'api', file)).href);
  handlers[route] = {};
  methods.forEach((method) => {
    const exported = 'onRequest' + method.charAt(0) + method.slice(1).toLowerCase();
    if (typeof mod[exported] === 'function') handlers[route][method] = mod[exported];
  });
}
await load('/api/auth', 'auth.js', ['POST']);
await load('/api/config', 'config.js', ['GET', 'POST']);
await load('/api/users', 'users.js', ['GET', 'POST', 'PUT', 'DELETE']);
await load('/api/queue', 'queue.js', ['GET', 'POST']);
await load('/api/notify', 'notify.js', ['POST']);
await load('/api/staff-notify', 'staff-notify.js', ['POST', 'DELETE']);
await load('/api/staff-notifications', 'staff-notifications.js', ['GET', 'POST']);
await load('/api/unavailability', 'unavailability.js', ['GET', 'POST']);
await load('/api/whatsapp-instance', 'whatsapp-instance.js', ['GET', 'POST']);
await load('/api/whatsapp-send', 'whatsapp-send.js', ['GET', 'POST']);
await load('/api/whatsapp-chats', 'whatsapp-chats.js', ['GET', 'POST']);
await load('/api/whatsapp-webhook', 'whatsapp-webhook.js', ['POST']);
await load('/api/turn-history', 'turn-history.js', ['GET']);

const notifyWorker = (await import(pathToFileURL(path.join(ROOT, 'notify-worker.js')).href)).default;

// ---------------------------------------------------------------------------
// Archivos estáticos
// ---------------------------------------------------------------------------
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon'
};
const PAGES = {
  '/': 'index.html',
  '/index.html': 'index.html',
  '/acceso': 'admin.html',
  '/admin': 'admin.html',
  '/turno': 'turno.html',
  '/turno.html': 'turno.html'
};
const BLOCKED = /^(functions|data|node_modules|\.git)([\\/]|$)|^(server\.mjs|wrangler.*|Dockerfile|docker-compose.*|\.env.*|package-lock\.json|README\.md)$/i;

function publicFile(pathname) {
  if (PAGES[pathname]) return path.join(ROOT, PAGES[pathname]);
  let decoded;
  try { decoded = decodeURIComponent(pathname); } catch { return null; }
  const relative = path.normalize(decoded).replace(/^([/\\])+/, '');
  if (BLOCKED.test(relative)) return null;
  const file = path.resolve(ROOT, relative);
  if (file !== ROOT && !file.startsWith(ROOT + path.sep)) return null;
  return file;
}

function injectVapid(html) {
  if (!env.VAPID_PUBLIC_KEY) return html;
  const meta = '<meta name="vapid-public-key" content="' + env.VAPID_PUBLIC_KEY.replace(/"/g, '&quot;') + '">';
  const cleaned = html.replace(/<meta\s+name=["']vapid-public-key["'][^>]*>\s*/gi, '');
  return /<\/head>/i.test(cleaned) ? cleaned.replace(/<\/head>/i, meta + '\n</head>') : cleaned;
}

// ---------------------------------------------------------------------------
// Servidor
// ---------------------------------------------------------------------------
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://' + (req.headers.host || '127.0.0.1'));
  try {
    if (url.pathname === '/admin.html') {
      res.writeHead(301, { Location: '/acceso' });
      res.end();
      return;
    }

    const route = handlers[url.pathname];
    if (route) {
      const handler = route[req.method];
      if (!handler) { res.writeHead(405); res.end('Method Not Allowed'); return; }
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = chunks.length ? Buffer.concat(chunks) : undefined;
      const request = new Request(url, {
        method: req.method,
        headers: req.headers,
        body: ['GET', 'HEAD'].includes(req.method) ? undefined : body
      });
      const run = () => handler({ request, env, waitUntil });
      const response = ['GET', 'HEAD'].includes(req.method) ? await run() : await withLock(run);
      if (url.pathname === '/api/queue' && req.method === 'POST' && process.env.TURNIQO_DISABLE_CRON !== '1') {
        // Mismo proceso: procesa los avisos apenas termina la acción.
        waitUntil(withLock(() => notifyWorker.scheduled({}, env, { waitUntil })));
      }
      const headers = {};
      response.headers.forEach((value, key) => { headers[key] = value; });
      res.writeHead(response.status, headers);
      const buffer = Buffer.from(await response.arrayBuffer());
      res.end(req.method === 'HEAD' ? undefined : buffer);
      return;
    }

    const file = publicFile(url.pathname);
    if (!file) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('No encontrado'); return; }
    let content;
    try { content = fs.readFileSync(file); } catch { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('No encontrado'); return; }
    const ext = path.extname(file).toLowerCase();
    if (ext === '.html') content = Buffer.from(injectVapid(content.toString('utf8')));
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Cache-Control': ext === '.html' ? 'no-store' : 'public, max-age=3600' });
    res.end(content);
  } catch (error) {
    console.error('Request error', error);
    res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Error interno');
  }
});

// Tareas del worker (avisos, auto-cierre, cambio de día) cada minuto.
if (process.env.TURNIQO_DISABLE_CRON !== '1') {
  setInterval(() => {
    withLock(() => notifyWorker.scheduled({}, env, { waitUntil })).catch((error) => console.error('Cron error', error));
  }, 60000).unref();
}

server.listen(PORT, '0.0.0.0', () => console.log('TURNIQO_SERVER_READY ' + PORT));
