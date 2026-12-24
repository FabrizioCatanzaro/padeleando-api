import { closuresQuery } from './clubClosures.js';
import { bookingClosureError } from '../lib/clubClosures.js';
import { Router } from 'express';
import jwt from 'jsonwebtoken';
import { MercadoPagoConfig, Preference, Payment } from 'mercadopago';
import { getDb, withTransaction } from '../db.js';
import { uid }    from '../uid.js';
import { requireAuth, requireAdmin, optionalAuth } from '../middleware/auth.js';
import { requireClubManage, requireClubBookingManage, requireClubOwner, requireClubStats } from '../middleware/access.js';
import { uploadClubPhoto, uploadClubHeader, uploadClubClaimPhotos } from '../middleware/upload.js';
import { uploadBuffer, deleteByPublicId } from '../lib/cloudinary.js';
import { countBracketPlayed } from '../lib/profileStats.js';
import { arNow } from '../lib/friendlies.js';
import { expandBookingSlots, withinHorizon, addDaysStr, hasStarted, parseBookingHorizon, DEFAULT_BOOKING_HORIZON } from '../lib/bookingSlots.js';
import { parseClubExtras, parseCourtExtras, COURT_WALL_TYPES, clubPhotoLimit } from '../lib/clubProfile.js';

import { activityFrom, buildActivity } from '../lib/clubActivity.js';
import { championCard } from '../lib/homeChampions.js';
import { listOpenFriendlies } from './friendlies.js';
import { CLUB_PLAN_ENABLED, clubMonthlyPrice } from '../lib/planCatalog.js';
import { clubPlanState, parsePlanRequest } from '../lib/clubPlan.js';
import { checkClubPlanPrice } from '../lib/clubPlanPrice.js';
import { saveUserMp, exchangeCode, backWithResult } from '../lib/mpAccount.js';
import { releasePendingLinks } from '../lib/registrationPayment.js';
import { parseClubLocation, parseLocationFilter, hasLocation } from '../lib/clubLocation.js';
import { STAFF_PERMS } from '../lib/clubStaff.js';
import { payConfig, payOptions, bookingPlan, cancelUntil, refundOnCancel, parsePayConfig } from '../lib/bookingPolicy.js';
import { createBookingCheckout, holdUntilFrom, expireHolds, refundBooking } from '../lib/bookingPayment.js';
import { fixedRows, fixedConflict } from '../lib/fixedTurns.js';
import { notifyBooking } from '../lib/bookingMail.js';
import { loadFixedTurns } from './fixedTurns.js';
import { bookingPrice, isDark, parseBands, parseCourtPrices, parseLightFee, parseNoLightFrom } from '../lib/bookingPrice.js';
import { sendClubDecisionMail } from '../lib/clubRequestMail.js';
import { requestBody, parseOwnerClaim, claimPhotos, SIMILAR_CLUB_METERS, RELATIONSHIP_LABEL } from '../lib/clubRequest.js';

const router = Router();

// Cliente de la PLATAFORMA (mismo token que subscriptions.js): lee pagos hechos
// a través de cuentas conectadas por OAuth, sin depender del token de cada club.
const platformMp = new MercadoPagoConfig({ accessToken: process.env.MP_ACCESS_TOKEN });
// El "state" del OAuth de Mercado Pago viaja firmado (no es sesión): identifica
// a qué club atar el token cuando MP redirige de vuelta al callback.
const MP_STATE_SECRET = process.env.JWT_SECRET;

// Normaliza los campos editables de un club desde el body (alta o solicitud).
function clubFields(body = {}) {
  const social = Array.isArray(body.social_links) ? body.social_links : [];
  const schedule = Array.isArray(body.schedule) ? body.schedule : [];
  const courts = body.courts == null || body.courts === ''
    ? null
    : Math.max(0, parseInt(body.courts, 10) || 0);
  // Duración del turno fija en 30 min: se ignora slot_minutes del body
  const slotMinutes = 30;
  return {
    social_links:     social,
    schedule,
    contact_phone:    body.contact_phone?.trim()    || null,
    contact_whatsapp: body.contact_whatsapp?.trim() || null,
    location_name:    body.location_name?.trim()    || null,
    lat:              body.lat ?? null,
    lon:              body.lon ?? null,
    courts,
    slot_minutes:     slotMinutes,
  };
}

// Con ?stats=1 (pestaña Clubes de Padeleros) suma amistosos abiertos y si el club toma reservas en la app.
function clubStatsSql(sql) {
  const now = arNow();
  return sql`
    SELECT c.id, c.header_url, c.contact_whatsapp,
      (SELECT COUNT(*)::int FROM friendly_matches fm
        WHERE fm.club_id = c.id AND fm.status = 'programado' AND fm.visibility = 'publico'
          AND (fm.date > ${now.date}::date OR (fm.date = ${now.date}::date AND fm.start_time > ${now.time}::time))
          AND EXISTS (SELECT 1 FROM friendly_match_players p
                      WHERE p.match_id = fm.id AND p.user_id IS NULL AND p.guest_name IS NULL)) AS open_friendlies,
      (c.owner_id IS NOT NULL AND EXISTS (SELECT 1 FROM club_courts cc WHERE cc.club_id = c.id AND cc.active)) AS bookable,
      (SELECT COUNT(*)::int FROM club_courts cc WHERE cc.club_id = c.id AND cc.active) AS active_courts
    FROM clubs c
  `;
}

function withStats(clubs, stats) {
  const byId = new Map(stats.map((r) => [r.id, r]));
  return clubs.map((c) => {
    const st = byId.get(c.id);
    return { ...c, header_url: st?.header_url ?? null, contact_whatsapp: st?.contact_whatsapp ?? null,
      open_friendlies: st?.open_friendlies ?? 0, bookable: !!st?.bookable, active_courts: st?.active_courts ?? 0 };
  });
}

// ── GET /api/clubs ───────────────────────────────────────────────────────────
// Listado/búsqueda público. Query params: q (string), limit (default 50, máx 100)
router.get('/', async (req, res, next) => {
  try {
    const sql   = getDb();
    const q     = (req.query.q ?? '').trim();
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit ?? '50', 10) || 50));
    const pat   = q ? `%${q}%` : null;

    const stats = req.query.stats === '1';
    const place = parseLocationFilter(req.query);
    const [clubs, extra] = await Promise.all([
      sql`
        SELECT id, name, photo_url, social_links, contact_phone, contact_whatsapp,
        location_name, lat, lon, courts, schedule, created_at, province_id, province, locality
        FROM clubs
        WHERE (${pat}::text IS NULL OR name ILIKE ${pat} OR location_name ILIKE ${pat} OR locality ILIKE ${pat})
          AND (${place.province_id}::text IS NULL OR province_id = ${place.province_id}::text)
          AND (${place.locality}::text IS NULL OR locality = ${place.locality}::text)
        ORDER BY name ASC
        LIMIT ${limit}
      `,
      stats ? clubStatsSql(sql) : [],
    ]);
    res.json(stats ? withStats(clubs, extra) : clubs);
  } catch (err) { next(err); }
});

// ── GET /api/clubs/requests ──────────────────────────────────────────────────
// Solicitudes de alta de club (solo admin). Query param: status (default 'pending')
router.get('/requests', requireAuth, requireAdmin, async (req, res, next) => {
  try {
    const sql    = getDb();
    const status = req.query.status ?? 'pending';
    const rows = await sql`
      SELECT
        r.id, r.name, r.proposed_data, r.previous_data, r.status, r.created_at, r.reviewed_at,
        r.created_club_id, r.club_id, cl.name AS club_name, r.rejection_reason, r.owner_claim,
        (SELECT json_build_object('id', c2.id, 'name', c2.name, 'distance_m', d.meters) FROM clubs c2
         CROSS JOIN LATERAL (SELECT CASE WHEN c2.lat IS NULL OR (r.proposed_data->>'lat') IS NULL THEN NULL
           ELSE ROUND(6371000 * acos(LEAST(1,
             cos(radians((r.proposed_data->>'lat')::float8)) * cos(radians(c2.lat)) *
             cos(radians(c2.lon) - radians((r.proposed_data->>'lon')::float8)) +
             sin(radians((r.proposed_data->>'lat')::float8)) * sin(radians(c2.lat)))))::int END AS meters) d
         WHERE r.club_id IS NULL AND r.status = 'pending' AND c2.id IS DISTINCT FROM r.created_club_id
           AND (c2.name ILIKE '%' || r.name || '%' OR r.name ILIKE '%' || c2.name || '%' OR d.meters <= ${SIMILAR_CLUB_METERS})
         ORDER BY d.meters ASC NULLS LAST
         LIMIT 1) AS similar_club,
        CASE WHEN cl.id IS NOT NULL THEN jsonb_build_object(
          'name',             cl.name,
          'location_name',    cl.location_name,
          'province',         cl.province,
          'locality',         cl.locality,
          'contact_phone',    cl.contact_phone,
          'contact_whatsapp', cl.contact_whatsapp,
          'courts',           cl.courts,
          'social_links',     cl.social_links,
          'schedule',         cl.schedule,
          'lat',              cl.lat,
          'lon',              cl.lon
        ) END AS current_data,
        u.id AS requester_id, u.name AS requester_name, u.username AS requester_username,
        u.avatar_url AS requester_avatar_url
      FROM club_requests r
      JOIN users u ON u.id = r.requested_by
      LEFT JOIN clubs cl ON cl.id = r.club_id
      WHERE ${status} = 'all' OR r.status = ${status}
      ORDER BY r.created_at DESC
    `;
    res.json(rows);
  } catch (err) { next(err); }
});

// ── POST /api/clubs/requests ─────────────────────────────────────────────────
// Un usuario logueado solicita el alta de un club que no encuentra.
router.post('/requests', requireAuth, uploadClubClaimPhotos, async (req, res, next) => {
  try {
    const body = requestBody(req.body);
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    if (!name)             return res.status(400).json({ error: 'El nombre del club es requerido' });
    if (name.length < 2)   return res.status(400).json({ error: 'El nombre del club debe tener más de 2 caracteres' });
    if (name.length > 80)  return res.status(400).json({ error: 'El nombre del club no puede superar los 80 caracteres' });

    const sql = getDb();
    const clubId = body.club_id ?? null;
    const loc = parseClubLocation(body);
    if (loc.error) return res.status(400).json({ error: loc.error });
    if (!clubId) {
      if (!Number.isFinite(Number(body.lat)) || !Number.isFinite(Number(body.lon)) || body.lat == null || body.lon == null)
        return res.status(400).json({ error: 'Marcá la ubicación del club en el mapa' });
      if (!hasLocation(loc.fields)) return res.status(400).json({ error: 'Elegí la provincia y la localidad del club' });
    }
    const owner = clubId ? { claim: null } : parseOwnerClaim(body);
    if (owner.error) return res.status(400).json({ error: owner.error });
    const photos = owner.claim ? claimPhotos(req.files) : null;
    if (owner.claim && !photos)
      return res.status(400).json({ error: 'Subí las 3 fotos: el frente del club, algo que te vincule y una red del club' });
    let previous = null;
    if (clubId) {
      const [existing] = await sql`
        SELECT name, location_name, province, locality, contact_phone, contact_whatsapp, courts, social_links, schedule
        FROM clubs WHERE id = ${clubId}
      `;
      if (!existing) return res.status(404).json({ error: 'Club no encontrado' });
      previous = existing;
    }
    const proposed = { ...clubFields(body), ...loc.fields };
    const requestId = uid();
    let ownerClaim = null;
    if (owner.claim) {
      const folder = `padeleando/club-requests/${requestId}`;
      const [frontUp, proofUp, socialUp] = await Promise.all([
        uploadBuffer(photos.front.buffer,  { folder }),
        uploadBuffer(photos.proof.buffer,  { folder }),
        uploadBuffer(photos.social.buffer, { folder }),
      ]);
      ownerClaim = { ...owner.claim, photo_front_url: frontUp.secure_url, photo_proof_url: proofUp.secure_url, photo_social_url: socialUp.secure_url };
    }
    const [request] = await sql`
      INSERT INTO club_requests (id, requested_by, name, proposed_data, club_id, previous_data, owner_claim)
      VALUES (${requestId}, ${req.user.id}, ${name}, ${JSON.stringify(proposed)}::jsonb, ${clubId},
              ${previous ? JSON.stringify(previous) : null}::jsonb, ${ownerClaim ? JSON.stringify(ownerClaim) : null}::jsonb)
      RETURNING id, name, proposed_data, status, created_at, club_id, (owner_claim IS NOT NULL) AS with_claim
    `;

    // Notificar a los admins (best-effort: no romper la solicitud si falla).
    try {
      const admins = await sql`SELECT id FROM users WHERE role = 'admin'`;
      const body = clubId
        ? `solicitó cambios para el club "${name}"`
        : `solicitó agregar el club "${name}"${ownerClaim ? ' y reclamó ser el dueño' : ''}`;
      for (const admin of admins) {
        if (admin.id === req.user.id) continue;
        await sql`
          INSERT INTO notifications (id, user_id, type, actor_id, entity_id, body)
          VALUES (${uid()}, ${admin.id}, 'club_request', ${req.user.id}, ${request.id}, ${body})
        `;
      }
    } catch (notifyErr) {
      console.error('No se pudo notificar a los admins de la solicitud de club:', notifyErr.message);
    }

    res.status(201).json(request);
  } catch (err) { next(err); }
});

