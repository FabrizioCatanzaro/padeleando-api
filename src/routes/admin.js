import { Router }  from 'express';
import { Resend }   from 'resend';
import { createElement } from 'react';
import { getDb }    from '../db.js';
import { uid }      from '../uid.js';
import { requireAuth, requireAdmin } from '../middleware/auth.js';
import { deleteUserAccount } from '../lib/deleteUser.js';
import { GENDERS } from '../lib/profile.js';
import { linkPreapprovalToUser } from './subscriptions.js';
import { mdToHtml, personalize } from '../lib/richText.js';
import AdminBroadcastTemplate from '../emails/AdminBroadcast.jsx';
import { color as mailColor } from '../emails/theme.js';
import { PLANS, clubMonthlyPrice, ownerPlanPrice } from '../lib/planCatalog.js';
import { ownerCourtsSql } from '../lib/clubPlanPrice.js';
import { parseClubGrant } from '../lib/clubPlan.js';
import { ANON_ID } from '../lib/deleteUser.js';
import { normalizeLive } from '../lib/live.js';
import { playedRowsQueries } from '../lib/profileQueries.js';
import { sumPlayed } from '../lib/profileStats.js';
import { parseClubLocation, addressMatchesLocality, hasLocation } from '../lib/clubLocation.js';
import {
  AR_TZ, USER_FILTERS, USER_SORTS, TOURNAMENT_STATUS, TOURNAMENT_SORTS, CLUB_FILTERS, SIGNUP_OPEN, BRACKET_PLAYED_PATH,
  parseLocationBatch, LOCATION_BATCH_MAX,
  parseUserList, parseTournamentList, parseClubList, parsePage, parseSegment, segmentWhere, segmentDetail, recentFeed,
} from '../lib/adminPanel.js';

const resend    = new Resend(process.env.RESEND_API_KEY);
const MAIL_FROM = process.env.MAIL_FROM || 'Padeleando <onboarding@resend.dev>';

const router = Router();

// Todas las rutas de este router requieren ser admin
router.use(requireAuth, requireAdmin);


const USERNAME_WAIT_DAYS = 90;

function logAction(sql, adminId, targetId, action, detail = null) {
  return sql`
    INSERT INTO admin_actions (id, admin_id, target_user_id, action, detail)
    VALUES (${uid()}, ${adminId}, ${targetId}, ${action}, ${detail ? JSON.stringify(detail) : null}::jsonb)
  `;
}

const PLAYED_BRACKET_SQL = `(SELECT COUNT(*) FROM (VALUES (t.bracket), (t.bracket_plata)) b(j)
  CROSS JOIN LATERAL jsonb_path_query(b.j, '${BRACKET_PLAYED_PATH}') n WHERE b.j IS NOT NULL)`;
const TABLE_PLAYED = `m.score1 <> m.score2 AND NOT COALESCE(m.walkover, false)`;
const LIVE_SQL = TOURNAMENT_STATUS.vivo;

