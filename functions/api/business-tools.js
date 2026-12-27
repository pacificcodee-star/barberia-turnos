/** Herramientas de gestión: clientes, finanzas, fidelización y auditoría. */
import { verifyToken } from '../session.js';
import { readHistory } from '../turn-history.js';

const STATE_KEY = 'queue_state_v2';
const EXPENSES_KEY = 'business_expenses_v1';
const LOYALTY_KEY = 'business_loyalty_v1';
const AUDIT_KEY = 'business_audit_v1';

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } });
}
function tokenFrom(request) {
  const h = String(request.headers.get('Authorization') || '');
  if (/^Bearer\s+/i.test(h)) return h.replace(/^Bearer\s+/i, '').trim();
  return new URL(request.url).searchParams.get('token') || '';
}
function clean(v, max = 120) { return String(v || '').replace(/\s+/g, ' ').trim().slice(0, max); }
function digits(v) { return String(v || '').replace(/\D/g, '').slice(-10); }
function amount(v) { const n = Number(v); return Number.isFinite(n) && n > 0 ? Math.round(n) : 0; }
function isAttended(item) { return !!item && String(item.status || '').toLowerCase() === 'finalizado'; }
async function readList(env, key) {
  try { const raw = await env.TURNOS_KV.get(key); const data = raw ? JSON.parse(raw) : []; return Array.isArray(data) ? data : []; }
  catch { return []; }
}
async function writeList(env, key, list, max = 3000) { await env.TURNOS_KV.put(key, JSON.stringify(list.slice(0, max))); }
async function readState(env) {
  try { const raw = await env.TURNOS_KV.get(STATE_KEY); return raw ? JSON.parse(raw) : { sales: [] }; }
  catch { return { sales: [] }; }
}
async function logAudit(env, session, action, detail) {
  const logs = await readList(env, AUDIT_KEY);
  logs.unshift({ id: crypto.randomUUID(), at: new Date().toISOString(), action, detail: clean(detail, 240), user: clean(session.name || session.username || 'Equipo', 60), role: session.role });
  await writeList(env, AUDIT_KEY, logs, 2000);
}
function dateKey(value) {
  const d = new Date(value);
  if (!Number.isFinite(d.getTime())) return '';
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Bogota', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(d);
  const part = (type) => (parts.find((x) => x.type === type) || {}).value || '';
  return part('year') + '-' + part('month') + '-' + part('day');
}
function todayKey() { return dateKey(new Date()); }
function monthStartKey() { return todayKey().slice(0, 8) + '01'; }
function inRange(value, from, to) {
  const key = dateKey(value);
  return !!key && (!from || key >= from) && (!to || key <= to);
}
function clientDirectory(history, scope) {
  const map = new Map();
  history.forEach((item) => {
    if (!item || (scope && item.barberId !== scope)) return;
    const phone = digits(item.phone);
    if (!phone) return;
    const c = map.get(phone) || { phone: '+57' + phone, name: '', visits: 0, total: 0, lastVisit: '', services: {}, lastStatus: '' };
    const at = item.updatedAt || item.createdAt || '';
    if (!c.name || String(at) >= c.lastVisit) { c.name = item.client || c.name; c.lastVisit = at; c.lastStatus = item.status || ''; }
    if (isAttended(item)) { c.visits++; c.total += Number(item.price) || 0; }
    if (item.service) c.services[item.service] = (c.services[item.service] || 0) + (isAttended(item) ? 1 : 0);
    map.set(phone, c);
  });
  return Array.from(map.values()).sort((a, b) => String(b.lastVisit).localeCompare(String(a.lastVisit)));
}
async function requireSession(context) {
  const session = await verifyToken(tokenFrom(context.request), context.env);
  if (!session) return { error: json({ error: 'Inicia sesión para acceder a este módulo.' }, 401) };
  return { session };
}
export async function onRequestGet(context) {
  if (!context.env.TURNOS_KV) return json({ error: 'Falta el binding TURNOS_KV.' }, 500);
  const auth = await requireSession(context);
  if (auth.error) return auth.error;
  const { session } = auth;
  const view = new URL(context.request.url).searchParams.get('view') || '';
  const scope = session.role === 'barbero' ? session.barberId : '';
  if (view !== 'clients' && session.role !== 'negocio') return json({ error: 'Este módulo está disponible para el negocio.' }, 403);
  const history = await readHistory(context.env);
  if (view === 'clients') return json({ clients: clientDirectory(history, scope) });
  if (view === 'loyalty') {
    // La identidad de fidelización se compone de celular + nombre + apellido.
    // Así no se mezclan puntos cuando un número fue registrado con datos distintos.
    const normalizeName = (value) => clean(value, 80).normalize('NFD').replace(/[\\u0300-\\u036f]/g, '').toLowerCase().replace(/\\s+/g, ' ').trim();
    const loyaltyKey = (phone, name, lastName) => [digits(phone), normalizeName(name), normalizeName(lastName)].join('|');
    const map = new Map();
    history.forEach((item) => {
      if (!item || !isAttended(item)) return;
      const phone = digits(item.phone);
      const name = clean(item.client || item.name, 80);
      const lastName = clean(item.lastName, 80);
      if (phone.length !== 10 || !name || !lastName) return;
      const key = loyaltyKey(phone, name, lastName);
      const row = map.get(key) || { phone: '+57' + phone, name, lastName, visits: 0, total: 0, lastVisit: '', services: {} };
      row.visits++;
      row.total += Number(item.price) || 0;
      const at = item.updatedAt || item.createdAt || '';
      if (String(at) >= row.lastVisit) row.lastVisit = at;
      if (item.service) row.services[item.service] = (row.services[item.service] || 0) + 1;
      map.set(key, row);
    });
    const adjustments = await readList(context.env, LOYALTY_KEY);
    const rows = Array.from(map.values()).map((c) => {
      const key = loyaltyKey(c.phone, c.name, c.lastName);
      const matching = adjustments.filter((x) => loyaltyKey(x.phone, x.name, x.lastName) === key);
      const redeemed = matching.filter((x) => x.type === 'redeem').reduce((n, x) => n + amount(x.points), 0);
      const bonus = matching.filter((x) => x.type === 'bonus').reduce((n, x) => n + amount(x.points), 0);
      const points = Math.max(0, (c.visits * 2) + bonus - redeemed);
      return Object.assign({}, c, { points, redeemed, tier: c.visits >= 6 ? 'VIP' : c.visits >= 3 ? 'Frecuente' : 'Nuevo' });
    }).sort((x, y) => String(y.lastVisit).localeCompare(String(x.lastVisit)));
    return json({ clients: rows, rule: '2 puntos por cada turno finalizado; identidad validada por celular, nombre y apellido' });
  }
  if (view === 'finance') {
    const params = new URL(context.request.url).searchParams;
    const from = params.get('from') || monthStartKey();
    const to = params.get('to') || todayKey();
    const sales = history.filter((x) => isAttended(x) && inRange(x.updatedAt || x.createdAt, from, to)).map((x) => ({
      id: x.id || x.code || '',
      barberId: x.barberId || '',
      barberName: x.barberName || '',
      service: x.service || '',
      price: amount(x.price),
      client: x.client || '',
      at: x.updatedAt || x.createdAt || ''
    }));
    const expenses = (await readList(context.env, EXPENSES_KEY)).filter((x) => inRange(x.at, from, to));
    const revenue = sales.reduce((n, x) => n + amount(x.price), 0);
    const cost = expenses.reduce((n, x) => n + amount(x.amount), 0);
    return json({ from, to, revenue, expenses: cost, balance: revenue - cost, sales, expenseRows: expenses });
  }
  if (view === 'audit') {
    const manual = await readList(context.env, AUDIT_KEY);
    const events = history.flatMap((item) => (item.events || []).map((ev) => ({
      id: item.code + '-' + (ev.at || '') + '-' + (ev.status || ''),
      at: ev.at || item.updatedAt || item.createdAt,
      action: 'turno_' + (ev.status || 'actualizado'),
      detail: '#' + (item.number || '') + ' · ' + (item.client || 'Cliente') + ' · ' + (item.barberName || ''),
      user: ev.by || 'sistema',
      role: 'actividad'
    })));
    return json({ logs: manual.concat(events).sort((a, b) => String(b.at).localeCompare(String(a.at))).slice(0, 500) });
  }
  return json({ error: 'Vista no reconocida.' }, 400);
}
export async function onRequestPost(context) {
  if (!context.env.TURNOS_KV) return json({ error: 'Falta el binding TURNOS_KV.' }, 500);
  const auth = await requireSession(context);
  if (auth.error) return auth.error;
  const { session } = auth;
  if (session.role !== 'negocio') return json({ error: 'Solo el negocio puede realizar esta acción.' }, 403);
  let body;
  try { body = await context.request.json(); } catch { return json({ error: 'Solicitud inválida.' }, 400); }
  const action = clean(body.action, 30);
  if (action === 'expense-add') {
    const value = amount(body.amount);
    const description = clean(body.description, 100);
    if (!value || !description) return json({ error: 'Escribe el concepto y un valor válido.' }, 400);
    const rows = await readList(context.env, EXPENSES_KEY);
    const row = { id: crypto.randomUUID(), description, amount: value, category: clean(body.category, 40) || 'General', at: new Date().toISOString(), by: clean(session.username, 60) };
    rows.unshift(row);
    await writeList(context.env, EXPENSES_KEY, rows);
    await logAudit(context.env, session, 'gasto_registrado', description + ' · $' + value);
    return json({ expense: row });
  }
  if (action === 'expense-delete') {
    const id = clean(body.id, 80);
    const rows = await readList(context.env, EXPENSES_KEY);
    const row = rows.find((x) => x.id === id);
    if (!row) return json({ error: 'No encontramos ese gasto.' }, 404);
    await writeList(context.env, EXPENSES_KEY, rows.filter((x) => x.id !== id));
    await logAudit(context.env, session, 'gasto_eliminado', row.description + ' · $' + row.amount);
    return json({ success: true });
  }
  if (action === 'loyalty-adjust') {
    const phone = digits(body.phone);
    const name = clean(body.name, 80);
    const lastName = clean(body.lastName, 80);
    const normalizeName = (value) => clean(value, 80).normalize('NFD').replace(/[\\u0300-\\u036f]/g, '').toLowerCase().replace(/\\s+/g, ' ').trim();
    const sameIdentity = (item) => digits(item.phone) === phone && normalizeName(item.client || item.name) === normalizeName(name) && normalizeName(item.lastName) === normalizeName(lastName);
    const points = amount(body.points);
    const type = body.type === 'redeem' ? 'redeem' : 'bonus';
    const note = clean(body.note, 120);
    if (phone.length !== 10 || !name || !lastName || !points || !note) return json({ error: 'Ingresa el celular, nombre, apellido, puntos y motivo.' }, 400);
    const history = await readHistory(context.env);
    const matchingTurns = history.filter((item) => item && sameIdentity(item));
    if (!matchingTurns.length) return json({ error: 'No existe un cliente con ese celular, nombre y apellido coincidentes.' }, 404);
    const attended = matchingTurns.filter(isAttended);
    const rows = await readList(context.env, LOYALTY_KEY);
    const matchingAdjustments = rows.filter(sameIdentity);
    if (type === 'redeem') {
      const visits = attended.length;
      const used = matchingAdjustments.filter((x) => x.type === 'redeem').reduce((n, x) => n + amount(x.points), 0);
      const bonus = matchingAdjustments.filter((x) => x.type === 'bonus').reduce((n, x) => n + amount(x.points), 0);
      if (visits * 2 + bonus - used < points) return json({ error: 'El cliente no tiene suficientes puntos disponibles.' }, 409);
    }
    const row = { id: crypto.randomUUID(), phone: '+57' + phone, name, lastName, points, type, note, at: new Date().toISOString(), by: clean(session.username, 60) };
    rows.unshift(row);
    await writeList(context.env, LOYALTY_KEY, rows);
    await logAudit(context.env, session, type === 'redeem' ? 'puntos_redimidos' : 'puntos_ajustados', name + ' ' + lastName + ' · ' + row.phone + ' · ' + points + ' puntos · ' + note);
    return json({ adjustment: row });
  }
  return json({ error: 'Acción no reconocida.' }, 400);
}
