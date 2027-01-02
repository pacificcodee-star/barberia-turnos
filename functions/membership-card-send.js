/** Envío de la tarjeta de membresía por WhatsApp (alta y consumo). */
import { sendWhatsAppMedia, notifyWhatsApp } from './whatsapp.js';

function cardUrl(env, id) {
  const base = String(env.APP_URL || 'https://turniqo.site').replace(/\/+$/, '');
  return base + '/api/membership-card?id=' + encodeURIComponent(id);
}

async function sendMembershipCard(env, membership, barberMeta = {}, mode = 'consume') {
  if (!membership || !membership.id || !membership.phone) return { ok: false, reason: 'empty' };
  const url = cardUrl(env, membership.id);
  const firstName = String(membership.firstName || '').split(/\s+/)[0] || 'cliente';
  const paid = Number(membership.price) > 0 ? ' · Pagado: $' + Math.round(Number(membership.price)).toLocaleString('es-CO') : '';
  const caption = mode === 'assign'
    ? '¡Tu membresía está lista, ' + firstName + '! *' + membership.packageName + '* · ' + membership.total + ' servicios · Disponibles: *' + membership.remaining + '* · Usados: ' + (membership.used || 0) + paid + ' · Sin vencimiento. Presenta esta tarjeta en tu turno.'
    : 'Tarjeta actualizada, ' + firstName + ': *' + membership.packageName + '* · Te quedan *' + membership.remaining + ' de ' + membership.total + ' servicios* · ' + (membership.used || 0) + ' usados. ¡Gracias por tu visita!';
  const instance = String(barberMeta.whatsappInstance || '');
  try {
    const sent = await sendWhatsAppMedia(env, membership.phone, url, caption, { instance });
    if (!sent.ok) {
      await notifyWhatsApp(env, membership.phone, caption + '\n' + url, {
        type: mode === 'assign' ? 'membership_card_new' : 'membership_card_fallback',
        barberId: String(barberMeta.id || ''),
        instance
      });
    }
    return Object.assign({ cardUrl: url }, sent);
  } catch (error) {
    try {
      await notifyWhatsApp(env, membership.phone, caption + '\n' + url, {
        type: mode === 'assign' ? 'membership_card_new' : 'membership_card_fallback',
        barberId: String(barberMeta.id || ''),
        instance
      });
    } catch {}
    return { ok: false, cardUrl: url, error: error.message };
  }
}

export { cardUrl, sendMembershipCard };
