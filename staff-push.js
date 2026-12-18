/* Avisos del equipo en el panel: lista de la campana. */
(function () {
  'use strict';

  var SESSION_KEY = 'turniqo_admin_session_v1';
  var notices = [];
  var unread = 0;

  function token() {
    try {
      var saved = JSON.parse(sessionStorage.getItem(SESSION_KEY) || 'null');
      return saved && saved.token ? saved.token : '';
    } catch (e) { return ''; }
  }

  function timeLabel(value) {
    var date = new Date(value || '');
    if (Number.isNaN(date.getTime())) return '';
    return new Intl.DateTimeFormat('es-CO', { hour: 'numeric', minute: '2-digit', hour12: true, timeZone: 'America/Bogota' }).format(date);
  }

  function dayLabel(value) {
    var date = new Date(value || '');
    if (Number.isNaN(date.getTime())) return '';
    var today = new Date();
    if (date.toDateString() === today.toDateString()) return 'Hoy';
    var yesterday = new Date();
    yesterday.setDate(yesterday.getDate() - 1);
    if (date.toDateString() === yesterday.toDateString()) return 'Ayer';
    return new Intl.DateTimeFormat('es-CO', { day: '2-digit', month: 'short', timeZone: 'America/Bogota' }).format(date);
  }

  function moneyLabel(value) {
    return '$' + Math.round(Number(value) || 0).toLocaleString('es-CO');
  }

  function noticeCopy(notice) {
    var who = notice.client || 'Cliente';
    var barber = notice.barberName ? ' · ' + notice.barberName : '';
    if (notice.type === 'join') return { title: 'Nuevo turno', body: '#' + notice.number + ' ' + who + ' · ' + (notice.service || 'Servicio') + barber, tone: 'blue' };
    if (notice.type === 'cancel') return { title: notice.actor === 'equipo' ? 'Turno cancelado por el equipo' : 'Turno cancelado por el cliente', body: '#' + notice.number + ' ' + who + barber, tone: 'red' };
    if (notice.type === 'renew') return { title: 'Turno renovado', body: '#' + notice.number + ' → #' + notice.newNumber + ' ' + who + barber, tone: 'amber' };
    if (notice.type === 'call') return { title: 'Turno llamado', body: '#' + notice.number + ' ' + who + barber, tone: 'blue' };
    if (notice.type === 'attend') return { title: 'Cliente en atención', body: '#' + notice.number + ' ' + who + (notice.service ? ' · ' + notice.service : '') + barber, tone: 'blue' };
    if (notice.type === 'noshow') return { title: 'Cliente no asistió', body: '#' + notice.number + ' ' + who + barber, tone: 'red' };
    if (notice.type === 'confirm') return { title: 'Asistencia confirmada', body: '#' + notice.number + ' ' + who + barber, tone: 'green' };
    if (notice.type === 'done') return { title: 'Turno finalizado', body: '#' + notice.number + ' ' + who + (notice.price ? ' · ' + moneyLabel(notice.price) : '') + barber, tone: 'green' };
    if (notice.type === 'soon') return { title: 'Turno próximo', body: '#' + notice.number + ' ' + who + ' · faltan ' + notice.minutesLeft + ' min' + barber, tone: 'amber' };
    return { title: 'Aviso', body: who, tone: 'blue' };
  }

  var NOTICE_ICON = '<svg viewBox="0 0 20 20" width="18" height="18" fill="none"><path d="M10 3a4.5 4.5 0 0 0-4.5 4.5c0 3-1 4.2-1.5 5h12c-.5-.8-1.5-2-1.5-5A4.5 4.5 0 0 0 10 3Z" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/><path d="M8.3 15.5a1.8 1.8 0 0 0 3.4 0" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>';

  function renderNotices() {
    var list = document.getElementById('staff-notify-list');
    var summary = document.getElementById('staff-notify-summary');
    var badge = document.getElementById('staff-bell-badge');
    if (badge) {
      badge.hidden = !unread;
      badge.textContent = unread > 9 ? '9+' : String(unread);
    }
    if (summary) summary.textContent = unread ? unread + ' sin leer' : (notices.length ? notices.length + ' avisos' : 'Sin avisos.');
    if (!list) return;
    list.innerHTML = '';
    if (!notices.length) {
      var empty = document.createElement('div');
      empty.className = 'nt-empty';
      empty.innerHTML = '<span class="nt-ico nt-ico-muted" aria-hidden="true">' + NOTICE_ICON + '</span><strong>Sin avisos nuevos</strong><p>Aquí verás los turnos nuevos, cancelados, renovados y finalizados.</p>';
      list.appendChild(empty);
      return;
    }
    var lastDay = '';
    notices.slice(0, 20).forEach(function (notice, index) {
      var day = dayLabel(notice.at);
      if (day && day !== lastDay) {
        lastDay = day;
        var head = document.createElement('div');
        head.className = 'nt-day';
        head.textContent = day;
        list.appendChild(head);
      }
      var copy = noticeCopy(notice);
      var item = document.createElement('div');
      item.className = 'nt-item' + (index < unread ? ' is-unread' : '');
      var ico = document.createElement('span');
      ico.className = 'nt-ico nt-ico-' + copy.tone;
      ico.setAttribute('aria-hidden', 'true');
      ico.innerHTML = NOTICE_ICON;
      var text = document.createElement('div');
      text.className = 'nt-text';
      var strong = document.createElement('strong');
      strong.textContent = copy.title;
      var body = document.createElement('span');
      body.textContent = copy.body;
      var time = document.createElement('time');
      time.textContent = timeLabel(notice.at);
      text.appendChild(strong);
      text.appendChild(body);
      if (time.textContent) text.appendChild(time);
      item.appendChild(ico);
      item.appendChild(text);
      list.appendChild(item);
    });
  }

  function setNotices(items, unreadCount) {
    notices = Array.isArray(items) ? items.slice(0, 30) : [];
    unread = Math.max(0, Number(unreadCount) || 0);
    renderNotices();
  }

  function markSeen() {
    var savedToken = token();
    if (!savedToken) return Promise.resolve();
    return fetch('/api/staff-notifications', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Accept': 'application/json', 'Authorization': 'Bearer ' + savedToken },
      body: JSON.stringify({ token: savedToken, action: 'seen' })
    }).then(function () {
      unread = 0;
      renderNotices();
    }).catch(function () {});
  }

  window.staffPush = { setNotices: setNotices };

  /* Interfaz de la campana */
  var bell = document.getElementById('staff-bell');
  var dialog = document.getElementById('staff-notify-dialog');
  var closeBtn = document.getElementById('staff-notify-close');

  function openDialog() {
    if (!dialog) return;
    if (!dialog.open) dialog.show();
    markSeen();
  }

  function closeDialog() {
    if (dialog && dialog.open) dialog.close();
  }

  if (bell) bell.addEventListener('click', openDialog);
  if (closeBtn) closeBtn.addEventListener('click', closeDialog);
  document.addEventListener('click', function (event) {
    if (!dialog || !dialog.open) return;
    if (dialog.contains(event.target) || (bell && bell.contains(event.target))) return;
    dialog.close();
  });
  document.addEventListener('keydown', function (event) {
    if (event.key === 'Escape' && dialog && dialog.open) dialog.close();
  });
})();
