// Logros del usuario logueado: carga su historial en una tanda y avisa los nuevos.
import { buildAchievements, bracketTitles } from './achievements.js';
import { arNow } from './friendlies.js';
import { organizerQueries } from './organizerProfile.js';
import {
  bracketRowsQuery, friendlyRowsQuery, leagueTitleRowsQuery, matchResultsQuery, planSinceSql, tournamentSpanQuery,
} from './profileQueries.js';
import { expandBracketMatches, expandFriendlyMatches, leagueTitleIds, timeline } from './profileStats.js';

export async function loadAchievements(sql, userId) {
  const [organized, organizedPlayers] = organizerQueries(sql, userId);
  const [[user], results, bracketRows, leagueRows, friendlyRows, tournaments, organizedRows, organizedPlayerRows, known] = await Promise.all([
    sql`SELECT ${planSinceSql(sql)} AS plan_since FROM users u WHERE u.id = ${userId}`,
    matchResultsQuery(sql, userId),
    bracketRowsQuery(sql, { ownerId: userId, viewerId: userId, isOwner: true }),
    leagueTitleRowsQuery(sql, userId),
    friendlyRowsQuery(sql, userId),
    tournamentSpanQuery(sql, { ownerId: userId, isOwner: true }),
    organized,
    organizedPlayers,
    sql`SELECT key FROM user_achievements WHERE user_id = ${userId}`,
  ]);
  const achievements = buildAchievements({
    matches: timeline(results, expandBracketMatches(bracketRows), expandFriendlyMatches(friendlyRows, userId, userId)).reverse(),
    titles: [...bracketTitles(bracketRows), ...leagueTitleIds(leagueRows).map((id) => ({ tournament_id: id, format: 'liga', day: null }))],
    tournaments,
    organized: organizedRows,
    organizedPlayers: organizedPlayerRows,
    planSince: user?.plan_since,
    isOwner: true,
    today: arNow().date,
  });
  return { achievements, known: known.map((r) => r.key) };
}

/** Claves conseguidas que todavía no se avisaron. */
export function newKeys(achievements, known) {
  const seen = new Set(known);
  return achievements.items.filter((i) => i.earned && !seen.has(i.key)).map((i) => i.key);
}

/** Un solo aviso por tanda; `first` marca el del historial previo. Dos pestañas a la vez no lo duplican. */
export async function notifyAchievements(sql, userId, achievements, known) {
  const keys = newKeys(achievements, known);
  if (!keys.length) return [];
  const first = known.length === 0 && keys.length > 1;
  const rows = await sql`
    WITH ins AS (
      INSERT INTO user_achievements (user_id, key)
      SELECT ${userId}, k FROM unnest(${keys}::text[]) k
      ON CONFLICT DO NOTHING
      RETURNING key
    ), n AS (
      INSERT INTO notifications (id, user_id, type, body)
      SELECT substr(md5(random()::text || ${userId}), 1, 7), ${userId}, 'achievement_unlocked',
             json_build_object('keys', json_agg(key ORDER BY array_position(${keys}::text[], key)), 'first', ${first}::boolean)::text
      FROM ins
      HAVING COUNT(*) > 0
      RETURNING 1
    )
    SELECT key FROM ins
  `;
  return rows.map((r) => r.key);
}