// ── PATCH /api/clubs/requests/:id ────────────────────────────────────────────
// Admin aprueba (crea el club precargado) o rechaza una solicitud.
// Body: { action: 'approve' | 'reject', rejection_reason? }
router.patch('/requests/:id', requireAuth, requireAdmin, async (req, res, next) => {
  try {
    const sql    = getDb();
    const action = req.body?.action;
    if (!['approve', 'reject'].includes(action))
      return res.status(400).json({ error: "action debe ser 'approve' o 'reject'" });

    const [request] = await sql`SELECT * FROM club_requests WHERE id = ${req.params.id}`;
    if (!request) return res.status(404).json({ error: 'Solicitud no encontrada' });
    if (request.status !== 'pending')
      return res.status(400).json({ error: 'La solicitud ya fue procesada' });

    if (action === 'reject') {
      const reason = String(req.body?.rejection_reason ?? '').trim().slice(0, 300) || null;
      const [updated] = await sql`
        UPDATE club_requests
        SET status = 'rejected', reviewed_by = ${req.user.id}, reviewed_at = NOW(), rejection_reason = ${reason}
        WHERE id = ${request.id}
        RETURNING id, status
      `;

      // Avisarle a quien pidió el cambio (best-effort: no romper el rechazo si falla).
      try {
        await sql`
          INSERT INTO notifications (id, user_id, type, actor_id, entity_id, body)
          VALUES (${uid()}, ${request.requested_by}, 'club_request', ${req.user.id}, ${request.id},
                  ${`Tu solicitud para "${request.name}" fue rechazada${reason ? `. Motivo: ${reason}` : ''}`})
        `;
      } catch (notifyErr) {
        console.error('No se pudo notificar el rechazo de la solicitud de club:', notifyErr.message);
      }
      if (!request.club_id) {
        sendClubDecisionMail(sql, { userId: request.requested_by, kind: 'rejected', reason, clubName: request.name })
          .catch((e) => console.error('mail de solicitud de club:', e.message));
      }

      return res.json(updated);
    }

    // approve → aplicar los datos propuestos
    const f = clubFields(request.proposed_data ?? {});
    const proposedLoc = parseClubLocation(request.proposed_data ?? {});
    const ovLoc = parseClubLocation(req.body ?? {});
    if (ovLoc.error) return res.status(400).json({ error: ovLoc.error });
    const loc = hasLocation(ovLoc.fields) ? ovLoc.fields : (proposedLoc.fields ?? ovLoc.fields);
    const assignOwner = Boolean(request.owner_claim) && req.body?.assign_owner === true;

    // Override de ubicación: si el admin reubicó el pin al aprobar, pisa lat/lon
    // (y la dirección) de la solicitud con las coordenadas verificadas.
    const ovLat = Number(req.body?.lat);
    const ovLon = Number(req.body?.lon);
    if (Number.isFinite(ovLat) && Number.isFinite(ovLon)) {
      f.lat = ovLat;
      f.lon = ovLon;
      if (typeof req.body?.location_name === 'string' && req.body.location_name.trim())
        f.location_name = req.body.location_name.trim();
    }
    let club;
    if (request.club_id) {
      // Solicitud de edición: actualizar el club existente.
      [club] = await sql`
        UPDATE clubs SET
          name             = ${request.name},
          social_links     = ${JSON.stringify(f.social_links)}::jsonb,
          contact_phone    = ${f.contact_phone},
          contact_whatsapp = ${f.contact_whatsapp},
          location_name    = ${f.location_name},
          lat              = ${f.lat},
          lon              = ${f.lon},
          courts           = ${f.courts},
          slot_minutes     = ${f.slot_minutes},
          schedule         = ${JSON.stringify(f.schedule)}::jsonb,
          province_id      = COALESCE(${loc.province_id}, province_id),
          province         = COALESCE(${loc.province}, province),
          department       = CASE WHEN ${loc.province_id}::text IS NULL THEN department ELSE ${loc.department} END,
          locality         = COALESCE(${loc.locality}, locality),
          location_review  = CASE WHEN ${loc.province_id}::text IS NULL THEN location_review ELSE false END,
          location_checked_at = CASE WHEN ${loc.province_id}::text IS NULL THEN location_checked_at ELSE NOW() END
        WHERE id = ${request.club_id}
        RETURNING id, name, photo_url, social_links, contact_phone, contact_whatsapp,
        location_name, lat, lon, courts, slot_minutes, schedule, created_at
      `;
      if (!club) return res.status(404).json({ error: 'El club a editar ya no existe' });
    } else {
      // Solicitud de alta: crear un club nuevo.
      [club] = await sql`
        INSERT INTO clubs (
          id, name, social_links, contact_phone, contact_whatsapp,
          location_name, lat, lon, courts, schedule, slot_minutes,
          province_id, province, department, locality, location_checked_at, owner_id
        ) VALUES (
          ${uid()}, ${request.name},
          ${JSON.stringify(f.social_links)}::jsonb, ${f.contact_phone}, ${f.contact_whatsapp},
          ${f.location_name}, ${f.lat}, ${f.lon}, ${f.courts}, ${JSON.stringify(f.schedule)}::jsonb, ${f.slot_minutes},
          ${loc.province_id}, ${loc.province}, ${loc.department}, ${loc.locality},
          CASE WHEN ${loc.province_id}::text IS NULL THEN NULL ELSE NOW() END,
          ${assignOwner ? request.requested_by : null}
        )
        RETURNING id, name, photo_url, social_links, contact_phone, contact_whatsapp,
        location_name, lat, lon, courts, slot_minutes, schedule, created_at, province, locality, owner_id
      `;
      if (request.owner_claim) {
        const c = request.owner_claim;
        const [requester] = await sql`SELECT name FROM users WHERE id = ${request.requested_by}`;
        await sql`
          INSERT INTO club_claims (
            id, club_id, requested_by, full_name, phone, relationship, note,
            photo_front_url, photo_proof_url, photo_social_url,
            status, rejection_reason, reviewed_by, reviewed_at
          ) VALUES (
            ${uid()}, ${club.id}, ${request.requested_by}, ${requester?.name ?? request.name}, ${c.phone},
            ${RELATIONSHIP_LABEL[c.relationship] ?? c.relationship}, ${c.note ?? null},
            ${c.photo_front_url}, ${c.photo_proof_url}, ${c.photo_social_url},
            ${assignOwner ? 'approved' : 'rejected'}, ${assignOwner ? null : 'Se aprobó el club sin dueño'},
            ${req.user.id}, NOW()
          )
        `;
      }
      // Backfill: categorías y torneos que esperaban este club quedan vinculados.
      await sql`
        UPDATE groups SET club_id = ${club.id}, pending_club_request_id = NULL
        WHERE pending_club_request_id = ${request.id}
      `;
      await sql`
        UPDATE tournaments SET club_id = ${club.id}, pending_club_request_id = NULL
        WHERE pending_club_request_id = ${request.id}
      `;
    }
    await sql`
      UPDATE club_requests
      SET status = 'approved', reviewed_by = ${req.user.id}, reviewed_at = NOW(),
          created_club_id = ${club.id}
      WHERE id = ${request.id}
    `;

    // Avisarle a quien pidió el cambio (best-effort: no romper la aprobación si falla).
    try {
      const body = request.club_id
        ? `Tus cambios para "${club.name}" fueron aprobados`
        : assignOwner
          ? `Tu club "${club.name}" fue aprobado y ya figurás como dueño`
          : request.owner_claim
            ? `Tu club "${club.name}" ya está en Padeleando. No pudimos verificar que seas el dueño: escribinos si querés reclamarlo de nuevo`
            : `Tu club "${club.name}" fue aprobado y ya está en Padeleando`;
      await sql`
        INSERT INTO notifications (id, user_id, type, actor_id, entity_id, body)
        VALUES (${uid()}, ${request.requested_by}, 'club_request', ${req.user.id}, ${request.id}, ${body})
      `;
    } catch (notifyErr) {
      console.error('No se pudo notificar la aprobación de la solicitud de club:', notifyErr.message);
    }
    if (!request.club_id) {
      const kind = assignOwner ? 'owner' : request.owner_claim ? 'unclaimed' : 'approved';
      sendClubDecisionMail(sql, { userId: request.requested_by, kind, clubName: club.name, clubId: club.id })
        .catch((e) => console.error('mail de solicitud de club:', e.message));
    }

    res.json({ status: 'approved', club });
  } catch (err) { next(err); }
});

// GET /api/clubs/claims: reclamos de club (solo admin), ?status=pending por defecto
router.get('/claims', requireAuth, requireAdmin, async (req, res, next) => {
  try {
    const sql    = getDb();
    const status = req.query.status ?? 'pending';
    const rows = await sql`
      SELECT
        c.id, c.club_id, c.full_name, c.phone, c.relationship, c.note,
        c.photo_front_url, c.photo_proof_url, c.photo_social_url,
        c.status, c.rejection_reason, c.created_at, c.reviewed_at,
        cl.name AS club_name,
        u.id AS requester_id, u.name AS requester_name, u.username AS requester_username,
        u.avatar_url AS requester_avatar_url
      FROM club_claims c
      JOIN users u  ON u.id  = c.requested_by
      JOIN clubs cl ON cl.id = c.club_id
      WHERE ${status} = 'all' OR c.status = ${status}
      ORDER BY c.created_at DESC
    `;
    res.json(rows);
  } catch (err) { next(err); }
});

// PATCH /api/clubs/claims/:id: admin aprueba o rechaza (el rechazo lleva motivo)
router.patch('/claims/:id', requireAuth, requireAdmin, async (req, res, next) => {
  try {
    const sql    = getDb();
    const action = req.body?.action;
    if (!['approve', 'reject'].includes(action))
      return res.status(400).json({ error: "action debe ser 'approve' o 'reject'" });

    const [claim] = await sql`SELECT * FROM club_claims WHERE id = ${req.params.id}`;
    if (!claim) return res.status(404).json({ error: 'Reclamo no encontrado' });
    if (claim.status !== 'pending')
      return res.status(400).json({ error: 'El reclamo ya fue procesado' });

    if (action === 'reject') {
      const reason = req.body?.rejection_reason?.trim();
      if (!reason) return res.status(400).json({ error: 'Contale al reclamante por qué se rechaza' });

      const [updated] = await sql`
        UPDATE club_claims
        SET status = 'rejected', rejection_reason = ${reason},
            reviewed_by = ${req.user.id}, reviewed_at = NOW()
        WHERE id = ${claim.id}
        RETURNING id, status, rejection_reason
      `;

      const [club] = await sql`SELECT name FROM clubs WHERE id = ${claim.club_id}`;
      await sql`
        INSERT INTO notifications (id, user_id, type, actor_id, entity_id, body)
        VALUES (${uid()}, ${claim.requested_by}, 'club_claim', ${req.user.id}, ${claim.id},
                ${`Tu reclamo del club "${club?.name ?? ''}" fue rechazado: ${reason}`})
      `;

      return res.json(updated);
    }

    // approve: WHERE owner_id IS NULL evita pisar un dueño si dos reclamos se aprueban a la vez
    const [club] = await sql`
      UPDATE clubs SET owner_id = ${claim.requested_by}
      WHERE id = ${claim.club_id} AND owner_id IS NULL
      RETURNING id, name
    `;
    if (!club) return res.status(400).json({ error: 'El club ya tiene un dueño verificado' });

    await sql`
      UPDATE club_claims
      SET status = 'approved', reviewed_by = ${req.user.id}, reviewed_at = NOW()
      WHERE id = ${claim.id}
    `;

    await sql`
      INSERT INTO notifications (id, user_id, type, actor_id, entity_id, body)
      VALUES (${uid()}, ${claim.requested_by}, 'club_claim', ${req.user.id}, ${claim.id},
              ${`Ya sos el dueño verificado de "${club.name}"`})
    `;

    res.json({ status: 'approved', club });
  } catch (err) { next(err); }
});

// ── GET /api/clubs/nearby?lat=&lon=&radius= ──────────────────────────────────
// Clubes con ubicación cercana (Haversine, radio en km, máx 100).
router.get('/nearby', async (req, res, next) => {
  try {
    const lat    = parseFloat(req.query.lat);
    const lon    = parseFloat(req.query.lon);
    const radius = Math.min(parseFloat(req.query.radius) || 20, 100);
    if (isNaN(lat) || isNaN(lon)) return res.status(400).json({ error: 'lat y lon requeridos' });

    const sql = getDb();
    const stats = req.query.stats === '1';
    const [clubs, extra] = await Promise.all([sql`
      SELECT c.id, c.name, c.photo_url, c.location_name, c.lat, c.lon, c.courts, c.province, c.locality,
             ROUND(
               (6371 * acos(
                 LEAST(1, cos(radians(${lat})) * cos(radians(c.lat)) *
                 cos(radians(c.lon) - radians(${lon})) +
                 sin(radians(${lat})) * sin(radians(c.lat)))
               ))::numeric, 1
             ) AS distance_km
      FROM clubs c
      WHERE c.lat IS NOT NULL
        AND c.lon IS NOT NULL
        AND (6371 * acos(
          LEAST(1, cos(radians(${lat})) * cos(radians(c.lat)) *
          cos(radians(c.lon) - radians(${lon})) +
          sin(radians(${lat})) * sin(radians(c.lat)))
        )) <= ${radius}
      ORDER BY distance_km ASC
      LIMIT 20
    `, stats ? clubStatsSql(sql) : []]);
    res.json(stats ? withStats(clubs, extra) : clubs);
  } catch (err) { next(err); }
});

