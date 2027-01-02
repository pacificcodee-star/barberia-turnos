import { listMemberships } from '../memberships-store.js';
import { readConfig } from '../config-store.js';

let ResvgClass = null;
try { ResvgClass = (await import('@resvg/resvg-js')).Resvg; } catch {}
let localFiles = null;
try {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const { fileURLToPath } = await import('node:url');
  localFiles = { fs, path, root: path.dirname(path.dirname(path.dirname(fileURLToPath(import.meta.url)))) };
} catch {}

function logoDataUri(logo) {
  if (!logo) return '';
  if (/^data:image\//i.test(logo)) return logo;
  if (localFiles && logo.startsWith('/')) {
    const file = localFiles.path.join(localFiles.root, logo.replace(/^\/+/, ''));
    try {
      const ext = localFiles.path.extname(file).toLowerCase();
      const mime = ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg' : ext === '.webp' ? 'image/webp' : 'image/png';
      return 'data:' + mime + ';base64,' + localFiles.fs.readFileSync(file).toString('base64');
    } catch {}
  }
  return /^https?:\/\//i.test(logo) ? logo : '';
}

const FONT = 'DejaVu Sans, Arial, sans-serif';
const esc = v => String(v || '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const dateLabel = value => {
  const date = new Date(value || '');
  if (!Number.isFinite(date.getTime())) return 'Sin consumos registrados';
  return new Intl.DateTimeFormat('es-CO', { timeZone: 'America/Bogota', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: true }).format(date);
};
const text = (x, y, value, size, fill, weight = 'normal', anchor = 'middle', extra = '') =>
  '<text x="' + x + '" y="' + y + '" fill="' + fill + '" text-anchor="' + anchor + '" font-family="' + FONT + '" font-size="' + size + '" font-weight="' + weight + '"' + extra + '>' + esc(value) + '</text>';

export async function onRequestGet({ request, env }) {
  const id = new URL(request.url).searchParams.get('id') || '';
  if (!id) return new Response('Not found', { status: 404 });
  const item = (await listMemberships(env)).find(x => x.id === id);
  if (!item) return new Response('Not found', { status: 404 });

  const config = await readConfig(env);
  const total = Math.max(1, Number(item.total) || 1);
  const used = Math.max(0, Math.min(total, Number(item.used) || 0));
  const remaining = Math.max(0, total - used);
  const MAX_SLOTS = 60, PER_ROW = 10, STEP_X = 84, STEP_Y = 62, R = 21;
  const shown = Math.min(total, MAX_SLOTS);
  const rows = Math.ceil(shown / PER_ROW);
  const gridTop = 526;
  const circles = [];
  for (let i = 0; i < shown; i++) {
    const row = Math.floor(i / PER_ROW);
    const inRow = Math.min(PER_ROW, shown - row * PER_ROW);
    const cx = (1000 - (inRow - 1) * STEP_X) / 2 + (i % PER_ROW) * STEP_X;
    const cy = gridTop + row * STEP_Y;
    const isUsed = i < used;
    circles.push(isUsed
      ? '<circle cx="' + cx + '" cy="' + cy + '" r="' + R + '" fill="#16a34a"/>' +
        '<path d="M' + (cx - 8) + ' ' + cy + 'l5 6 11-13" fill="none" stroke="#ffffff" stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round"/>'
      : '<circle cx="' + cx + '" cy="' + cy + '" r="' + R + '" fill="#ffffff" stroke="#b8892b" stroke-width="3"/>');
  }
  const gridBottom = gridTop + (rows - 1) * STEP_Y + R;
  const legendY = gridBottom + 38;
  const detailY = legendY + 50;
  const lastY = detailY + 40;
  const movements = (Array.isArray(item.movements) ? item.movements : []).slice().sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')));
  const last = movements[0];
  const historyTop = lastY + 40;
  const history = movements.slice(0, 2).map((m, i) =>
    text(500, historyTop + i * 28, (i + 1) + '. ' + (m.service || 'Servicio') + ' · ' + dateLabel(m.at), 17, '#6b7280')
  ).join('');
  const footerY = historyTop + (movements.length ? Math.min(2, movements.length) : 0) * 28 + 42;
  const height = footerY + 54;

  const logoHref = logoDataUri(String(config.logo || ''));
  const logoSvg = logoHref
    ? '<rect x="370" y="54" width="260" height="84" rx="18" fill="#ffffff" stroke="#e7dfd0" stroke-width="1.5"/>' +
      '<image href="' + esc(logoHref) + '" x="385" y="60" width="230" height="72" preserveAspectRatio="xMidYMid meet"/>'
    : '';
  const business = String(config.businessName || 'TURNIQO');
  const serviceNames = (Array.isArray(item.services) && item.services.length ? item.services.map(s => s.service) : []).join(' · ');
  const extraSlots = total > MAX_SLOTS ? text(500, legendY + 28, '+' + (total - MAX_SLOTS) + ' servicios adicionales no mostrados', 15, '#6b7280') : '';

  const svg = '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="1000" height="' + height + '" viewBox="0 0 1000 ' + height + '">' +
    '<rect width="1000" height="' + height + '" fill="#f7f3ea"/>' +
    '<rect x="24" y="24" width="952" height="' + (height - 48) + '" rx="28" fill="#ffffff" stroke="#b8892b" stroke-width="3"/>' +
    '<rect x="24" y="24" width="952" height="10" rx="5" fill="#b8892b"/>' +
    logoSvg +
    text(500, 172, 'TARJETA DE MEMBRESÍA', 17, '#b8892b', 'bold', 'middle', ' letter-spacing="3"') +
    text(500, 216, business, 32, '#171717', 'bold') +
    '<line x1="120" y1="242" x2="880" y2="242" stroke="#ece5d8" stroke-width="2"/>' +
    text(500, 294, item.packageName, 40, '#b8892b', 'bold') +
    text(500, 340, item.firstName + ' ' + item.lastName, 28, '#171717', 'bold') +
    (serviceNames ? text(500, 374, serviceNames, 20, '#6b7280') : '') +
    '<rect x="90" y="398" width="820" height="98" rx="22" fill="#16a34a"/>' +
    text(500, 460, remaining + (remaining === 1 ? ' SERVICIO DISPONIBLE' : ' SERVICIOS DISPONIBLES'), 42, '#ffffff', 'bold') +
    circles.join('') +
    '<circle cx="330" cy="' + legendY + '" r="10" fill="#16a34a"/>' + text(350, legendY + 6, 'Usado', 18, '#4b5563', 'bold', 'start') +
    '<circle cx="560" cy="' + legendY + '" r="10" fill="#ffffff" stroke="#b8892b" stroke-width="3"/>' + text(580, legendY + 6, 'Disponible', 18, '#4b5563', 'bold', 'start') +
    extraSlots +
    text(500, detailY, used + ' usados · ' + total + ' comprados · Sin vencimiento', 21, '#171717', 'bold') +
    text(500, lastY, last ? 'Último consumo: ' + dateLabel(last.at) : 'Aún no registra consumos', 18, '#6b7280') +
    history +
    '<line x1="120" y1="' + (footerY - 24) + '" x2="880" y2="' + (footerY - 24) + '" stroke="#ece5d8" stroke-width="2"/>' +
    text(500, footerY, 'PRESENTA ESTA TARJETA EN TU TURNO', 18, '#b8892b', 'bold', 'middle', ' letter-spacing="1"') +
    '</svg>';

  if (new URL(request.url).searchParams.get('format') !== 'svg' && ResvgClass) {
    try {
      const png = new ResvgClass(svg, {
        fitTo: { mode: 'width', value: 1000 },
        font: { loadSystemFonts: true, defaultFontFamily: 'DejaVu Sans' }
      }).render().asPng();
      return new Response(png, { status: 200, headers: { 'Content-Type': 'image/png', 'Cache-Control': 'no-store' } });
    } catch (error) { console.error('MEMBERSHIP_CARD_PNG_FAILED', error); }
  }
  return new Response(svg, { status: 200, headers: { 'Content-Type': 'image/svg+xml; charset=utf-8', 'Cache-Control': 'no-store' } });
}
