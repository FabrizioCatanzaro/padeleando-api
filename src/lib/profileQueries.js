// Consultas que comparten el perfil público y el resumen de /api/me.
import { gamesJoin } from './games.js';
import { PAID_PLANS } from './planCatalog.js';

// Campeón por cuadro = ganó la final (winner_id es un pair_id): americano, copa y liga con playoffs.
export function championCountsQuery(sql, userId) {
  return sql`
    WITH user_players AS (
      SELECT id FROM players WHERE user_id = ${userId}
    )
    SELECT COUNT(*) FILTER (WHERE t.format = 'americano')::int AS campeon_americano,
           COUNT(*) FILTER (WHERE t.format = 'copa')::int AS campeon_copa,
           COUNT(*) FILTER (WHERE t.format = 'liga')::int AS campeon_playoffs
    FROM tournaments t
    JOIN pairs pr
      ON pr.tournament_id = t.id
      AND pr.id = (t.bracket->'final'->>'winner_id')
    WHERE t.status = 'finished'
      AND t.bracket->'final'->>'winner_id' IS NOT NULL
      AND (
        pr.p1_id IN (SELECT id FROM user_players)
        OR pr.p2_id IN (SELECT id FROM user_players)
      )
  `;
}

// Agregados por jugador de cada liga terminada; el campeón lo resuelve countLeagueTitles.
export function leagueTitleRowsQuery(sql, userId) {
  return sql`
    SELECT
      t.id                         AS tournament_id,
      (pl.user_id = ${userId})   AS mine,
      COUNT(m.id)::int             AS pj,
      COALESCE(SUM(CASE
        WHEN (m.team1_p1 = pl.id OR m.team1_p2 = pl.id) AND m.score1 > m.score2 THEN 1
        WHEN (m.team2_p1 = pl.id OR m.team2_p2 = pl.id) AND m.score2 > m.score1 THEN 1
        ELSE 0 END), 0)::int       AS pg,
      COALESCE(SUM(CASE
        WHEN (m.team1_p1 = pl.id OR m.team1_p2 = pl.id) THEN gm.g1 - gm.g2
        ELSE gm.g2 - gm.g1 END), 0)::int AS diff,
      COALESCE(SUM(CASE
        WHEN (m.team1_p1 = pl.id OR m.team1_p2 = pl.id) THEN gm.g1
        ELSE gm.g2 END), 0)::int AS gf,
      -- Puntos de la tabla: la derrota por W.O. no suma.
      COALESCE(SUM(CASE
        WHEN (m.team1_p1 = pl.id OR m.team1_p2 = pl.id) AND m.score1 > m.score2 THEN t.points_win
        WHEN (m.team2_p1 = pl.id OR m.team2_p2 = pl.id) AND m.score2 > m.score1 THEN t.points_win
        WHEN m.id IS NOT NULL AND NOT m.walkover THEN t.points_loss
        ELSE 0 END), 0)::int AS pts
    FROM tournaments t
    JOIN tournament_players tp ON tp.tournament_id = t.id
    JOIN players pl            ON pl.id = tp.player_id
    LEFT JOIN matches m ON m.tournament_id = t.id
      AND m.score1 <> m.score2
      AND (m.team1_p1 = pl.id OR m.team1_p2 = pl.id
        OR m.team2_p1 = pl.id OR m.team2_p2 = pl.id)
    ${gamesJoin(sql)}
    WHERE t.status = 'finished'
      AND t.format = 'liga'
      AND t.bracket IS NULL
      AND EXISTS (
        SELECT 1 FROM tournament_players tp2
        JOIN players p2 ON p2.id = tp2.player_id
        WHERE tp2.tournament_id = t.id AND p2.user_id = ${userId}
      )
    GROUP BY t.id, pl.id
  `;
}