// ── GET /api/clubs/:id ───────────────────────────────────────────────────────
router.get('/:id', optionalAuth, async (req, res, next) => {
  try {
    const sql      = getDb();
    const viewerId = req.user?.id ?? null;
    // Los agregados del riel viajan junto al club: cada await es un viaje propio
    // a la base, y para un id inexistente las dos consultas extra dan vacío, así
    // que el 404 se resuelve igual después. Se cuentan sólo las categorías
    // públicas, igual que la lista de eventos: si no, el riel delataría cuánto
    // se juega en una categoría privada.
    // Las canchas reales (Fase 2) viajan junto al club en la misma tanda:
    // sólo las activas para quien no puede gestionar el club (el dueño/admin
    // ve también las deshabilitadas temporalmente, para poder reactivarlas).
    // Filtrar por gestión exacta requiere saber owner_id, que recién se sabe
    // con `club` resuelto -- se filtra en JS un poco más abajo.
    const [[club], [agg], brackets, courtsList, [pendingBookings], photos, [follows], priceBands, [staff], closures] = await Promise.all([
      sql`
        SELECT c.id, c.name, c.photo_url, c.header_url, c.social_links,
        c.contact_phone, c.contact_whatsapp,
        c.location_name, c.lat, c.lon, c.courts, c.slot_minutes, c.schedule, c.created_at,
        c.amenities, c.amenities_other, c.contact_email,
        c.province_id, c.province, c.department, c.locality, c.light_fee, c.booking_horizon_days,
        c.booking_auto_confirm, c.booking_pay_full, c.booking_pay_deposit, c.booking_deposit_type,
        c.booking_deposit_value, c.booking_pay_club, c.booking_cancel_hours, c.booking_daily_mail, c.booking_mail_each,
        (c.owner_id IS NOT NULL)          AS has_owner,
        COALESCE(c.owner_id = ${viewerId}, false) AS is_owner,
        c.owner_visible,
        CASE WHEN c.owner_visible THEN ou.name        ELSE NULL END AS owner_display_name,
        CASE WHEN c.owner_visible THEN ou.username     ELSE NULL END AS owner_username,
        CASE WHEN c.owner_visible THEN ou.avatar_url    ELSE NULL END AS owner_avatar_url,
        (c.mp_access_token IS NOT NULL) AS mp_connected,
        (c.owner_id IS NOT NULL AND (NOT ${CLUB_PLAN_ENABLED} OR club_plan_active(c.owner_id))) AS can_collect_online,
        (${CLUB_PLAN_ENABLED}::boolean AND club_plan_active(c.owner_id)) AS owner_has_club_plan,
        ou.club_trial_ends_at AS plan_trial_ends_at,
        club_plan_paid(c.owner_id) AS plan_paid,
        (SELECT row_to_json(x) FROM (
           SELECT s.starts_at, s.ends_at, s.amount, s.billing_period FROM subscriptions s
           WHERE s.user_id = c.owner_id AND s.plan = 'club' AND s.status = 'active'
           ORDER BY s.created_at DESC LIMIT 1) x) AS plan_sub,
        (SELECT r.created_at FROM club_plan_requests r WHERE r.club_id = c.id AND r.status = 'pending') AS plan_requested_at
        FROM clubs c
        LEFT JOIN users ou ON ou.id = c.owner_id
        WHERE c.id = ${req.params.id}
      `,
      sql`
        SELECT
          COUNT(DISTINCT t.id)::int       AS torneos,
          COUNT(DISTINCT t.group_id)::int AS categorias,
          (SELECT COUNT(*)::int
             FROM matches m
             JOIN tournaments mt ON mt.id = m.tournament_id
             JOIN groups mg ON mg.id = mt.group_id AND mg.is_public = true
            WHERE mt.club_id = ${req.params.id} AND NOT m.walkover) AS partidos,
          (SELECT COUNT(DISTINCT tp.player_id)::int
             FROM tournament_players tp
             JOIN tournaments pt ON pt.id = tp.tournament_id
             JOIN groups pg ON pg.id = pt.group_id AND pg.is_public = true
            WHERE pt.club_id = ${req.params.id})                AS jugadores
        FROM tournaments t
        JOIN groups g ON g.id = t.group_id AND g.is_public = true
        WHERE t.club_id = ${req.params.id}
      `,
      // El cuadro (americano o playoffs de liga) no vive en `matches`: se cuenta aparte.
      sql`
        SELECT t.bracket, t.bracket_plata
        FROM tournaments t
        JOIN groups g ON g.id = t.group_id AND g.is_public = true
        WHERE t.club_id = ${req.params.id}
          AND t.bracket IS NOT NULL
      `,
      // Trae TODAS las canchas acá (activas e inactivas): se filtran abajo.
      sql`
        SELECT id, name, floor_type, wall_type, covered, lit, external_play, price_30, price_60, floor_color, description, no_light_from, active, sort_order
        FROM club_courts WHERE club_id = ${req.params.id}
        ORDER BY sort_order ASC, created_at ASC
      `,
      // Cuenta grupos de reservas, no filas: un grupo de varios turnos son varias filas
      sql`SELECT COUNT(DISTINCT group_id)::int AS n FROM bookings WHERE club_id = ${req.params.id} AND status = 'pending'`,
      sql`SELECT id, url FROM club_photos WHERE club_id = ${req.params.id} ORDER BY created_at`,
      sql`
        SELECT COUNT(*)::int AS n, COALESCE(bool_or(user_id = ${viewerId}), false) AS mine
        FROM club_follows WHERE club_id = ${req.params.id}
      `,
      bandsQuery(sql, req.params.id),
      sql`SELECT perms FROM club_staff WHERE club_id = ${req.params.id} AND user_id = ${viewerId}`,
      closuresQuery(sql, req.params.id, todayStr()),
    ]);

    if (!club) return res.status(404).json({ error: 'Club no encontrado' });

    const bracketPlayed = brackets.reduce((n, r) => n + countBracketPlayed(r.bracket) + countBracketPlayed(r.bracket_plata), 0);
    const perms = staff?.perms ?? [];
    const isManager = req.user?.role === 'admin' || club.is_owner === true || perms.includes('config');
    const courts_list = isManager ? courtsList : courtsList.filter((c) => c.active);
    // Más estricto que isManager: el admin solo gestiona reservas de clubes sin dueño
    const canManageBookings = club.is_owner === true || (req.user?.role === 'admin' && !club.has_owner) || perms.includes('reservas');

    const { owner_has_club_plan, plan_trial_ends_at, plan_paid, plan_sub, plan_requested_at, ...publicClub } = club;
    const seesPlan = isManager || canManageBookings || perms.length > 0;
    res.json({
      ...publicClub,
      photos,
      photo_limit: isManager ? clubPhotoLimit(owner_has_club_plan) : undefined,
      followers_count: follows?.n ?? 0,
      is_following: !!follows?.mine,
      courts_list,
      price_bands: priceBands,
      closures,
      can_manage: isManager,
      viewer_perms: club.is_owner ? STAFF_PERMS : perms,
      can_manage_bookings: canManageBookings,
      club_plan: seesPlan ? clubPlanState({
        enabled: CLUB_PLAN_ENABLED, paid: plan_paid, sub: club.is_owner || req.user?.role === 'admin' ? plan_sub : null,
        trialEndsAt: plan_trial_ends_at, requestedAt: plan_requested_at,
      }) : undefined,
      plan_price: club.is_owner || req.user?.role === 'admin' ? clubMonthlyPrice(courtsList) : undefined,
      pending_bookings_count: canManageBookings ? (pendingBookings?.n ?? 0) : undefined,
      stats: {
        torneos:    agg?.torneos    ?? 0,
        categorias: agg?.categorias ?? 0,
        jugadores:  agg?.jugadores  ?? 0,
        partidos:   (agg?.partidos  ?? 0) + bracketPlayed,
      },
    });
  } catch (err) { next(err); }
});

// ── GET /api/clubs/:id/events ────────────────────────────────────────────────
// Torneos jugados en el club (solo de categorías públicas), agrupados por estado.
router.get('/:id/events', async (req, res, next) => {
  try {
    const sql = getDb();
    const clubId = req.params.id;
    const today = arNow().date;
    const from = activityFrom(today);
    const [[club], rows, champions, friendlies, activityRows] = await Promise.all([
      sql`SELECT id FROM clubs WHERE id = ${clubId}`,
      sql`
      SELECT
        t.id, t.name, t.format, t.mode, t.status, t.event_date, t.event_time, t.created_at,
        t.flyer_url, COALESCE(t.level, g.level) AS level,
        (SELECT ph.url FROM tournament_photos ph WHERE ph.tournament_id = t.id AND ph.is_cover ORDER BY ph.created_at DESC LIMIT 1) AS cover_url,
        (t.status <> 'finished' AND COALESCE(t.signup_open, g.signup_open, false)
         AND (t.event_date IS NULL OR t.event_date >= ${today}::date)) AS signup_open,
        -- No alcanza con IS NOT NULL: live_match queda en un array vacío cuando
        -- se cierra el último partido, y una jornada terminada conserva el
        -- payload viejo. Misma condición que la consulta live de GET /api/home.
        (t.status <> 'finished'
         AND jsonb_typeof(t.live_match) = 'array'
         AND jsonb_array_length(t.live_match) > 0) AS has_live,
        g.id AS group_id, g.name AS group_name, g.emojis AS group_emojis,
        u.username AS owner_username, u.name AS owner_name, u.avatar_url AS owner_avatar_url,
        (SELECT COUNT(*)::int FROM tournament_players tp WHERE tp.tournament_id = t.id) AS players_count,
        (SELECT COUNT(*)::int FROM matches m WHERE m.tournament_id = t.id) AS match_count
      FROM tournaments t
      JOIN groups g ON g.id = t.group_id
      LEFT JOIN users u ON u.id = g.user_id
      WHERE t.club_id = ${clubId} AND g.is_public = true
      ORDER BY COALESCE(t.event_date, t.created_at::date) DESC
    `,
      sql`
        SELECT t.id, t.name, t.format, t.bracket->'final' AS final,
               COALESCE(t.level, g.level) AS level,
               COALESCE(t.event_date, (SELECT MIN(m.played_at)::date FROM matches m WHERE m.tournament_id = t.id), t.created_at::date) AS played_on,
               g.id AS group_id, g.name AS group_name,
               ou.name AS owner_name, ou.username AS owner_username,
               COALESCE(u1.name, p1.name) AS p1_name, u1.avatar_url AS p1_avatar, u1.username AS p1_username,
               COALESCE(u2.name, p2.name) AS p2_name, u2.avatar_url AS p2_avatar, u2.username AS p2_username
        FROM   tournaments t
        JOIN   groups g  ON g.id = t.group_id
        JOIN   users  ou ON ou.id = g.user_id
        JOIN   pairs  pr ON pr.tournament_id = t.id AND pr.id = t.bracket->'final'->>'winner_id'
        LEFT   JOIN players p1 ON p1.id = pr.p1_id
        LEFT   JOIN users   u1 ON u1.id = p1.user_id
        LEFT   JOIN players p2 ON p2.id = pr.p2_id
        LEFT   JOIN users   u2 ON u2.id = p2.user_id
        WHERE  t.club_id = ${clubId} AND g.is_public = true
          AND  t.status = 'finished'
          AND  t.bracket->'final'->>'winner_id' IS NOT NULL
        ORDER  BY played_on DESC, t.created_at DESC
        LIMIT  3
      `,
      listOpenFriendlies(sql, 20, clubId),
      sql`
        WITH tt AS (
          SELECT t.id, COALESCE(t.event_date, t.created_at::date) AS d
          FROM tournaments t JOIN groups g ON g.id = t.group_id AND g.is_public = true
          WHERE t.club_id = ${clubId}
        ), people AS (
          SELECT tt.d, COALESCE('u:' || p.user_id, 'n:' || lower(trim(p.name))) AS k
          FROM tt JOIN tournament_players tp ON tp.tournament_id = tt.id JOIN players p ON p.id = tp.player_id
          UNION ALL
          SELECT fm.date, COALESCE('u:' || fp.user_id, 'n:' || lower(trim(fp.guest_name)))
          FROM friendly_matches fm JOIN friendly_match_players fp ON fp.match_id = fm.id
          WHERE fm.club_id = ${clubId} AND fm.status = 'confirmado'
            AND (fp.user_id IS NOT NULL OR fp.guest_name IS NOT NULL)
        )
        SELECT 'torneos' AS serie, 'm' AS kind, to_char(d, 'YYYY-MM') AS key, COUNT(*)::int AS n FROM tt WHERE d >= ${from}::date GROUP BY 3
        UNION ALL SELECT 'torneos', 'y', to_char(d, 'YYYY'), COUNT(*)::int FROM tt GROUP BY 3
        UNION ALL SELECT 'jugadores', 'm', to_char(d, 'YYYY-MM'), COUNT(DISTINCT k)::int FROM people WHERE d >= ${from}::date GROUP BY 3
        UNION ALL SELECT 'jugadores', 'y', to_char(d, 'YYYY'), COUNT(DISTINCT k)::int FROM people GROUP BY 3
        UNION ALL SELECT 'jugadores', 'total', 'total', COUNT(DISTINCT k)::int FROM people
      `,
    ]);
    if (!club) return res.status(404).json({ error: 'Club no encontrado' });

    const events = { upcoming: [], ongoing: [], past: [] };
    for (const t of rows) {
      // Estados: finished / ongoing ('en curso') / upcoming ('próximamente').
      // 'en curso' si hay un partido EN VIVO o ya se jugó algún partido (la fecha no importa).
      if (t.status === 'finished') events.past.push(t);
      else if (t.has_live || (t.match_count ?? 0) > 0) events.ongoing.push(t);
      else events.upcoming.push(t);
    }
    // upcoming en orden cronológico ascendente (lo más próximo primero)
    events.upcoming.reverse();
    res.json({
      ...events,
      champions: champions.map(championCard),
      friendlies,
      activity: buildActivity(activityRows, today),
    });
  } catch (err) { next(err); }
});

