// Perfil de organizador: lo que hizo una persona como dueña o coorganizadora
// de categorías. Sirve para que un jugador sepa si puede confiar en sus torneos.
// Las consultas viven en organizerQueries; el armado es puro y tiene tests
// (test/organizerProfile.test.js).
import { countBracketPlayed } from './profileStats.js';
import { comparePairRows } from './tournamentLogic.js';
import { gamesJoin } from './games.js';
import { resolveSignup } from './signup.js';
import { playerPrice } from './commission.js';
import { ORGANIZER_PLANS } from './planCatalog.js';
import { availability, capacityInPlayers } from './registrations.js';

/** Días sin actividad para dar por abandonado un torneo que nunca se finalizó. */
export const STALE_DAYS = 60;
/** Torneos del historial y sedes que viajan al front. */
export const HISTORY_LIMIT = 30;
export const VENUES_LIMIT = 5;
export const UPCOMING_LIMIT = 3;

const dayOf = (d) => (d instanceof Date ? d.toISOString().slice(0, 10) : d ? String(d).slice(0, 10) : null);

/**
 * Dos consultas, las dos sólo por owner.id: entran en la misma tanda que el
 * resto del perfil. Las cifras cuentan todas las categorías (son números, no
 * detalles); las listas se filtran después a las públicas para un visitante.
 */