// Partidos de la tabla matches del usuario, del más nuevo al más viejo, con
// lo justo para listarlos. `limit` null = todos (LIMIT NULL en Postgres).
export function matchListQuery(sql, { ownerId, viewerId, isOwner, limit = null }) {
  return sql`
      SELECT
        m.id,
        m.played_at,
        m.score1,
        m.score2,
        m.sets,
        m.sets_format,
        t.id   AS tournament_id,
        t.group_id,
        t.name AS tournament_name,
        t.format AS tournament_format,
        g.name AS group_name,
        -- Una categoría privada no publica el nombre ni el enlace de sus jornadas.
        COALESCE(
          g.is_public
          OR ${isOwner}::boolean
          OR g.user_id = ${viewerId}::text
          OR EXISTS (SELECT 1 FROM group_collaborators gc
                     WHERE gc.group_id = g.id AND gc.user_id = ${viewerId}::text)
          OR EXISTS (SELECT 1 FROM players vp
                     JOIN tournament_players vtp ON vtp.player_id = vp.id
                     WHERE vp.user_id = ${viewerId}::text AND vtp.tournament_id = t.id),
          false
        ) AS visible,
        CASE
          WHEN m.score1 > m.score2 AND (m.team1_p1 = p.id OR m.team1_p2 = p.id) THEN 'win'
          WHEN m.score2 > m.score1 AND (m.team2_p1 = p.id OR m.team2_p2 = p.id) THEN 'win'
          WHEN m.score1 = m.score2 THEN 'draw'
          ELSE 'loss'
        END AS result,
        CASE
          WHEN m.team1_p1 = p.id OR m.team1_p2 = p.id THEN m.score1
          ELSE m.score2
        END AS my_score,
        CASE
          WHEN m.team1_p1 = p.id OR m.team1_p2 = p.id THEN m.score2
          ELSE m.score1
        END AS opp_score,
        CASE
          WHEN m.team1_p1 = p.id THEN COALESCE(u1b.name, pb.name)
          WHEN m.team1_p2 = p.id THEN COALESCE(u1a.name, pa.name)
          WHEN m.team2_p1 = p.id THEN COALESCE(u2b.name, pd.name)
          WHEN m.team2_p2 = p.id THEN COALESCE(u2a.name, pc.name)
        END AS partner_name,
        CASE
          WHEN m.team1_p1 = p.id THEN COALESCE(pb.user_id, pb.id)
          WHEN m.team1_p2 = p.id THEN COALESCE(pa.user_id, pa.id)
          WHEN m.team2_p1 = p.id THEN COALESCE(pd.user_id, pd.id)
          WHEN m.team2_p2 = p.id THEN COALESCE(pc.user_id, pc.id)
        END AS partner_key,
        CASE
          WHEN m.team1_p1 = p.id OR m.team1_p2 = p.id THEN COALESCE(pc.user_id, pc.id)
          ELSE COALESCE(pa.user_id, pa.id)
        END AS opp1_key,
        CASE
          WHEN m.team1_p1 = p.id OR m.team1_p2 = p.id THEN COALESCE(pd.user_id, pd.id)
          ELSE COALESCE(pb.user_id, pb.id)
        END AS opp2_key,
        CASE
          WHEN m.team1_p1 = p.id OR m.team1_p2 = p.id THEN COALESCE(u2a.name, pc.name)
          ELSE COALESCE(u1a.name, pa.name)
        END AS opp1_name,
        CASE
          WHEN m.team1_p1 = p.id OR m.team1_p2 = p.id THEN COALESCE(u2b.name, pd.name)
          ELSE COALESCE(u1b.name, pb.name)
        END AS opp2_name
      FROM players p
      JOIN matches m ON m.score1 <> m.score2 AND NOT m.walkover
        AND (m.team1_p1 = p.id OR m.team1_p2 = p.id
          OR m.team2_p1 = p.id OR m.team2_p2 = p.id)
      JOIN tournaments t ON t.id = m.tournament_id
      JOIN groups g ON g.id = t.group_id
      JOIN players pa ON pa.id = m.team1_p1 LEFT JOIN users u1a ON u1a.id = pa.user_id
      JOIN players pb ON pb.id = m.team1_p2 LEFT JOIN users u1b ON u1b.id = pb.user_id
      JOIN players pc ON pc.id = m.team2_p1 LEFT JOIN users u2a ON u2a.id = pc.user_id
      JOIN players pd ON pd.id = m.team2_p2 LEFT JOIN users u2b ON u2b.id = pd.user_id
      WHERE p.user_id = ${ownerId}
      ORDER BY m.played_at DESC, m.created_at DESC
      LIMIT ${limit}
    `;
}