// ── GET /api/admin/overview ──────────────────────────────────────────────────
// Todo el Resumen en una tanda: totales, bandeja, ahora, planes, cobros del mes y último movimiento.
router.get('/overview', async (_req, res, next) => {
  try {
    const sql = getDb();
    const [[totals], [inbox], live, [payments], [recent]] = await Promise.all([
      sql.query(`
        SELECT
          (SELECT COUNT(*) FROM users WHERE id <> $1)::int AS users,
          (SELECT COUNT(*) FROM users WHERE id <> $1 AND created_at > NOW() - INTERVAL '30 days')::int AS users_30d,
          (SELECT COUNT(*) FROM users WHERE id <> $1 AND email_verified_at IS NULL)::int AS unverified,
          (SELECT COUNT(*) FROM tournaments)::int AS tournaments,
          (SELECT COALESCE(json_object_agg(format, n), '{}') FROM (SELECT format, COUNT(*)::int AS n FROM tournaments GROUP BY format) x) AS by_format,
          (SELECT COUNT(*) FROM tournaments t WHERE ${TOURNAMENT_STATUS.en_curso})::int AS in_progress,
          (SELECT COUNT(*) FROM tournaments t JOIN groups g ON g.id = t.group_id WHERE ${SIGNUP_OPEN})::int AS signup_open,
          (SELECT COUNT(*) FROM matches m WHERE ${TABLE_PLAYED})::int AS matches_table,
          (SELECT COALESCE(SUM(${PLAYED_BRACKET_SQL}), 0) FROM tournaments t WHERE t.bracket IS NOT NULL)::int AS matches_bracket,
          (SELECT COUNT(*) FROM friendly_matches WHERE status = 'confirmado')::int AS matches_friendly,
          (SELECT COUNT(*) FROM friendly_matches f
            WHERE f.status = 'programado' AND f.visibility = 'publico'
              AND f.date + f.start_time > (NOW() AT TIME ZONE '${AR_TZ}')
              AND (SELECT COUNT(*) FROM friendly_match_players p
                   WHERE p.match_id = f.id AND (p.user_id IS NOT NULL OR p.guest_name IS NOT NULL)) < 4)::int AS open_friendlies,
          (SELECT COUNT(*) FROM clubs)::int AS clubs,
          (SELECT COUNT(*) FROM clubs WHERE owner_id IS NOT NULL)::int AS clubs_owned,
          (SELECT COALESCE(json_object_agg(plan, n), '{}') FROM (
             SELECT CASE WHEN plan = 'premium' THEN 'combo' ELSE plan END AS plan, COUNT(DISTINCT user_id)::int AS n
             FROM subscriptions
             WHERE status = 'active' AND plan <> 'free' AND (ends_at IS NULL OR ends_at > NOW())
             GROUP BY 1) x) AS plans,
          (SELECT COUNT(*) FROM subscriptions
            WHERE status = 'active' AND plan <> 'free' AND billing_period = 'trial'
              AND ends_at BETWEEN NOW() AND NOW() + INTERVAL '7 days')::int AS plans_expiring
      `, [ANON_ID]),
      sql`
        SELECT
          (SELECT json_build_object('count', COUNT(*)::int, 'edits', COUNT(*) FILTER (WHERE club_id IS NOT NULL)::int, 'oldest', MIN(created_at))
           FROM club_requests WHERE status = 'pending') AS requests,
          (SELECT json_build_object('count', COUNT(*)::int, 'oldest', MIN(k.created_at), 'club', MIN(c.name))
           FROM club_claims k JOIN clubs c ON c.id = k.club_id WHERE k.status = 'pending') AS claims,
          (SELECT json_build_object('count', COUNT(*)::int, 'oldest', MIN(r.created_at), 'club', MIN(COALESCE(c.name, r.club_name)))
           FROM club_plan_requests r LEFT JOIN clubs c ON c.id = r.club_id WHERE r.status = 'pending') AS plan_requests,
          (SELECT COALESCE(json_agg(x ORDER BY x.count DESC), '[]') FROM (
             SELECT t.id, t.name, t.group_id, COUNT(*)::int AS count
             FROM tournament_registrations r JOIN tournaments t ON t.id = r.tournament_id
             WHERE r.payment_status = 'refund_failed'
             GROUP BY t.id, t.name, t.group_id) x) AS refunds_failed,
          (SELECT COALESCE(json_agg(x ORDER BY x.due_at), '[]') FROM (
             SELECT s.id, s.due_at, (s.amount - s.credit_applied) AS due, u.username, t.name AS tournament_name
             FROM commission_settlements s
             JOIN users u ON u.id = s.owner_id
             JOIN tournaments t ON t.id = s.tournament_id
             WHERE s.status = 'pending' AND s.due_at <= NOW() AND s.amount > s.credit_applied) x) AS overdue
      `,
      sql.query(`
        SELECT t.id, t.name, t.group_id, t.live_match, t.number_of_courts, t.club_id, c.courts AS club_courts, u.username AS owner_username,
               (SELECT COALESCE(json_agg(json_build_object('id', cc.id, 'name', cc.name) ORDER BY cc.sort_order, cc.created_at), '[]'::json)
                FROM club_courts cc WHERE cc.club_id = t.club_id AND cc.active) AS club_court_list
        FROM tournaments t JOIN groups g ON g.id = t.group_id LEFT JOIN users u ON u.id = g.user_id LEFT JOIN clubs c ON c.id = t.club_id
        WHERE ${LIVE_SQL}
      `),
      sql.query(`
        WITH mes AS (SELECT (date_trunc('month', NOW() AT TIME ZONE '${AR_TZ}') AT TIME ZONE '${AR_TZ}') AS desde)
        SELECT
          to_char(NOW() AT TIME ZONE '${AR_TZ}', 'YYYY-MM') AS month,
          (SELECT COALESCE(SUM(r.total_amount), 0) FROM tournament_registrations r, mes
            WHERE r.payment_status = 'approved' AND r.created_at >= mes.desde)::float AS collected,
          (SELECT COALESCE(SUM(r.fee_amount), 0) FROM tournament_registrations r, mes
            WHERE r.payment_status = 'approved' AND r.created_at >= mes.desde)::float AS fees,
          (SELECT COALESCE(SUM(s.amount - s.credit_applied), 0) FROM commission_settlements s, mes
            WHERE s.status = 'paid' AND s.paid_at >= mes.desde)::float AS settled,
          (SELECT COALESCE(SUM(s.amount - s.credit_applied), 0) FROM commission_settlements s
            WHERE s.status = 'pending')::float AS due,
          (SELECT COUNT(DISTINCT s.owner_id) FROM commission_settlements s
            WHERE s.status = 'pending' AND s.due_at <= NOW() AND s.amount > s.credit_applied)::int AS overdue_owners
      `),
      sql`
        SELECT
          (SELECT COALESCE(json_agg(x), '[]') FROM (
             SELECT id, name, username, created_at FROM users WHERE id <> ${ANON_ID}
             ORDER BY created_at DESC LIMIT 6) x) AS users,
          (SELECT COALESCE(json_agg(x), '[]') FROM (
             SELECT t.id, t.name, t.group_id, t.created_at, u.username AS owner_username
             FROM tournaments t JOIN groups g ON g.id = t.group_id LEFT JOIN users u ON u.id = g.user_id
             ORDER BY t.created_at DESC LIMIT 6) x) AS tournaments,
          (SELECT COALESCE(json_agg(x), '[]') FROM (
             SELECT r.id, r.name, r.club_id, r.created_at, u.username
             FROM club_requests r LEFT JOIN users u ON u.id = r.requested_by
             ORDER BY r.created_at DESC LIMIT 6) x) AS requests,
          (SELECT COALESCE(json_agg(x), '[]') FROM (
             SELECT k.id, c.name AS club_name, k.created_at, u.username
             FROM club_claims k JOIN clubs c ON c.id = k.club_id LEFT JOIN users u ON u.id = k.requested_by
             ORDER BY k.created_at DESC LIMIT 6) x) AS claims
      `,
    ]);

    const pending = inbox.requests.count + inbox.claims.count + inbox.plan_requests.count + inbox.refunds_failed.length + inbox.overdue.length;
    res.json({
      totals: {
        users: totals.users, users_30d: totals.users_30d, unverified: totals.unverified,
        tournaments: totals.tournaments, by_format: totals.by_format,
        matches: totals.matches_table + totals.matches_bracket + totals.matches_friendly,
        matches_bracket: totals.matches_bracket, matches_friendly: totals.matches_friendly,
        clubs: totals.clubs, clubs_owned: totals.clubs_owned,
      },
      inbox: { ...inbox, pending },
      now: {
        in_progress: totals.in_progress, signup_open: totals.signup_open, open_friendlies: totals.open_friendlies,
        live: live.map((t) => ({
          tournament_id: t.id, group_id: t.group_id, name: t.name, owner_username: t.owner_username,
          courts: { club_id: t.club_id, club_courts: t.club_courts, number_of_courts: t.number_of_courts, club_court_list: t.club_court_list },
          entries: normalizeLive(t.live_match),
        })),
      },
      plans: { ...totals.plans, expiring: totals.plans_expiring },
      payments,
      recent: recentFeed(recent),
    });
  } catch (err) { next(err); }
});