export function organizerQueries(sql, ownerId) {
  return [
    sql`
      WITH mine AS (
        SELECT g.id, 'owner' AS role FROM groups g WHERE g.user_id = ${ownerId}
        UNION
        SELECT gc.group_id, 'coorg' FROM group_collaborators gc
        JOIN groups g ON g.id = gc.group_id AND g.user_id <> ${ownerId}
        WHERE gc.user_id = ${ownerId}
      )
      SELECT t.id, t.name, t.format, t.status, t.level, t.group_id,
             t.event_date, t.event_time, t.created_at, t.bracket, t.bracket_plata,
             g.name AS group_name, g.is_public, mine.role,
             t.club_id, c.name AS club_name, c.photo_url AS club_photo_url,
             t.signup_open, COALESCE(t.signup_closes_at, g.signup_closes_at) AS signup_closes_at, t.signup_price, t.signup_price_unit,
             (t.signup_online AND ow.mp_connected_at IS NOT NULL) AS signup_online, t.signup_fee_payer,
             EXISTS (SELECT 1 FROM subscriptions s WHERE s.user_id = g.user_id AND s.status = 'active' AND s.plan = ANY(${ORGANIZER_PLANS})) AS owner_organizer,
             t.signup_capacity, t.signup_capacity_unit,
             g.signup_open AS group_signup_open, g.signup_price AS group_signup_price,
             g.signup_price_unit AS group_signup_price_unit,
             g.signup_capacity AS group_signup_capacity, g.signup_capacity_unit AS group_signup_capacity_unit,
             mm.match_count, mm.last_match_at,
             (SELECT COUNT(*)::int FROM tournament_players tp
              WHERE tp.tournament_id = t.id
                AND (NOT EXISTS (SELECT 1 FROM pairs p WHERE p.tournament_id = t.id AND p.status = 'withdrawn'
                                  AND tp.player_id IN (p.p1_id, p.p2_id))
                     OR EXISTS  (SELECT 1 FROM pairs p WHERE p.tournament_id = t.id AND p.status = 'active'
                                  AND tp.player_id IN (p.p1_id, p.p2_id)))) AS used_players
      FROM mine
      JOIN groups g      ON g.id = mine.id
      JOIN tournaments t ON t.group_id = g.id
      JOIN users ow      ON ow.id = g.user_id
      LEFT JOIN clubs c  ON c.id = t.club_id
      LEFT JOIN LATERAL (
        SELECT COUNT(*) FILTER (WHERE m.score1 <> m.score2 AND NOT m.walkover)::int AS match_count,
               MAX(m.played_at) AS last_match_at
        FROM matches m WHERE m.tournament_id = t.id
      ) mm ON true
      ORDER BY COALESCE(t.event_date, t.created_at::date) DESC, t.created_at DESC
    `,
    // Quién jugó cada torneo. Un jugador con cuenta se cuenta por su usuario
    // (puede estar en varias categorías); sin cuenta, por su ficha. El
    // organizador no se cuenta a sí mismo.
    sql`
      SELECT DISTINCT tp.tournament_id, COALESCE(p.user_id, p.id) AS player_key
      FROM tournament_players tp
      JOIN players p     ON p.id = tp.player_id
      JOIN tournaments t ON t.id = tp.tournament_id
      JOIN groups g      ON g.id = t.group_id
      WHERE (g.user_id = ${ownerId}
             OR EXISTS (SELECT 1 FROM group_collaborators gc WHERE gc.group_id = g.id AND gc.user_id = ${ownerId}))
        AND p.user_id IS DISTINCT FROM ${ownerId}
    `,
    // Campeones por cuadro: la pareja que ganó la final (americano, copa, liga con playoffs).
    sql`
      SELECT t.id AS tournament_id,
             COALESCE(u1.name, p1.name) AS p1_name, u1.username AS p1_username,
             COALESCE(u2.name, p2.name) AS p2_name, u2.username AS p2_username
      FROM tournaments t
      JOIN groups g  ON g.id = t.group_id
      JOIN pairs pr  ON pr.tournament_id = t.id AND pr.id = (t.bracket->'final'->>'winner_id')
      JOIN players p1 ON p1.id = pr.p1_id LEFT JOIN users u1 ON u1.id = p1.user_id
      JOIN players p2 ON p2.id = pr.p2_id LEFT JOIN users u2 ON u2.id = p2.user_id
      WHERE t.status = 'finished'
        AND (g.user_id = ${ownerId}
             OR EXISTS (SELECT 1 FROM group_collaborators gc WHERE gc.group_id = g.id AND gc.user_id = ${ownerId}))
    `,
    // Liga sin cuadro: la tabla de cada una, por jugador; el campeón lo resuelve leagueChampions.
    sql`
      SELECT t.id AS tournament_id, pl.id AS player_id,
             COALESCE(u.name, pl.name) AS name, u.username,
             COUNT(m.id)::int AS pj,
             COALESCE(SUM(CASE
               WHEN (m.team1_p1 = pl.id OR m.team1_p2 = pl.id) AND m.score1 > m.score2 THEN 1
               WHEN (m.team2_p1 = pl.id OR m.team2_p2 = pl.id) AND m.score2 > m.score1 THEN 1
               ELSE 0 END), 0)::int AS pg,
             COALESCE(SUM(CASE
               WHEN (m.team1_p1 = pl.id OR m.team1_p2 = pl.id) THEN gm.g1 - gm.g2
               ELSE gm.g2 - gm.g1 END), 0)::int AS diff,
             COALESCE(SUM(CASE
               WHEN (m.team1_p1 = pl.id OR m.team1_p2 = pl.id) THEN gm.g1
               ELSE gm.g2 END), 0)::int AS gf,
             COALESCE(SUM(CASE
               WHEN (m.team1_p1 = pl.id OR m.team1_p2 = pl.id) AND m.score1 > m.score2 THEN t.points_win
               WHEN (m.team2_p1 = pl.id OR m.team2_p2 = pl.id) AND m.score2 > m.score1 THEN t.points_win
               WHEN m.id IS NOT NULL AND NOT m.walkover THEN t.points_loss
               ELSE 0 END), 0)::int AS pts
      FROM tournaments t
      JOIN groups g ON g.id = t.group_id
      JOIN tournament_players tp ON tp.tournament_id = t.id
      JOIN players pl ON pl.id = tp.player_id
      LEFT JOIN users u ON u.id = pl.user_id
      LEFT JOIN matches m ON m.tournament_id = t.id
        AND m.score1 <> m.score2
        AND (m.team1_p1 = pl.id OR m.team1_p2 = pl.id OR m.team2_p1 = pl.id OR m.team2_p2 = pl.id)
      ${gamesJoin(sql)}
      WHERE t.status = 'finished' AND t.format = 'liga' AND t.bracket IS NULL
        AND (g.user_id = ${ownerId}
             OR EXISTS (SELECT 1 FROM group_collaborators gc WHERE gc.group_id = g.id AND gc.user_id = ${ownerId}))
      GROUP BY t.id, pl.id, u.name, u.username
    `,
  ];
}

