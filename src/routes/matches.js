import { Router } from 'express';
import { getDb }  from '../db.js';
import { uid }    from '../uid.js';
import { requireAuth } from '../middleware/auth.js';
import { requireTournamentManage, requireMatchManage } from '../middleware/access.js';
import { withdrawnTeamError } from '../lib/fixture.js';
import { usaFechas, esCopa, esCopaZonas } from '../lib/copa.js';
import { AMERICANO_MIN_PAIRS } from '../lib/americano.js';
import { normalizeLive, finishData } from '../lib/live.js';
import { mutateLive } from '../lib/liveStore.js';

// Con los playoffs armados, la fase de grupos de la copa queda fija.
const gruposCerrados = (ctx) => esCopaZonas(ctx) && ctx.has_bracket;
const GRUPOS_CERRADOS = { error: 'Los playoffs ya están armados. Borrá el cuadro para cambiar la fase de grupos.', code: 'bracket_exists' };

const router = Router();

/**
 * Valida el marcador. En padel no existe el empate: el formulario ya no deja
 * guardarlo (canSave en MatchForm), pero sin este chequeo la API lo aceptaba y
 * quedaba un partido sin ganador que ninguna tabla de posiciones puede
 * interpretar. La fase eliminatoria ya lo rechazaba.
 * @returns {string|null} mensaje de error, o null si el marcador es válido
 */
function validateScore(score1, score2) {
  if (score1 == null || score2 == null) return 'score1 y score2 requeridos';
  if (!Number.isInteger(score1) || !Number.isInteger(score2)) return 'Los scores deben ser números enteros';
  if (score1 < 0 || score2 < 0) return 'Los scores no pueden ser negativos';
  if (score1 === score2) return 'No puede haber empate: un partido siempre tiene ganador';
  return null;
}

// POST /api/matches
router.post('/', requireAuth, requireTournamentManage, async (req, res, next) => {
  try {
    const { tournamentId, team1, team2, score1, score2, playedAt, duration_seconds, sets, sets_format, court, court_id, liveId } = req.body;
    let { scheduledId } = req.body;

    if (!tournamentId || !team1?.[0] || !team1?.[1] || !team2?.[0] || !team2?.[1]) {
      return res.status(400).json({ error: 'Datos incompletos' });
    }
    if (new Set([...team1, ...team2]).size !== 4) {
      return res.status(400).json({ error: 'Los 4 jugadores deben ser distintos' });
    }
    const scoreError = validateScore(score1, score2);
    if (scoreError) return res.status(400).json({ error: scoreError });
    if (esCopa(req.accessCtx) && !usaFechas(req.accessCtx)) {
      return res.status(400).json({ error: 'En la copa de cuadro los partidos se cargan en el cuadro' });
    }
    if (gruposCerrados(req.accessCtx)) return res.status(409).json(GRUPOS_CERRADOS);

    const sql = getDb();

    const [retirada, liveRows] = await Promise.all([
      withdrawnTeamError(sql, tournamentId, team1, team2),
      liveId ? sql`SELECT live_match FROM tournaments WHERE id = ${tournamentId}` : [],
    ]);
    if (retirada) return res.status(400).json({ error: retirada });
    const enVivo = liveId ? normalizeLive(liveRows[0]?.live_match).find((e) => e.id === liveId) ?? null : null;
    const fin = finishData(enVivo, Date.now());
    scheduledId = scheduledId ?? enVivo?.scheduledId ?? null;

    // Un americano en borrador (debajo del mínimo de parejas) todavía no se puede jugar.
    // El format ya viene resuelto por requireTournamentManage: no hace falta
    // volver a consultar la misma fila.
    if (req.accessCtx.format === 'americano') {
      const [{ count }] = await sql`SELECT COUNT(*)::int AS count FROM pairs WHERE tournament_id = ${tournamentId}`;
      if (count < AMERICANO_MIN_PAIRS) {
        return res.status(400).json({ error: `El americano necesita al menos ${AMERICANO_MIN_PAIRS} parejas para cargar partidos` });
      }
    }

    const today = new Date().toISOString().slice(0, 10);
    const setsJson = sets?.length ? JSON.stringify(sets) : null;

    // En la liga por fechas, si venía del fixture, el partido jugado conserva
    // su fecha (round), aunque se haya postergado y jugado otro día. En el
    // americano round es la ronda de la previa y no se copia.
    const temporada = usaFechas(req.accessCtx);
    const [programado] = scheduledId && temporada
      ? await sql`SELECT round, court_id FROM scheduled_matches WHERE id = ${scheduledId} AND tournament_id = ${tournamentId}`
      : [];
    const canchaId = court_id !== undefined ? court_id : (programado?.court_id ?? null);

    const [match] = await sql`
      INSERT INTO matches
        (id, tournament_id, team1_p1, team1_p2, team2_p1, team2_p2,
         score1, score2, played_at, duration_seconds, sets_format, sets, court, round, court_id, started_at,
         scheduled_date, scheduled_at)
      VALUES
        (${uid()}, ${tournamentId},
         ${team1[0]}, ${team1[1]}, ${team2[0]}, ${team2[1]},
         ${score1}, ${score2},
         LEAST(${playedAt ?? today}::date, (SELECT sm.scheduled_date FROM scheduled_matches sm WHERE sm.id = ${scheduledId} AND sm.tournament_id = ${tournamentId})),
         ${duration_seconds ?? fin.duration_seconds},
         ${sets_format ?? null}, ${setsJson}, ${court ?? null}, ${programado?.round ?? null},
         (SELECT cc.id FROM club_courts cc JOIN tournaments t ON t.club_id = cc.club_id
          WHERE cc.id = ${canchaId ?? null} AND t.id = ${tournamentId}),
         ${fin.started_at},
         (SELECT sm.scheduled_date FROM scheduled_matches sm WHERE sm.id = ${scheduledId} AND sm.tournament_id = ${tournamentId}),
         (SELECT sm.scheduled_at FROM scheduled_matches sm WHERE sm.id = ${scheduledId} AND sm.tournament_id = ${tournamentId}))
      RETURNING *
    `;

    // Ya se jugó: deja el fixture y deja de estar en juego.
    const [, live] = await Promise.all([
      scheduledId ? sql`DELETE FROM scheduled_matches WHERE id = ${scheduledId} AND tournament_id = ${tournamentId}` : null,
      enVivo ? mutateLive(sql, tournamentId, (list) => ({ list: list.filter((e) => e.id !== liveId) })) : null,
    ]);
    res.status(201).json(live?.list ? { ...match, live_match: live.list } : match);
  } catch (err) { next(err); }
});
 
