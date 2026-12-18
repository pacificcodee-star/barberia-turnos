/** Chats de WhatsApp (conversaciones y mensajes) guardados en KV. */
const CHATS_KEY = 'whatsapp_chats_v1';
const MAX_CHATS = 150;
const MAX_MESSAGES = 100;

function cleanId(value) {
  return String(value || '').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 40);
}

function cleanPhone(value) {
  return String(value || '').replace(/\D/g, '').slice(0, 15);
}

function cleanText(value) {
  return String(value || '').replace(/\s+/g, ' ').trim().slice(0, 800);
}

function chatId(barberId, phone) {
  return cleanId(barberId) + '::' + cleanPhone(phone);
}

function normalizeMessage(item) {
  if (!item || typeof item !== 'object') return null;
  const text = cleanText(item.text);
  if (!text) return null;
  return {
    id: String(item.id || '').slice(0, 40),
    at: String(item.at || '').slice(0, 30),
    dir: item.dir === 'out' ? 'out' : 'in',
    text
  };
}

function normalizeChat(item) {
  if (!item || typeof item !== 'object') return null;
  const barberId = cleanId(item.barberId);
  const phone = cleanPhone(item.phone);
  if (!barberId || !phone) return null;
  const messages = (Array.isArray(item.messages) ? item.messages : [])
    .map(normalizeMessage)
    .filter(Boolean)
    .slice(-MAX_MESSAGES);
  return {
    id: chatId(barberId, phone),
    barberId,
    phone,
    name: String(item.name || '').replace(/\s+/g, ' ').trim().slice(0, 60),
    updatedAt: String(item.updatedAt || '').slice(0, 30),
    messages
  };
}

function normalizeChats(data) {
  const src = data && typeof data === 'object' ? data : {};
  const map = src.chats && typeof src.chats === 'object' ? src.chats : {};
  const list = [];
  Object.keys(map).forEach((key) => {
    const clean = normalizeChat(map[key]);
    if (clean) list.push(clean);
  });
  list.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
  const chats = {};
  list.slice(0, MAX_CHATS).forEach((chat) => { chats[chat.id] = chat; });
  return { chats };
}

async function readChats(env) {
  if (!env || !env.TURNOS_KV) return { chats: {} };
  const raw = await env.TURNOS_KV.get(CHATS_KEY);
  if (!raw) return { chats: {} };
  try { return normalizeChats(JSON.parse(raw)); } catch { return { chats: {} }; }
}

async function writeChats(env, data) {
  const clean = normalizeChats(data);
  await env.TURNOS_KV.put(CHATS_KEY, JSON.stringify(clean));
  return clean;
}

// Agrega un mensaje a la conversación del cliente (la crea si no existe).
async function appendChatMessage(env, input) {
  if (!env || !env.TURNOS_KV) return null;
  const barberId = cleanId(input && input.barberId);
  const phone = cleanPhone(input && input.phone);
  const text = cleanText(input && input.text);
  if (!barberId || !phone || !text) return null;
  const data = await readChats(env);
  const id = chatId(barberId, phone);
  const chat = data.chats[id] || { id, barberId, phone, name: '', updatedAt: '', messages: [] };
  const name = String((input && input.name) || '').replace(/\s+/g, ' ').trim().slice(0, 60);
  if (name) chat.name = name;
  const at = new Date().toISOString();
  chat.messages.push({
    id: Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6),
    at,
    dir: input && input.dir === 'out' ? 'out' : 'in',
    text
  });
  chat.messages = chat.messages.slice(-MAX_MESSAGES);
  chat.updatedAt = at;
  data.chats[id] = chat;
  await writeChats(env, data);
  return chat;
}

export { CHATS_KEY, chatId, cleanPhone, normalizeChats, readChats, writeChats, appendChatMessage };
