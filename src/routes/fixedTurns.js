import { applyClosureSkips } from './clubClosures.js';
import { Router } from 'express';
import { getDb } from '../db.js';
import { uid } from '../uid.js';
import { requireAuth } from '../middleware/auth.js';
import { requireClubBookingManage } from '../middleware/access.js';
import { arNow } from '../lib/friendlies.js';
import { addDaysStr } from '../lib/bookingSlots.js';
import { FIXED_HORIZON_DAYS, parseFixedTurn, turnDates, turnSlotTimes, turnsOverlap, blocksDate } from '../lib/fixedTurns.js';

const router = Router();
const DIAS = ['', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábados', 'domingos'];
const fecha = (d) => `${Number(d.slice(8))}/${Number(d.slice(5, 7))}`;
const endTime = (t) => {
  const times = turnSlotTimes(t);
  const [h, m] = times[times.length - 1].split(':').map(Number);
  const end = h * 60 + m + 30;
  return `${String(Math.floor(end / 60)).padStart(2, '0')}:${String(end % 60).padStart(2, '0')}`;
};
const turnText = (t) => `todos los ${DIAS[t.weekday]} de ${String(t.start_time).slice(0, 5)} a ${endTime(t)}`;

/** Turnos de un club vigentes en el rango y sus excepciones, en una sola consulta. */
export async function loadFixedTurns(sql, clubId, from, to) {
  const rows = await sql`
    SELECT t.id, t.court_id, t.weekday, t.start_time, t.slots, t.starts_on, t.ends_on,
           COALESCE((SELECT json_agg(json_build_object('date', s.date, 'kind', s.kind))
                     FROM club_fixed_turn_skips s WHERE s.turn_id = t.id AND s.date BETWEEN ${from} AND ${to}), '[]') AS skips
    FROM club_fixed_turns t
    WHERE t.club_id = ${clubId} AND t.starts_on <= ${to} AND (t.ends_on IS NULL OR t.ends_on >= ${from})
  `;
  return {
    turns: rows.map(({ skips: _s, ...t }) => t),
    skips: rows.flatMap((t) => t.skips.map((sk) => ({ ...sk, turn_id: t.id }))),
  };
}

async function findUser(sql, identifier) {
  const raw = String(identifier ?? '').trim();
  if (!raw) return null;
  const lookup = raw.startsWith('@') ? raw.slice(1) : raw;
  const [user] = raw.includes('@') && !raw.startsWith('@')
    ? await sql`SELECT id, name, username, avatar_url FROM users WHERE LOWER(email) = LOWER(${lookup})`
    : await sql`SELECT id, name, username, avatar_url FROM users WHERE username = ${lookup}`;
  return user ?? null;
}

// GET /api/clubs/:id/fixed-turns: turnos vigentes con sus próximas fechas
router.get('/clubs/:id/fixed-turns', requireAuth, requireClubBookingManage, async (req, res, next) => {
  try {
    const sql = getDb();
    const today = arNow().date;
    const to = addDaysStr(today, 56);
    const turns = await sql`
      SELECT t.*, cc.name AS court_name, u.name AS user_name, u.username AS user_username, u.avatar_url AS user_avatar_url,
             cu.name AS created_by_name,
             COALESCE((SELECT json_agg(json_build_object('date', s.date, 'kind', s.kind) ORDER BY s.date)
                       FROM club_fixed_turn_skips s WHERE s.turn_id = t.id AND s.date >= ${today}), '[]') AS skips
      FROM club_fixed_turns t
      JOIN club_courts cc ON cc.id = t.court_id
      LEFT JOIN users u ON u.id = t.user_id
      LEFT JOIN users cu ON cu.id = t.created_by
      WHERE t.club_id = ${req.params.id} AND (t.ends_on IS NULL OR t.ends_on >= ${today})
      ORDER BY t.weekday, t.start_time
    `;
    res.json(turns.map(({ skips, ...t }) => ({
      ...t, start_time: String(t.start_time).slice(0, 5), end_time: endTime(t),
      dates: turnDates(t, today, to, skips).slice(0, 6),
      avisos: skips.filter((s) => s.kind === 'aviso').map((s) => s.date),
    })));
  } catch (err) { next(err); }
});

// Cancha, choques con reservas y con otros turnos fijos para un turno nuevo o editado
async function checkFixedTurn(sql, clubId, f, { excludeId = null, from }) {
  const today = arNow().date;
  const horizon = addDaysStr(today, FIXED_HORIZON_DAYS);
  const last = f.ends_on && f.ends_on < horizon ? f.ends_on : horizon;
  const dates = turnDates(f, from, last).map((d) => d.date);
  const times = turnSlotTimes(f);
  const [[court], others, clashes] = await Promise.all([
    sql`SELECT id, name FROM club_courts WHERE id = ${f.court_id} AND club_id = ${clubId} AND active = true`,
    sql`SELECT id, court_id, weekday, start_time, slots, starts_on, ends_on, COALESCE(guest_name, (SELECT name FROM users WHERE id = user_id)) AS who
        FROM club_fixed_turns WHERE club_id = ${clubId} AND court_id = ${f.court_id} AND weekday = ${f.weekday}
          AND (ends_on IS NULL OR ends_on >= ${from}) AND id IS DISTINCT FROM ${excludeId}`,
    sql`SELECT DISTINCT ON (b.date) b.date, b.guest_name, b.status
        FROM bookings b
        WHERE b.club_id = ${clubId} AND b.court_id = ${f.court_id} AND b.date = ANY(${dates}::date[])
          AND to_char(b.start_time, 'HH24:MI') = ANY(${times})
          AND (b.status IN ('pending', 'confirmed') OR (b.status = 'awaiting_payment' AND b.hold_until > NOW()))
        ORDER BY b.date, b.status`,
  ]);
  if (!court) return { error: 'Cancha no válida', status: 400 };
  const overlap = others.find((o) => turnsOverlap(o, { ...f, starts_on: from }));
  if (overlap) return { error: `Ya hay un turno fijo de ${overlap.who ?? 'otra persona'} en ese horario`, status: 409 };
  return { court, dates, conflicts: clashes.map((c) => ({ date: c.date, who: c.guest_name, status: c.status })) };
}

const publicUser = (u) => u && { id: u.id, name: u.name, username: u.username, avatar_url: u.avatar_url };
const skipSet = (body, dates) => new Set(Array.isArray(body?.skip_dates) ? body.skip_dates.filter((d) => dates.includes(d)) : []);

// POST /api/clubs/:id/fixed-turns: con preview devuelve fechas y choques sin crear nada
router.post('/clubs/:id/fixed-turns', requireAuth, requireClubBookingManage, async (req, res, next) => {
  try {
    const sql = getDb();
    const today = arNow().date;
    const user = req.body?.user_identifier ? await findUser(sql, req.body.user_identifier) : null;
    if (req.body?.user_identifier && !user) return res.status(404).json({ error: 'No hay una cuenta con ese usuario o email' });
    const { fields: f, error } = parseFixedTurn({ ...req.body, user_id: user?.id ?? null }, today);
    if (error) return res.status(400).json({ error });

    const check = await checkFixedTurn(sql, req.params.id, f, { from: f.starts_on });
    if (check.error) return res.status(check.status).json({ error: check.error });
    const { court, dates, conflicts } = check;
    if (req.body?.preview) {
      return res.json({ starts_on: f.starts_on, dates: dates.slice(0, 8), conflicts, user: publicUser(user) });
    }
    const skip = skipSet(req.body, dates);
    const pending = conflicts.filter((c) => !skip.has(c.date));
    if (pending.length) return res.status(409).json({ error: 'Hay fechas que chocan con reservas: salteálas para crear el turno', conflicts: pending });

    const id = uid();
    await sql`
      WITH t AS (
        INSERT INTO club_fixed_turns (id, club_id, court_id, weekday, start_time, slots, user_id, guest_name, guest_contact, starts_on, ends_on, created_by)
        VALUES (${id}, ${req.params.id}, ${f.court_id}, ${f.weekday}, ${f.start_time}, ${f.slots}, ${f.user_id}, ${f.guest_name}, ${f.guest_contact},
                ${f.starts_on}, ${f.ends_on}, ${req.user.id})
        RETURNING id
      )
      INSERT INTO club_fixed_turn_skips (turn_id, date, kind, created_by)
      SELECT t.id, d::date, 'salteada', ${req.user.id} FROM t, unnest(${[...skip]}::text[]) AS d
    `;
    await applyClosureSkips(sql, req.params.id, id, req.user.id);
    if (f.user_id && f.user_id !== req.user.id) {
      await sql`
        INSERT INTO notifications (id, user_id, type, actor_id, entity_id, body)
        VALUES (${uid()}, ${f.user_id}, 'fixed_turn_created', ${req.user.id}, ${req.params.id},
                ${`${req.accessCtx.name}: turno fijo ${turnText(f)} en ${court.name}.`})
      `;
    }
    res.status(201).json({ id });
  } catch (err) { next(err); }
});

// PATCH /api/clubs/:id/fixed-turns/:turnId: cliente, cancha, día, horario o vigencia; rige desde hoy
router.patch('/clubs/:id/fixed-turns/:turnId', requireAuth, requireClubBookingManage, async (req, res, next) => {
  try {
    const sql = getDb();
    const today = arNow().date;
    const [[turn], user] = await Promise.all([
      sql`SELECT * FROM club_fixed_turns WHERE id = ${req.params.turnId} AND club_id = ${req.params.id} AND (ends_on IS NULL OR ends_on >= ${today})`,
      req.body?.user_identifier ? findUser(sql, req.body.user_identifier) : null,
    ]);
    if (!turn) return res.status(404).json({ error: 'Turno fijo no encontrado' });
    if (req.body?.user_identifier && !user) return res.status(404).json({ error: 'No hay una cuenta con ese usuario o email' });

    const started = String(turn.starts_on) < today;
    const merged = {
      court_id: turn.court_id, weekday: turn.weekday, start_time: turn.start_time, slots: turn.slots,
      ends_on: turn.ends_on, guest_name: turn.guest_name, guest_contact: turn.guest_contact,
      ...req.body,
      starts_on: started ? today : (req.body?.starts_on ?? String(turn.starts_on)),
      user_id: 'user_identifier' in (req.body ?? {}) ? (user?.id ?? null) : turn.user_id,
    };
    const { fields: f, error } = parseFixedTurn(merged, today);
    if (error) return res.status(400).json({ error });
    const startsOn = started && Number(f.weekday) === Number(turn.weekday) ? String(turn.starts_on) : f.starts_on;

    const check = await checkFixedTurn(sql, req.params.id, f, { excludeId: turn.id, from: f.starts_on });
    if (check.error) return res.status(check.status).json({ error: check.error });
    const { court, dates, conflicts } = check;
    if (req.body?.preview) {
      return res.json({ starts_on: f.starts_on, dates: dates.slice(0, 8), conflicts, user: publicUser(user) });
    }
    const skip = skipSet(req.body, dates);
    const pending = conflicts.filter((c) => !skip.has(c.date));
    if (pending.length) return res.status(409).json({ error: 'Hay fechas que chocan con reservas: salteálas para guardar el turno', conflicts: pending });

    // Con otro día de la semana, las excepciones futuras ya no corresponden
    const newDay = Number(f.weekday) !== Number(turn.weekday);
    await sql`
      WITH upd AS (
        UPDATE club_fixed_turns
        SET court_id = ${f.court_id}, weekday = ${f.weekday}, start_time = ${f.start_time}, slots = ${f.slots},
            user_id = ${f.user_id}, guest_name = ${f.guest_name}, guest_contact = ${f.guest_contact},
            starts_on = ${startsOn}, ends_on = ${f.ends_on}
        WHERE id = ${turn.id}
      ), del AS (
        DELETE FROM club_fixed_turn_skips WHERE turn_id = ${turn.id} AND date >= ${today} AND ${newDay}::boolean
      )
      INSERT INTO club_fixed_turn_skips (turn_id, date, kind, created_by)
      SELECT ${turn.id}, d::date, 'salteada', ${req.user.id} FROM unnest(${[...skip]}::text[]) AS d
      ON CONFLICT (turn_id, date) DO UPDATE SET kind = 'salteada'
    `;
    await applyClosureSkips(sql, req.params.id, turn.id, req.user.id);
    if (f.user_id && f.user_id !== turn.user_id && f.user_id !== req.user.id) {
      await sql`
        INSERT INTO notifications (id, user_id, type, actor_id, entity_id, body)
        VALUES (${uid()}, ${f.user_id}, 'fixed_turn_created', ${req.user.id}, ${req.params.id},
                ${`${req.accessCtx.name}: turno fijo ${turnText(f)} en ${court.name}.`})
      `;
    }
    res.json({ id: turn.id });
  } catch (err) { next(err); }
});

// POST /api/clubs/:id/fixed-turns/:turnId/dates/:date: saltear, liberar un aviso o volver a sumar la fecha
router.post('/clubs/:id/fixed-turns/:turnId/dates/:date', requireAuth, requireClubBookingManage, async (req, res, next) => {
  try {
    const sql = getDb();
    const { action } = req.body ?? {};
    const date = req.params.date;
    const [turn] = await sql`
      SELECT t.*, (SELECT kind FROM club_fixed_turn_skips s WHERE s.turn_id = t.id AND s.date = ${date}) AS kind
      FROM club_fixed_turns t WHERE t.id = ${req.params.turnId} AND t.club_id = ${req.params.id}
    `;
    if (!turn) return res.status(404).json({ error: 'Turno fijo no encontrado' });
    if (!turnDates(turn, date, date).length || date < arNow().date) return res.status(400).json({ error: 'Esa fecha no es del turno' });

    if (action === 'skip' || action === 'release') {
      const kind = action === 'release' ? 'liberada' : 'salteada';
      await sql`
        INSERT INTO club_fixed_turn_skips (turn_id, date, kind, created_by) VALUES (${turn.id}, ${date}, ${kind}, ${req.user.id})
        ON CONFLICT (turn_id, date) DO UPDATE SET kind = EXCLUDED.kind, created_by = EXCLUDED.created_by, created_at = NOW()
      `;
      if (action === 'release' && turn.user_id && turn.kind === 'aviso') {
        await sql`
          INSERT INTO notifications (id, user_id, type, actor_id, entity_id, body)
          VALUES (${uid()}, ${turn.user_id}, 'booking_decided', ${req.user.id}, ${req.params.id},
                  ${`${req.accessCtx.name} liberó tu turno fijo del ${fecha(date)}.`})
        `;
      }
      return res.json({ date, state: kind });
    }
    if (action === 'restore') {
      if (!blocksDate(turn.kind ?? 'activa')) {
        const [clash] = await sql`
          SELECT 1 FROM bookings
          WHERE club_id = ${req.params.id} AND court_id = ${turn.court_id} AND date = ${date}
            AND to_char(start_time, 'HH24:MI') = ANY(${turnSlotTimes(turn)})
            AND (status = 'confirmed' OR (status = 'awaiting_payment' AND hold_until > NOW()))
          LIMIT 1
        `;
        if (clash) return res.status(409).json({ error: 'Esa fecha ya tiene otra reserva' });
      }
      await sql`DELETE FROM club_fixed_turn_skips WHERE turn_id = ${turn.id} AND date = ${date}`;
      return res.json({ date, state: 'activa' });
    }
    res.status(400).json({ error: 'Acción inválida' });
  } catch (err) { next(err); }
});

// DELETE /api/clubs/:id/fixed-turns/:turnId: termina el turno desde hoy; las fechas pasadas quedan
router.delete('/clubs/:id/fixed-turns/:turnId', requireAuth, requireClubBookingManage, async (req, res, next) => {
  try {
    const sql = getDb();
    const yesterday = addDaysStr(arNow().date, -1);
    const [row] = await sql`
      WITH gone AS (
        DELETE FROM club_fixed_turns WHERE id = ${req.params.turnId} AND club_id = ${req.params.id} AND starts_on > ${yesterday}
        RETURNING id
      )
      UPDATE club_fixed_turns SET ends_on = ${yesterday}
      WHERE id = ${req.params.turnId} AND club_id = ${req.params.id} AND starts_on <= ${yesterday}
        AND NOT EXISTS (SELECT 1 FROM gone)
      RETURNING id
    `;
    res.json({ ok: true, ended: !!row });
  } catch (err) { next(err); }
});

// GET /api/clubs/:id/agenda?date=: el día del club para el panel, con nombres, pagos, turnos fijos y pendientes
const CAL_DATE = /^\d{4}-\d{2}-\d{2}$/;
const CAL_MAX_DAYS = 62;

// GET /api/clubs/:id/bookings/calendar?from&to: reservas y fechas de turnos fijos del rango, para la solapa Reservas
router.get('/clubs/:id/bookings/calendar', requireAuth, requireClubBookingManage, async (req, res, next) => {
  try {
    const { from, to } = req.query;
    if (!CAL_DATE.test(from ?? '') || !CAL_DATE.test(to ?? '') || from > to) return res.status(400).json({ error: 'Fechas inválidas' });
    if (Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000) + 1 > CAL_MAX_DAYS) return res.status(400).json({ error: `Hasta ${CAL_MAX_DAYS} días` });
    const sql = getDb();
    const clubId = req.params.id;
    const [bookings, turns, tabs] = await Promise.all([
      sql`
        SELECT b.id, b.group_id, b.court_id, c.name AS court_name, b.date::text AS date, b.start_time::text AS start_time,
               b.duration_minutes, b.price, b.status, b.guest_name, b.guest_contact, b.user_id,
               u.username AS user_username, u.avatar_url AS user_avatar_url,
               b.decision_reason, b.decided_at, b.created_at, b.payment_status, b.pay_mode, b.online_amount, b.deposit_amount,
               b.balance_amount, b.amount_paid, b.hold_until, b.cancel_until, b.refund_amount, b.refund_status,
               b.balance_paid_at, bu.name AS balance_paid_by_name, cu.name AS created_by_name, du.name AS decided_by_name
        FROM bookings b
        LEFT JOIN club_courts c ON c.id = b.court_id
        LEFT JOIN users u ON u.id = b.user_id
        LEFT JOIN users cu ON cu.id = b.created_by
        LEFT JOIN users du ON du.id = b.decided_by
        LEFT JOIN users bu ON bu.id = b.balance_paid_by
        WHERE b.club_id = ${clubId} AND b.date >= ${from}::date AND b.date <= ${to}::date
          AND (b.status IN ('pending', 'confirmed', 'rejected') OR (b.status = 'awaiting_payment' AND b.hold_until > NOW()))
        ORDER BY b.date, b.start_time
      `,
      sql`
        SELECT t.id, t.court_id, cc.name AS court_name, t.weekday, t.start_time::text AS start_time, t.slots,
               t.starts_on::text AS starts_on, t.ends_on::text AS ends_on, t.guest_name, t.guest_contact,
               u.name AS user_name, u.username AS user_username,
               COALESCE((SELECT json_agg(json_build_object('date', s.date::text, 'kind', s.kind)) FROM club_fixed_turn_skips s
                         WHERE s.turn_id = t.id AND s.date BETWEEN ${from}::date AND ${to}::date), '[]') AS skips
        FROM club_fixed_turns t JOIN club_courts cc ON cc.id = t.court_id LEFT JOIN users u ON u.id = t.user_id
        WHERE t.club_id = ${clubId} AND t.starts_on <= ${to}::date AND (t.ends_on IS NULL OR t.ends_on >= ${from}::date)
      `,
      sql`
        SELECT x.id, x.status, x.booking_group_id, x.fixed_turn_id, to_char(x.turn_date, 'YYYY-MM-DD') AS turn_date FROM club_tabs x
        WHERE x.club_id = ${clubId} AND x.kind = 'court' AND x.status <> 'cancelled'
          AND (x.turn_date BETWEEN ${from}::date AND ${to}::date
            OR x.booking_group_id IN (SELECT b.group_id FROM bookings b WHERE b.club_id = ${clubId} AND b.date BETWEEN ${from}::date AND ${to}::date))
      `,
    ]);
    const tabOf = (t) => (t ? { id: t.id, status: t.status } : null);
    const byGroup = new Map(tabs.filter((t) => t.booking_group_id).map((t) => [t.booking_group_id, t]));
    const byTurn = new Map(tabs.filter((t) => t.fixed_turn_id).map((t) => [`${t.fixed_turn_id}|${t.turn_date}`, t]));
    const fixed = [];
    for (const t of turns) {
      for (const d of turnDates(t, from, to, t.skips)) {
        if (!blocksDate(d.state)) continue;
        fixed.push({
          turn_id: t.id, date: d.date, state: d.state, court_id: t.court_id, court_name: t.court_name,
          start: String(t.start_time).slice(0, 5), end: endTime(t), slots: t.slots,
          who: t.guest_name ?? t.user_name ?? 'Turno fijo', user_username: t.user_username, guest_contact: t.guest_contact,
          tab: tabOf(byTurn.get(`${t.id}|${d.date}`)),
        });
      }
    }
    res.json({ bookings: bookings.map((b) => ({ ...b, tab: tabOf(byGroup.get(b.group_id)) })), fixed });
  } catch (err) { next(err); }
});