/**
 * Campeones de cada liga sin cuadro: los primeros de la tabla con el mismo
 * desempate que la jornada. Empatados en todo, comparten el título.
 * @returns {Map<string, {name, username}[]>}
 */
export function leagueChampions(rows = []) {
  const asRow = (p) => ({ points: p.pts ?? 0, wins: p.pg, diff: p.diff, played: p.pj, gf: p.gf ?? 0, pair_id: '' });
  const byT = new Map();
  for (const r of rows) {
    if (r.pj <= 0) continue;
    if (!byT.has(r.tournament_id)) byT.set(r.tournament_id, []);
    byT.get(r.tournament_id).push(r);
  }
  const out = new Map();
  for (const [id, list] of byT) {
    const sorted = [...list].sort((a, b) => comparePairRows(asRow(a), asRow(b)));
    if (sorted[0].pg <= 0) continue;
    const top = sorted.filter((p) => comparePairRows(asRow(p), asRow(sorted[0])) === 0);
    out.set(id, top.map((p) => ({ name: p.name, username: p.username ?? null })));
  }
  return out;
}

/** Campeones por torneo: cuadro y liga juntos. */
export function championsByTournament(finals = [], leagueRows = []) {
  const out = leagueChampions(leagueRows);
  for (const f of finals) {
    out.set(f.tournament_id, [
      { name: f.p1_name, username: f.p1_username ?? null },
      { name: f.p2_name, username: f.p2_username ?? null },
    ]);
  }
  return out;
}

/** Un torneo sin finalizar y sin movimiento hace STALE_DAYS días quedó abandonado. */
export function isStale(t, now = new Date()) {
  if (t.status === 'finished') return false;
  const times = [t.created_at, t.event_date, t.last_match_at]
    .filter(Boolean)
    .map((d) => new Date(d).getTime())
    .filter(Number.isFinite);
  if (times.length === 0) return false;
  return now.getTime() - Math.max(...times) > STALE_DAYS * 86400000;
}

function signupOf(t, now) {
  const s = resolveSignup(
    { signup_open: t.signup_open, signup_price: t.signup_price, signup_price_unit: t.signup_price_unit,
      signup_capacity: t.signup_capacity, signup_capacity_unit: t.signup_capacity_unit },
    { signup_open: t.group_signup_open, signup_price: t.group_signup_price, signup_price_unit: t.group_signup_price_unit,
      signup_capacity: t.group_signup_capacity, signup_capacity_unit: t.group_signup_capacity_unit },
  );
  if (!s.open || t.status === 'finished' || t.bracket) return null;
  const today = now.toISOString().slice(0, 10);
  if (t.event_date && dayOf(t.event_date) < today) return null;
  if (t.signup_closes_at && new Date(t.signup_closes_at) <= now) return null;
  const cap = capacityInPlayers({ capacity: s.capacity, unit: s.capacity_unit, format: t.format });
  // Como en la inscripción: el cupo nunca se publica en números.
  return {
    price: playerPrice({ price: s.price, unit: s.unit, online: t.signup_online, payer: t.signup_fee_payer, organizerPlan: t.owner_organizer }),
    unit: s.unit,
    closes_at: t.signup_closes_at ?? null,
    availability: availability(cap, t.used_players ?? 0),
  };
}