// ── GET /api/admin/timeseries ────────────────────────────────────────────────
// Altas, torneos creados y partidos jugados por día de Argentina. days: 1 a 180.
router.get('/timeseries', async (req, res, next) => {
  try {
    const sql  = getDb();
    const days = Math.min(180, Math.max(1, parseInt(req.query.days ?? '30', 10) || 30));
    const points = await sql.query(`
      WITH hoy AS (SELECT (NOW() AT TIME ZONE '${AR_TZ}')::date AS d),
      dias AS (SELECT generate_series(hoy.d - ($1::int - 1), hoy.d, INTERVAL '1 day')::date AS day FROM hoy),
      desde AS (SELECT MIN(day) AS d FROM dias),
      u AS (SELECT (created_at AT TIME ZONE '${AR_TZ}')::date AS day, COUNT(*) AS n FROM users, desde
            WHERE id <> $2 AND (created_at AT TIME ZONE '${AR_TZ}')::date >= desde.d GROUP BY 1),
      t AS (SELECT (created_at AT TIME ZONE '${AR_TZ}')::date AS day, COUNT(*) AS n FROM tournaments, desde
            WHERE (created_at AT TIME ZONE '${AR_TZ}')::date >= desde.d GROUP BY 1),
      jugados AS (
        SELECT COALESCE(m.played_at, (m.created_at AT TIME ZONE '${AR_TZ}')::date) AS day
        FROM matches m WHERE ${TABLE_PLAYED}
        UNION ALL
        SELECT date FROM friendly_matches WHERE status = 'confirmado'
        UNION ALL
        SELECT COALESCE(((n->>'started_at')::timestamptz AT TIME ZONE '${AR_TZ}')::date, t.event_date, (t.created_at AT TIME ZONE '${AR_TZ}')::date)
        FROM tournaments t
        CROSS JOIN LATERAL (VALUES (t.bracket), (t.bracket_plata)) b(j)
        CROSS JOIN LATERAL jsonb_path_query(b.j, '${BRACKET_PLAYED_PATH}') n
        WHERE t.bracket IS NOT NULL AND b.j IS NOT NULL
      ),
      m AS (SELECT day, COUNT(*) AS n FROM jugados, desde WHERE day >= desde.d GROUP BY day)
      SELECT dias.day AS date, COALESCE(u.n, 0)::int AS users, COALESCE(t.n, 0)::int AS tournaments, COALESCE(m.n, 0)::int AS matches
      FROM dias LEFT JOIN u USING (day) LEFT JOIN t USING (day) LEFT JOIN m USING (day)
      ORDER BY dias.day
    `, [days, ANON_ID]);
    res.json({ days, points });
  } catch (err) { next(err); }
});

const USER_BASE = `
  SELECT
    u.id, u.email, u.name, u.username, u.avatar_url, u.role, u.gender,
    u.email_verified_at, u.created_at, u.last_seen_at,
    sub.plan, sub.billing_period, sub.ends_at AS plan_ends_at,
    (SELECT COUNT(*)::int FROM groups g WHERE g.user_id = u.id) AS groups_count,
    (SELECT COUNT(*)::int FROM tournaments t JOIN groups g ON g.id = t.group_id WHERE g.user_id = u.id) AS tournaments_count,
    (SELECT COUNT(DISTINCT t.group_id)::int FROM players p
       JOIN tournament_players tp ON tp.player_id = p.id
       JOIN tournaments t ON t.id = tp.tournament_id
     WHERE p.user_id = u.id) AS playing_groups,
    (SELECT COUNT(*)::int FROM friendly_match_players fp WHERE fp.user_id = u.id) AS friendlies_count,
    (SELECT COUNT(*)::int FROM clubs c WHERE c.owner_id = u.id) AS clubs_count
  FROM users u
  LEFT JOIN LATERAL (
    SELECT plan, billing_period, ends_at FROM subscriptions
    WHERE user_id = u.id AND status = 'active' AND (ends_at IS NULL OR ends_at > NOW())
    ORDER BY created_at DESC LIMIT 1
  ) sub ON TRUE
  WHERE u.id <> $1
    AND ($2::text IS NULL OR u.email ILIKE $2 OR u.username ILIKE $2 OR u.name ILIKE $2)`;

const likePattern = (q) => (q ? `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%` : null);

// ── GET /api/admin/users ─────────────────────────────────────────────────────
// q, filter (todos|plan|organizan|clubes|sin_verificar|admins), sort (recientes|actividad|torneos), page, limit.
router.get('/users', async (req, res, next) => {
  try {
    const sql = getDb();
    const opts = parseUserList(req.query);
    const params = [ANON_ID, likePattern(opts.q)];
    const counts = Object.entries(USER_FILTERS)
      .map(([k, where]) => `COUNT(*) FILTER (WHERE ${where})::int AS ${k}`).join(', ');
    const [users, [totals]] = await Promise.all([
      sql.query(`WITH b AS (${USER_BASE}) SELECT * FROM b WHERE ${USER_FILTERS[opts.filter]}
                 ORDER BY ${USER_SORTS[opts.sort]} LIMIT $3 OFFSET $4`, [...params, opts.limit, opts.offset]),
      sql.query(`WITH b AS (${USER_BASE}) SELECT ${counts} FROM b`, params),
    ]);
    res.json({ users, total: totals[opts.filter], counts: totals, page: opts.page, limit: opts.limit });
  } catch (err) { next(err); }
});

// ── GET /api/admin/users/:id ─────────────────────────────────────────────────
// Ficha: datos de la cuenta, plan, números, clubes y las últimas acciones de admin sobre ella.
router.get('/users/:id', async (req, res, next) => {
  try {
    const sql = getDb();
    const { id } = req.params;
    if (id === ANON_ID) return res.status(404).json({ error: 'Usuario no encontrado' });
    const [[user], [base], bracketRows, [friendly], actions] = await Promise.all([
      sql`
        SELECT
          u.id, u.email, u.name, u.username, u.avatar_url, u.role, u.gender, u.email_verified_at,
          u.created_at, u.last_seen_at, u.google_email, u.username_changed_at,
          (SELECT row_to_json(s) FROM (
             SELECT plan, billing_period, status, starts_at, ends_at, amount, mp_preapproval_id IS NOT NULL AS mercado_pago
             FROM subscriptions
             WHERE user_id = u.id AND status = 'active' AND (ends_at IS NULL OR ends_at > NOW())
             ORDER BY created_at DESC LIMIT 1) s) AS subscription,
          (SELECT COUNT(*)::int FROM groups g WHERE g.user_id = u.id) AS groups_count,
          (SELECT COUNT(*)::int FROM tournaments t JOIN groups g ON g.id = t.group_id WHERE g.user_id = u.id) AS tournaments_count,
          (SELECT COUNT(DISTINCT t.group_id)::int FROM players p
             JOIN tournament_players tp ON tp.player_id = p.id
             JOIN tournaments t ON t.id = tp.tournament_id
           WHERE p.user_id = u.id) AS playing_groups,
          (SELECT COALESCE(json_agg(json_build_object('id', c.id, 'name', c.name) ORDER BY c.name), '[]')
           FROM clubs c WHERE c.owner_id = u.id) AS clubs,
          u.club_trial_ends_at,
          (SELECT COALESCE(json_agg(json_build_object('club_id', cc.club_id, 'active', cc.active, 'price_60', cc.price_60)), '[]')
           FROM club_courts cc JOIN clubs c ON c.id = cc.club_id WHERE c.owner_id = u.id) AS club_courts
        FROM users u WHERE u.id = ${id}
      `,
      ...playedRowsQueries(sql, id),
      sql`
        SELECT a.action, a.detail, a.created_at, adm.username AS admin_username
        FROM admin_actions a LEFT JOIN users adm ON adm.id = a.admin_id
        WHERE a.target_user_id = ${id}
        ORDER BY a.created_at DESC LIMIT 10
      `,
    ]);
    if (!user) return res.status(404).json({ error: 'Usuario no encontrado' });
    const changedAt = user.username_changed_at ? new Date(user.username_changed_at) : null;
    const nextChange = changedAt ? new Date(changedAt.getTime() + USERNAME_WAIT_DAYS * 86400000) : null;
    const { club_courts: clubCourts, ...rest } = user;
    res.json({
      ...rest,
      club_plan_price: rest.clubs.length ? ownerPlanPrice(clubCourts) : null,
      username_change_at: nextChange && nextChange > new Date() ? nextChange : null,
      matches: sumPlayed(id, base, bracketRows, friendly).partidos,
      actions,
    });
  } catch (err) { next(err); }
});