// Torneos con cuadro (americano, copa, liga con playoffs) donde jugó el usuario.
export function bracketRowsQuery(sql, { ownerId, viewerId, isOwner }) {
  return sql`
      SELECT
        t.id        AS tournament_id,
        t.group_id,
        t.name      AS tournament_name,
        t.format    AS tournament_format,
        t.status    AS tournament_status,
        g.name      AS group_name,
        t.club_id,
        COALESCE(t.event_date, t.created_at::date)::text AS day,
        t.bracket,
        t.bracket_plata,
        COALESCE(
          g.is_public
          OR ${isOwner}::boolean
          OR g.user_id = ${viewerId}::text
          OR EXISTS (SELECT 1 FROM group_collaborators gc
                     WHERE gc.group_id = g.id AND gc.user_id = ${viewerId}::text)
          OR EXISTS (SELECT 1 FROM players vp
                     JOIN tournament_players vtp ON vtp.player_id = vp.id
                     WHERE vp.user_id = ${viewerId}::text AND vtp.tournament_id = t.id),
          false
        ) AS visible,
        (SELECT json_agg(json_build_object(
            'id',       pr.id,
            'mine',     COALESCE(p1.user_id = ${ownerId} OR p2.user_id = ${ownerId}, false),
            'my_index', CASE WHEN p1.user_id = ${ownerId} THEN 0
                             WHEN p2.user_id = ${ownerId} THEN 1 END,
            'names',    json_build_array(COALESCE(u1.name, p1.name), COALESCE(u2.name, p2.name)),
            'keys',     json_build_array(COALESCE(p1.user_id, p1.id), COALESCE(p2.user_id, p2.id))
          ))
         FROM pairs pr
         JOIN players p1 ON p1.id = pr.p1_id LEFT JOIN users u1 ON u1.id = p1.user_id
         JOIN players p2 ON p2.id = pr.p2_id LEFT JOIN users u2 ON u2.id = p2.user_id
         WHERE pr.tournament_id = t.id) AS pairs
      FROM tournaments t
      JOIN groups g ON g.id = t.group_id
      WHERE t.bracket IS NOT NULL
        AND EXISTS (
          SELECT 1 FROM pairs pr
          JOIN players p ON p.id = pr.p1_id OR p.id = pr.p2_id
          WHERE pr.tournament_id = t.id AND p.user_id = ${ownerId}
        )
    `;
}

// Amistosos confirmados del usuario: se suman como los partidos del cuadro.
export function friendlyRowsQuery(sql, ownerId) {
  return sql`
      SELECT fm.id, fm.date::text AS day, fm.visibility, fm.score1, fm.score2, fm.sets_format, fm.sets, fm.club_id,
             c.name AS club_name, c.location_name AS club_location, c.photo_url AS club_photo,
             json_agg(json_build_object(
               'team', p.team, 'position', p.position, 'user_id', p.user_id,
               'name', COALESCE(u.name, p.guest_name), 'username', u.username, 'avatar_url', u.avatar_url
             ) ORDER BY p.team, p.position) AS players
      FROM friendly_matches fm
      JOIN clubs c ON c.id = fm.club_id
      JOIN friendly_match_players p ON p.match_id = fm.id
      LEFT JOIN users u ON u.id = p.user_id
      WHERE fm.status = 'confirmado'
        AND EXISTS (SELECT 1 FROM friendly_match_players mp WHERE mp.match_id = fm.id AND mp.user_id = ${ownerId})
      GROUP BY fm.id, c.name, c.location_name, c.photo_url
      ORDER BY fm.date DESC
    `;
}