// POST /api/clubs/:id/claim: reclamo de identidad con 3 fotos, lo resuelve un admin
// POST /api/clubs/:id/plan-request: el dueño pide el plan Club; los admins lo ven en "Para revisar"
router.post('/:id/plan-request', requireAuth, requireClubOwner, async (req, res, next) => {
  try {
    if (!req.accessCtx.is_owner) return res.status(403).json({ error: 'Solo el dueño pide el plan' });
    const { phone, note } = parsePlanRequest(req.body);
    const sql = getDb();
    const [row] = await sql`
      WITH r AS (
        INSERT INTO club_plan_requests (id, club_id, user_id, phone, note)
        VALUES (${uid()}, ${req.params.id}, ${req.user.id}, ${phone}, ${note})
        ON CONFLICT (club_id) WHERE status = 'pending' DO NOTHING
        RETURNING id, created_at
      ),
      n AS (
        INSERT INTO notifications (id, user_id, type, actor_id, entity_id, body)
        SELECT substr(md5(random()::text || u.id), 1, 7), u.id, 'club_plan_request', ${req.user.id}, ${req.params.id}, ${req.accessCtx.name}
        FROM users u, r WHERE u.role = 'admin'
      )
      SELECT created_at FROM r
      UNION ALL
      SELECT created_at FROM club_plan_requests WHERE club_id = ${req.params.id} AND status = 'pending'
      LIMIT 1
    `;
    res.status(201).json({ requested_at: row?.created_at ?? new Date().toISOString() });
  } catch (err) { next(err); }
});

router.post('/:id/claim', requireAuth, uploadClubClaimPhotos, async (req, res, next) => {
  try {
    const sql = getDb();
    const [club] = await sql`SELECT id, name, owner_id FROM clubs WHERE id = ${req.params.id}`;
    if (!club) return res.status(404).json({ error: 'Club no encontrado' });
    if (club.owner_id) return res.status(400).json({ error: 'Este club ya tiene un dueño verificado' });

    const fullName     = req.body?.full_name?.trim();
    const phone        = req.body?.phone?.trim();
    const relationship = req.body?.relationship?.trim();
    const note          = req.body?.note?.trim() || null;
    if (!fullName)     return res.status(400).json({ error: 'Tu nombre completo es requerido' });
    if (!phone)        return res.status(400).json({ error: 'Un teléfono de contacto es requerido' });
    if (!relationship) return res.status(400).json({ error: 'Contanos tu relación con el club' });

    const files  = req.files ?? {};
    const front  = files.photo_front?.[0];
    const proof  = files.photo_proof?.[0];
    const social = files.photo_social?.[0];
    if (!front || !proof || !social)
      return res.status(400).json({ error: 'Las 3 fotos son obligatorias: frente del club, algo que te vincule a él, y una red social del club' });

    const [existingPending] = await sql`
      SELECT id FROM club_claims WHERE club_id = ${club.id} AND status = 'pending'
    `;
    if (existingPending) return res.status(400).json({ error: 'Ya hay un reclamo pendiente de revisión para este club' });

    const folder = `padeleando/clubs/${club.id}/claims`;
    const [frontUp, proofUp, socialUp] = await Promise.all([
      uploadBuffer(front.buffer,  { folder }),
      uploadBuffer(proof.buffer,  { folder }),
      uploadBuffer(social.buffer, { folder }),
    ]);

    const [claim] = await sql`
      INSERT INTO club_claims (
        id, club_id, requested_by, full_name, phone, relationship, note,
        photo_front_url, photo_proof_url, photo_social_url
      ) VALUES (
        ${uid()}, ${club.id}, ${req.user.id}, ${fullName}, ${phone}, ${relationship}, ${note},
        ${frontUp.secure_url}, ${proofUp.secure_url}, ${socialUp.secure_url}
      )
      RETURNING id, club_id, status, created_at
    `;

    // Notificar a los admins (best-effort: no romper el reclamo si falla).
    try {
      const admins = await sql`SELECT id FROM users WHERE role = 'admin'`;
      for (const admin of admins) {
        if (admin.id === req.user.id) continue;
        await sql`
          INSERT INTO notifications (id, user_id, type, actor_id, entity_id, body)
          VALUES (${uid()}, ${admin.id}, 'club_claim', ${req.user.id}, ${claim.id}, ${`reclamó ser dueño del club "${club.name}"`})
        `;
      }
    } catch (notifyErr) {
      console.error('No se pudo notificar a los admins del reclamo de club:', notifyErr.message);
    }

    res.status(201).json(claim);
  } catch (err) {
    // El índice único corta la carrera; solo hay que traducir el error
    if (err?.code === '23505') return res.status(400).json({ error: 'Ya hay un reclamo pendiente de revisión para este club' });
    next(err);
  }
});

// ── POST /api/clubs ──────────────────────────────────────────────────────────
// Alta de club (solo admin). La foto se sube aparte en POST /:id/photo.
router.post('/', requireAuth, requireAdmin, async (req, res, next) => {
  try {
    const name = req.body?.name?.trim();
    if (!name)            return res.status(400).json({ error: 'El nombre del club es requerido' });
    if (name.length < 2)  return res.status(400).json({ error: 'El nombre del club debe tener más de 2 caracteres' });
    if (name.length > 80) return res.status(400).json({ error: 'El nombre del club no puede superar los 80 caracteres' });

    const sql = getDb();
    const f = clubFields(req.body);
    const loc = parseClubLocation(req.body);
    if (loc.error) return res.status(400).json({ error: loc.error });
    const l = loc.fields;
    const [club] = await sql`
      INSERT INTO clubs (
        id, name, social_links, contact_phone, contact_whatsapp,
        location_name, lat, lon, courts, schedule, slot_minutes,
        province_id, province, department, locality, location_checked_at
      ) VALUES (
        ${uid()}, ${name},
        ${JSON.stringify(f.social_links)}::jsonb, ${f.contact_phone}, ${f.contact_whatsapp},
        ${f.location_name}, ${f.lat}, ${f.lon}, ${f.courts}, ${JSON.stringify(f.schedule)}::jsonb, ${f.slot_minutes},
        ${l.province_id}, ${l.province}, ${l.department}, ${l.locality},
        CASE WHEN ${l.province_id}::text IS NULL THEN NULL ELSE NOW() END
      )
      RETURNING id, name, photo_url, social_links, contact_phone, contact_whatsapp,
      location_name, lat, lon, courts, schedule, slot_minutes, created_at, province_id, province, department, locality
    `;
    res.status(201).json(club);
  } catch (err) { next(err); }
});

// ── PUT /api/clubs/:id ───────────────────────────────────────────────────────
// El dueño verificado o un admin pueden editar los mismos campos, con una
// excepción: si el que edita NO es admin y toca nombre o ubicación (terreno
// fértil para fraude -- mover el pin, robar el nombre de otro club), ese
// cambio puntual no se aplica al toque -- se manda a la misma cola de
// revisión que ya existe para "solicitar cambios" (club_requests), con el
// resto de los campos (fotos, contacto, horario, canchas, redes) aplicados
// de inmediato como siempre. El admin lo aprueba o rechaza desde la misma
// bandeja de AdminClubRequests, sin pantalla nueva.
router.put('/:id', requireAuth, requireClubManage, async (req, res, next) => {
  try {
    const sql     = getDb();
    const isAdmin = req.accessCtx.is_admin;

    const name = req.body?.name?.trim();
    if (name !== undefined) {
      if (name.length < 2)  return res.status(400).json({ error: 'El nombre del club debe tener más de 2 caracteres' });
      if (name.length > 80) return res.status(400).json({ error: 'El nombre del club no puede superar los 80 caracteres' });
    }

    const f = clubFields(req.body);
    const ownerVisible = typeof req.body?.owner_visible === 'boolean' ? req.body.owner_visible : null;
    const extras = parseClubExtras(req.body);
    if (extras.error) return res.status(400).json({ error: extras.error });
    const x = extras.fields;
    const horizon = parseBookingHorizon(req.body?.booking_horizon_days);
    if (horizon.error) return res.status(400).json({ error: horizon.error });
    const payParsed = parsePayConfig(req.body);
    if (payParsed.error) return res.status(400).json({ error: payParsed.error });
    const pc = payParsed.fields;
    const locParsed = parseClubLocation(req.body);
    if (locParsed.error) return res.status(400).json({ error: locParsed.error });
    const sentLoc = hasLocation(locParsed.fields) ? locParsed.fields : null;

    const [current] = await sql`
      SELECT name, location_name, lat, lon, province_id, locality FROM clubs WHERE id = ${req.params.id}
    `;
    if (!current) return res.status(404).json({ error: 'Club no encontrado' });

    const wantsIdentityChange = !isAdmin && (
      (name !== undefined && name !== current.name) ||
      f.location_name !== current.location_name ||
      f.lat !== current.lat ||
      f.lon !== current.lon ||
      (sentLoc && (sentLoc.province_id !== current.province_id || sentLoc.locality !== current.locality))
    );
    const adminLoc = isAdmin && sentLoc;

    const [club] = await sql`
      UPDATE clubs SET
        name             = CASE WHEN ${isAdmin}::boolean THEN COALESCE(${name ?? null}, name) ELSE name END,
        social_links     = ${JSON.stringify(f.social_links)}::jsonb,
        schedule         = ${JSON.stringify(f.schedule)}::jsonb,
        contact_phone    = ${f.contact_phone},
        contact_whatsapp = ${f.contact_whatsapp},
        location_name    = CASE WHEN ${isAdmin}::boolean THEN ${f.location_name} ELSE location_name END,
        lat              = CASE WHEN ${isAdmin}::boolean THEN ${f.lat} ELSE lat END,
        lon              = CASE WHEN ${isAdmin}::boolean THEN ${f.lon} ELSE lon END,
        courts           = ${f.courts},
        slot_minutes     = ${f.slot_minutes},
        owner_visible    = COALESCE(${ownerVisible}::boolean, owner_visible),
        amenities        = CASE WHEN ${'amenities' in x}::boolean THEN ${x.amenities ?? []}::text[] ELSE amenities END,
        amenities_other  = CASE WHEN ${'amenities_other' in x}::boolean THEN ${x.amenities_other ?? null} ELSE amenities_other END,
        contact_email    = CASE WHEN ${'contact_email' in x}::boolean THEN ${x.contact_email ?? null} ELSE contact_email END,
        booking_horizon_days = COALESCE(${horizon.value ?? null}::int, booking_horizon_days),
        booking_auto_confirm = COALESCE(${pc.booking_auto_confirm ?? null}::boolean, booking_auto_confirm),
        booking_pay_full     = CASE WHEN ${'booking_pay_full' in pc}::boolean THEN ${pc.booking_pay_full ?? null}::boolean ELSE booking_pay_full END,
        booking_pay_deposit  = COALESCE(${pc.booking_pay_deposit ?? null}::boolean, booking_pay_deposit),
        booking_pay_club     = CASE WHEN ${'booking_pay_club' in pc}::boolean THEN ${pc.booking_pay_club ?? null}::boolean ELSE booking_pay_club END,
        booking_deposit_type = CASE WHEN ${'booking_deposit_type' in pc}::boolean THEN ${pc.booking_deposit_type ?? null} ELSE booking_deposit_type END,
        booking_deposit_value = CASE WHEN ${'booking_deposit_value' in pc}::boolean THEN ${pc.booking_deposit_value ?? null}::numeric ELSE booking_deposit_value END,
        booking_cancel_hours = COALESCE(${pc.booking_cancel_hours ?? null}::int, booking_cancel_hours),
        booking_daily_mail   = COALESCE(${pc.booking_daily_mail ?? null}::boolean, booking_daily_mail),
        booking_mail_each    = COALESCE(${pc.booking_mail_each ?? null}::boolean, booking_mail_each),
        province_id      = CASE WHEN ${!!adminLoc}::boolean THEN ${sentLoc?.province_id ?? null} ELSE province_id END,
        province         = CASE WHEN ${!!adminLoc}::boolean THEN ${sentLoc?.province ?? null} ELSE province END,
        department       = CASE WHEN ${!!adminLoc}::boolean THEN ${sentLoc?.department ?? null} ELSE department END,
        locality         = CASE WHEN ${!!adminLoc}::boolean THEN ${sentLoc?.locality ?? null} ELSE locality END,
        location_review  = CASE WHEN ${!!adminLoc}::boolean THEN false ELSE location_review END,
        location_checked_at = CASE WHEN ${!!adminLoc}::boolean THEN NOW() ELSE location_checked_at END
      WHERE id = ${req.params.id}
      RETURNING id, name, photo_url, header_url, social_links, contact_phone, contact_whatsapp,
      location_name, lat, lon, courts, slot_minutes, schedule, owner_visible, created_at,
      amenities, amenities_other, contact_email, province_id, province, department, locality, booking_horizon_days
    `;

    let pendingIdentityRequestId = null;
    if (wantsIdentityChange) {
      // proposed_data es snapshot completo: aprobar aplica todo y borraría lo que falte
      const proposed = {
        social_links:     club.social_links,
        schedule:         club.schedule,
        contact_phone:    club.contact_phone,
        contact_whatsapp: club.contact_whatsapp,
        location_name:    f.location_name,
        lat:              f.lat,
        lon:              f.lon,
        courts:           club.courts,
        slot_minutes:     club.slot_minutes,
        ...(sentLoc ?? {}),
      };
      const previous = {
        name:             current.name,
        location_name:    current.location_name,
        contact_phone:    club.contact_phone,
        contact_whatsapp: club.contact_whatsapp,
        courts:           club.courts,
        slot_minutes:     club.slot_minutes,
        social_links:     club.social_links,
        schedule:         club.schedule,
      };
      const requestedName = name !== undefined ? name : club.name;

      // Con solicitud pendiente del club se actualiza en vez de crear otra; previous_data no cambia
      const [existing] = await sql`
        SELECT id FROM club_requests WHERE club_id = ${club.id} AND status = 'pending'
      `;

      let requestId = null;
      let isNewRequest = false;
      if (existing) {
        await sql`
          UPDATE club_requests
          SET name = ${requestedName}, proposed_data = ${JSON.stringify(proposed)}::jsonb, created_at = NOW()
          WHERE id = ${existing.id}
        `;
        requestId = existing.id;
      } else {
        try {
          const [request] = await sql`
            INSERT INTO club_requests (id, requested_by, name, proposed_data, club_id, previous_data)
            VALUES (${uid()}, ${req.user.id}, ${requestedName}, ${JSON.stringify(proposed)}::jsonb, ${club.id},
                    ${JSON.stringify(previous)}::jsonb)
            RETURNING id
          `;
          requestId = request.id;
          isNewRequest = true;
        } catch (insertErr) {
          if (insertErr.code === '23505') {
            // Carrera: otro guardado insertó la pendiente entre el SELECT y el INSERT -- se reusa esa.
            const [raced] = await sql`
              UPDATE club_requests
              SET name = ${requestedName}, proposed_data = ${JSON.stringify(proposed)}::jsonb, created_at = NOW()
              WHERE club_id = ${club.id} AND status = 'pending'
              RETURNING id
            `;
            requestId = raced?.id ?? null;
          } else {
            throw insertErr;
          }
        }
      }
      pendingIdentityRequestId = requestId;

      // Solo se notifica a los admins en solicitudes nuevas
      if (isNewRequest && requestId) {
        try {
          const admins = await sql`SELECT id FROM users WHERE role = 'admin'`;
          const body = `pidió cambiar el nombre o la ubicación de "${club.name}"`;
          for (const admin of admins) {
            if (admin.id === req.user.id) continue;
            await sql`
              INSERT INTO notifications (id, user_id, type, actor_id, entity_id, body)
              VALUES (${uid()}, ${admin.id}, 'club_request', ${req.user.id}, ${requestId}, ${body})
            `;
          }
        } catch (notifyErr) {
          console.error('No se pudo notificar a los admins del pedido de cambio de identidad:', notifyErr.message);
        }
      }
    }

    res.json({ ...club, pending_identity_request: !!pendingIdentityRequestId });
  } catch (err) { next(err); }
});

