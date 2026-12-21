// Avisos de reservas: textos puros y envío por canal. Hoy solo mail; WhatsApp se suma como otro canal.
// Resend y las plantillas se cargan al enviar: los tests no los necesitan.
import { unsubscribeUrl } from './mailUnsubscribe.js';

const DIAS = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'];
const pesos = (n) => `$${Math.round(Number(n)).toLocaleString('es-AR')}`;

/** "Sáb 26/12 · 10:00 a 11:00 · Cancha 3" */
export function whenText(g) {
  const d = new Date(`${g.date}T12:00:00Z`);
  return `${DIAS[d.getUTCDay()]} ${Number(g.date.slice(8))}/${Number(g.date.slice(5, 7))} · ${g.start} a ${g.end}${g.court ? ` · ${g.court}` : ''}`;
}

/** Cómo se paga, en una línea. */
export function payText(g) {
  const paid = Number(g.amount_paid) || 0;
  if (g.pay_mode === 'deposit' && paid) return `Seña pagada ${pesos(paid)} · pagás ${pesos(g.balance_amount ?? 0)} en el club`;
  if (paid) return `Pagado por la app ${pesos(paid)}`;
  if (g.total != null) return `Pagás ${pesos(g.total)} en el club`;
  return 'Pagás en el club';
}

/** Plazo para cancelar con reintegro, si pagó algo. */
export function cancelNote(g, now = new Date()) {
  if (!(Number(g.amount_paid) > 0) || !g.cancel_until) return null;
  const until = new Date(g.cancel_until);
  if (now >= until) return 'Ya pasó el plazo para cancelar con reintegro.';
  const ar = new Date(until.getTime() - 3 * 3600_000);
  const hh = `${String(ar.getUTCHours()).padStart(2, '0')}:${String(ar.getUTCMinutes()).padStart(2, '0')}`;
  return `Cancelás con reintegro total hasta el ${DIAS[ar.getUTCDay()].toLowerCase()} ${ar.getUTCDate()}/${ar.getUTCMonth() + 1} a las ${hh}.`;
}

const refundLine = (g) => (Number(g.refund_amount) > 0
  ? (g.refund_status === 'refund_failed' ? `El reintegro de ${pesos(g.refund_amount)} quedó pendiente: escribile al club.` : `Te devolvemos ${pesos(g.refund_amount)} por Mercado Pago.`)
  : null);

/** Contenido de cada aviso. `to` dice si va al jugador o al club. Sin efectos. */
export function bookingMailContent(event, g, { name, url } = {}) {
  const when = whenText(g);
  const base = { when, url, name };
  switch (event) {
    case 'requested':
      return { ...base, to: 'player', tone: 'amber', eyebrow: 'Pedido recibido', subject: `Pediste un turno en ${g.club}`,
        title: `Pediste un turno en ${g.club}`, intro: 'El club tiene que confirmarlo. Te avisamos cuando lo haga.', detail: payText(g) };
    case 'confirmed':
    case 'paid':
      return { ...base, to: 'player', tone: 'green', eyebrow: event === 'paid' ? 'Pago recibido' : 'Turno confirmado',
        subject: `Turno confirmado en ${g.club}`, title: `Tu turno en ${g.club} está confirmado`,
        intro: 'Ya es tuyo. Te esperamos en la cancha.', detail: payText(g), note: cancelNote(g) };
    case 'rejected':
      return { ...base, to: 'player', tone: 'danger', eyebrow: 'Pedido rechazado', subject: `${g.club} no pudo confirmar tu turno`,
        title: `${g.club} no pudo confirmar tu turno`, intro: g.reason ? `Motivo: ${g.reason}` : 'El horario ya no está disponible.', detail: refundLine(g) };
    case 'cancelled_club':
      return { ...base, to: 'player', tone: 'danger', eyebrow: 'Turno cancelado', subject: `${g.club} canceló tu turno`,
        title: `${g.club} canceló tu turno`, intro: g.reason ? `Motivo: ${g.reason}` : 'El club liberó el horario.', detail: refundLine(g) };
    case 'cancelled_player':
      return { ...base, to: 'player', tone: 'muted', eyebrow: 'Turno cancelado', subject: `Cancelaste tu turno en ${g.club}`,
        title: 'Cancelaste tu turno', intro: 'El club ya recibió el aviso.',
        detail: refundLine(g) ?? (Number(g.amount_paid) > 0 ? 'Ya había pasado el plazo: el club conserva lo pagado.' : null) };
    case 'reminder':
      return { ...base, to: 'player', tone: 'brand', eyebrow: 'Recordatorio', subject: `Recordatorio: tu turno en ${g.club}`,
        title: `Tu turno en ${g.club}`, intro: 'Te recordamos tu reserva.', detail: payText(g),
        note: '¿No podés ir? Cancelá desde la app así el club puede ofrecer el turno.' };
    case 'club_new':
      return { ...base, to: 'club', tone: g.status === 'pending' ? 'amber' : 'green', eyebrow: g.status === 'pending' ? 'Por confirmar' : 'Reserva nueva',
        subject: `${g.guest} ${g.status === 'pending' ? 'pidió' : 'reservó'} un turno`, title: `${g.guest} ${g.status === 'pending' ? 'pidió' : 'reservó'} un turno`,
        intro: g.status === 'pending' ? 'Confirmalo o rechazalo desde Gestión de reservas.' : 'Ya quedó en la agenda.', detail: payText(g) };
    case 'club_cancelled':
      return { ...base, to: 'club', tone: 'danger', eyebrow: 'Reserva cancelada', subject: `${g.guest} canceló su turno`,
        title: `${g.guest} canceló su turno`, intro: 'El horario quedó libre.',
        detail: Number(g.kept) > 0 ? `El club conserva ${pesos(g.kept)}.` : refundLine(g)?.replace('Te devolvemos', 'Se le devuelven') ?? null };
    default:
      return null;
  }
}