/**
 * @param {object[]} rows      torneos de organizerQueries[0]
 * @param {object[]} players   pares {tournament_id, player_key}
 * @param {{ isOwner: boolean, now?: Date, champions?: Map }} opts  champions de championsByTournament
 * @returns {object|null}      null si nunca organizó un torneo
 */
export function buildOrganizer(rows, players, { isOwner, now = new Date(), champions = new Map() }) {
  if (!rows?.length) return null;

  const finished = rows.filter((t) => t.status === 'finished');
  const stale    = rows.filter((t) => isStale(t, now));
  const active   = rows.filter((t) => t.status !== 'finished' && !isStale(t, now));
  const due      = finished.length + stale.length;

  const perPlayer = new Map();
  for (const p of players ?? []) perPlayer.set(p.player_key, (perPlayer.get(p.player_key) ?? 0) + 1);
  const distinct  = perPlayer.size;
  const returning = [...perPlayer.values()].filter((n) => n >= 2).length;

  const matches = rows.reduce((acc, t) =>
    acc + (t.match_count ?? 0) + countBracketPlayed(t.bracket) + countBracketPlayed(t.bracket_plata), 0);

  const formats = { liga: 0, americano: 0, copa: 0 };
  for (const t of rows) if (t.format in formats) formats[t.format] += 1;

  const since = rows
    .map((t) => new Date(t.created_at).getTime())
    .filter(Number.isFinite)
    .reduce((a, b) => Math.min(a, b), Infinity);

  const groupIds = new Set(rows.map((t) => t.group_id));

  // Las listas muestran nombres: sólo categorías públicas para un visitante.
  const visible = rows.filter((t) => isOwner || t.is_public);

  const venues = new Map();
  for (const t of visible) {
    if (!t.club_id) continue;
    const v = venues.get(t.club_id) ?? { id: t.club_id, name: t.club_name, photo_url: t.club_photo_url ?? null, torneos: 0 };
    v.torneos += 1;
    venues.set(t.club_id, v);
  }

  const card = (t) => ({
    id: t.id,
    name: t.name,
    format: t.format,
    level: t.level ?? null,
    status: t.status === 'finished' ? 'finished' : isStale(t, now) ? 'stale' : 'active',
    date: dayOf(t.event_date) ?? dayOf(t.created_at),
    group_id: t.group_id,
    group_name: t.group_name,
    club_name: t.club_name ?? null,
    role: t.role,
    champions: t.status === 'finished' ? champions.get(t.id) ?? [] : [],
  });

  const upcoming = visible
    .map((t) => ({ t, signup: signupOf(t, now) }))
    .filter((x) => x.signup)
    .sort((a, b) => String(dayOf(a.t.event_date) ?? '9999').localeCompare(String(dayOf(b.t.event_date) ?? '9999')))
    .slice(0, UPCOMING_LIMIT)
    .map(({ t, signup }) => ({ ...card(t), signup }));

  return {
    since: Number.isFinite(since) ? new Date(since).toISOString() : null,
    categorias: groupIds.size,
    torneos: rows.length,
    propios: rows.filter((t) => t.role === 'owner').length,
    coorganizados: rows.filter((t) => t.role === 'coorg').length,
    finalizados: finished.length,
    en_curso: active.length,
    abandonados: stale.length,
    // Sobre los torneos que ya debían terminar. Con menos de 3 no dice nada.
    tasa_finalizacion: due >= 3 ? Math.round((finished.length / due) * 100) : null,
    jugadores: distinct,
    jugadores_que_vuelven: returning,
    tasa_vuelven: distinct >= 5 ? Math.round((returning / distinct) * 100) : null,
    partidos: matches,
    formatos: formats,
    sedes: [...venues.values()].sort((a, b) => b.torneos - a.torneos).slice(0, VENUES_LIMIT),
    proximos: upcoming,
    historial: visible.slice(0, HISTORY_LIMIT).map(card),
    historial_total: visible.length,
  };
}