// PUT /api/matches/:id
router.put('/:id', requireAuth, requireMatchManage, async (req, res, next) => {
  try {
    const { team1, team2, score1, score2, playedAt, duration_seconds, sets, sets_format, court, court_id } = req.body;
    const scoreError = validateScore(score1, score2);
    if (scoreError) return res.status(400).json({ error: scoreError });
    if (gruposCerrados(req.accessCtx)) return res.status(409).json(GRUPOS_CERRADOS);

    const sql = getDb();
    const setsJson = sets?.length ? JSON.stringify(sets) : null;
    const [match] = await sql`
      UPDATE matches SET
        team1_p1  = ${team1[0]}, team1_p2 = ${team1[1]},
        team2_p1  = ${team2[0]}, team2_p2 = ${team2[1]},
        score1    = ${score1},   score2   = ${score2},
        played_at = ${playedAt},
        duration_seconds = ${duration_seconds},
        sets_format = ${sets_format ?? null},
        sets        = ${setsJson},
        court       = ${court ?? null},
        court_id    = CASE WHEN ${court_id !== undefined}::boolean THEN (
                        SELECT cc.id FROM club_courts cc JOIN tournaments t ON t.club_id = cc.club_id
                        WHERE cc.id = ${court_id ?? null} AND t.id = matches.tournament_id)
                      ELSE court_id END
      WHERE id = ${req.params.id} RETURNING *
    `;
    if (!match) return res.status(404).json({ error: 'Partido no encontrado' });
    res.json(match);
  } catch (err) { next(err); }
});
 
// DELETE /api/matches/:id
router.delete('/:id', requireAuth, requireMatchManage, async (req, res, next) => {
  try {
    if (gruposCerrados(req.accessCtx)) return res.status(409).json(GRUPOS_CERRADOS);
    const sql = getDb();
    await sql`DELETE FROM matches WHERE id = ${req.params.id}`;
    res.json({ ok: true });
  } catch (err) { next(err); }
});
 
export default router;
