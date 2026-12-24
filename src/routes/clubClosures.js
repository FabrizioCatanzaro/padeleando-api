import { Router } from 'express';
import { getDb } from '../db.js';
import { uid } from '../uid.js';
import { requireAuth } from '../middleware/auth.js';
import { requireClubClosures } from '../middleware/access.js';
import { arNow } from '../lib/friendlies.js';
import { closureConflicts, closureTurnSkips, parseClosure } from '../lib/clubClosures.js';
import { courtName } from '../lib/courtTabs.js';

const router = Router();
const hhmm = (t) => (t == null ? null : String(t).slice(0, 5));

/** Cierres que todavía no terminaron, del más próximo al más lejano. */
export const closuresQuery = (sql, clubId, today) => sql`
  SELECT id, starts_on::text AS starts_on, ends_on::text AS ends_on, kind,
         to_char(open_time, 'HH24:MI') AS open_time, to_char(close_time, 'HH24:MI') AS close_time, reason
  FROM club_closures WHERE club_id = ${clubId} AND ends_on >= ${today}::date
  ORDER BY starts_on, created_at LIMIT 50
`;

/** Saltea con "cerrado" las fechas de un turno fijo que caen en un cierre vigente; corre al crear o editar el turno. */
export async function applyClosureSkips(sql, clubId, turnId, userId) {
  const today = arNow().date;
  const [closures, turns, skips] = await Promise.all([
    closuresQuery(sql, clubId, today),
    sql`SELECT id, weekday, start_time::text AS start_time, slots, starts_on::text AS starts_on, ends_on::text AS ends_on FROM club_fixed_turns WHERE id = ${turnId}`,
    sql`SELECT turn_id, date::text AS date, kind FROM club_fixed_turn_skips WHERE turn_id = ${turnId} AND date >= ${today}::date`,
  ]);
  const rows = closures.flatMap((c) => closureTurnSkips(c, turns, skips).map((r) => ({ ...r, closure_id: c.id })));
  if (!rows.length) return;
  await sql.query(
    `INSERT INTO club_fixed_turn_skips (turn_id, date, kind, created_by, closure_id)
     SELECT x.turn_id, x.date::date, 'cerrado', $2, x.closure_id FROM jsonb_to_recordset($1::jsonb) AS x(turn_id text, date text, closure_id text)
     ON CONFLICT (turn_id, date) DO NOTHING`,
    [JSON.stringify(rows), userId],
  );
}

// GET /clubs/:id/closures: cierres y horarios especiales que vienen
router.get('/clubs/:id/closures', async (req, res, next) => {
  try {
    res.json({ closures: await closuresQuery(getDb(), req.params.id, arNow().date) });
  } catch (err) { next(err); }
});

// POST /clubs/:id/closures: guarda el cierre, saltea los turnos fijos y devuelve las reservas que quedan afuera
router.post('/clubs/:id/closures', requireAuth, requireClubClosures, async (req, res, next) => {
  try {
    const sql = getDb();
    const today = arNow().date;
    const clubId = req.params.id;
    const { closure: c, error } = parseClosure(req.body, today);
    if (error) return res.status(400).json({ error });

    const [turns, skips, bookings] = await Promise.all([
      sql`SELECT id, weekday, start_time::text AS start_time, slots, starts_on::text AS starts_on, ends_on::text AS ends_on
          FROM club_fixed_turns WHERE club_id = ${clubId} AND starts_on <= ${c.ends_on}::date AND (ends_on IS NULL OR ends_on >= ${c.starts_on}::date)`,
      sql`SELECT k.turn_id, k.date::text AS date, k.kind FROM club_fixed_turn_skips k JOIN club_fixed_turns t ON t.id = k.turn_id
          WHERE t.club_id = ${clubId} AND k.date >= ${c.starts_on}::date AND k.date <= ${c.ends_on}::date`,
      sql`SELECT b.group_id, b.date::text AS date, b.start_time::text AS start_time, b.duration_minutes, b.status, b.guest_name, cc.name AS court_name
          FROM bookings b LEFT JOIN club_courts cc ON cc.id = b.court_id
          WHERE b.club_id = ${clubId} AND b.status IN ('confirmed', 'pending', 'awaiting_payment')
            AND b.date >= GREATEST(${c.starts_on}::date, ${today}::date) AND b.date <= ${c.ends_on}::date
          ORDER BY b.date, b.start_time`,
    ]);
    const id = uid();
    const turnSkips = closureTurnSkips(c, turns, skips);
    await sql.query(
      `WITH c AS (
         INSERT INTO club_closures (id, club_id, starts_on, ends_on, kind, open_time, close_time, reason, created_by)
         VALUES ($1, $2, $3::date, $4::date, $5, $6::time, $7::time, $8, $9) RETURNING id
       )
       INSERT INTO club_fixed_turn_skips (turn_id, date, kind, created_by, closure_id)
       SELECT x.turn_id, x.date::date, 'cerrado', $9, c.id FROM c, jsonb_to_recordset($10::jsonb) AS x(turn_id text, date text)
       ON CONFLICT (turn_id, date) DO NOTHING`,
      [id, clubId, c.starts_on, c.ends_on, c.kind, c.open_time, c.close_time, c.reason, req.user.id, JSON.stringify(turnSkips)],
    );

    const seen = new Set();
    const conflicts = [];
    for (const b of closureConflicts(c, bookings)) {
      if (seen.has(b.group_id)) continue;
      seen.add(b.group_id);
      conflicts.push({ group_id: b.group_id, date: b.date, start_time: hhmm(b.start_time), status: b.status, name: b.guest_name, court: b.court_name ? courtName(b.court_name) : null });
    }
    res.status(201).json({ closures: await closuresQuery(sql, clubId, today), conflicts, skipped_turns: turnSkips.length });
  } catch (err) { next(err); }
});

// DELETE /clubs/:id/closures/:cid: borra el cierre; los turnos fijos que había salteado vuelven solos
router.delete('/clubs/:id/closures/:cid', requireAuth, requireClubClosures, async (req, res, next) => {
  try {
    const sql = getDb();
    const rows = await sql`DELETE FROM club_closures WHERE id = ${req.params.cid} AND club_id = ${req.params.id} RETURNING id`;
    if (!rows.length) return res.status(404).json({ error: 'Cierre no encontrado' });
    res.json({ closures: await closuresQuery(sql, req.params.id, arNow().date) });
  } catch (err) { next(err); }
});

export default router;
