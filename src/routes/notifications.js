import { Router } from 'express';
import { getDb } from '../db.js';
import { requireAuth } from '../middleware/auth.js';
import { PLAYER_PLANS } from '../lib/planCatalog.js';

const router = Router();

// GET /api/notifications — lista paginada con datos enriquecidos
router.get('/', requireAuth, async (req, res, next) => {
  try {
    const sql    = getDb();
    const limit  = Math.min(parseInt(req.query.limit  ?? '30'), 100);
    const offset = parseInt(req.query.offset ?? '0');

    const notifications = await sql`
      SELECT
        n.id, n.type, n.read, n.created_at, n.entity_id,
        n.title, n.body,
        a.id         AS actor_id,
        a.name       AS actor_name,
        a.username   AS actor_username,
        a.avatar_url AS actor_avatar_url,
        -- Para club_claim: si el actor es admin, la UI oculta su avatar y nombre
        COALESCE(a.role = 'admin', false) AS actor_is_admin,
        CASE WHEN a.id IS NOT NULL THEN EXISTS(
          SELECT 1 FROM subscriptions s
          WHERE s.user_id = a.id AND s.plan = ANY(${PLAYER_PLANS}) AND s.status = 'active'
            AND (s.ends_at IS NULL OR s.ends_at > NOW())
        ) ELSE false END AS actor_is_premium,
        CASE WHEN n.type = 'follow' THEN
          EXISTS(SELECT 1 FROM user_follows WHERE follower_id = ${req.user.id} AND following_id = a.id)
        ELSE false END AS is_following_back,
        pi.status  AS invitation_status,
        COALESCE(g.id, gci.id, got.id, gor.id, gpu.id, gnt.id, gtr.id, gtour.id)     AS group_id,
        COALESCE(g.name, gci.name, got.name, gor.name, gpu.name, gnt.name, gtr.name, gtour.name) AS group_name,
        p.name     AS player_name,
        tjr.status        AS request_status,
        rp.name           AS requested_player_name,
        COALESCE(tour.id, tnt.id, ttr.id)     AS tournament_id,
        COALESCE(tour.name, tnt.name, ttr.name) AS tournament_name,
        tr.kind          AS registration_kind,
        tr.reject_reason AS registration_reason,
        ci.status  AS collab_status,
        ot.status  AS transfer_status,
        csi.status  AS staff_invite_status,
        csi.club_id AS staff_club_id,
        fm.date       AS friendly_date,
        fm.start_time AS friendly_time,
        fc.name       AS friendly_club_name
      FROM notifications n
      LEFT JOIN users a ON a.id = n.actor_id
      LEFT JOIN player_invitations pi ON n.type = 'invitation' AND pi.id = n.entity_id
      LEFT JOIN groups g ON g.id = pi.group_id
      LEFT JOIN players p ON p.id = pi.player_id
      LEFT JOIN tournament_join_requests tjr ON n.type = 'join_request' AND tjr.id = n.entity_id
      LEFT JOIN players rp ON rp.id = tjr.requested_player_id
      LEFT JOIN tournaments tour ON tour.id = tjr.tournament_id
      LEFT JOIN groups gtour ON gtour.id = tour.group_id
      LEFT JOIN collaborator_invitations ci ON n.type = 'collab_invite' AND ci.id = n.entity_id
      LEFT JOIN groups gci ON gci.id = ci.group_id
      LEFT JOIN club_staff_invitations csi ON n.type = 'club_staff_invite' AND csi.id = n.entity_id
      LEFT JOIN ownership_transfers ot ON n.type = 'ownership_transfer' AND ot.id = n.entity_id
      LEFT JOIN groups got ON got.id = ot.group_id
      LEFT JOIN groups gor ON n.type = 'ownership_received' AND gor.id = n.entity_id
      LEFT JOIN groups gpu ON n.type = 'player_unlinked'    AND gpu.id = n.entity_id
      LEFT JOIN tournaments tnt ON n.type IN ('new_tournament', 'club_tournament_signup', 'join_request_decided', 'match_scheduled') AND tnt.id = n.entity_id
      LEFT JOIN groups gnt ON gnt.id = tnt.group_id
      LEFT JOIN tournament_registrations tr
             ON n.type IN ('registration_received', 'registration_decided', 'registration_partner', 'registration_refund_failed') AND tr.id = n.entity_id
      LEFT JOIN tournaments ttr ON ttr.id = tr.tournament_id
      LEFT JOIN groups gtr ON gtr.id = ttr.group_id
      LEFT JOIN friendly_matches fm ON n.type LIKE 'friendly\_%' AND fm.id = n.entity_id
      LEFT JOIN clubs fc ON fc.id = fm.club_id
      WHERE n.user_id = ${req.user.id}
      ORDER BY n.created_at DESC
      LIMIT ${limit} OFFSET ${offset}
    `;
    res.json(notifications);
  } catch (err) { next(err); }
});

