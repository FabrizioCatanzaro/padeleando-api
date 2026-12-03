// Perfil de organizador: lo que hizo una persona como dueña o coorganizadora
// de categorías. Sirve para que un jugador sepa si puede confiar en sus torneos.
// Las consultas viven en organizerQueries; el armado es puro y tiene tests
// (test/organizerProfile.test.js).
import { countBracketPlayed } from './profileStats.js';
import { resolveSignup } from './signup.js';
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
  ];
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
    price: s.price, unit: s.unit,
    closes_at: t.signup_closes_at ?? null,
    availability: availability(cap, t.used_players ?? 0),
  };
}

/**
 * @param {object[]} rows      torneos de organizerQueries[0]
 * @param {object[]} players   pares {tournament_id, player_key}
 * @param {{ isOwner: boolean, now?: Date }} opts
 * @returns {object|null}      null si nunca organizó un torneo
 */
export function buildOrganizer(rows, players, { isOwner, now = new Date() }) {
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