const TOURNAMENT_FROM = `
  FROM tournaments t
  JOIN groups g ON g.id = t.group_id
  LEFT JOIN users u ON u.id = g.user_id
  LEFT JOIN clubs c ON c.id = t.club_id
  WHERE ($1::text IS NULL OR t.name ILIKE $1 OR g.name ILIKE $1 OR u.username ILIKE $1 OR c.name ILIKE $1)
    AND ($2::text IS NULL OR t.format = $2)`;

// ── GET /api/admin/tournaments ───────────────────────────────────────────────
// q, status (todos|vivo|en_curso|inscripcion|sin_arrancar|finalizados), format, sort (fecha|creado|partidos), page, limit.
router.get('/tournaments', async (req, res, next) => {
  try {
    const sql = getDb();
    const opts = parseTournamentList(req.query);
    const params = [likePattern(opts.q), opts.format];
    const counts = Object.entries(TOURNAMENT_STATUS)
      .map(([k, where]) => `COUNT(*) FILTER (WHERE ${where})::int AS ${k}`).join(', ');
    const [tournaments, [totals]] = await Promise.all([
      sql.query(`
        SELECT * FROM (
          SELECT
            t.id, t.name, t.format, t.mode, t.status, t.created_at, t.event_date,
            COALESCE(t.level, g.level) AS level,
            t.copa_config->>'mode' AS copa_mode, (t.bracket_plata IS NOT NULL) AS has_plata,
            ${LIVE_SQL} AS is_live,
            ${SIGNUP_OPEN} AS signup_open,
            g.id AS group_id, g.name AS group_name,
            c.id AS club_id, c.name AS club_name,
            u.id AS owner_id, u.username AS owner_username, u.name AS owner_name, u.avatar_url AS owner_avatar_url,
            (SELECT COUNT(*)::int FROM matches m WHERE m.tournament_id = t.id AND ${TABLE_PLAYED})
              + ${PLAYED_BRACKET_SQL}::int AS matches_played,
            (SELECT COUNT(*)::int FROM matches m WHERE m.tournament_id = t.id)
              + (SELECT COUNT(*)::int FROM scheduled_matches s WHERE s.tournament_id = t.id)
              + (SELECT COUNT(*) FROM (VALUES (t.bracket), (t.bracket_plata)) b(j)
                   CROSS JOIN LATERAL jsonb_path_query(b.j, 'lax $.keyvalue() ? (@.key like_regex "^(dieciseisavos|octavos|cuartos|semis|final|tercer)$").value[*] ? (@.id != null)') n
                 WHERE b.j IS NOT NULL)::int AS matches_total,
            (SELECT COUNT(*)::int FROM matches m WHERE m.tournament_id = t.id AND m.walkover) AS walkovers,
            CASE WHEN t.mode = 'pairs' THEN (SELECT COUNT(*)::int FROM pairs p WHERE p.tournament_id = t.id)
                 ELSE (SELECT COUNT(*)::int FROM tournament_players tp WHERE tp.tournament_id = t.id) END AS roster,
            (SELECT COUNT(*)::int FROM tournament_registrations r
              WHERE r.tournament_id = t.id AND r.status IN ('pending', 'approved')) AS registrations,
            COALESCE(t.signup_capacity, g.signup_capacity) AS signup_capacity,
            COALESCE(t.signup_capacity_unit, g.signup_capacity_unit) AS signup_capacity_unit,
            COALESCE(t.signup_online, false) AS signup_online,
            (SELECT COUNT(*)::int FROM tournament_registrations r
              WHERE r.tournament_id = t.id AND r.payment_status = 'refund_failed') AS refunds_failed,
            (SELECT CASE
               WHEN s.status = 'paid' THEN 'paid'
               WHEN s.status = 'pending' AND s.due_at <= NOW() AND s.amount > s.credit_applied THEN 'overdue'
               ELSE s.status END
             FROM commission_settlements s WHERE s.tournament_id = t.id) AS settlement
          ${TOURNAMENT_FROM} AND ${TOURNAMENT_STATUS[opts.status]}
        ) t
        ORDER BY ${TOURNAMENT_SORTS[opts.sort]}
        LIMIT $3 OFFSET $4
      `, [...params, opts.limit, opts.offset]),
      sql.query(`SELECT ${counts} ${TOURNAMENT_FROM}`, params),
    ]);
    res.json({ tournaments, total: totals[opts.status], counts: totals, page: opts.page, limit: opts.limit });
  } catch (err) { next(err); }
});

const CLUB_FROM = `
  FROM clubs c
  LEFT JOIN users u ON u.id = c.owner_id
  WHERE ($1::text IS NULL OR c.name ILIKE $1 OR c.location_name ILIKE $1 OR c.locality ILIKE $1)`;

