import { Router } from 'express';
import { getDb } from '../db.js';
import { arNow } from '../lib/friendlies.js';
import { addDaysStr } from '../lib/bookingSlots.js';
import { turnDates, turnSlotTimes, blocksDate } from '../lib/fixedTurns.js';
import { agendaContent, dispatch, notifyBooking, payText } from '../lib/bookingMail.js';

const router = Router();
const AGENDA_HOUR = '20:00';
const MAX_REMINDERS = 200;

// Lo llama un workflow de GitHub Actions cada 15 minutos con el secreto en x-cron-secret
const requireCron = (req, res, next) => {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.get('x-cron-secret') !== secret) return res.status(401).json({ error: 'No autorizado' });
  next();
};

// Toma los recordatorios que vencen en 24 h y los marca antes de enviar: dos corridas no repiten
async function reminders(sql) {
  const rows = await sql`
    UPDATE bookings SET reminder_sent_at = NOW()
    WHERE group_id IN (
      SELECT group_id FROM bookings
      WHERE status = 'confirmed' AND user_id IS NOT NULL AND reminder_sent_at IS NULL
        AND date BETWEEN CURRENT_DATE - 1 AND CURRENT_DATE + 2
      GROUP BY group_id
      HAVING MIN((date + start_time) AT TIME ZONE 'America/Argentina/Buenos_Aires') BETWEEN NOW() AND NOW() + INTERVAL '24 hours'
         AND MIN(created_at) <= MIN((date + start_time) AT TIME ZONE 'America/Argentina/Buenos_Aires') - INTERVAL '24 hours'
      LIMIT ${MAX_REMINDERS}
    )
    RETURNING group_id
  `;
  const groups = [...new Set(rows.map((r) => r.group_id))];
  await Promise.all(groups.map((g) => notifyBooking(sql, 'reminder', g)));
  return groups.length;
}

// Desde las 20 h, una vez por día y por club: la agenda de mañana al dueño y a los encargados de reservas
async function agendas(sql) {
  const now = arNow();
  if (now.time < AGENDA_HOUR) return 0;
  const tomorrow = addDaysStr(now.date, 1);
  const clubs = await sql`
    UPDATE clubs SET agenda_sent_on = ${now.date}
    WHERE owner_id IS NOT NULL AND booking_daily_mail AND (agenda_sent_on IS NULL OR agenda_sent_on < ${now.date})
    RETURNING id, name, owner_id
  `;
  if (!clubs.length) return 0;
  const ids = clubs.map((c) => c.id);
  const [bookings, turns, people] = await Promise.all([
    sql`
      SELECT b.club_id, b.group_id, to_char(b.start_time, 'HH24:MI') AS start, b.duration_minutes, b.status, b.guest_name,
             b.pay_mode, b.amount_paid, b.balance_amount, b.price, cc.name AS court
      FROM bookings b LEFT JOIN club_courts cc ON cc.id = b.court_id
      WHERE b.club_id = ANY(${ids}) AND b.date = ${tomorrow} AND b.status IN ('pending', 'confirmed')
      ORDER BY b.start_time
    `,
    sql`
      SELECT t.*, cc.name AS court, COALESCE(t.guest_name, u.name) AS who,
             COALESCE((SELECT json_agg(json_build_object('date', s.date, 'kind', s.kind)) FROM club_fixed_turn_skips s
                       WHERE s.turn_id = t.id AND s.date = ${tomorrow}), '[]') AS skips
      FROM club_fixed_turns t JOIN club_courts cc ON cc.id = t.court_id LEFT JOIN users u ON u.id = t.user_id
      WHERE t.club_id = ANY(${ids}) AND t.starts_on <= ${tomorrow} AND (t.ends_on IS NULL OR t.ends_on >= ${tomorrow})
    `,
    sql`
      SELECT c.id AS club_id, u.email, u.name FROM clubs c
      JOIN users u ON u.id = c.owner_id OR u.id IN (SELECT user_id FROM club_staff WHERE club_id = c.id AND 'reservas' = ANY(perms))
      WHERE c.id = ANY(${ids}) AND u.email IS NOT NULL
    `,
  ]);

  const end = (start, minutes) => {
    const [h, m] = start.split(':').map(Number);
    const e = h * 60 + m + minutes;
    return `${String(Math.floor(e / 60) % 24).padStart(2, '0')}:${String(e % 60).padStart(2, '0')}`;
  };
  const front = process.env.FRONTEND_URL ?? '';
  const messages = [];
  for (const club of clubs) {
    const groups = new Map();
    for (const b of bookings.filter((x) => x.club_id === club.id)) {
      const g = groups.get(b.group_id);
      if (g) { g.end = end(b.start, b.duration_minutes); g.total = g.total != null && b.price != null ? g.total + Number(b.price) : null; continue; }
      groups.set(b.group_id, { ...b, end: end(b.start, b.duration_minutes), total: b.price != null ? Number(b.price) : null });
    }
    const items = [...groups.values()].map((g) => ({
      start: g.start, end: g.end, court: g.court ?? 'Sin cancha', who: g.guest_name,
      tag: g.status === 'pending' ? 'pendiente' : 'confirmada', pay: payText(g),
    }));
    for (const t of turns.filter((x) => x.club_id === club.id)) {
      const [d] = turnDates(t, tomorrow, tomorrow, t.skips);
      if (!d || !blocksDate(d.state)) continue;
      const times = turnSlotTimes(t);
      items.push({ start: times[0], end: end(times[times.length - 1], 30), court: t.court, who: t.who ?? 'Turno fijo', tag: 'fijo', pay: d.state === 'aviso' ? 'Avisó que no viene' : 'Paga en el club' });
    }
    if (!items.length) continue;
    const content = agendaContent(club.name, tomorrow, items, `${front}/club/${club.id}?tab=gestion`);
    for (const p of people.filter((x) => x.club_id === club.id)) messages.push({ kind: 'agenda', email: p.email, name: p.name, content });
  }
  await dispatch(messages);
  return messages.length;
}

// POST /api/cron/bookings: vence turnos guardados, manda recordatorios y agendas
router.post('/bookings', requireCron, async (req, res, next) => {
  try {
    const sql = getDb();
    const expired = await sql`
      UPDATE bookings SET status = 'expired'
      WHERE status = 'awaiting_payment' AND hold_until < NOW() - INTERVAL '1 minute'
      RETURNING id
    `;
    const [sent, agendasSent] = await Promise.all([reminders(sql), agendas(sql)]);
    res.json({ expired: expired.length, reminders: sent, agendas: agendasSent });
  } catch (err) { next(err); }
});

export default router;