// GET /api/notifications/count — no leídas + la última, en una sola consulta.
router.get('/count', requireAuth, async (req, res, next) => {
  try {
    const sql = getDb();
    const [row] = await sql`
      WITH today AS (SELECT (NOW() AT TIME ZONE 'America/Argentina/Buenos_Aires')::date AS d),
      cand AS (
        SELECT fm.id, fm.date, fm.status, p.team, pr.team AS pr_team, pr.created_at AS pr_at,
               NOT EXISTS (SELECT 1 FROM friendly_match_players f
                           WHERE f.match_id = fm.id AND f.user_id IS NULL AND f.guest_name IS NULL) AS full
        FROM friendly_match_players p
        JOIN friendly_matches fm ON fm.id = p.match_id
        LEFT JOIN friendly_match_proposals pr ON pr.match_id = fm.id AND pr.status = 'pendiente'
        CROSS JOIN today
        WHERE p.user_id = ${req.user.id} AND fm.status IN ('programado', 'por_confirmar')
          AND fm.date + 30 >= today.d
      ),
      due AS (
        SELECT c.id, 'cargar' AS kind FROM cand c, today
        WHERE c.status = 'programado' AND c.full AND c.date + 1 <= today.d AND c.date + 7 > today.d
        UNION ALL
        SELECT c.id, 'responder' FROM cand c, today
        WHERE c.pr_team IS NOT NULL AND c.pr_team <> c.team AND c.pr_at <= NOW() - INTERVAL '2 days' AND c.date + 7 > today.d
        UNION ALL
        SELECT c.id, 'segundo' FROM cand c, today
        WHERE c.date + 7 <= today.d
          AND ((c.status = 'programado' AND c.full) OR (c.pr_team IS NOT NULL AND c.pr_team <> c.team))
      ),
      gen AS (
        INSERT INTO notifications (id, user_id, type, entity_id, body)
        SELECT substr(md5(random()::text || due.id || due.kind), 1, 7), ${req.user.id}, 'friendly_reminder', due.id, due.kind
        FROM due
        ON CONFLICT (user_id, entity_id, body) WHERE type = 'friendly_reminder' DO NOTHING
        RETURNING 1
      ),
      trial AS (
        SELECT CASE WHEN u.club_trial_ends_at <= NOW() + INTERVAL '1 day' THEN '1' ELSE '7' END AS kind,
               (SELECT c.id FROM clubs c WHERE c.owner_id = u.id ORDER BY c.created_at LIMIT 1) AS club_id
        FROM users u
        WHERE u.id = ${req.user.id} AND u.club_trial_ends_at > NOW() AND u.club_trial_ends_at <= NOW() + INTERVAL '7 days'
          AND NOT club_plan_paid(u.id) AND EXISTS (SELECT 1 FROM clubs c WHERE c.owner_id = u.id)
      ),
      gen_trial AS (
        INSERT INTO notifications (id, user_id, type, entity_id, body)
        SELECT substr(md5(random()::text || t.kind || ${req.user.id}), 1, 7), ${req.user.id}, 'club_trial_ending', t.club_id, t.kind
        FROM trial t
        ON CONFLICT (user_id, body) WHERE type = 'club_trial_ending' DO NOTHING
        RETURNING 1
      )
      SELECT c.count + (SELECT COUNT(*)::int FROM gen) + (SELECT COUNT(*)::int FROM gen_trial) AS count,
             l.id, l.type, l.title, l.body, l.created_at,
             l.actor_username, l.actor_name, l.group_name, l.tournament_name, l.player_name,
             l.registration_reason, l.friendly_date, l.friendly_time, l.friendly_club_name
      FROM (
        SELECT COUNT(*)::int AS count FROM notifications
        WHERE user_id = ${req.user.id} AND read = false
      ) c
      LEFT JOIN LATERAL (
        SELECT n.id, n.type, n.title, n.body, n.created_at,
               a.username AS actor_username, a.name AS actor_name,
               COALESCE(gi.name, gci.name, got.name, gor.name, gnt.name, gtr.name, gtj.name) AS group_name,
               COALESCE(tj.name, tnt.name, ttr.name) AS tournament_name,
               tr.reject_reason AS registration_reason,
               p.name AS player_name,
               fm.date AS friendly_date, fm.start_time AS friendly_time, fc.name AS friendly_club_name
        FROM   notifications n
        LEFT   JOIN users a ON a.id = n.actor_id
        LEFT   JOIN player_invitations pi ON n.type = 'invitation' AND pi.id = n.entity_id
        LEFT   JOIN groups gi  ON gi.id  = pi.group_id
        LEFT   JOIN players p  ON p.id   = pi.player_id
        LEFT   JOIN collaborator_invitations ci ON n.type = 'collab_invite' AND ci.id = n.entity_id
        LEFT   JOIN groups gci ON gci.id = ci.group_id
        LEFT   JOIN ownership_transfers ot ON n.type = 'ownership_transfer' AND ot.id = n.entity_id
        LEFT   JOIN groups got ON got.id = ot.group_id
        LEFT   JOIN groups gor ON n.type = 'ownership_received' AND gor.id = n.entity_id
        LEFT   JOIN tournament_join_requests tjr ON n.type = 'join_request' AND tjr.id = n.entity_id
        LEFT   JOIN tournaments tj ON tj.id = tjr.tournament_id
        LEFT   JOIN groups gtj ON gtj.id = tj.group_id
        LEFT   JOIN tournaments tnt ON n.type IN ('new_tournament', 'club_tournament_signup', 'join_request_decided', 'match_scheduled') AND tnt.id = n.entity_id
        LEFT   JOIN groups gnt ON gnt.id = tnt.group_id
        LEFT   JOIN tournament_registrations tr
               ON n.type IN ('registration_received', 'registration_decided', 'registration_partner', 'registration_refund_failed') AND tr.id = n.entity_id
        LEFT   JOIN tournaments ttr ON ttr.id = tr.tournament_id
        LEFT   JOIN groups gtr ON gtr.id = ttr.group_id
        LEFT   JOIN friendly_matches fm ON n.type LIKE 'friendly\_%' AND fm.id = n.entity_id
        LEFT   JOIN clubs fc ON fc.id = fm.club_id
        WHERE  n.user_id = ${req.user.id} AND n.read = false
        ORDER  BY n.created_at DESC
        LIMIT  1
      ) l ON true
    `;
    const { count, ...latest } = row;
    res.json({ count, latest: latest.id ? latest : null });
  } catch (err) { next(err); }
});

// PATCH /api/notifications/read-all — marcar todas como leídas
router.patch('/read-all', requireAuth, async (req, res, next) => {
  try {
    const sql = getDb();
    await sql`UPDATE notifications SET read = true WHERE user_id = ${req.user.id} AND read = false`;
    res.json({ ok: true });
  } catch (err) { next(err); }
});

// PATCH /api/notifications/:id/read — marcar una como leída
router.patch('/:id/read', requireAuth, async (req, res, next) => {
  try {
    const sql = getDb();
    await sql`
      UPDATE notifications SET read = true
      WHERE id = ${req.params.id} AND user_id = ${req.user.id}
    `;
    res.json({ ok: true });
  } catch (err) { next(err); }
});

export default router;