// ── POST /api/clubs/:id/photo ────────────────────────────────────────────────
router.post('/:id/photo', requireAuth, requireClubManage, uploadClubPhoto, async (req, res, next) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'No se envió imagen' });
    const sql = getDb();
    const [club] = await sql`SELECT id, photo_public_id FROM clubs WHERE id = ${req.params.id}`;
    if (!club) return res.status(404).json({ error: 'Club no encontrado' });

    const result = await uploadBuffer(req.file.buffer, { folder: `padeleando/clubs/${club.id}` });
    if (club.photo_public_id) await deleteByPublicId(club.photo_public_id);

    const [updated] = await sql`
      UPDATE clubs SET photo_url = ${result.secure_url}, photo_public_id = ${result.public_id}
      WHERE id = ${club.id}
      RETURNING id, name, photo_url, social_links, contact_phone, contact_whatsapp,
      location_name, lat, lon, courts, schedule, created_at
    `;
    res.json(updated);
  } catch (err) { next(err); }
});

// ── DELETE /api/clubs/:id/photo ──────────────────────────────────────────────
router.delete('/:id/photo', requireAuth, requireClubManage, async (req, res, next) => {
  try {
    const sql = getDb();
    const [club] = await sql`SELECT id, photo_public_id FROM clubs WHERE id = ${req.params.id}`;
    if (!club) return res.status(404).json({ error: 'Club no encontrado' });

    if (club.photo_public_id) await deleteByPublicId(club.photo_public_id);
    const [updated] = await sql`
      UPDATE clubs SET photo_url = NULL, photo_public_id = NULL
      WHERE id = ${club.id}
      RETURNING id, name, photo_url, social_links, contact_phone, contact_whatsapp,
      location_name, lat, lon, courts, schedule, created_at
    `;
    res.json(updated);
  } catch (err) { next(err); }
});

// POST /api/clubs/:id/header: imagen de cabecera, mismo permiso que la foto de perfil
router.post('/:id/header', requireAuth, requireClubManage, uploadClubHeader, async (req, res, next) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'No se envió imagen' });
    const sql = getDb();
    const [club] = await sql`SELECT id, header_public_id FROM clubs WHERE id = ${req.params.id}`;
    if (!club) return res.status(404).json({ error: 'Club no encontrado' });

    const result = await uploadBuffer(req.file.buffer, { folder: `padeleando/clubs/${club.id}/header` });
    if (club.header_public_id) await deleteByPublicId(club.header_public_id);

    const [updated] = await sql`
      UPDATE clubs SET header_url = ${result.secure_url}, header_public_id = ${result.public_id}
      WHERE id = ${club.id}
      RETURNING id, name, photo_url, header_url, social_links, contact_phone, contact_whatsapp,
      location_name, lat, lon, courts, schedule, owner_visible, created_at
    `;
    res.json(updated);
  } catch (err) { next(err); }
});

// ── DELETE /api/clubs/:id/header ─────────────────────────────────────────────
router.delete('/:id/header', requireAuth, requireClubManage, async (req, res, next) => {
  try {
    const sql = getDb();
    const [club] = await sql`SELECT id, header_public_id FROM clubs WHERE id = ${req.params.id}`;
    if (!club) return res.status(404).json({ error: 'Club no encontrado' });

    if (club.header_public_id) await deleteByPublicId(club.header_public_id);
    const [updated] = await sql`
      UPDATE clubs SET header_url = NULL, header_public_id = NULL
      WHERE id = ${club.id}
      RETURNING id, name, photo_url, header_url, social_links, contact_phone, contact_whatsapp,
      location_name, lat, lon, courts, schedule, owner_visible, created_at
    `;
    res.json(updated);
  } catch (err) { next(err); }
});

// Galería: el límite sale del plan del dueño; bajar de plan no borra las que ya están
router.post('/:id/photos', requireAuth, requireClubManage, uploadClubPhoto, async (req, res, next) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'No se envió imagen' });
    const sql = getDb();
    const [[club], [{ n }]] = await Promise.all([
      sql`
        SELECT c.id, (${CLUB_PLAN_ENABLED}::boolean AND club_plan_active(c.owner_id)) AS has_plan
        FROM clubs c WHERE c.id = ${req.params.id}
      `,
      sql`SELECT COUNT(*)::int AS n FROM club_photos WHERE club_id = ${req.params.id}`,
    ]);
    if (!club) return res.status(404).json({ error: 'Club no encontrado' });
    const limit = clubPhotoLimit(club.has_plan);
    if (n >= limit) return res.status(403).json({ error: `Llegaste al límite de ${limit} fotos`, code: 'plan_limit', limit });

    const result = await uploadBuffer(req.file.buffer, { folder: `padeleando/clubs/${club.id}/gallery` });
    const [photo] = await sql`
      INSERT INTO club_photos (id, club_id, url, public_id)
      VALUES (${uid()}, ${club.id}, ${result.secure_url}, ${result.public_id})
      RETURNING id, url
    `;
    res.status(201).json(photo);
  } catch (err) { next(err); }
});

router.delete('/:id/photos/:photoId', requireAuth, requireClubManage, async (req, res, next) => {
  try {
    const sql = getDb();
    const [gone] = await sql`
      DELETE FROM club_photos WHERE id = ${req.params.photoId} AND club_id = ${req.params.id} RETURNING public_id
    `;
    if (!gone) return res.status(404).json({ error: 'Foto no encontrada' });
    if (gone.public_id) await deleteByPublicId(gone.public_id);
    res.json({ ok: true });
  } catch (err) { next(err); }
});

// Seguir el club: avisa cuando un torneo del club abre la inscripción
async function followState(sql, clubId, userId) {
  const [row] = await sql`
    SELECT COUNT(*)::int AS n, COALESCE(bool_or(user_id = ${userId}), false) AS mine
    FROM club_follows WHERE club_id = ${clubId}
  `;
  return { followers_count: row.n, is_following: row.mine };
}

router.post('/:id/follow', requireAuth, async (req, res, next) => {
  try {
    const sql = getDb();
    const [club] = await sql`SELECT id FROM clubs WHERE id = ${req.params.id}`;
    if (!club) return res.status(404).json({ error: 'Club no encontrado' });
    await sql`INSERT INTO club_follows (user_id, club_id) VALUES (${req.user.id}, ${club.id}) ON CONFLICT DO NOTHING`;
    res.json(await followState(sql, club.id, req.user.id));
  } catch (err) { next(err); }
});

router.delete('/:id/follow', requireAuth, async (req, res, next) => {
  try {
    const sql = getDb();
    await sql`DELETE FROM club_follows WHERE user_id = ${req.user.id} AND club_id = ${req.params.id}`;
    res.json(await followState(sql, req.params.id, req.user.id));
  } catch (err) { next(err); }
});

// Canchas del club: una fila por cancha física; horario y duración son del club entero
const COURT_FLOOR_TYPES = ['cesped_sintetico', 'cesped_natural', 'cemento'];

// Dos precios por cancha (30 y 60 min); cada uno puede ser null
function parsePrice(v) {
  return v === '' || v == null || Number.isNaN(Number(v)) ? null : Math.max(0, Number(v));
}

function courtFields(body = {}) {
  const floor_type = COURT_FLOOR_TYPES.includes(body.floor_type) ? body.floor_type : null;
  const wall_type  = COURT_WALL_TYPES.includes(body.wall_type) ? body.wall_type : null;
  const covered      = typeof body.covered === 'boolean' ? body.covered : null;
  const lit          = typeof body.lit === 'boolean' ? body.lit : null;
  const external_play = typeof body.external_play === 'boolean' ? body.external_play : null;
  const price_30 = parsePrice(body.price_30);
  const price_60 = parsePrice(body.price_60);
  const extras = parseCourtExtras(body);
  if (extras.error) return { error: extras.error };
  const dark = parseNoLightFrom(body.no_light_from);
  if (dark.error) return { error: dark.error };
  const no_light_from = lit === true ? null : dark.value;
  return { floor_type, wall_type, covered, lit, external_play, price_30, price_60, no_light_from, ...extras.fields };
}

const bandsQuery = (sql, clubId) => sql`
  SELECT id, days, to_char(start_time, 'HH24:MI') AS start_time, to_char(end_time, 'HH24:MI') AS end_time,
         court_ids, price_30, price_60, with_light, sort_order
  FROM club_price_bands WHERE club_id = ${clubId} ORDER BY sort_order, created_at
`;

// Precio de un grupo de turnos con las franjas del club; null si la cancha no tiene precio
function groupPrice(court, bands, items) {
  const { total } = bookingPrice(court, bands, items);
  return { totalPrice: total, price: total != null ? Math.round((total / items.length) * 100) / 100 : null };
}

// PATCH /api/clubs/:id/booking-settings: solo la configuración de reservas, sin tocar los datos del club
router.patch('/:id/booking-settings', requireAuth, requireClubManage, async (req, res, next) => {
  try {
    const horizon = parseBookingHorizon(req.body?.booking_horizon_days);
    if (horizon.error) return res.status(400).json({ error: horizon.error });
    const parsed = parsePayConfig(req.body);
    if (parsed.error) return res.status(400).json({ error: parsed.error });
    const pc = parsed.fields;
    const sql = getDb();
    const [club] = await sql`
      UPDATE clubs SET
        booking_horizon_days = COALESCE(${horizon.value ?? null}::int, booking_horizon_days),
        booking_auto_confirm = COALESCE(${pc.booking_auto_confirm ?? null}::boolean, booking_auto_confirm),
        booking_pay_full     = CASE WHEN ${'booking_pay_full' in pc}::boolean THEN ${pc.booking_pay_full ?? null}::boolean ELSE booking_pay_full END,
        booking_pay_deposit  = COALESCE(${pc.booking_pay_deposit ?? null}::boolean, booking_pay_deposit),
        booking_pay_club     = CASE WHEN ${'booking_pay_club' in pc}::boolean THEN ${pc.booking_pay_club ?? null}::boolean ELSE booking_pay_club END,
        booking_deposit_type = CASE WHEN ${'booking_deposit_type' in pc}::boolean THEN ${pc.booking_deposit_type ?? null} ELSE booking_deposit_type END,
        booking_deposit_value = CASE WHEN ${'booking_deposit_value' in pc}::boolean THEN ${pc.booking_deposit_value ?? null}::numeric ELSE booking_deposit_value END,
        booking_cancel_hours = COALESCE(${pc.booking_cancel_hours ?? null}::int, booking_cancel_hours),
        booking_daily_mail   = COALESCE(${pc.booking_daily_mail ?? null}::boolean, booking_daily_mail),
        booking_mail_each    = COALESCE(${pc.booking_mail_each ?? null}::boolean, booking_mail_each)
      WHERE id = ${req.params.id}
      RETURNING booking_horizon_days, booking_auto_confirm, booking_pay_full, booking_pay_deposit, booking_deposit_type,
                booking_deposit_value, booking_pay_club, booking_cancel_hours, booking_daily_mail, booking_mail_each
    `;
    res.json(club);
  } catch (err) { next(err); }
});

// PUT /api/clubs/:id/pricing: franjas en el orden recibido, adicional de luz y, si llega, el precio base de cada cancha
router.put('/:id/pricing', requireAuth, requireClubManage, async (req, res, next) => {
  try {
    const sql = getDb();
    const courts = await sql`SELECT id FROM club_courts WHERE club_id = ${req.params.id}`;
    const { bands, error } = parseBands(req.body?.bands, courts.map((c) => c.id));
    if (error) return res.status(400).json({ error });
    const light = parseLightFee(req.body?.light_fee);
    if (light.error) return res.status(400).json({ error: light.error });
    const cp = req.body?.court_prices !== undefined ? parseCourtPrices(req.body.court_prices, courts.map((c) => c.id)) : null;
    if (cp?.error) return res.status(400).json({ error: cp.error });
    const rows = bands.map((b) => ({ ...b, id: uid() }));
    const [, [club], courtPrices] = await Promise.all([sql`
      WITH del AS (DELETE FROM club_price_bands WHERE club_id = ${req.params.id})
      INSERT INTO club_price_bands (id, club_id, days, start_time, end_time, court_ids, price_30, price_60, with_light, sort_order)
      SELECT x.id, ${req.params.id}, x.days, x.start_time, x.end_time, x.court_ids, x.price_30, x.price_60, x.with_light, x.sort_order
      FROM jsonb_to_recordset(${JSON.stringify(rows)}::jsonb)
        AS x(id text, days smallint[], start_time time, end_time time, court_ids text[], price_30 numeric, price_60 numeric, with_light boolean, sort_order int)
    `, sql`UPDATE clubs SET light_fee = ${light.value} WHERE id = ${req.params.id} RETURNING light_fee`,
    cp?.prices.length ? sql`
      UPDATE club_courts cc SET price_30 = x.price_30, price_60 = x.price_60
      FROM jsonb_to_recordset(${JSON.stringify(cp.prices)}::jsonb) AS x(id text, price_30 numeric, price_60 numeric)
      WHERE cc.id = x.id AND cc.club_id = ${req.params.id}
      RETURNING cc.id, cc.price_30, cc.price_60
    ` : null]);
    const out = { price_bands: await bandsQuery(sql, req.params.id), light_fee: club.light_fee };
    if (cp) out.court_prices = courtPrices ?? [];
    if (cp?.prices.length) checkClubPlanPrice(sql, req.params.id).catch((e) => console.error('club plan price', e));
    res.json(out);
  } catch (err) { next(err); }
});