router.get('/clubs/:id/agenda', requireAuth, requireClubBookingManage, async (req, res, next) => {
  try {
    const sql = getDb();
    const today = arNow().date;
    const date = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.date ?? '')) ? req.query.date : today;
    const next = addDaysStr(date, 1);
    const [bookings, turns, pending, avisos, tabs, [club]] = await Promise.all([
      sql`
        SELECT b.id, b.group_id, b.court_id, cc.name AS court_name, b.date, b.start_time, b.duration_minutes, b.price,
               b.status, b.guest_name, b.guest_contact, b.user_id, u.username AS user_username, u.avatar_url AS user_avatar_url,
               b.decision_reason, b.decided_at, b.created_at, b.payment_status, b.pay_mode, b.online_amount, b.deposit_amount,
               b.balance_amount, b.amount_paid, b.hold_until, b.cancel_until, b.refund_amount, b.refund_status,
               b.balance_paid_at, bu.name AS balance_paid_by_name, cu.name AS created_by_name, du.name AS decided_by_name
        FROM bookings b
        LEFT JOIN club_courts cc ON cc.id = b.court_id
        LEFT JOIN users u ON u.id = b.user_id
        LEFT JOIN users cu ON cu.id = b.created_by
        LEFT JOIN users du ON du.id = b.decided_by
        LEFT JOIN users bu ON bu.id = b.balance_paid_by
        WHERE b.club_id = ${req.params.id} AND b.date BETWEEN ${date} AND ${next}
          AND (b.status IN ('pending', 'confirmed') OR (b.status = 'awaiting_payment' AND b.hold_until > NOW()))
        ORDER BY b.date, b.start_time
      `,
      sql`
        SELECT t.id, t.court_id, t.weekday, t.start_time, t.slots, t.starts_on, t.ends_on, t.user_id, t.guest_name, t.guest_contact,
               cc.name AS court_name, u.name AS user_name, u.username AS user_username,
               COALESCE((SELECT json_agg(json_build_object('date', s.date, 'kind', s.kind)) FROM club_fixed_turn_skips s
                         WHERE s.turn_id = t.id AND s.date BETWEEN ${date} AND ${next}), '[]') AS skips
        FROM club_fixed_turns t JOIN club_courts cc ON cc.id = t.court_id LEFT JOIN users u ON u.id = t.user_id
        WHERE t.club_id = ${req.params.id} AND t.starts_on <= ${next} AND (t.ends_on IS NULL OR t.ends_on >= ${date})
      `,
      sql`
        SELECT b.group_id, MIN(b.date) AS date, MIN(to_char(b.start_time, 'HH24:MI')) AS start, MAX(b.start_time + make_interval(mins => b.duration_minutes)) AS end_ts,
               MIN(b.guest_name) AS guest_name, MIN(cc.name) AS court_name, MIN(b.pay_mode) AS pay_mode, MAX(b.amount_paid) AS amount_paid,
               MAX(b.balance_amount) AS balance_amount, SUM(b.price) AS total
        FROM bookings b LEFT JOIN club_courts cc ON cc.id = b.court_id
        WHERE b.club_id = ${req.params.id} AND b.status = 'pending' AND b.date >= ${today}
        GROUP BY b.group_id ORDER BY MIN(b.date), MIN(b.start_time) LIMIT 30
      `,
      sql`
        SELECT s.turn_id, s.date, t.start_time, t.slots, cc.name AS court_name, COALESCE(t.guest_name, u.name) AS who
        FROM club_fixed_turn_skips s JOIN club_fixed_turns t ON t.id = s.turn_id
        JOIN club_courts cc ON cc.id = t.court_id LEFT JOIN users u ON u.id = t.user_id
        WHERE t.club_id = ${req.params.id} AND s.kind = 'aviso' AND s.date >= ${today}
        ORDER BY s.date LIMIT 30
      `,
      sql`
        SELECT x.id, x.status, x.booking_group_id, x.fixed_turn_id, to_char(x.turn_date, 'YYYY-MM-DD') AS turn_date FROM club_tabs x
        WHERE x.club_id = ${req.params.id} AND x.kind = 'court' AND x.status <> 'cancelled'
          AND (x.turn_date BETWEEN ${date} AND ${next}
            OR x.booking_group_id IN (SELECT b.group_id FROM bookings b WHERE b.club_id = ${req.params.id} AND b.date BETWEEN ${date} AND ${next}))
      `,
      sql`SELECT court_tabs FROM clubs WHERE id = ${req.params.id}`,
    ]);
    const tabOf = (t) => (t ? { id: t.id, status: t.status } : null);
    const byGroup = new Map(tabs.filter((t) => t.booking_group_id).map((t) => [t.booking_group_id, t]));
    const byTurn = new Map(tabs.filter((t) => t.fixed_turn_id).map((t) => [`${t.fixed_turn_id}|${t.turn_date}`, t]));
    const fixed = [];
    for (const t of turns) {
      for (const d of turnDates(t, date, next, t.skips)) {
        if (!blocksDate(d.state)) continue;
        fixed.push({
          turn_id: t.id, date: d.date, state: d.state, court_id: t.court_id, court_name: t.court_name,
          start: String(t.start_time).slice(0, 5), end: endTime(t), slots: t.slots,
          who: t.guest_name ?? t.user_name ?? 'Turno fijo', user_username: t.user_username, guest_contact: t.guest_contact,
          tab: tabOf(byTurn.get(`${t.id}|${d.date}`)),
        });
      }
    }
    res.json({
      date, court_tabs: !!club?.court_tabs,
      bookings: bookings.map((b) => ({ ...b, tab: tabOf(byGroup.get(b.group_id)) })), fixed,
      pending: pending.map(({ end_ts, ...p }) => ({ ...p, end: String(end_ts).slice(0, 5) })),
      avisos: avisos.map((a) => ({ ...a, start: String(a.start_time).slice(0, 5), end: endTime(a) })),
    });
  } catch (err) { next(err); }
});