// Primer y último día jugado en cada torneo: alimenta "primer torneo" y
// "último torneo" del perfil. Un torneo cuenta si el usuario jugó un partido,
// si tiene cuadro o si está finalizado.
export function tournamentSpanQuery(sql, { ownerId, isOwner }) {
  return sql`
    SELECT t.id, t.name, t.group_id,
           (g.is_public OR ${isOwner}::boolean) AS visible,
           COALESCE(MIN(m.played_at), t.event_date, t.created_at::date)::text AS first_day,
           COALESCE(MAX(m.played_at), t.event_date, t.created_at::date)::text AS last_day
    FROM players p
    JOIN tournament_players tp ON tp.player_id = p.id
    JOIN tournaments t ON t.id = tp.tournament_id
    JOIN groups g ON g.id = t.group_id
    LEFT JOIN matches m ON m.tournament_id = t.id
      AND m.score1 <> m.score2 AND NOT m.walkover
      AND (m.team1_p1 = p.id OR m.team1_p2 = p.id OR m.team2_p1 = p.id OR m.team2_p2 = p.id)
    WHERE p.user_id = ${ownerId}
    GROUP BY t.id, t.name, t.group_id, g.is_public, t.event_date, t.created_at
    HAVING COUNT(m.id) > 0 OR bool_or(t.status = 'finished' OR t.bracket IS NOT NULL)
  `;
}

// Con quién y contra quién jugó cada partido de la tabla matches (Jugador+).
// Una persona es su usuario si tiene cuenta; si no, su ficha de la categoría.
export function matchPeopleQuery(sql, ownerId) {
  return sql`
    SELECT
      CASE WHEN side.t1 THEN m.score1 > m.score2 ELSE m.score2 > m.score1 END AS won,
      t.format AS tournament_format,
      COALESCE(pt.user_id, pt.id) AS partner_key, COALESCE(upt.name, pt.name) AS partner_name, upt.username AS partner_username,
      COALESCE(o1.user_id, o1.id) AS opp1_key, COALESCE(uo1.name, o1.name) AS opp1_name, uo1.username AS opp1_username,
      COALESCE(o2.user_id, o2.id) AS opp2_key, COALESCE(uo2.name, o2.name) AS opp2_name, uo2.username AS opp2_username
    FROM players p
    JOIN matches m ON m.score1 <> m.score2 AND NOT m.walkover
      AND (m.team1_p1 = p.id OR m.team1_p2 = p.id OR m.team2_p1 = p.id OR m.team2_p2 = p.id)
    JOIN tournaments t ON t.id = m.tournament_id
    CROSS JOIN LATERAL (SELECT (m.team1_p1 = p.id OR m.team1_p2 = p.id) AS t1) side
    JOIN players pt ON pt.id = CASE WHEN m.team1_p1 = p.id THEN m.team1_p2 WHEN m.team1_p2 = p.id THEN m.team1_p1
                                    WHEN m.team2_p1 = p.id THEN m.team2_p2 ELSE m.team2_p1 END
    LEFT JOIN users upt ON upt.id = pt.user_id
    JOIN players o1 ON o1.id = CASE WHEN side.t1 THEN m.team2_p1 ELSE m.team1_p1 END
    LEFT JOIN users uo1 ON uo1.id = o1.user_id
    JOIN players o2 ON o2.id = CASE WHEN side.t1 THEN m.team2_p2 ELSE m.team1_p2 END
    LEFT JOIN users uo2 ON uo2.id = o2.user_id
    WHERE p.user_id = ${ownerId}
  `;
}

