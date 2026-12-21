import { Router } from 'express';
import { getDb } from '../db.js';
import { uid } from '../uid.js';
import { requireAuth } from '../middleware/auth.js';
import { refundOnCancel } from '../lib/bookingPolicy.js';
import { refundBooking } from '../lib/bookingPayment.js';
import { notifyBooking } from '../lib/bookingMail.js';
import { arNow } from '../lib/friendlies.js';

const router = Router();

// "Mis reservas" cruza todos los clubes: router propio en /api/bookings

// Duplicados de routes/clubs.js: son helpers de 2 líneas
function timeToMinutes(hhmm) {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
}
function minutesToTime(mins) {
  const h = Math.floor(mins / 60) % 24;
  const m = mins % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

// GET /api/bookings/mine: todas las reservas del usuario, sin límite de fecha
router.get('/mine', requireAuth, async (req, res, next) => {
  try {
    const sql = getDb();
    const bookings = await sql`
      SELECT b.id, b.group_id, b.club_id, c.name AS club_name, c.photo_url AS club_photo_url,
             b.court_id, cc.name AS court_name, b.date, b.start_time, b.duration_minutes,
             b.price, b.status, b.guest_name, b.guest_contact,
             b.decision_reason, b.decided_at, b.created_at,
             b.pay_mode, b.online_amount, b.deposit_amount, b.balance_amount, b.amount_paid,
             b.hold_until, b.cancel_until, b.refund_amount, b.refund_status,
             CASE WHEN b.status = 'awaiting_payment' THEN b.mp_init_point END AS checkout_url,
             CASE WHEN b.status = 'rejected' THEN CASE WHEN b.decided_by = b.user_id THEN 'me' WHEN b.decided_by IS NOT NULL THEN 'club' END END AS closed_by
      FROM bookings b
      JOIN clubs c ON c.id = b.club_id
      LEFT JOIN club_courts cc ON cc.id = b.court_id
      WHERE b.user_id = ${req.user.id}
        AND (b.status IN ('pending', 'confirmed', 'rejected') OR (b.status = 'awaiting_payment' AND b.hold_until > NOW()))
      ORDER BY b.date DESC, b.start_time DESC
    `;
    res.json(bookings);
  } catch (err) { next(err); }
});

// PATCH /api/bookings/mine/:groupId: el jugador cancela la suya; el reintegro sigue el plazo del club
router.patch('/mine/:groupId', requireAuth, async (req, res, next) => {
  try {
    const sql = getDb();
    const rows = await sql`
      SELECT b.id, b.status, b.club_id, b.court_id, b.date, b.start_time, b.duration_minutes, b.user_id,
             b.amount_paid, b.deposit_amount, b.cancel_until, b.mp_payment_id,
             c.owner_id, c.name AS club_name, c.mp_access_token, cc.name AS court_name
      FROM bookings b
      JOIN clubs c ON c.id = b.club_id
      LEFT JOIN club_courts cc ON cc.id = b.court_id
      WHERE b.group_id = ${req.params.groupId}
      ORDER BY b.date, b.start_time
    `;
    if (!rows.length) return res.status(404).json({ error: 'Reserva no encontrada' });
    const first = rows[0];
    if (first.user_id !== req.user.id) return res.status(403).json({ error: 'Sin permiso' });
    if (['rejected', 'expired'].includes(first.status)) return res.status(400).json({ error: 'Esta reserva ya está cancelada' });
    if (`${first.date} ${first.start_time.slice(0, 5)}` <= `${arNow().date} ${arNow().time}`) {
      return res.status(400).json({ error: 'El turno ya empezó' });
    }

    // Un turno guardado sin pagar se suelta y listo
    if (first.status === 'awaiting_payment') {
      await sql`UPDATE bookings SET status = 'expired' WHERE group_id = ${req.params.groupId}`;
      return res.json({ group_id: req.params.groupId, status: 'expired' });
    }

    const policy = refundOnCancel({ by: 'player', paid: first.amount_paid, deposit: first.deposit_amount, cancelUntil: first.cancel_until });
    const decision_reason = req.body?.decision_reason?.trim() || 'Cancelada por quien reservó.';
    await sql`
      UPDATE bookings
      SET status = 'rejected', decision_reason = ${decision_reason}, decided_at = NOW(), decided_by = ${req.user.id}
      WHERE group_id = ${req.params.groupId}
    `;
    const refund = policy.refund > 0
      ? await refundBooking(sql, { groupId: req.params.groupId, token: first.mp_access_token, paymentId: first.mp_payment_id, amount: policy.refund, total: Number(first.amount_paid) })
      : null;

    const lastRow = rows[rows.length - 1];
    const endTime = minutesToTime(timeToMinutes(lastRow.start_time.slice(0, 5)) + lastRow.duration_minutes);
    const courtLabel = first.court_name ? ` en ${first.court_name}` : '';
    const kept = policy.kept > 0 ? ` El club conserva $${Math.round(policy.kept).toLocaleString('es-AR')} de seña.` : '';
    const body = `Se canceló una reserva${courtLabel} del ${first.date} de ${first.start_time.slice(0, 5)} a ${endTime} hs.${kept}`;
    try {
      await sql`
        INSERT INTO notifications (id, user_id, type, actor_id, entity_id, body)
        SELECT substr(md5(random()::text || r.user_id), 1, 7), r.user_id, 'booking_cancelled', ${req.user.id}, ${first.club_id}, ${body}
        FROM (
          SELECT owner_id AS user_id FROM clubs WHERE id = ${first.club_id} AND owner_id IS NOT NULL
          UNION SELECT user_id FROM club_staff WHERE club_id = ${first.club_id} AND 'reservas' = ANY(perms)
          UNION SELECT id FROM users WHERE role = 'admin' AND ${!first.owner_id}::boolean
        ) r
        WHERE r.user_id <> ${req.user.id}
      `;
    } catch (notifyErr) {
      console.error('No se pudo notificar la cancelación del jugador:', notifyErr.message);
    }

    void notifyBooking(sql, 'cancelled_player', req.params.groupId);
    void notifyBooking(sql, 'club_cancelled', req.params.groupId, { kept: policy.kept });

    res.json({
      group_id: req.params.groupId, status: 'rejected', decision_reason,
      refund_amount: policy.refund, kept_amount: policy.kept, late: policy.late, refund_status: refund,
    });
  } catch (err) { next(err); }
});

export default router;