// GET /api/bookings/fixed: turnos fijos del jugador con sus próximas fechas
router.get('/bookings/fixed', requireAuth, async (req, res, next) => {
  try {
    const sql = getDb();
    const today = arNow().date;
    const turns = await sql`
      SELECT t.id, t.club_id, t.court_id, t.weekday, t.start_time, t.slots, t.starts_on, t.ends_on,
             c.name AS club_name, c.photo_url AS club_photo_url, cc.name AS court_name,
             COALESCE((SELECT json_agg(json_build_object('date', s.date, 'kind', s.kind))
                       FROM club_fixed_turn_skips s WHERE s.turn_id = t.id AND s.date >= ${today}), '[]') AS skips
      FROM club_fixed_turns t
      JOIN clubs c ON c.id = t.club_id
      JOIN club_courts cc ON cc.id = t.court_id
      WHERE t.user_id = ${req.user.id} AND (t.ends_on IS NULL OR t.ends_on >= ${today})
      ORDER BY t.weekday, t.start_time
    `;
    res.json(turns.map(({ skips, ...t }) => ({
      ...t, start_time: String(t.start_time).slice(0, 5), end_time: endTime(t),
      dates: turnDates(t, today, addDaysStr(today, 35), skips).slice(0, 4),
    })));
  } catch (err) { next(err); }
});

