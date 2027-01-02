import { listMemberships } from '../memberships-store.js';
import { readConfig } from '../config-store.js';

const esc = v => String(v || '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const dateLabel = value => {
  const date = new Date(value || '');
  if (!Number.isFinite(date.getTime())) return 'Sin consumos registrados';
  return new Intl.DateTimeFormat('es-CO', { timeZone: 'America/Bogota', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: true }).format(date);
};

export async function onRequestGet({ request, env }) {
  const id = new URL(request.url).searchParams.get('id') || '';
  if (!id) return new Response('Not found', { status: 404 });
  const item = (await listMemberships(env)).find(x => x.id === id);
  if (!item) return new Response('Not found', { status: 404 });

  const config = await readConfig(env);
  const total = Math.max(1, Number(item.total) || 1);
  const used = Math.max(0, Math.min(total, Number(item.used) || 0));
  const remaining = Math.max(0, total - used);
  const MAX_SLOTS = 60, PER_ROW = 10, STEP_X = 66, STEP_Y = 56, R = 15;
  const shown = Math.min(total, MAX_SLOTS);
  const rows = Math.ceil(shown / PER_ROW);
  const gridTop = 262;
  const circles = [];
  for (let i = 0; i < shown; i++) {
    const row = Math.floor(i / PER_ROW);
    const inRow = Math.min(PER_ROW, shown - row * PER_ROW);
    const col = i % PER_ROW;
    const cx = (920 - (inRow - 1) * STEP_X) / 2 + col * STEP_X;
    const cy = gridTop + row * STEP_Y;
    const isUsed = i < used;
    circles.push(isUsed
      ? '<circle cx="' + cx + '" cy="' + cy + '" r="' + R + '" fill="#22c55e" stroke="#22c55e" stroke-width="2"/>' +
        '<path d="M' + (cx - 6) + ' ' + cy + 'l4 4 8-9" fill="none" stroke="#07130d" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>'
      : '<circle cx="' + cx + '" cy="' + cy + '" r="' + R + '" fill="none" stroke="#d8b76b" stroke-width="2"/>');
  }
  const gridBottom = gridTop + (rows - 1) * STEP_Y + R;
  const statusY = gridBottom + 62;
  const detailY = statusY + 44;
  const legendY = gridBottom + 28;
  const movements = (Array.isArray(item.movements) ? item.movements : []).slice().sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')));
  const last = movements[0];
  const historyTop = detailY + 46;
  const history = movements.slice(0, 3).map((m, i) =>
    '<text x="460" y="' + (historyTop + i * 28) + '" fill="#bdb6a9" text-anchor="middle" font-family="Arial" font-size="16">' +
    (i + 1) + '. ' + esc(m.service || 'Servicio') + ' · ' + esc(dateLabel(m.at)) + '</text>'
  ).join('');
  const footerY = historyTop + (movements.length ? Math.min(3, movements.length) : 0) * 28 + 34;
  const height = footerY + 46;

  const logoSrc = String(config.logo || '');
  const logoHref = /^(https?:\/\/|data:image\/)/i.test(logoSrc) ? logoSrc : (logoSrc.startsWith('/') ? new URL(logoSrc, request.url).href : '');
  const logoSvg = logoHref ? '<image href="' + esc(logoHref) + '" x="58" y="38" width="78" height="78" preserveAspectRatio="xMidYMid meet"/>' : '';
  const business = esc(config.businessName || 'TURNIQO');
  const serviceNames = (Array.isArray(item.services) && item.services.length ? item.services.map(s => s.service) : []).join(' · ');
  const serviceLine = serviceNames ? '<text x="460" y="222" fill="#bdb6a9" text-anchor="middle" font-family="Arial" font-size="19">' + esc(serviceNames) + '</text>' : '';
  const extraSlots = total > MAX_SLOTS ? '<text x="460" y="' + (gridBottom + 48) + '" fill="#bdb6a9" text-anchor="middle" font-family="Arial" font-size="14">+' + (total - MAX_SLOTS) + ' servicios adicionales no mostrados</text>' : '';

  const svg = '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="920" height="' + height + '" viewBox="0 0 920 ' + height + '">' +
    '<rect width="920" height="' + height + '" rx="34" fill="#171717"/>' +
    '<rect x="18" y="18" width="884" height="' + (height - 36) + '" rx="24" fill="none" stroke="#d8b76b" stroke-width="2"/>' +
    logoSvg +
    '<text x="460" y="72" fill="#d8b76b" text-anchor="middle" font-family="Arial" font-size="15" font-weight="bold" letter-spacing="3">TARJETA DE MEMBRESÍA</text>' +
    '<text x="460" y="110" fill="#ffffff" text-anchor="middle" font-family="Arial" font-size="30" font-weight="bold">' + business + '</text>' +
    '<text x="460" y="164" fill="#d8b76b" text-anchor="middle" font-family="Arial" font-size="34" font-weight="bold">' + esc(item.packageName) + '</text>' +
    '<text x="460" y="200" fill="#e9e3d7" text-anchor="middle" font-family="Arial" font-size="23">' + esc(item.firstName + ' ' + item.lastName) + '</text>' +
    serviceLine +
    circles.join('') +
    '<circle cx="292" cy="' + legendY + '" r="6" fill="#22c55e"/><text x="306" y="' + (legendY + 5) + '" fill="#bdb6a9" font-family="Arial" font-size="14">Usado</text>' +
    '<circle cx="540" cy="' + legendY + '" r="6" fill="none" stroke="#d8b76b" stroke-width="2"/><text x="554" y="' + (legendY + 5) + '" fill="#bdb6a9" font-family="Arial" font-size="14">Disponible</text>' +
    extraSlots +
    '<text x="460" y="' + statusY + '" fill="#22c55e" text-anchor="middle" font-family="Arial" font-size="40" font-weight="bold">' + remaining + ' SERVICIOS DISPONIBLES</text>' +
    '<text x="460" y="' + detailY + '" fill="#ffffff" text-anchor="middle" font-family="Arial" font-size="19">' + used + ' utilizados · ' + total + ' comprados</text>' +
    '<text x="460" y="' + (detailY + 28) + '" fill="#bdb6a9" text-anchor="middle" font-family="Arial" font-size="16">' + (last ? 'Último consumo: ' + esc(dateLabel(last.at)) : 'Aún no registra consumos') + '</text>' +
    history +
    '<line x1="120" y1="' + (footerY - 24) + '" x2="800" y2="' + (footerY - 24) + '" stroke="#2d2d2d" stroke-width="1"/>' +
    '<text x="460" y="' + footerY + '" fill="#d8b76b" text-anchor="middle" font-family="Arial" font-size="15" letter-spacing="1">SIN FECHA DE VENCIMIENTO · PRESENTA ESTA TARJETA EN TU TURNO</text>' +
    '</svg>';
  return new Response(svg, { status: 200, headers: { 'Content-Type': 'image/svg+xml; charset=utf-8', 'Cache-Control': 'no-store' } });
}