/** Agenda de un día para el club: filas ordenadas por hora y cancha. */
export function agendaContent(club, date, rows, url) {
  const d = new Date(`${date}T12:00:00Z`);
  const label = `${['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'][d.getUTCDay()]} ${d.getUTCDate()}/${d.getUTCMonth() + 1}`;
  const items = [...rows].sort((a, b) => `${a.start} ${a.court}`.localeCompare(`${b.start} ${b.court}`));
  return {
    subject: `Agenda de mañana en ${club}: ${items.length} ${items.length === 1 ? 'turno' : 'turnos'}`,
    title: `Mañana, ${label}`, club, items, url,
  };
}

// Canal mail: envía cada aviso a sus destinatarios; nunca lanza
async function mailChannel(messages) {
  if (!process.env.RESEND_API_KEY || !messages.length) return;
  const [{ Resend }, { createElement }, { default: Notice }, { default: Agenda }] = await Promise.all([
    import('resend'), import('react'), import('../emails/BookingNotice.jsx'), import('../emails/ClubAgenda.jsx'),
  ]);
  const resend = new Resend(process.env.RESEND_API_KEY);
  const from = process.env.MAIL_FROM || 'Padeleando <onboarding@resend.dev>';
  await Promise.all(messages.map((m) => resend.emails.send({
    from, to: m.email, subject: m.content.subject,
    react: createElement(m.kind === 'agenda' ? Agenda : Notice, { ...m.content, name: m.name, unsubscribeUrl: m.unsubscribe ?? null }),
    ...(m.unsubscribe && { headers: { 'List-Unsubscribe': `<${m.unsubscribe}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' } }),
  }).catch((e) => console.error('mail de reserva a', m.email, e?.message ?? e))));
}

const CHANNELS = [mailChannel];
export const dispatch = (messages) => Promise.all(CHANNELS.map((send) => send(messages).catch((e) => console.error('aviso de reserva:', e?.message ?? e))));

/** Datos de un grupo de turnos para los avisos. */
export async function loadBookingGroup(sql, groupId) {
  const rows = await sql`
    SELECT b.date, to_char(b.start_time, 'HH24:MI') AS start, b.duration_minutes, b.status, b.price, b.pay_mode, b.amount_paid,
           b.balance_amount, b.cancel_until, b.refund_amount, b.refund_status, b.decision_reason, b.guest_name, b.user_id,
           c.id AS club_id, c.name AS club, c.owner_id, c.booking_mail_each, cc.name AS court, u.name AS user_name, u.email,
           u.mail_bookings, u.mail_reminders
    FROM bookings b JOIN clubs c ON c.id = b.club_id LEFT JOIN club_courts cc ON cc.id = b.court_id LEFT JOIN users u ON u.id = b.user_id
    WHERE b.group_id = ${groupId} ORDER BY b.date, b.start_time
  `;
  if (!rows.length) return null;
  const f = rows[0];
  const last = rows[rows.length - 1];
  const [h, m] = last.start.split(':').map(Number);
  const endMin = h * 60 + m + last.duration_minutes;
  const total = rows.every((r) => r.price != null) ? rows.reduce((n, r) => n + Number(r.price), 0) : null;
  return {
    ...f, start: f.start, end: `${String(Math.floor(endMin / 60) % 24).padStart(2, '0')}:${String(endMin % 60).padStart(2, '0')}`,
    total, guest: f.guest_name, reason: f.decision_reason,
  };
}

/** Avisa un evento de reserva al jugador o al club. Nunca lanza: se llama sin esperar. */
export async function notifyBooking(sql, event, groupId, extra = {}) {
  try {
    const g = await loadBookingGroup(sql, groupId);
    if (!g) return;
    const front = process.env.FRONTEND_URL ?? '';
    const isClub = event.startsWith('club_');
    const content = bookingMailContent(event, { ...g, ...extra }, { url: isClub ? `${front}/club/${g.club_id}/panel` : `${front}/club/${g.club_id}?tab=reservar` });
    if (!content) return;
    if (!isClub) {
      const kind = event === 'reminder' ? 'reminders' : 'bookings';
      const wants = kind === 'reminders' ? g.mail_reminders !== false : g.mail_bookings !== false;
      if (g.email && wants) await dispatch([{ email: g.email, name: g.user_name, content, unsubscribe: unsubscribeUrl(g.user_id, kind) }]);
      return;
    }
    if (!g.booking_mail_each) return;
    const staff = await sql`
      SELECT u.email, u.name FROM users u
      WHERE u.email IS NOT NULL AND u.id IS DISTINCT FROM ${g.user_id} AND (
        u.id = ${g.owner_id} OR u.id IN (SELECT user_id FROM club_staff WHERE club_id = ${g.club_id} AND 'reservas' = ANY(perms)))
    `;
    await dispatch(staff.map((s) => ({ email: s.email, name: s.name, content })));
  } catch (e) {
    console.error('aviso de reserva', event, groupId, e?.message ?? e);
  }
}