// ── GET /api/admin/clubs ─────────────────────────────────────────────────────
// q, filter (todos|con_dueno|sin_dueno|reservas|mercado_pago|sin_ubicacion), page, limit. Suma los pendientes de revisión.
router.get('/clubs', async (req, res, next) => {
  try {
    const sql = getDb();
    const opts = parseClubList(req.query);
    const params = [likePattern(opts.q)];
    const counts = Object.entries(CLUB_FILTERS)
      .map(([k, where]) => `COUNT(*) FILTER (WHERE ${where})::int AS ${k}`).join(', ');
    const [clubs, [totals], [pending]] = await Promise.all([
      sql.query(`
        SELECT
          c.id, c.name, c.location_name, c.photo_url, (c.lat IS NOT NULL AND c.lon IS NOT NULL) AS has_location,
          c.province, c.locality, c.location_review,
          (c.mp_access_token IS NOT NULL) AS mercado_pago, c.courts,
          u.id AS owner_id, u.username AS owner_username, u.name AS owner_name, u.avatar_url AS owner_avatar_url,
          (SELECT COUNT(*)::int FROM club_courts cc WHERE cc.club_id = c.id AND cc.active) AS active_courts,
          (SELECT COUNT(*)::int FROM tournaments t WHERE t.club_id = c.id) AS tournaments,
          (SELECT COUNT(*)::int FROM club_follows f WHERE f.club_id = c.id) AS followers,
          EXISTS (SELECT 1 FROM club_claims k WHERE k.club_id = c.id AND k.status = 'pending') AS claim_pending,
          EXISTS (SELECT 1 FROM club_requests r WHERE r.club_id = c.id AND r.status = 'pending') AS edit_pending
        ${CLUB_FROM} AND ${CLUB_FILTERS[opts.filter]}
        ORDER BY c.name, c.id
        LIMIT $2 OFFSET $3
      `, [...params, opts.limit, opts.offset]),
      sql.query(`SELECT ${counts} ${CLUB_FROM}`, params),
      sql`
        SELECT
          (SELECT COUNT(*)::int FROM club_requests WHERE status = 'pending') AS requests,
          (SELECT COUNT(*)::int FROM club_claims WHERE status = 'pending') AS claims,
          (SELECT COUNT(*)::int FROM clubs WHERE location_review) AS locations,
          (SELECT COUNT(*)::int FROM clubs WHERE province_id IS NULL AND lat IS NOT NULL AND lon IS NOT NULL) AS unlocated
      `,
    ]);
    res.json({ clubs, total: totals[opts.filter], counts: totals, pending, page: opts.page, limit: opts.limit });
  } catch (err) { next(err); }
});

// ── GET /api/admin/clubs/locations ───────────────────────────────────────────
// Clubes con coordenadas y sin provincia (para completar con Georef) y los que quedaron para revisar.
router.get('/clubs/locations', async (_req, res, next) => {
  try {
    const sql = getDb();
    const [unlocated, review] = await Promise.all([
      sql`SELECT id, name, location_name, lat, lon FROM clubs
          WHERE province_id IS NULL AND lat IS NOT NULL AND lon IS NOT NULL ORDER BY name, id`,
      sql`SELECT id, name, location_name, lat, lon, province_id, province, department, locality FROM clubs
          WHERE location_review ORDER BY name, id`,
    ]);
    res.json({ unlocated, review });
  } catch (err) { next(err); }
});

// ── PATCH /api/admin/clubs/locations ─────────────────────────────────────────
// Guarda lo que Georef devolvió para un lote. Queda para revisar si la dirección no nombra la localidad.
router.patch('/clubs/locations', async (req, res, next) => {
  try {
    const sql = getDb();
    const items = parseLocationBatch(req.body?.items, parseClubLocation);
    if (!items.length) return res.json({ updated: 0, review: 0 });
    const ids = items.map((i) => i.id);
    const current = await sql`SELECT id, location_name FROM clubs WHERE id = ANY(${ids}) AND province_id IS NULL`;
    const address = new Map(current.map((c) => [c.id, c.location_name]));
    const rows = items.filter((i) => address.has(i.id))
      .map((i) => ({ ...i, review: !addressMatchesLocality(address.get(i.id), i.locality) }));
    if (!rows.length) return res.json({ updated: 0, review: 0 });
    const col = (k) => rows.map((r) => r[k]);
    await sql`
      UPDATE clubs c SET province_id = v.province_id, province = v.province, department = v.department,
        locality = v.locality, location_review = v.review, location_checked_at = NOW()
      FROM unnest(${col('id')}::text[], ${col('province_id')}::text[], ${col('province')}::text[],
                  ${col('department')}::text[], ${col('locality')}::text[], ${col('review')}::boolean[])
        AS v(id, province_id, province, department, locality, review)
      WHERE c.id = v.id AND c.province_id IS NULL
    `;
    res.json({ updated: rows.length, review: rows.filter((r) => r.review).length });
  } catch (err) { next(err); }
});

// ── POST /api/admin/clubs/locations/confirm ──────────────────────────────────
// Body { ids } confirma esos clubes como están; sin ids, todos los que están para revisar.
router.post('/clubs/locations/confirm', async (req, res, next) => {
  try {
    const sql = getDb();
    const ids = Array.isArray(req.body?.ids) ? req.body.ids.filter((i) => typeof i === 'string').slice(0, LOCATION_BATCH_MAX) : null;
    const rows = ids
      ? await sql`UPDATE clubs SET location_review = false, location_checked_at = NOW() WHERE location_review AND id = ANY(${ids}) RETURNING id`
      : await sql`UPDATE clubs SET location_review = false, location_checked_at = NOW() WHERE location_review RETURNING id`;
    res.json({ confirmed: rows.length });
  } catch (err) { next(err); }
});

// ── PATCH /api/admin/clubs/:id/location ──────────────────────────────────────
// Corrige provincia y localidad de un club y lo saca de la revisión.
router.patch('/clubs/:id/location', async (req, res, next) => {
  try {
    const sql = getDb();
    const { fields, error } = parseClubLocation(req.body ?? {});
    if (error || !hasLocation(fields)) return res.status(400).json({ error: error ?? 'Elegí la provincia y la localidad' });
    const [club] = await sql`
      UPDATE clubs SET province_id = ${fields.province_id}, province = ${fields.province}, department = ${fields.department},
        locality = ${fields.locality}, location_review = false, location_checked_at = NOW()
      WHERE id = ${req.params.id}
      RETURNING id, name, province_id, province, department, locality
    `;
    if (!club) return res.status(404).json({ error: 'Club no encontrado' });
    res.json(club);
  } catch (err) { next(err); }
});