// Con canchas reales cargadas, clubs.courts refleja las activas
async function syncLegacyCourtsCount(sql, clubId) {
  await sql`
    UPDATE clubs SET courts = (
      SELECT COUNT(*)::int FROM club_courts WHERE club_id = ${clubId} AND active = true
    )
    WHERE id = ${clubId}
  `;
}

// GET /api/clubs/:id/courts: público; las inactivas solo las ve quien gestiona
router.get('/:id/courts', optionalAuth, async (req, res, next) => {
  try {
    const sql = getDb();
    const viewerId = req.user?.id ?? null;
    const [club] = await sql`
      SELECT owner_id,
             EXISTS (SELECT 1 FROM club_staff cs WHERE cs.club_id = clubs.id AND cs.user_id = ${viewerId} AND 'config' = ANY(cs.perms)) AS is_config
      FROM clubs WHERE id = ${req.params.id}
    `;
    if (!club) return res.status(404).json({ error: 'Club no encontrado' });
    const isManager = req.user?.role === 'admin' || (!!viewerId && viewerId === club.owner_id) || club.is_config;
    const courts = await sql`
      SELECT id, name, floor_type, wall_type, covered, lit, external_play, price_30, price_60, floor_color, description, no_light_from, active, sort_order
      FROM club_courts
      WHERE club_id = ${req.params.id} AND (${isManager}::boolean OR active = true)
      ORDER BY sort_order ASC, created_at ASC
    `;
    res.json(courts);
  } catch (err) { next(err); }
});

// POST /api/clubs/:id/courts
router.post('/:id/courts', requireAuth, requireClubManage, async (req, res, next) => {
  try {
    const name = req.body?.name?.trim();
    if (!name)            return res.status(400).json({ error: 'El nombre de la cancha es requerido' });
    if (name.length > 40) return res.status(400).json({ error: 'El nombre de la cancha no puede superar los 40 caracteres' });

    const c = courtFields(req.body);
    if (c.error) return res.status(400).json({ error: c.error });
    const sql = getDb();
    const [{ next_order }] = await sql`
      SELECT COALESCE(MAX(sort_order), -1) + 1 AS next_order FROM club_courts WHERE club_id = ${req.params.id}
    `;
    const [court] = await sql`
      INSERT INTO club_courts (id, club_id, name, floor_type, wall_type, covered, lit, external_play, price_30, price_60, floor_color, description, no_light_from, sort_order)
      VALUES (${uid()}, ${req.params.id}, ${name}, ${c.floor_type}, ${c.wall_type}, ${c.covered}, ${c.lit}, ${c.external_play}, ${c.price_30}, ${c.price_60}, ${c.floor_color}, ${c.description}, ${c.no_light_from}, ${next_order})
      RETURNING id, name, floor_type, wall_type, covered, lit, external_play, price_30, price_60, floor_color, description, no_light_from, active, sort_order
    `;
    await syncLegacyCourtsCount(sql, req.params.id);
    checkClubPlanPrice(sql, req.params.id).catch((e) => console.error('club plan price', e));
    res.status(201).json(court);
  } catch (err) { next(err); }
});

// PUT /api/clubs/:id/courts/:courtId
router.put('/:id/courts/:courtId', requireAuth, requireClubManage, async (req, res, next) => {
  try {
    const name = req.body?.name?.trim();
    if (!name)            return res.status(400).json({ error: 'El nombre de la cancha es requerido' });
    if (name.length > 40) return res.status(400).json({ error: 'El nombre de la cancha no puede superar los 40 caracteres' });

    const c = courtFields(req.body);
    if (c.error) return res.status(400).json({ error: c.error });
    const sql = getDb();
    const active = typeof req.body?.active === 'boolean' ? req.body.active : true;
    const [court] = await sql`
      UPDATE club_courts SET
        name = ${name}, floor_type = ${c.floor_type}, wall_type = ${c.wall_type},
        covered = ${c.covered}, lit = ${c.lit}, external_play = ${c.external_play},
        price_30 = ${c.price_30}, price_60 = ${c.price_60},
        floor_color = ${c.floor_color}, description = ${c.description}, no_light_from = ${c.no_light_from}, active = ${active}
      WHERE id = ${req.params.courtId} AND club_id = ${req.params.id}
      RETURNING id, name, floor_type, wall_type, covered, lit, external_play, price_30, price_60, floor_color, description, no_light_from, active, sort_order
    `;
    if (!court) return res.status(404).json({ error: 'Cancha no encontrada' });
    await syncLegacyCourtsCount(sql, req.params.id);
    checkClubPlanPrice(sql, req.params.id).catch((e) => console.error('club plan price', e));
    res.json(court);
  } catch (err) { next(err); }
});

// DELETE /api/clubs/:id/courts/:courtId
router.delete('/:id/courts/:courtId', requireAuth, requireClubManage, async (req, res, next) => {
  try {
    const sql = getDb();
    const [deleted] = await sql`
      DELETE FROM club_courts WHERE id = ${req.params.courtId} AND club_id = ${req.params.id} RETURNING id
    `;
    if (!deleted) return res.status(404).json({ error: 'Cancha no encontrada' });
    await syncLegacyCourtsCount(sql, req.params.id);
    checkClubPlanPrice(sql, req.params.id).catch((e) => console.error('club plan price', e));
    res.json({ ok: true });
  } catch (err) { next(err); }
});

// PATCH .../courts/:courtId/move: intercambia sort_order con la vecina y devuelve la lista
router.patch('/:id/courts/:courtId/move', requireAuth, requireClubManage, async (req, res, next) => {
  try {
    const direction = req.body?.direction;
    if (!['up', 'down'].includes(direction))
      return res.status(400).json({ error: "direction debe ser 'up' o 'down'" });

    const sql = getDb();
    const courts = await sql`
      SELECT id, sort_order FROM club_courts WHERE club_id = ${req.params.id} ORDER BY sort_order ASC, created_at ASC
    `;
    const idx = courts.findIndex((c) => c.id === req.params.courtId);
    if (idx === -1) return res.status(404).json({ error: 'Cancha no encontrada' });
    const swapIdx = direction === 'up' ? idx - 1 : idx + 1;

    if (swapIdx >= 0 && swapIdx < courts.length) {
      const a = courts[idx], b = courts[swapIdx];
      await sql`UPDATE club_courts SET sort_order = ${b.sort_order} WHERE id = ${a.id}`;
      await sql`UPDATE club_courts SET sort_order = ${a.sort_order} WHERE id = ${b.id}`;
    } // si ya está en la punta, no-op -- se devuelve la lista tal cual está.

    const updated = await sql`
      SELECT id, name, floor_type, wall_type, covered, lit, external_play, price_30, price_60, floor_color, description, no_light_from, active, sort_order
      FROM club_courts WHERE club_id = ${req.params.id} ORDER BY sort_order ASC, created_at ASC
    `;
    res.json(updated);
  } catch (err) { next(err); }
});

// ── Mercado Pago Connect del club (Premium) ─────────────────────────────────
// El dueño vincula su propia cuenta de MP para cobrar reservas desde la app.
// GET /:id/mercadopago/connect: arma la URL de autorización de MP. Plan Club cuando esté habilitado.
router.get('/:id/mercadopago/connect', requireAuth, requireClubOwner, async (req, res, next) => {
  try {
    const sql = getDb();
    const [club] = await sql`
      SELECT c.owner_id,
             (c.owner_id IS NOT NULL AND (NOT ${CLUB_PLAN_ENABLED} OR club_plan_active(c.owner_id))) AS can_collect_online
      FROM clubs c WHERE c.id = ${req.params.id}
    `;
    if (!club) return res.status(404).json({ error: 'Club no encontrado' });
    if (!club.can_collect_online) {
      return res.status(403).json({ error: 'Vincular Mercado Pago requiere el plan Club', code: 'plan_limit' });
    }

    const state = jwt.sign({ clubId: req.params.id }, MP_STATE_SECRET, { expiresIn: '10m' });
    const authorize_url =
      `https://auth.mercadopago.com/authorization?client_id=${process.env.MP_CLIENT_ID}` +
      `&response_type=code&platform_id=mp&state=${encodeURIComponent(state)}` +
      `&redirect_uri=${encodeURIComponent(process.env.MP_CONNECT_REDIRECT_URI)}`;
    res.json({ authorize_url });
  } catch (err) { next(err); }
});

// GET /mercadopago/callback: MP redirige acá con ?code&state. Público (el
// "code" de MP es el secreto real; el state firmado evita que alguien pegue un
// clubId ajeno acá).
router.get('/mercadopago/callback', async (req, res) => {
  const fail = (clubId) => res.redirect(`${process.env.FRONTEND_URL}/club/${clubId ?? ''}?mp=error`);
  try {
    const { code, state } = req.query;
    let clubId, userId, backPath;
    try {
      ({ clubId, userId, back: backPath } = jwt.verify(state, MP_STATE_SECRET));
    } catch {
      return fail(null);
    }
    // La misma redirect_uri sirve al organizador que vincula su cuenta para cobrar inscripciones.
    if (userId) {
      const back = (r) => res.redirect(`${process.env.FRONTEND_URL}${backWithResult(backPath, r)}`);
      if (!code) return back('error');
      try {
        const sql = getDb();
        const [data, [prev]] = await Promise.all([
          exchangeCode(code), sql`SELECT mp_user_id FROM users WHERE id = ${userId}`,
        ]);
        if (prev?.mp_user_id && prev.mp_user_id !== String(data.user_id)) await releasePendingLinks(sql, userId);
        await saveUserMp(sql, userId, data);
        return back('connected');
      }
      catch (e) { console.error('Error al vincular Mercado Pago del organizador:', e.message); return back('error'); }
    }
    if (!code) return fail(clubId);

    const tokenRes = await fetch('https://api.mercadopago.com/oauth/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        client_id:     process.env.MP_CLIENT_ID,
        client_secret: process.env.MP_CLIENT_SECRET,
        grant_type:    'authorization_code',
        code,
        redirect_uri:  process.env.MP_CONNECT_REDIRECT_URI,
      }),
    });
    if (!tokenRes.ok) return fail(clubId);
    const data = await tokenRes.json();

    const sql = getDb();
    await sql`
      UPDATE clubs
      SET mp_user_id = ${data.user_id ?? null}, mp_access_token = ${data.access_token},
          mp_refresh_token = ${data.refresh_token ?? null}, mp_public_key = ${data.public_key ?? null},
          mp_connected_at = NOW()
      WHERE id = ${clubId}
    `;
    res.redirect(`${process.env.FRONTEND_URL}/club/${clubId}?mp=connected`);
  } catch (err) {
    console.error('Error en el callback de Mercado Pago:', err.message);
    fail(null);
  }
});

// DELETE /:id/mercadopago: desvincular. No revoca el token en MP (eso lo hace
// el dueño desde su propia cuenta); solo lo borramos de nuestro lado.
router.delete('/:id/mercadopago', requireAuth, requireClubOwner, async (req, res, next) => {
  try {
    const sql = getDb();
    await sql`
      UPDATE clubs
      SET mp_user_id = NULL, mp_access_token = NULL, mp_refresh_token = NULL,
          mp_public_key = NULL, mp_connected_at = NULL
      WHERE id = ${req.params.id}
    `;
    res.json({ ok: true });
  } catch (err) { next(err); }
});

// POST /mercadopago/webhook: notificaciones de pagos de reservas. Se lee con
// el token de la PLATAFORMA (la aplicación OAuth ve los pagos de las cuentas
// que conectó), no con el del club -- así no hace falta saber a qué club
// pertenece el pago antes de consultarlo.
router.post('/mercadopago/webhook', async (req, res) => {
  try {
    const body = req.body;
    if (body?.type === 'payment' && body.data?.id) {
      const payment = await new Payment(platformMp).get({ id: body.data.id });
      const groupId = payment?.external_reference;
      if (groupId) await applyBookingPayment(getDb(), groupId, payment);
    }
  } catch (e) {
    console.error('Webhook de reserva:', e?.message ?? e);
  }
  // Siempre 200: si no, MP reintenta
  res.sendStatus(200);
});