// POST /api/bookings/fixed/:turnId/absence: el jugador avisa que no va; DELETE lo deshace
router.post('/bookings/fixed/:turnId/absence', requireAuth, async (req, res, next) => {
  try {
    const sql = getDb();
    const date = String(req.body?.date ?? '');
    const [turn] = await sql`
      SELECT t.*, c.name AS club_name, c.owner_id, cc.name AS court_name, u.name AS user_name,
             (SELECT kind FROM club_fixed_turn_skips s WHERE s.turn_id = t.id AND s.date = ${date}) AS kind
      FROM club_fixed_turns t JOIN clubs c ON c.id = t.club_id JOIN club_courts cc ON cc.id = t.court_id
      JOIN users u ON u.id = ${req.user.id}
      WHERE t.id = ${req.params.turnId} AND t.user_id = ${req.user.id}
    `;
    if (!turn) return res.status(404).json({ error: 'Turno fijo no encontrado' });
    if (!turnDates(turn, date, date).length || date < arNow().date) return res.status(400).json({ error: 'Esa fecha no es de tu turno' });
    if (turn.kind) return res.status(409).json({ error: 'Esa fecha ya no está a tu nombre' });

    const body = `${turn.user_name} no viene el ${fecha(date)} a su turno fijo (${turn.court_name}, ${String(turn.start_time).slice(0, 5)} a ${endTime(turn)}).`;
    await sql`
      WITH ins AS (
        INSERT INTO club_fixed_turn_skips (turn_id, date, kind, created_by) VALUES (${turn.id}, ${date}, 'aviso', ${req.user.id})
      )
      INSERT INTO notifications (id, user_id, type, actor_id, entity_id, body)
      SELECT substr(md5(random()::text || r.user_id), 1, 7), r.user_id, 'fixed_turn_absence', ${req.user.id}, ${turn.club_id}, ${body}
      FROM (
        SELECT ${turn.owner_id}::text AS user_id WHERE ${turn.owner_id}::text IS NOT NULL
        UNION SELECT user_id FROM club_staff WHERE club_id = ${turn.club_id} AND 'reservas' = ANY(perms)
      ) r
      WHERE r.user_id <> ${req.user.id}
    `;
    res.json({ date, state: 'aviso' });
  } catch (err) { next(err); }
});

router.delete('/bookings/fixed/:turnId/absence/:date', requireAuth, async (req, res, next) => {
  try {
    const sql = getDb();
    const rows = await sql`
      DELETE FROM club_fixed_turn_skips s USING club_fixed_turns t
      WHERE s.turn_id = t.id AND t.id = ${req.params.turnId} AND t.user_id = ${req.user.id}
        AND s.date = ${req.params.date} AND s.kind = 'aviso'
      RETURNING s.date
    `;
    if (!rows.length) return res.status(409).json({ error: 'El club ya liberó esa fecha' });
    res.json({ date: req.params.date, state: 'activa' });
  } catch (err) { next(err); }
});

export default router;