// ── POST /api/admin/users/:id/grant-premium ──────────────────────────────────
// Otorga premium "comp" al usuario. duration_days opcional (default 30).
router.post('/users/:id/grant-premium', async (req, res, next) => {
  try {
    const sql = getDb();
    const { id } = req.params;
    const preapprovalId = req.body?.preapproval_id?.trim();

    const [user] = await sql`SELECT id FROM users WHERE id = ${id}`;
    if (!user) return res.status(404).json({ error: 'Usuario no encontrado' });

    // Si se pasa un preapproval_id, VINCULAR la suscripción real de MP: queda
    // activa y se auto-renueva cada mes (no hay que volver a otorgar a mano).
    if (preapprovalId) {
      const r = await linkPreapprovalToUser(sql, id, preapprovalId);
      if (!r.ok) return res.status(400).json({ error: r.error });
      const [linked] = await sql`
        SELECT id, plan, billing_period, status, starts_at, ends_at
        FROM subscriptions WHERE user_id = ${id} AND status = 'active'
        ORDER BY created_at DESC LIMIT 1
      `;
      await logAction(sql, req.user.id, id, 'grant_plan', { plan: linked?.plan ?? null, mercado_pago: true });
      return res.status(201).json(linked);
    }

    // Sin preapproval_id: cortesía por N días (comp, no se renueva).
    const days = Math.max(1, Math.min(365, parseInt(req.body?.duration_days ?? '30', 10) || 30));

    await sql`
      UPDATE subscriptions SET status = 'expired'
      WHERE user_id = ${id} AND status = 'active'
    `;

    const plan = req.body?.plan ?? 'combo';
    if (!PLANS.includes(plan)) return res.status(400).json({ error: `plan debe ser uno de: ${PLANS.join(', ')}` });
    const ends_at = new Date(Date.now() + days * 24 * 60 * 60 * 1000);
    const [created] = await sql`
      INSERT INTO subscriptions (id, user_id, plan, billing_period, status, ends_at)
      VALUES (${uid()}, ${id}, ${plan}, 'trial', 'active', ${ends_at})
      RETURNING id, plan, billing_period, status, starts_at, ends_at
    `;
    await logAction(sql, req.user.id, id, 'grant_plan', { plan, days, ends_at });

    res.status(201).json(created);
  } catch (err) { next(err); }
});

// ── POST /api/admin/users/:id/grant-club-plan ─────────────────────────────────
// Abono del plan Club cargado a mano: mensual o anual, desde una fecha, con su monto.
router.post('/users/:id/grant-club-plan', async (req, res, next) => {
  try {
    const sql = getDb();
    const { id } = req.params;
    const { grant, error } = parseClubGrant(req.body);
    if (error) return res.status(400).json({ error });
    const [user] = await sql`SELECT id, (SELECT c.id FROM clubs c WHERE c.owner_id = users.id ORDER BY c.created_at LIMIT 1) AS club_id FROM users WHERE id = ${id} AND id <> ${ANON_ID}`;
    if (!user) return res.status(404).json({ error: 'Usuario no encontrado' });
    if (!user.club_id) return res.status(409).json({ error: 'Esta cuenta no es dueña de ningún club' });
    const [created] = await sql`
      WITH old AS (
        UPDATE subscriptions SET status = 'expired' WHERE user_id = ${id} AND status = 'active' RETURNING id
      ),
      s AS (
        INSERT INTO subscriptions (id, user_id, plan, billing_period, status, starts_at, ends_at, amount)
        SELECT ${uid()}, ${id}, 'club', ${grant.billing_period}, 'active', ${grant.starts_at}, ${grant.ends_at}, ${grant.amount}
        FROM (SELECT COUNT(*) FROM old) x
        RETURNING id, plan, billing_period, status, starts_at, ends_at, amount
      ),
      done AS (
        UPDATE club_plan_requests r SET status = 'done', handled_by = ${req.user.id}, handled_at = NOW()
        FROM clubs c WHERE c.id = r.club_id AND c.owner_id = ${id} AND r.status = 'pending'
        RETURNING r.id
      ),
      n AS (
        INSERT INTO notifications (id, user_id, type, actor_id, entity_id, body)
        SELECT substr(md5(random()::text || s.id), 1, 7), ${id}, 'club_plan_granted', ${req.user.id}, ${user.club_id}, ${grant.billing_period}
        FROM s
      ),
      seen AS (DELETE FROM notifications WHERE type = 'club_plan_price' AND entity_id = ${id})
      SELECT * FROM s
    `;
    await logAction(sql, req.user.id, id, 'grant_plan', { plan: 'club', billing: grant.billing_period, starts_at: grant.starts_at, amount: grant.amount });
    res.status(201).json(created);
  } catch (err) { next(err); }
});

// ── GET /api/admin/club-plan-requests ─────────────────────────────────────────
router.get('/club-plan-requests', async (req, res, next) => {
  try {
    const sql = getDb();
    const all = req.query.status === 'todas';
    const rows = await sql`
      SELECT r.id, r.status, r.phone, r.note, r.created_at, r.handled_at,
             c.id AS club_id, COALESCE(c.name, r.club_name) AS club_name, COALESCE(c.locality, r.locality) AS locality, c.province,
             u.id AS user_id, u.name AS user_name, u.username, u.email, u.whatsapp, u.club_trial_ends_at,
             (SELECT COALESCE(json_agg(json_build_object('active', cc.active, 'price_60', cc.price_60)), '[]')
              FROM club_courts cc WHERE cc.club_id = c.id) AS courts,
             (SELECT row_to_json(x) FROM (
                SELECT s.plan, s.billing_period, s.starts_at, s.ends_at, s.amount FROM subscriptions s
                WHERE s.user_id = u.id AND s.status = 'active' ORDER BY s.created_at DESC LIMIT 1) x) AS subscription
      FROM club_plan_requests r
      LEFT JOIN clubs c ON c.id = r.club_id
      JOIN users u ON u.id = r.user_id
      WHERE ${all}::boolean OR r.status = 'pending'
      ORDER BY (r.status = 'pending') DESC, r.created_at DESC
      LIMIT 100
    `;
    res.json(rows.map(({ courts, ...r }) => ({
      ...r,
      courts_active: courts.filter((c) => c.active !== false).length,
      suggested_amount: clubMonthlyPrice(courts),
    })));
  } catch (err) { next(err); }
});