// Un pago aprobado confirma el turno guardado; si el turno ya se ocupó, se devuelve
async function applyBookingPayment(sql, groupId, payment) {
  const rows = await sql`
    SELECT b.id, b.status, b.date, b.start_time, b.duration_minutes, b.court_id, b.user_id, b.guest_name,
           b.pay_mode, b.mp_payment_id, b.club_id, c.name AS club_name, c.owner_id, c.slot_minutes, c.mp_access_token,
           cc.name AS court_name
    FROM bookings b JOIN clubs c ON c.id = b.club_id LEFT JOIN club_courts cc ON cc.id = b.court_id
    WHERE b.group_id = ${groupId} ORDER BY b.date, b.start_time
  `;
  if (!rows.length) return;
  const first = rows[0];
  const paymentId = String(payment.id);
  const waiting = ['awaiting_payment', 'expired', 'pending'].includes(first.status);

  if (payment.status !== 'approved') {
    if (['rejected', 'cancelled'].includes(payment.status) && waiting) {
      await sql`UPDATE bookings SET payment_status = 'rejected' WHERE group_id = ${groupId} AND status = ANY(${['awaiting_payment', 'pending']})`;
    }
    return;
  }
  if (first.mp_payment_id === paymentId || !waiting) return;

  const amount = Number(payment.transaction_amount);
  try {
    await sql`
      UPDATE bookings
      SET status = 'confirmed', payment_status = 'approved', mp_payment_id = ${paymentId}, amount_paid = ${amount},
          hold_until = NULL, decided_at = NOW()
      WHERE group_id = ${groupId}
    `;
  } catch (e) {
    if (e.code !== '23505') throw e;
    const reason = 'El turno se ocupó mientras pagabas. Te devolvimos el pago.';
    await sql`
      UPDATE bookings
      SET status = 'rejected', payment_status = 'approved', mp_payment_id = ${paymentId}, amount_paid = ${amount},
          decision_reason = ${reason}, decided_at = NOW()
      WHERE group_id = ${groupId}
    `;
    await refundBooking(sql, { groupId, token: first.mp_access_token, paymentId, amount, total: amount });
    void notifyBooking(sql, 'rejected', groupId);
    if (first.user_id) {
      await sql`
        INSERT INTO notifications (id, user_id, type, entity_id, body)
        VALUES (${uid()}, ${first.user_id}, 'booking_decided', ${first.club_id}, ${`"${first.club_name}": ${reason}`})
      `;
    }
    return;
  }

  const club = { id: first.club_id, owner_id: first.owner_id, name: first.club_name };
  await cancelOverlappingPending({ sql, clubId: club.id, confirmedRows: rows, excludeGroupId: groupId, actorId: null, clubName: club.name });
  const what = first.pay_mode === 'deposit' ? 'la seña de un turno' : 'un turno';
  await notifyBookingManagers(sql, club, first.user_id,
    `${first.guest_name} pagó ${what}${first.court_name ? ` en ${first.court_name}` : ''} para el ${bookingWhen(rows, first.slot_minutes)}.`);
  void notifyBooking(sql, 'paid', groupId);
  void notifyBooking(sql, 'club_new', groupId);
}

// Reservas: pending no bloquea, solo confirmed; la duración sale de clubs.slot_minutes, no del body

function isValidDateStr(s) {
  return typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s));
}
function todayStr() {
  return arNow().date;
}

// GET /api/clubs/:id/bookings: público, nunca devuelve quién reservó
router.get('/:id/bookings', optionalAuth, async (req, res, next) => {
  try {
    const from = isValidDateStr(req.query.from) ? req.query.from : todayStr();
    const to   = isValidDateStr(req.query.to)   ? req.query.to   : addDaysStr(todayStr(), DEFAULT_BOOKING_HORIZON - 1);
    const sql = getDb();
    // status distingue "confirmed" (bloquea) de "pending" (aviso de demanda); los turnos fijos van como filas virtuales
    const [bookings, fixed] = await Promise.all([sql`
      SELECT group_id, court_id, date, start_time, duration_minutes,
             CASE WHEN status = 'awaiting_payment' THEN 'confirmed' ELSE status END AS status
      FROM bookings
      WHERE club_id = ${req.params.id} AND date >= ${from} AND date <= ${to}
        AND (status IN ('pending', 'confirmed') OR (status = 'awaiting_payment' AND hold_until > NOW() - INTERVAL '1 minute'))
    `, loadFixedTurns(sql, req.params.id, from, to)]);
    res.json([...bookings, ...fixedRows(fixed.turns, fixed.skips, from, to)]);
  } catch (err) { next(err); }
});

// GET .../bookings/manage: solo dueño, con datos de quien reservó y horizonte más amplio
router.get('/:id/bookings/manage', requireAuth, requireClubBookingManage, async (req, res, next) => {
  try {
    const from = isValidDateStr(req.query.from) ? req.query.from : addDaysStr(todayStr(), -7);
    const to   = isValidDateStr(req.query.to)   ? req.query.to   : addDaysStr(todayStr(), 60);
    const sql = getDb();
    const [bookings, overlaps] = await Promise.all([sql`
      SELECT b.id, b.group_id, b.court_id, c.name AS court_name, b.date, b.start_time,
             b.duration_minutes, b.price, b.status, b.guest_name, b.guest_contact, b.user_id,
             u.username AS user_username,
             b.decision_reason, b.decided_at, b.created_at,
             b.payment_status, b.mp_preference_id, b.mp_payment_id,
             b.pay_mode, b.online_amount, b.deposit_amount, b.balance_amount, b.amount_paid, b.hold_until,
             b.refund_amount, b.refund_status, b.balance_paid_at, bu.name AS balance_paid_by_name,
             cu.name AS created_by_name, du.name AS decided_by_name
      FROM bookings b
      LEFT JOIN club_courts c ON c.id = b.court_id
      LEFT JOIN users u ON u.id = b.user_id
      LEFT JOIN users cu ON cu.id = b.created_by
      LEFT JOIN users du ON du.id = b.decided_by
      LEFT JOIN users bu ON bu.id = b.balance_paid_by
      WHERE b.club_id = ${req.params.id} AND b.date >= ${from} AND b.date <= ${to}
        AND (b.status IN ('pending', 'confirmed', 'rejected') OR (b.status = 'awaiting_payment' AND b.hold_until > NOW()))
      ORDER BY b.date, b.start_time
    `,
    // Otras pendientes en el mismo turno: confirmar esta las rechaza
    sql`
      SELECT b.group_id AS group_id, COUNT(DISTINCT b2.group_id)::int AS other_pending_count
      FROM bookings b
      JOIN bookings b2
        ON b2.club_id = b.club_id
       AND b2.date = b.date
       AND b2.start_time = b.start_time
       AND b2.court_id IS NOT DISTINCT FROM b.court_id
       AND b2.status = 'pending'
       AND b2.group_id <> b.group_id
      WHERE b.club_id = ${req.params.id} AND b.status = 'pending'
        AND b.date >= ${from} AND b.date <= ${to}
      GROUP BY b.group_id
    `]);
    const overlapMap = new Map(overlaps.map((r) => [r.group_id, r.other_pending_count]));
    res.json(bookings.map((b) => ({ ...b, other_pending_count: overlapMap.get(b.group_id) ?? 0 })));
  } catch (err) { next(err); }
});

// GET .../bookings/occupancy: turnos confirmados de las últimas 8 semanas por día y franja de 2 h
const OCCUPANCY_WEEKS = 8;
router.get('/:id/bookings/occupancy', requireAuth, requireClubStats, async (req, res, next) => {
  try {
    const sql = getDb();
    const today = todayStr();
    const rows = await sql`
      SELECT EXTRACT(ISODOW FROM date)::int AS dow, (EXTRACT(HOUR FROM start_time)::int / 2) AS band, COUNT(*)::int AS slots
      FROM bookings
      WHERE club_id = ${req.params.id} AND status = 'confirmed'
        AND date >= ${addDaysStr(today, -7 * OCCUPANCY_WEEKS)}::date AND date < ${today}::date
      GROUP BY 1, 2
    `;
    res.json({ weeks: OCCUPANCY_WEEKS, cells: rows });
  } catch (err) { next(err); }
});

const MAX_SLOTS_PER_BOOKING = 8; // tope de turnos consecutivos en una sola reserva