// Partidos jugados de un usuario: tabla de partidos, cuadros y amistosos confirmados. Se suman con sumPlayed.
export function playedRowsQueries(sql, userId) {
  return [
    sql`
        SELECT
          COUNT(m.id)::int AS partidos,
          COALESCE(SUM(CASE
            WHEN m.score1 > m.score2 AND (m.team1_p1 = p.id OR m.team1_p2 = p.id) THEN 1
            WHEN m.score2 > m.score1 AND (m.team2_p1 = p.id OR m.team2_p2 = p.id) THEN 1
            ELSE 0 END), 0)::int AS victorias
        FROM players p
        JOIN tournament_players tp ON tp.player_id = p.id
        LEFT JOIN matches m ON m.tournament_id = tp.tournament_id
          AND m.score1 <> m.score2 AND NOT m.walkover
          AND (m.team1_p1 = p.id OR m.team1_p2 = p.id
            OR m.team2_p1 = p.id OR m.team2_p2 = p.id)
        WHERE p.user_id = ${userId}
      `,
    sql`
        SELECT
          t.bracket,
          t.bracket_plata,
          (SELECT json_agg(json_build_object(
              'id',       pr.id,
              'user_ids', json_build_array(p1.user_id, p2.user_id)))
           FROM pairs pr
           JOIN players p1 ON p1.id = pr.p1_id
           JOIN players p2 ON p2.id = pr.p2_id
           WHERE pr.tournament_id = t.id) AS pairs
        FROM tournaments t
        WHERE t.bracket IS NOT NULL
          AND EXISTS (
            SELECT 1 FROM pairs pr
            JOIN players p ON p.id = pr.p1_id OR p.id = pr.p2_id
            WHERE pr.tournament_id = t.id AND p.user_id = ${userId}
          )
      `,
    sql`
        SELECT
          COUNT(*)::int AS partidos,
          COUNT(*) FILTER (WHERE (p.team = 1 AND fm.score1 > fm.score2) OR (p.team = 2 AND fm.score2 > fm.score1))::int AS victorias
        FROM friendly_matches fm
        JOIN friendly_match_players p ON p.match_id = fm.id
        WHERE fm.status = 'confirmado' AND p.user_id = ${userId}
      `,
  ];
}

/** Todos los partidos de torneo del usuario, sin W.O., del más nuevo al más viejo. */
export function matchResultsQuery(sql, userId) {
  return sql`
    SELECT
      m.played_at,
      m.sets,
      m.sets_format,
      CASE WHEN m.team1_p1 = p.id OR m.team1_p2 = p.id THEN m.score1 ELSE m.score2 END AS my_score,
      CASE WHEN m.team1_p1 = p.id OR m.team1_p2 = p.id THEN m.score2 ELSE m.score1 END AS opp_score,
      (m.team1_p1 = p.id OR m.team1_p2 = p.id) AS is_team1,
      t.club_id,
      COALESCE(partner.user_id, partner.id) AS partner_key,
      CASE
        WHEN m.score1 > m.score2 AND (m.team1_p1 = p.id OR m.team1_p2 = p.id) THEN true
        WHEN m.score2 > m.score1 AND (m.team2_p1 = p.id OR m.team2_p2 = p.id) THEN true
        ELSE false
      END AS won
    FROM players p
    JOIN matches m ON m.score1 <> m.score2 AND NOT m.walkover
      AND (m.team1_p1 = p.id OR m.team1_p2 = p.id
        OR m.team2_p1 = p.id OR m.team2_p2 = p.id)
    JOIN tournaments t ON t.id = m.tournament_id
    LEFT JOIN players partner ON partner.id = CASE
      WHEN m.team1_p1 = p.id THEN m.team1_p2 WHEN m.team1_p2 = p.id THEN m.team1_p1
      WHEN m.team2_p1 = p.id THEN m.team2_p2 ELSE m.team2_p1 END
    WHERE p.user_id = ${userId}
    ORDER BY m.played_at DESC, m.created_at DESC
  `;
}

/** Primer plan comprado de `u`: ni pruebas, ni planes regalados, ni pagos sin terminar. */
export const planSinceSql = (sql) => sql`(
  SELECT MIN(s.starts_at) FROM subscriptions s
  WHERE s.user_id = u.id AND s.plan = ANY(${PAID_PLANS}) AND s.status <> 'pending'
    AND s.billing_period <> 'trial'
    AND (s.mp_preapproval_id IS NOT NULL OR s.plan = 'club'))`;
