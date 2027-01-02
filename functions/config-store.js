/** Configuración del negocio (barberos, servicios y ajustes) en KV. */
const CONFIG_KEY = 'admin_config_v1';

const DEFAULT_CONFIG = {
  businessName: 'Turniqo',
  phone: '',
  address: '',
  logo: '/logo.png',
  currency: 'COP',
  barbers: [
    { id: 'carlos', name: 'Carlos', role: 'Cortes clásicos y fade', photo: 'https://images.unsplash.com/photo-1503951914875-452162b0f3f1?auto=format&fit=crop&w=800&h=1000&q=80', active: true },
    { id: 'miguel', name: 'Miguel', role: 'Barba y perfilado', photo: 'https://images.unsplash.com/photo-1621605815971-fbc98d665033?auto=format&fit=crop&w=800&h=1000&q=80', active: true },
    { id: 'andres', name: 'Andrés', role: 'Corte moderno y tijera', photo: 'https://images.unsplash.com/photo-1599351431202-1e0f0137899a?auto=format&fit=crop&w=800&h=1000&q=80', active: true }
  ],
  services: [
    { id: 'corte', name: 'Corte', description: 'Corte clásico o moderno', price: 25000, duration: 20 },
    { id: 'corte-barba', name: 'Corte + barba', description: 'Corte completo + barba', price: 35000, duration: 35 },
    { id: 'barba', name: 'Barba', description: 'Arreglo y perfilado', price: 15000, duration: 15 },
    { id: 'cejas', name: 'Cejas / perfilado', description: 'Detalle y acabado', price: 10000, duration: 10 }
  ],
  schedule: normalizeSchedule({}),
  specialDates: []
};

function toInt(v, fallback = 0) {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : fallback;
}

function cleanId(v) {
  return String(v || '').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 40);
}

function cleanText(v, max = 120) {
  return String(v || '').replace(/\s+/g, ' ').trim().slice(0, max);
}

function normalizeBarber(b) {
  if (!b || typeof b !== 'object') return null;
  const id = cleanId(b.id || b.name);
  const name = cleanText(b.name, 40);
  if (!id || !name) return null;
  const photo = cleanText(b.photo, 120000);
  return {
    id,
    name,
    role: cleanText(b.role, 60),
    photo: /^(https?:\/\/|\/|data:image\/)/i.test(photo) ? photo : '',
    whatsapp: String(b.whatsapp || '').replace(/\D/g, '').slice(0, 15),
    email: String(b.email || '').trim().toLowerCase().slice(0, 120),
    whatsappInstance: String(b.whatsappInstance || '').toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 40),
    modules: Array.isArray(b.modules) ? Array.from(new Set(b.modules.map((item) => String(item || '').trim()).filter((item) => ['turnos', 'indisponibilidad', 'whatsapp', 'reportes', 'fidelizacion', 'membresia'].includes(item)))) : undefined,
    active: b.active !== false
  };
}

function cleanTime(v, fallback) {
  const s = String(v || '').trim();
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(s) ? s : fallback;
}

function normalizeSchedule(s) {
  const src = s && typeof s === 'object' ? s : {};
  const legacyOpen = cleanTime(src.open, '09:00');
  const legacyClose = cleanTime(src.close, '20:00');
  const legacyClosed = Array.isArray(src.closedDays)
    ? Array.from(new Set(src.closedDays.map(Number).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6)))
    : [];
  const byDay = new Map();
  if (Array.isArray(src.days)) {
    src.days.forEach((item) => {
      if (!item || typeof item !== 'object') return;
      const day = Number(item.day);
      if (!Number.isInteger(day) || day < 0 || day > 6 || byDay.has(day)) return;
      byDay.set(day, {
        day,
        open: cleanTime(item.open, legacyOpen),
        close: cleanTime(item.close, legacyClose),
        closed: item.closed === true
      });
    });
  }
  return {
    days: [1, 2, 3, 4, 5, 6, 0].map((day) => byDay.get(day) || {
      day,
      open: legacyOpen,
      close: legacyClose,
      closed: legacyClosed.includes(day)
    })
  };
}

function normalizeService(s) {
  if (!s || typeof s !== 'object') return null;
  const name = cleanText(s.name, 40);
  if (!name) return null;
  return {
    id: cleanId(s.id || name),
    name,
    description: cleanText(s.description, 80),
    price: toInt(s.price),
    duration: Math.min(toInt(s.duration, 15) || 15, 180)
  };
}

function normalizeSpecialDate(item) {
  if (!item || typeof item !== 'object') return null;
  const date = String(item.date || '').trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const percent = Math.min(toInt(item.percent, 0), 200);
  if (!percent) return null;
  return {
    id: cleanId(item.id) || cleanId(date),
    date,
    percent,
    label: cleanText(item.label, 40)
  };
}

function normalizeConfig(c) {
  const src = c && typeof c === 'object' ? c : {};
  const barbers = Array.isArray(src.barbers) ? src.barbers.map(normalizeBarber).filter(Boolean) : [];
  const services = Array.isArray(src.services) ? src.services.map(normalizeService).filter(Boolean) : [];
  const specialDates = [];
  const usedDates = new Set();
  (Array.isArray(src.specialDates) ? src.specialDates : []).forEach((item) => {
    const clean = normalizeSpecialDate(item);
    if (!clean || usedDates.has(clean.date)) return;
    usedDates.add(clean.date);
    specialDates.push(clean);
  });
  specialDates.sort((a, b) => a.date.localeCompare(b.date));
  return {
    businessName: cleanText(src.businessName, 60) || DEFAULT_CONFIG.businessName,
    phone: cleanText(src.phone, 40),
    address: cleanText(src.address, 120),
    logo: /^(https?:\/\/|\/|data:image\/)/i.test(String(src.logo || '')) ? cleanText(src.logo, 120000) : DEFAULT_CONFIG.logo,
    currency: 'COP',
    barbers: barbers.length ? barbers : DEFAULT_CONFIG.barbers.map(normalizeBarber),
    services: services.length ? services : DEFAULT_CONFIG.services.map(normalizeService),
    schedule: normalizeSchedule(src.schedule),
    specialDates
  };
}

async function readConfig(env) {
  const raw = await env.TURNOS_KV.get(CONFIG_KEY);
  if (!raw) return normalizeConfig(DEFAULT_CONFIG);
  try { return normalizeConfig(JSON.parse(raw)); } catch { return normalizeConfig(DEFAULT_CONFIG); }
}

async function writeConfig(env, config) {
  const clean = normalizeConfig(config);
  await env.TURNOS_KV.put(CONFIG_KEY, JSON.stringify(clean));
  return clean;
}

export { CONFIG_KEY, DEFAULT_CONFIG, normalizeConfig, normalizeSchedule, normalizeSpecialDate, readConfig, writeConfig };
