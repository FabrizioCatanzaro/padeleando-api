import { Router } from 'express';
import { getDb }  from '../db.js';
import { resolveSignup } from '../lib/signup.js';
import { hasStarted, publicSignup, countUsedPlayers, viewerSeed } from '../lib/registrations.js';
import { optionalAuth } from '../middleware/auth.js';
import { PLAYER_PLANS, ORGANIZER_PLANS } from '../lib/planCatalog.js';
import { normalizeLive } from '../lib/live.js';
 
const router = Router();

const onlineOnlyIfConnected = (signup, connected) => ({ ...signup, online: signup.online && connected === true });
 
// GET /api/readonly/:tournamentId  — endpoint público sin autenticación
router.get('/:tournamentId', optionalAuth, async (req, res, next) => {
  try {
    const sql = getDb();
    const { tournamentId } = req.params;
    const viewerId = req.user?.id ?? null;

    // Todo sale en una sola ronda: cada consulta es un viaje a São Paulo.
    const [[tournament], pairs, matches, scheduled, fechas, tpPlayers, prizesTodos, used, viewer] = await Promise.all([sql`
      SELECT t.*, u.username AS owner_username,
             u.name          AS owner_name,
             u.avatar_url    AS owner_avatar_url,
             json_build_object('whatsapp', CASE WHEN u.whatsapp_public THEN u.whatsapp END, 'instagram', u.instagram) AS owner_profile,
             (u.mp_connected_at IS NOT NULL) AS owner_mp_connected,
             g.name          AS group_name,
             -- La vista de espectador pedía esto en una segunda llamada a
             -- /groups/:id/meta que sólo podía salir cuando ya había respondido
             -- ésta. Al llegar tarde, la píldora de la categoría se insertaba
             -- sobre el título y empujaba la página 39 px (0,25 de CLS).
             g.emojis        AS group_emojis,
             g.is_public     AS group_is_public,
             (EXISTS (
               SELECT 1 FROM subscriptions s
               WHERE s.user_id = g.user_id AND s.plan = ANY(${ORGANIZER_PLANS}) AND s.status = 'active'
             )) AS group_owner_is_premium,
             c.name          AS club_name,
             c.photo_url     AS club_photo_url,
             (SELECT ph.url FROM tournament_photos ph WHERE ph.tournament_id = t.id AND ph.is_cover ORDER BY ph.created_at DESC LIMIT 1) AS cover_url,
             c.location_name AS club_location_name,
             c.courts        AS club_courts,
             (SELECT COALESCE(json_agg(json_build_object('id', cc.id, 'name', cc.name) ORDER BY cc.sort_order, cc.created_at), '[]'::json)
              FROM club_courts cc WHERE cc.club_id = t.club_id AND cc.active) AS club_court_list,
             -- Inscripción: lo de la jornada pisa lo de la categoría, campo por campo.
             g.signup_open       AS group_signup_open,
             g.signup_price      AS group_signup_price,
             g.signup_price_unit AS group_signup_price_unit,
             g.signup_contacts   AS group_signup_contacts,
             g.level             AS group_level,
             g.signup_capacity      AS group_signup_capacity,
             g.signup_capacity_unit AS group_signup_capacity_unit,
             g.signup_closes_at     AS group_signup_closes_at,
             g.rules                AS group_rules
      FROM   tournaments t
      JOIN   groups g ON g.id = t.group_id
      JOIN   users  u ON u.id = g.user_id
      LEFT   JOIN clubs c ON c.id = t.club_id
      WHERE  t.id = ${tournamentId}
    `,
    sql`SELECT * FROM pairs WHERE tournament_id = ${tournamentId} ORDER BY id`,
    sql`
      SELECT * FROM matches
      WHERE tournament_id = ${tournamentId}
      ORDER BY created_at DESC
    `,
    // El fixture es lo que el espectador viene a mirar antes de que empiece.
    sql`
      SELECT *, scheduled_date::text AS scheduled_date
      FROM scheduled_matches
      WHERE tournament_id = ${tournamentId}
      ORDER BY scheduled_at NULLS LAST, round NULLS LAST, position, created_at
    `,
    sql`
      SELECT id, tournament_id, number, start_date::text AS start_date, end_date::text AS end_date, created_at
      FROM tournament_fechas WHERE tournament_id = ${tournamentId} ORDER BY number
    `,
    sql`
      SELECT p.id, p.name, u.name AS linked_name, u.username AS linked_username, u.avatar_url AS linked_avatar_url, u.category AS linked_category,
             (s.id IS NOT NULL) AS is_premium
      FROM   players p
      INNER JOIN tournament_players tp ON tp.player_id = p.id AND tp.tournament_id = ${tournamentId}
      LEFT  JOIN users u ON u.id = p.user_id
      LEFT  JOIN subscriptions s ON s.user_id = u.id AND s.status = 'active' AND s.plan = ANY(${PLAYER_PLANS})
    `,
    sql`
      SELECT id, kind, cup, place, title, description, winner_pair_id, winner_player_id, position
      FROM tournament_prizes WHERE tournament_id = ${tournamentId} ORDER BY position, created_at`,
    countUsedPlayers(sql, tournamentId),
    viewerId ? viewerSeed(sql, tournamentId, viewerId) : null,
    ]);
    if (!tournament) return res.status(404).json({ error: 'Torneo no encontrado' });
    // Con sesión la respuesta lleva al que mira: no se comparte en caché.
    res.vary('Cookie');
    if (viewer) res.set('Cache-Control', 'private, no-cache');

    // Backward-compat: also include any players from matches/pairs not in tournament_players
    const tpIds = new Set(tpPlayers.map((p) => p.id));
    const extraIds = [
      ...new Set([
        ...pairs.flatMap((p) => [p.p1_id, p.p2_id]),
        ...matches.flatMap((m) => [m.team1_p1, m.team1_p2, m.team2_p1, m.team2_p2]),
        ...scheduled.flatMap((m) => [m.team1_p1, m.team1_p2, m.team2_p1, m.team2_p2]),
      ]),
    ].filter((id) => id && !tpIds.has(id));

    const extraPlayers = extraIds.length
      ? await sql`
          SELECT p.id, p.name, u.name AS linked_name, u.username AS linked_username, u.avatar_url AS linked_avatar_url, u.category AS linked_category,
                 (s.id IS NOT NULL) AS is_premium
          FROM   players p
          LEFT   JOIN users u ON u.id = p.user_id
          LEFT   JOIN subscriptions s ON s.user_id = u.id AND s.status = 'active' AND s.plan = ANY(${PLAYER_PLANS})
          WHERE  p.id = ANY(${extraIds})
        `
      : [];

    const players = [
      ...tpPlayers.map((p) => ({ ...p, removed: false })),
      ...extraPlayers.map((p) => ({ ...p, removed: true })),
    ];
 
    // En la liga por fechas, armar una fecha publica el fixture.
    const rosterHidden = !hasStarted(tournament, matches.length) && fechas.length === 0;

    // La copa suma sus opciones, la copa de plata y los premios. Nunca WhatsApp ni disponibilidad.
    const copa = tournament.format === 'copa' ? {
      copa_config:   tournament.copa_config ?? null,
      bracket_plata: tournament.bracket_plata ?? null,
      prizes: prizesTodos,
    } : {};

    res.json({
      id:             tournament.id,
      name:           tournament.name,
      mode:           tournament.mode,
      format:         tournament.format,
      status:         tournament.status,
      live_match:     tournament.live_match == null ? null : normalizeLive(tournament.live_match),
      group_id:       tournament.group_id,
      group_name:     tournament.group_name ?? null,
      // Presentación de la categoría: antes venía de una segunda llamada a
      // /groups/:id/meta encadenada detrás de ésta.
      group_emojis:           tournament.group_emojis ?? [],
      group_is_public:        tournament.group_is_public ?? true,
      group_owner_is_premium: tournament.group_owner_is_premium ?? false,
      owner_username: tournament.owner_username,
      owner_name:     tournament.owner_name ?? null,
      owner_avatar_url: tournament.owner_avatar_url ?? null,
      created_at:     tournament.created_at,
      event_date:          tournament.event_date ?? null,
      event_time:          tournament.event_time ?? null,
      club_id:             tournament.club_id ?? null,
      club_name:           tournament.club_name ?? null,
      club_photo_url:      tournament.club_photo_url ?? null,
      club_location_name:  tournament.club_location_name ?? null,
      // Las canchas mandan sobre number_of_courts, que es una copia vieja del club.
      club_courts:         tournament.club_courts ?? null,
      club_court_list:     tournament.club_court_list ?? [],
      bracket:        tournament.bracket ?? null,
      liga_mode:      tournament.liga_mode ?? 'jornada',
      allow_rematch:  tournament.allow_rematch ?? false,
      winner_format:  tournament.winner_format ?? 'tabla',
      playoff_size:   tournament.playoff_size ?? null,
      points_win:     tournament.points_win ?? 3,
      points_loss:    tournament.points_loss ?? 0,
      flyer_url:      tournament.flyer_url ?? null,
      cover_url:      tournament.cover_url ?? null,
      // Ya resuelto: al espectador no le sirve saber de dónde salió cada campo.
      signup: publicSignup(onlineOnlyIfConnected(resolveSignup(tournament, {
        signup_open:       tournament.group_signup_open,
        signup_price:      tournament.group_signup_price,
        signup_price_unit: tournament.group_signup_price_unit,
        signup_contacts:   tournament.group_signup_contacts,
        level:             tournament.group_level,
        signup_capacity:      tournament.group_signup_capacity,
        signup_capacity_unit: tournament.group_signup_capacity_unit,
        signup_closes_at:     tournament.group_signup_closes_at,
        rules:                tournament.group_rules,
      }, tournament.owner_profile), tournament.owner_mp_connected), {
        format: tournament.format, used, organizerPlan: tournament.group_owner_is_premium,
      }),
      // El plantel queda oculto hasta que empieza el torneo (Fabri, 2026-11-09).
      players:           rosterHidden ? [] : players,
      pairs:             rosterHidden ? [] : pairs,
      matches,
      scheduled_matches: rosterHidden ? [] : scheduled,
      fechas,
      roster_hidden:     rosterHidden,
      ...copa,
      ...(viewer ? { viewer } : {}),
    });
  } catch (err) { next(err); }
});
 
export default router;