// ── PATCH /api/admin/club-plan-requests/:id/club ──────────────────────────────
// Asigna un club sin dueño a quien pidió el plan; el trigger le da la prueba si es su primer club.
router.patch('/club-plan-requests/:id/club', async (req, res, next) => {
  try {
    const sql = getDb();
    const clubId = typeof req.body?.club_id === 'string' ? req.body.club_id : null;
    const [row] = await sql`
      WITH r AS (SELECT id, user_id FROM club_plan_requests WHERE id = ${req.params.id} AND status = 'pending' AND club_id IS NULL),
      c AS (
        UPDATE clubs SET owner_id = r.user_id FROM r
        WHERE clubs.id = ${clubId} AND clubs.owner_id IS NULL
        RETURNING clubs.id, clubs.name
      ),
      u AS (UPDATE club_plan_requests SET club_id = c.id FROM c WHERE club_plan_requests.id = ${req.params.id} RETURNING club_plan_requests.id)
      SELECT c.id, c.name, (SELECT COUNT(*) FROM u)::int AS updated FROM c
    `;
    if (!row) return res.status(409).json({ error: 'El pedido ya tiene club o ese club ya tiene dueño' });
    res.json({ club_id: row.id, club_name: row.name });
  } catch (err) { next(err); }
});

// ── PATCH /api/admin/club-plan-requests/:id ───────────────────────────────────
router.patch('/club-plan-requests/:id', async (req, res, next) => {
  try {
    const status = req.body?.status;
    if (status !== 'dismissed' && status !== 'done') return res.status(400).json({ error: 'Estado inválido' });
    const sql = getDb();
    const [row] = await sql`
      UPDATE club_plan_requests SET status = ${status}, handled_by = ${req.user.id}, handled_at = NOW()
      WHERE id = ${req.params.id} AND status = 'pending'
      RETURNING id, status
    `;
    if (!row) return res.status(409).json({ error: 'La solicitud ya no está pendiente' });
    res.json(row);
  } catch (err) { next(err); }
});

// ── POST /api/admin/users/:id/revoke-premium ─────────────────────────────────
// Cancela cualquier suscripción premium activa del usuario.
router.post('/users/:id/revoke-premium', async (req, res, next) => {
  try {
    const sql = getDb();
    const { id } = req.params;

    const result = await sql`
      UPDATE subscriptions
      SET status = 'cancelled', ends_at = NOW()
      WHERE user_id = ${id} AND status = 'active' AND plan <> 'free'
      RETURNING plan
    `;
    if (result.length) await logAction(sql, req.user.id, id, 'revoke_plan', { plan: result[0].plan });

    res.json({ ok: true, cancelled: result.length ?? result.count ?? 0 });
  } catch (err) { next(err); }
});

// ── PATCH /api/admin/users/:id/gender ───────────────────────────────────────
// El usuario no puede cambiarlo después de guardarlo; lo corrige el admin.
router.patch('/users/:id/gender', async (req, res, next) => {
  try {
    const gender = req.body.gender || null;
    if (gender !== null && !GENDERS.includes(gender)) return res.status(400).json({ error: 'Género inválido' });
    const sql = getDb();
    const [u] = await sql`UPDATE users SET gender = ${gender} WHERE id = ${req.params.id} RETURNING id, gender`;
    if (!u) return res.status(404).json({ error: 'Usuario no encontrado' });
    await logAction(sql, req.user.id, u.id, 'set_gender', { gender });
    res.json(u);
  } catch (err) { next(err); }
});

// ── POST /api/admin/users/:id/allow-username-change ─────────────────────────
router.post('/users/:id/allow-username-change', async (req, res, next) => {
  try {
    const sql = getDb();
    const [u] = await sql`UPDATE users SET username_changed_at = NULL WHERE id = ${req.params.id} RETURNING id`;
    if (!u) return res.status(404).json({ error: 'Usuario no encontrado' });
    await logAction(sql, req.user.id, u.id, 'allow_username');
    res.json({ ok: true });
  } catch (err) { next(err); }
});

// ── DELETE /api/admin/users/:id ──────────────────────────────────────────────
// Borra por completo la cuenta de un usuario (mismo efecto que el auto-borrado):
// sus grupos/torneos/fotos pasan a una cuenta anónima, el resto cae en cascada.
router.delete('/users/:id', async (req, res, next) => {
  try {
    const { id } = req.params;
    if (id === req.user.id)
      return res.status(400).json({ error: 'No podés borrar tu propia cuenta desde acá' });

    const sql = getDb();
    const [target] = await sql`SELECT id, username, email FROM users WHERE id = ${id} AND id <> ${ANON_ID}`;
    if (!target) return res.status(404).json({ error: 'Usuario no encontrado' });
    await logAction(sql, req.user.id, id, 'delete_user', { username: target.username, email: target.email });
    const deleted = await deleteUserAccount(id);
    if (!deleted) return res.status(404).json({ error: 'Usuario no encontrado' });

    res.json({ ok: true });
  } catch (err) { next(err); }
});


// ── POST /api/admin/users/:id/extend-plan ────────────────────────────────────
// Suma días a una cortesía activa. Body: { days } (1 a 365).
router.post('/users/:id/extend-plan', async (req, res, next) => {
  try {
    const sql = getDb();
    const days = Math.max(1, Math.min(365, parseInt(req.body?.days ?? '30', 10) || 30));
    const renew = req.body?.renew === true;
    const courts = renew ? await ownerCourtsSql(sql, req.params.id) : [];
    const newAmount = renew && courts.length ? ownerPlanPrice(courts) : null;
    const [sub] = await sql`
      UPDATE subscriptions SET amount = CASE WHEN plan = 'club' AND ${newAmount}::numeric IS NOT NULL THEN ${newAmount}::numeric ELSE amount END,
        ends_at = CASE
          WHEN ${renew}::boolean AND billing_period = 'annual'  THEN ends_at + INTERVAL '1 year'
          WHEN ${renew}::boolean AND billing_period = 'monthly' THEN ends_at + INTERVAL '1 month'
          ELSE GREATEST(ends_at, NOW()) + ${days} * INTERVAL '1 day' END
      WHERE user_id = ${req.params.id} AND status = 'active' AND plan <> 'free'
        AND (billing_period = 'trial' OR mp_preapproval_id IS NULL)
      RETURNING id, plan, billing_period, status, starts_at, ends_at, amount
    `;
    if (!sub) return res.status(409).json({ error: 'No tiene un plan dado a mano para extender' });
    if (renew) await sql`DELETE FROM notifications WHERE type = 'club_plan_price' AND entity_id = ${req.params.id}`;
    await logAction(sql, req.user.id, req.params.id, 'extend_plan', { plan: sub.plan, days, ends_at: sub.ends_at });
    res.json(sub);
  } catch (err) { next(err); }
});