function timeToMinutes(hhmm) {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
}
function minutesToTime(mins) {
  const h = Math.floor(mins / 60) % 24;
  const m = mins % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

// Inserta N filas con el mismo group_id de forma atómica; el status depende de quien llama
const formatPesos = (n) => `$${Math.round(Number(n)).toLocaleString('es-AR')}`;

// Dueño y encargados de reservas; sin dueño, los admins
async function notifyBookingManagers(sql, club, actorId, body, type = 'booking_requested') {
  try {
    await sql`
      INSERT INTO notifications (id, user_id, type, actor_id, entity_id, body)
      SELECT substr(md5(random()::text || r.user_id), 1, 7), r.user_id, ${type}, ${actorId}, ${club.id}, ${body}
      FROM (
        SELECT owner_id AS user_id FROM clubs WHERE id = ${club.id} AND owner_id IS NOT NULL
        UNION SELECT user_id FROM club_staff WHERE club_id = ${club.id} AND 'reservas' = ANY(perms)
        UNION SELECT id FROM users WHERE role = 'admin' AND ${!club.owner_id}::boolean
      ) r
      WHERE r.user_id IS DISTINCT FROM ${actorId}
    `;
  } catch (e) {
    console.error('No se pudo avisar de la reserva al club:', e.message);
  }
}

// "2026-12-22 de 20:00 a 21:30 hs"
function bookingWhen(items, slotMinutes) {
  const first = items[0];
  const start = String(first.start_time).slice(0, 5);
  const end = minutesToTime(timeToMinutes(String(items[items.length - 1].start_time).slice(0, 5)) + slotMinutes);
  return `${first.date} de ${start} a ${end} hs`;
}

async function insertBookingGroup({ clubId, slotMinutes, items, court_id, price, userId, guestName, guestContact, status, createdBy = null, extra = {} }) {
  const groupId = uid();
  return withTransaction(async (client) => {
    const rows = [];
    for (const { date, start_time } of items) {
      const { rows: [row] } = await client.query(
        `INSERT INTO bookings
           (id, group_id, club_id, court_id, user_id, guest_name, guest_contact, date, start_time, duration_minutes, price, status, created_by,
            pay_mode, online_amount, deposit_amount, balance_amount, hold_until, cancel_until)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19)
         RETURNING id, group_id, club_id, court_id, date, start_time, duration_minutes, price, status, created_at`,
        [uid(), groupId, clubId, court_id, userId, guestName, guestContact, date, start_time, slotMinutes, price, status, createdBy,
          extra.pay_mode ?? null, extra.online_amount ?? null, extra.deposit_amount ?? null, extra.balance_amount ?? null,
          extra.hold_until ?? null, extra.cancel_until ?? null],
      );
      rows.push(row);
    }
    return rows;
  });
}

// Al confirmar, rechaza las otras pending del mismo horario y avisa; best-effort
async function cancelOverlappingPending({ sql, clubId, confirmedRows, excludeGroupId, actorId, clubName }) {
  try {
    const affected = new Map(); // group_id -> { user_id, date, start_time }
    for (const r of confirmedRows) {
      const others = await sql`
        SELECT group_id, user_id, date, start_time
        FROM bookings
        WHERE club_id = ${clubId} AND status = 'pending' AND group_id <> ${excludeGroupId}
          AND date = ${r.date} AND start_time = ${r.start_time}
          AND court_id IS NOT DISTINCT FROM ${r.court_id}
      `;
      for (const o of others) if (!affected.has(o.group_id)) affected.set(o.group_id, o);
    }
    if (!affected.size) return [];

    const groupIds = [...affected.keys()];
    const reason = 'El club confirmó otra reserva para este mismo horario.';
    await sql`
      UPDATE bookings
      SET status = 'rejected', decision_reason = ${reason}, decided_at = NOW(), decided_by = ${actorId}
      WHERE club_id = ${clubId} AND group_id = ANY(${groupIds}) AND status = 'pending'
    `;

    for (const info of affected.values()) {
      if (!info.user_id) continue;
      try {
        const when = `${info.date} a las ${String(info.start_time).slice(0, 5)} hs`;
        const body = `"${clubName}" canceló tu solicitud de turno del ${when} porque confirmó otra reserva para ese mismo horario.`;
        await sql`
          INSERT INTO notifications (id, user_id, type, actor_id, entity_id, body)
          VALUES (${uid()}, ${info.user_id}, 'booking_decided', ${actorId}, ${clubId}, ${body})
        `;
      } catch (notifyErr) {
        console.error('No se pudo notificar la cancelación en cascada:', notifyErr.message);
      }
    }
    for (const g of groupIds) void notifyBooking(sql, 'rejected', g);
    return groupIds;
  } catch (err) {
    console.error('No se pudo cancelar reservas superpuestas:', err.message);
    return [];
  }
}

// POST /api/clubs/:id/bookings: slots consecutivos, una fila por turno, en una transacción
router.post('/:id/bookings', optionalAuth, async (req, res, next) => {
  try {
    const guest_name    = req.body?.guest_name?.trim();
    const guest_contact = req.body?.guest_contact?.trim();
    if (!guest_name)    return res.status(400).json({ error: 'Tu nombre es requerido' });
    if (!guest_contact) return res.status(400).json({ error: 'Un teléfono o WhatsApp de contacto es requerido' });
    if (!isValidDateStr(req.body?.date)) return res.status(400).json({ error: 'Fecha inválida' });

    const sql = getDb();
    const [[club], , closures] = await Promise.all([
      sql`
        SELECT c.id, c.name, c.owner_id, c.slot_minutes, c.mp_access_token, c.booking_horizon_days,
               c.booking_auto_confirm, c.booking_pay_full, c.booking_pay_deposit, c.booking_deposit_type,
               c.booking_deposit_value, c.booking_pay_club, c.booking_cancel_hours,
               (c.owner_id IS NOT NULL AND (NOT ${CLUB_PLAN_ENABLED} OR club_plan_active(c.owner_id))) AS can_collect_online
        FROM clubs c WHERE c.id = ${req.params.id}
      `,
      expireHolds(sql, req.params.id),
      closuresQuery(sql, req.params.id, todayStr()),
    ]);
    if (!club) return res.status(404).json({ error: 'Club no encontrado' });

    const { items, error: slotsError } = expandBookingSlots(req.body.date, req.body?.slots, club.slot_minutes, MAX_SLOTS_PER_BOOKING);
    if (slotsError) return res.status(400).json({ error: slotsError });
    const closed = bookingClosureError(closures, items.map((it) => ({ ...it, duration_minutes: club.slot_minutes })));
    if (closed) return res.status(409).json({ error: closed });
    if (!withinHorizon(req.body.date, items[0].start_time, todayStr(), club.booking_horizon_days)) {
      return res.status(400).json({ error: `Sólo se puede reservar dentro de los próximos ${club.booking_horizon_days} días` });
    }
    if (hasStarted(items[0], arNow())) return res.status(400).json({ error: 'Ese horario ya pasó' });

    let court_id = null;
    let court_name = null;
    let price = null;
    let totalPrice = null;
    if (req.body?.court_id) {
      const [[court], bands, fixed] = await Promise.all([
        sql`SELECT id, name, price_30, price_60, no_light_from FROM club_courts WHERE id = ${req.body.court_id} AND club_id = ${req.params.id} AND active = true`,
        bandsQuery(sql, req.params.id),
        loadFixedTurns(sql, req.params.id, items[0].date, items[items.length - 1].date),
      ]);
      if (!court) return res.status(400).json({ error: 'Cancha no válida' });
      if (items.some((it) => isDark(court, it.start_time))) return res.status(400).json({ error: 'La cancha no tiene luz en ese horario' });
      if (fixedConflict(fixed.turns, fixed.skips, court.id, items)) return res.status(409).json({ error: 'Ese horario es de un turno fijo.' });
      court_id = court.id;
      court_name = court.name;
      ({ totalPrice, price } = groupPrice(court, bands, items));
    }

    const cfg = payConfig(club);
    const options = payOptions(cfg, { online: !!club.mp_access_token && club.can_collect_online, hasPrice: totalPrice != null });
    const pay = req.body?.pay ?? options[0];
    if (!options.includes(pay)) return res.status(400).json({ error: 'Esa forma de pago no está disponible' });
    const plan = bookingPlan(pay, totalPrice, cfg);
    const holdUntil = plan.status === 'awaiting_payment' ? holdUntilFrom() : null;

    let bookings;
    try {
      bookings = await insertBookingGroup({
        clubId: req.params.id,
        slotMinutes: club.slot_minutes,
        items,
        court_id,
        price,
        userId: req.user?.id ?? null,
        guestName: guest_name,
        guestContact: guest_contact,
        status: plan.status,
        extra: {
          pay_mode: pay, online_amount: plan.online || null, deposit_amount: plan.deposit, balance_amount: plan.balance,
          hold_until: holdUntil, cancel_until: cancelUntil(items[0].date, items[0].start_time, cfg.cancelHours),
        },
      });
    } catch (e) {
      if (e.code === '23505') return res.status(409).json({ error: 'Ese horario ya no está completamente disponible -- alguien tomó uno de esos turnos justo antes que vos.' });
      throw e;
    }
    const groupId = bookings[0].group_id;

    let checkout_url = null;
    if (plan.status === 'awaiting_payment') {
      try {
        const pref = await createBookingCheckout({
          token: club.mp_access_token, groupId, clubId: req.params.id, amount: plan.online, holdUntil,
          title: `${pay === 'deposit' ? 'Seña de turno' : 'Turno'} en ${club.name}${court_name ? ` · ${court_name}` : ''}`,
        });
        checkout_url = pref.init_point;
        await sql`
          UPDATE bookings SET mp_preference_id = ${pref.preference_id}, mp_init_point = ${checkout_url}, payment_status = 'pending'
          WHERE group_id = ${groupId}
        `;
      } catch (mpErr) {
        console.error('No se pudo crear la preferencia de pago de la reserva:', mpErr.message);
        await sql`UPDATE bookings SET status = 'expired' WHERE group_id = ${groupId}`;
        return res.status(502).json({ error: 'No pudimos armar el pago. Probá de nuevo en un rato.' });
      }
    } else {
      if (plan.status === 'confirmed') {
        await cancelOverlappingPending({
          sql, clubId: req.params.id, confirmedRows: bookings, excludeGroupId: groupId, actorId: req.user?.id ?? null, clubName: club.name,
        });
      }
      const verb = plan.status === 'confirmed' ? 'reservó' : 'pidió';
      await notifyBookingManagers(sql, club, req.user?.id ?? null,
        `${guest_name} ${verb} un turno${court_name ? ` en ${court_name}` : ''} para el ${bookingWhen(items, club.slot_minutes)}. Paga en el club.`);
      void notifyBooking(sql, plan.status === 'confirmed' ? 'confirmed' : 'requested', groupId);
      void notifyBooking(sql, 'club_new', groupId);
    }

    res.status(201).json({ bookings, checkout_url, status: plan.status, hold_until: holdUntil });
  } catch (err) { next(err); }
});

// POST .../bookings/manual: bloqueo del dueño, nombre y contacto opcionales, queda confirmed
router.post('/:id/bookings/manual', requireAuth, requireClubBookingManage, async (req, res, next) => {
  try {
    const guest_name    = req.body?.guest_name?.trim() || 'Reservado por el club';
    const guest_contact = req.body?.guest_contact?.trim() || '';
    if (!isValidDateStr(req.body?.date)) return res.status(400).json({ error: 'Fecha inválida' });
    if (req.body.date < todayStr()) return res.status(400).json({ error: 'No se puede bloquear una fecha pasada' });

    const sql = getDb();
    const [[club]] = await Promise.all([
      sql`SELECT id, name, slot_minutes FROM clubs WHERE id = ${req.params.id}`,
      expireHolds(sql, req.params.id),
    ]);
    if (!club) return res.status(404).json({ error: 'Club no encontrado' });

    const { items, error: slotsError } = expandBookingSlots(req.body.date, req.body?.slots, club.slot_minutes, MAX_SLOTS_PER_BOOKING);
    if (slotsError) return res.status(400).json({ error: slotsError });

    let court_id = null;
    let price = null;
    if (req.body?.court_id) {
      const [[court], bands, fixed] = await Promise.all([
        sql`SELECT id, price_30, price_60 FROM club_courts WHERE id = ${req.body.court_id} AND club_id = ${req.params.id} AND active = true`,
        bandsQuery(sql, req.params.id),
        loadFixedTurns(sql, req.params.id, items[0].date, items[items.length - 1].date),
      ]);
      if (!court) return res.status(400).json({ error: 'Cancha no válida' });
      if (fixedConflict(fixed.turns, fixed.skips, court.id, items)) return res.status(409).json({ error: 'Ese horario es de un turno fijo. Salteá esa fecha desde Turnos fijos.' });
      court_id = court.id;
      ({ price } = groupPrice(court, bands, items));
    }

    try {
      const bookings = await insertBookingGroup({
        clubId: req.params.id,
        slotMinutes: club.slot_minutes,
        items,
        court_id,
        price,
        userId: null,
        guestName: guest_name,
        guestContact: guest_contact,
        status: 'confirmed',
        createdBy: req.user.id,
      });
      // El bloqueo manual rechaza las pending del mismo turno
      await cancelOverlappingPending({
        sql, clubId: req.params.id, confirmedRows: bookings,
        excludeGroupId: bookings[0].group_id, actorId: req.user.id,
        clubName: club.name,
      });
      res.status(201).json(bookings);
    } catch (e) {
      if (e.code === '23505') return res.status(409).json({ error: 'Ese turno ya está ocupado.' });
      throw e;
    }
  } catch (err) { next(err); }
});

// PATCH .../bookings/:groupId: confirmar, rechazar o liberar (rejected); el rechazo lleva motivo
router.patch('/:id/bookings/:groupId', requireAuth, requireClubBookingManage, async (req, res, next) => {
  try {
    if (req.body?.balance_paid === true) {
      const sql = getDb();
      const rows = await sql`
        UPDATE bookings SET balance_paid_at = NOW(), balance_paid_by = ${req.user.id}
        WHERE club_id = ${req.params.id} AND group_id = ${req.params.groupId} AND status = 'confirmed'
          AND balance_paid_at IS NULL AND COALESCE(balance_amount, price) IS NOT NULL
        RETURNING balance_paid_at, (SELECT name FROM users WHERE id = ${req.user.id}) AS by_name
      `;
      if (!rows.length) return res.status(409).json({ error: 'No hay saldo para marcar en esta reserva' });
      return res.json({ group_id: req.params.groupId, balance_paid_at: rows[0].balance_paid_at, balance_paid_by_name: rows[0].by_name });
    }
    const status = req.body?.status;
    if (!['confirmed', 'rejected'].includes(status)) {
      return res.status(400).json({ error: "status debe ser 'confirmed' o 'rejected'" });
    }
    const decision_reason = req.body?.decision_reason?.trim() || null;
    if (status === 'rejected' && !decision_reason) {
      return res.status(400).json({ error: 'El motivo es obligatorio para rechazar o liberar un turno' });
    }

    const sql = getDb();
    const rows = await sql`
      SELECT b.id, b.status, b.date, b.start_time, b.duration_minutes, b.user_id, b.court_id,
             b.amount_paid, b.mp_payment_id, c.name AS court_name
      FROM bookings b
      LEFT JOIN club_courts c ON c.id = b.court_id
      WHERE b.club_id = ${req.params.id} AND b.group_id = ${req.params.groupId}
      ORDER BY b.start_time
    `;
    if (!rows.length) return res.status(404).json({ error: 'Reserva no encontrada' });

    const currentStatus = rows[0].status;
    if (['awaiting_payment', 'expired'].includes(currentStatus)) {
      return res.status(409).json({ error: 'Esta reserva todavía no se pagó' });
    }
    if (currentStatus === 'rejected') {
      return res.status(400).json({ error: 'Esta reserva ya fue rechazada' });
    }
    if (currentStatus === status) {
      return res.status(400).json({ error: `Esta reserva ya está ${status === 'confirmed' ? 'confirmada' : 'rechazada'}` });
    }

    const [club] = await sql`SELECT name, mp_access_token FROM clubs WHERE id = ${req.params.id}`;

    try {
      await sql`
        UPDATE bookings
        SET status = ${status}, decision_reason = ${decision_reason}, decided_at = NOW(), decided_by = ${req.user.id}
        WHERE club_id = ${req.params.id} AND group_id = ${req.params.groupId}
      `;
    } catch (e) {
      // Carrera: otra reserva confirmada tomó el horario
      if (e.code === '23505') return res.status(409).json({ error: 'Ese horario ya quedó confirmado con otra reserva.' });
      throw e;
    }

    // Si se confirmó, rechaza en cascada las pending del mismo horario
    const bumpedGroupIds = status === 'confirmed'
      ? await cancelOverlappingPending({
          sql, clubId: req.params.id, confirmedRows: rows,
          excludeGroupId: req.params.groupId, actorId: req.user.id,
          clubName: club?.name ?? 'El club',
        })
      : [];

    // Si cancela el club se devuelve todo lo pagado por la app
    const paid = Number(rows[0].amount_paid) || 0;
    const refund = status === 'rejected' && paid > 0
      ? await refundBooking(sql, { groupId: req.params.groupId, token: club?.mp_access_token, paymentId: rows[0].mp_payment_id, amount: paid, total: paid })
      : null;
    void notifyBooking(sql, status === 'confirmed' ? 'confirmed' : currentStatus === 'confirmed' ? 'cancelled_club' : 'rejected', req.params.groupId);

    // Avisar a quien reservó solo si tenía cuenta
    const userId = rows[0].user_id;
    if (userId) {
      try {
        const lastRow = rows[rows.length - 1];
        const startTime = rows[0].start_time.slice(0, 5);
        const endTime = minutesToTime(timeToMinutes(lastRow.start_time.slice(0, 5)) + lastRow.duration_minutes);
        const courtLabel = rows[0].court_name ? ` en ${rows[0].court_name}` : '';
        const when = `${rows[0].date} de ${startTime} a ${endTime} hs`;
        const reasonSuffix = (decision_reason ? ` Motivo: "${decision_reason}"` : '')
          + (refund === 'refunded' ? ` Te devolvimos ${formatPesos(paid)}.` : '');
        const body = status === 'confirmed'
          ? `El club "${club?.name ?? ''}" confirmó tu turno${courtLabel} del ${when}.`
          : currentStatus === 'confirmed'
            ? `El club "${club?.name ?? ''}" canceló tu turno${courtLabel} del ${when}.${reasonSuffix}`
            : `El club "${club?.name ?? ''}" rechazó tu solicitud de turno${courtLabel} del ${when}.${reasonSuffix}`;
        // entity_id = el club, mismo criterio que booking_requested (arriba).
        await sql`
          INSERT INTO notifications (id, user_id, type, actor_id, entity_id, body)
          VALUES (${uid()}, ${userId}, 'booking_decided', ${req.user.id}, ${req.params.id}, ${body})
        `;
      } catch (notifyErr) {
        console.error('No se pudo notificar la decisión de la reserva:', notifyErr.message);
      }
    }

    res.json({ group_id: req.params.groupId, status, decision_reason, bumped_group_ids: bumpedGroupIds, refund_status: refund, refund_amount: refund ? paid : null });
  } catch (err) { next(err); }
});

// ── DELETE /api/clubs/:id ────────────────────────────────────────────────────
router.delete('/:id', requireAuth, requireAdmin, async (req, res, next) => {
  try {
    const sql = getDb();
    const [club] = await sql`SELECT id, photo_public_id FROM clubs WHERE id = ${req.params.id}`;
    if (!club) return res.status(404).json({ error: 'Club no encontrado' });

    if (club.photo_public_id) await deleteByPublicId(club.photo_public_id);
    await sql`DELETE FROM clubs WHERE id = ${club.id}`;   // tournaments.club_id → SET NULL
    res.json({ ok: true });
  } catch (err) { next(err); }
});

export default router;
