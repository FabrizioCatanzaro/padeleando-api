// Games de un partido. A 3 sets, score1/score2 son sets ganados: los games salen de los parciales.
// Espejo de src/utils/games.js del front.
const n = (v) => Number(v) || 0;

/** [games del equipo 1, games del equipo 2]. */
export function gamesDe(m) {
  const sets = Array.isArray(m?.sets) ? m.sets : [];
  if (m?.sets_format === 3 && sets.length > 0) {
    return sets.reduce(([a, b], s) => [a + n(s.s1), b + n(s.s2)], [0, 0]);
  }
  return [n(m?.score1), n(m?.score2)];
}

/** Lo mismo para un partido del perfil: [games propios, games del rival]. */
export function gamesPropios(m) {
  const [a, b] = gamesDe({ sets_format: m.sets_format, sets: m.sets, score1: m.my_score, score2: m.opp_score });
  const porSets = m.sets_format === 3 && Array.isArray(m.sets) && m.sets.length > 0;
  return porSets && m.is_team1 === false ? [b, a] : [a, b];
}

/** Se definió por un solo game de diferencia (o menos, a 3 sets). */
export const esAjustado = (m) => {
  const [a, b] = gamesPropios(m);
  return Math.abs(a - b) <= 1;
};

/** Para una consulta con `matches m`: agrega `gm.g1` y `gm.g2`, los games de cada equipo. */
export const gamesJoin = (sql) => sql`
  LEFT JOIN LATERAL (
    SELECT COALESCE(SUM((s->>'s1')::int), m.score1)::int AS g1, COALESCE(SUM((s->>'s2')::int), m.score2)::int AS g2
    FROM jsonb_array_elements(CASE WHEN m.sets_format = 3 AND jsonb_typeof(m.sets) = 'array' THEN m.sets ELSE '[]'::jsonb END) s
  ) gm ON true`;