// Los envíos viejos mandaban target free o premium y target_user_ids.
function segmentFromBody(body = {}) {
  if (body.target === 'free') return parseSegment({ target: 'plan', plans: ['free'] });
  if (body.target === 'premium') return parseSegment({ target: 'plan', plans: PLANS });
  if (body.target === 'user') {
    const ids = [].concat(body.user_ids ?? body.target_user_ids ?? [], body.target_user_id ?? []);
    return parseSegment({ target: 'user', user_ids: ids });
  }
  return parseSegment(body);
}

function recipientsQuery(sql, seg, columns) {
  const { where, params } = segmentWhere(seg, ANON_ID);
  return sql.query(`SELECT ${columns} FROM users u WHERE ${where}`, params);
}

async function sendEmails(users, title, body) {
  const batchSize = 50;
  for (let i = 0; i < users.length; i += batchSize) {
    await Promise.allSettled(users.slice(i, i + batchSize).map((u) =>
      resend.emails.send({
        from:    MAIL_FROM,
        to:      u.email,
        subject: title,
        react:   createElement(AdminBroadcastTemplate, {
          title,
          bodyHtml: mdToHtml(personalize(body, u), { linkColor: mailColor.brand }),
        }),
      })
    ));
  }
}

function parseMessage(body = {}) {
  const title = String(body.title ?? '').trim();
  const text = String(body.body ?? '').trim();
  if (!title || !text) return { error: 'Título y cuerpo son requeridos' };
  if (title.length > 120) return { error: 'El título admite hasta 120 caracteres' };
  if (!['app', 'app_email'].includes(body.channel)) return { error: 'Canal inválido' };
  return { title, text, channel: body.channel };
}

// ── POST /api/admin/broadcast/estimate ───────────────────────────────────────
// Cuántas personas reciben el envío. Body: el mismo segmento que /broadcast.
router.post('/broadcast/estimate', async (req, res, next) => {
  try {
    const seg = segmentFromBody(req.body);
    if (seg.error) return res.status(400).json({ error: seg.error });
    const [{ n }] = await recipientsQuery(getDb(), seg, 'COUNT(*)::int AS n');
    res.json({ recipients: n });
  } catch (err) { next(err); }
});

// ── POST /api/admin/broadcast/test ───────────────────────────────────────────
// Manda el mensaje solo al admin que lo escribe; no queda en el historial.
router.post('/broadcast/test', async (req, res, next) => {
  try {
    const msg = parseMessage(req.body);
    if (msg.error) return res.status(400).json({ error: msg.error });
    const sql = getDb();
    const [me] = await sql`SELECT id, email, name FROM users WHERE id = ${req.user.id}`;
    await sql`
      INSERT INTO notifications (id, user_id, type, title, body)
      VALUES (${uid()}, ${me.id}, 'admin_message', ${msg.title}, ${personalize(msg.text, me)})
    `;
    if (msg.channel === 'app_email') await sendEmails([me], msg.title, msg.text);
    res.json({ ok: true });
  } catch (err) { next(err); }
});

// ── POST /api/admin/broadcast ────────────────────────────────────────────────
// Body: { title, body, channel: 'app'|'app_email', target: 'all'|'plan'|'role'|'user', plans?, roles?, user_ids? }.
// El cuerpo admite **negrita**, *itálica* y [texto](url); {nombre} se cambia por el de cada persona.
router.post('/broadcast', async (req, res, next) => {
  try {
    const msg = parseMessage(req.body);
    if (msg.error) return res.status(400).json({ error: msg.error });
    const seg = segmentFromBody(req.body);
    if (seg.error) return res.status(400).json({ error: seg.error });

    const sql = getDb();
    const users = await recipientsQuery(sql, seg, 'u.id, u.email, u.name');
    if (!users.length) return res.status(400).json({ error: 'No hay personas para ese envío' });

    const broadcastId = uid();
    const ids = seg.target === 'user' ? seg.ids : null;
    const [broadcast] = await sql`
      WITH b AS (
        INSERT INTO admin_broadcasts
          (id, admin_id, title, body, target, target_user_id, target_user_ids, segment, channel, recipients)
        VALUES (
          ${broadcastId}, ${req.user.id}, ${msg.title}, ${msg.text}, ${seg.target},
          ${ids?.length === 1 ? ids[0] : null}, ${ids ? JSON.stringify(ids) : null}::jsonb,
          ${segmentDetail(seg) ? JSON.stringify(segmentDetail(seg)) : null}::jsonb,
          ${msg.channel}, ${users.length}
        )
        RETURNING *
      ), n AS (
        INSERT INTO notifications (id, user_id, type, title, body, broadcast_id)
        SELECT x.id, x.user_id, 'admin_message', ${msg.title}, x.body, ${broadcastId}
        FROM unnest(${users.map(() => uid())}::text[], ${users.map((u) => u.id)}::text[], ${users.map((u) => personalize(msg.text, u))}::text[])
          AS x(id, user_id, body)
      )
      SELECT * FROM b
    `;

    if (msg.channel === 'app_email') await sendEmails(users, msg.title, msg.text);

    res.status(201).json({ ok: true, recipients: users.length, broadcast });
  } catch (err) { next(err); }
});

// ── GET /api/admin/broadcasts ────────────────────────────────────────────────
// Historial. read es null en los envíos anteriores al registro de lectura.
router.get('/broadcasts', async (req, res, next) => {
  try {
    const sql = getDb();
    const { page, limit, offset } = parsePage(req.query, { limit: 20, max: 50 });
    const [broadcasts, [{ total }]] = await Promise.all([
      sql`
        SELECT
          b.*,
          u.name      AS admin_name,
          u.username  AS admin_username,
          tu.name     AS target_user_name,
          tu.username AS target_user_username,
          (SELECT CASE WHEN COUNT(*) = 0 THEN NULL ELSE COUNT(*) FILTER (WHERE n.read) END
           FROM notifications n WHERE n.broadcast_id = b.id)::int AS read
        FROM admin_broadcasts b
        JOIN  users u  ON u.id  = b.admin_id
        LEFT JOIN users tu ON tu.id = b.target_user_id
        ORDER BY b.created_at DESC
        LIMIT ${limit} OFFSET ${offset}
      `,
      sql`SELECT COUNT(*)::int AS total FROM admin_broadcasts`,
    ]);
    res.json({ broadcasts, total, page, limit });
  } catch (err) { next(err); }
});

export default router;
