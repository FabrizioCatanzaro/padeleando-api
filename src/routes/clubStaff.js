import { Router } from 'express';
import { randomBytes, createHash } from 'crypto';
import { getDb } from '../db.js';
import { uid } from '../uid.js';
import { requireAuth } from '../middleware/auth.js';
import { requireClubManage } from '../middleware/access.js';
import { CLUB_PLAN_ENABLED, plansWith } from '../lib/planCatalog.js';
import { parsePerms, canHaveStaff, permsText } from '../lib/clubStaff.js';

const router = Router();
const CLUB_PLANS = plansWith('club');

const genToken  = () => randomBytes(24).toString('hex');
const hashToken = (token) => createHash('sha256').update(token).digest('hex');
const linkUrl   = (token) => `${process.env.FRONTEND_URL ?? ''}/invitacion/${token}`;

async function findUser(sql, identifier) {
  const raw = (identifier ?? '').trim();
  if (!raw) return null;
  const lookup = raw.startsWith('@') ? raw.slice(1) : raw;
  const [user] = raw.startsWith('@') || !raw.includes('@')
    ? await sql`SELECT id, name, username FROM users WHERE username = ${lookup}`
    : await sql`SELECT id, name, username FROM users WHERE LOWER(email) = LOWER(${lookup})`;
  return user ?? null;
}

const ownerHasClubPlan = (sql, clubId) => sql`
  SELECT (${CLUB_PLAN_ENABLED}::boolean AND EXISTS (
    SELECT 1 FROM subscriptions s JOIN clubs c ON c.owner_id = s.user_id
    WHERE c.id = ${clubId} AND s.plan = ANY(${CLUB_PLANS}) AND s.status = 'active'
  )) AS ok
`;

const staffList = (sql, clubId) => Promise.all([
  sql`
    SELECT cs.user_id, cs.perms, cs.added_at, u.name, u.username, u.avatar_url
    FROM club_staff cs JOIN users u ON u.id = cs.user_id
    WHERE cs.club_id = ${clubId} ORDER BY cs.added_at
  `,
  sql`
    SELECT i.id, i.invited_identifier, i.perms, i.created_at, (i.token_hash IS NOT NULL) AS is_link,
           u.name AS invited_name, u.username AS invited_username
    FROM club_staff_invitations i LEFT JOIN users u ON u.id = i.invited_user_id
    WHERE i.club_id = ${clubId} AND i.status = 'pending' ORDER BY i.created_at DESC
  `,
  ownerHasClubPlan(sql, clubId),
]).then(([staff, invites, [plan]]) => ({ staff, invites, can_add: canHaveStaff(plan?.ok) }));

// GET /api/clubs/:id/staff: equipo e invitaciones pendientes
router.get('/clubs/:id/staff', requireAuth, requireClubManage, async (req, res, next) => {
  try {
    res.json(await staffList(getDb(), req.params.id));
  } catch (err) { next(err); }
});

// POST /api/clubs/:id/staff/invites: { identifier, perms } o { link: true, perms }
router.post('/clubs/:id/staff/invites', requireAuth, requireClubManage, async (req, res, next) => {
  try {
    const sql = getDb();
    const clubId = req.params.id;
    const { perms, error } = parsePerms(req.body?.perms);
    if (error) return res.status(400).json({ error });
    const [plan] = await ownerHasClubPlan(sql, clubId);
    if (!canHaveStaff(plan?.ok)) return res.status(403).json({ code: 'plan_limit', error: 'Los encargados son del plan Club' });

    if (req.body?.link) {
      const token = genToken();
      const [invitation] = await sql`
        INSERT INTO club_staff_invitations (id, club_id, invited_by, perms, token_hash)
        VALUES (${uid()}, ${clubId}, ${req.user.id}, ${perms}, ${hashToken(token)})
        RETURNING id
      `;
      return res.status(201).json({ invitation, url: linkUrl(token) });
    }

    const identifier = req.body?.identifier?.trim();
    if (!identifier) return res.status(400).json({ error: 'Escribí un usuario o un email' });
    const user = await findUser(sql, identifier);
    if (!user) return res.status(404).json({ error: 'No hay una cuenta con ese usuario o email' });
    if (user.id === req.accessCtx.owner_id) return res.status(409).json({ error: 'Es el dueño del club' });

    const [[staff], [pending]] = await Promise.all([
      sql`SELECT 1 FROM club_staff WHERE club_id = ${clubId} AND user_id = ${user.id}`,
      sql`SELECT 1 FROM club_staff_invitations WHERE club_id = ${clubId} AND invited_user_id = ${user.id} AND status = 'pending'`,
    ]);
    if (staff) return res.status(409).json({ error: 'Ya es encargado del club' });
    if (pending) return res.status(409).json({ error: 'Ya tiene una invitación pendiente' });

    const id = uid();
    await sql`
      WITH inv AS (
        INSERT INTO club_staff_invitations (id, club_id, invited_by, invited_identifier, invited_user_id, perms)
        VALUES (${id}, ${clubId}, ${req.user.id}, ${identifier}, ${user.id}, ${perms})
      )
      INSERT INTO notifications (id, user_id, type, actor_id, entity_id, body)
      VALUES (${uid()}, ${user.id}, 'club_staff_invite', ${req.user.id}, ${id}, ${req.accessCtx.name})
    `;
    res.status(201).json({ invitation: { id }, invited: { name: user.name, username: user.username } });
  } catch (err) { next(err); }
});

// POST /api/clubs/:id/staff/invites/:inviteId/resend: vuelve a avisar al invitado
router.post('/clubs/:id/staff/invites/:inviteId/resend', requireAuth, requireClubManage, async (req, res, next) => {
  try {
    const sql = getDb();
    const rows = await sql`
      INSERT INTO notifications (id, user_id, type, actor_id, entity_id, body)
      SELECT ${uid()}, i.invited_user_id, 'club_staff_invite', ${req.user.id}, i.id, ${req.accessCtx.name}
      FROM club_staff_invitations i
      WHERE i.id = ${req.params.inviteId} AND i.club_id = ${req.params.id} AND i.status = 'pending' AND i.invited_user_id IS NOT NULL
      RETURNING id
    `;
    if (!rows.length) return res.status(404).json({ error: 'Invitación no encontrada' });
    res.json({ ok: true });
  } catch (err) { next(err); }
});

// DELETE /api/clubs/:id/staff/invites/:inviteId: cancela una invitación pendiente
router.delete('/clubs/:id/staff/invites/:inviteId', requireAuth, requireClubManage, async (req, res, next) => {
  try {
    const sql = getDb();
    const rows = await sql`
      UPDATE club_staff_invitations SET status = 'cancelled'
      WHERE id = ${req.params.inviteId} AND club_id = ${req.params.id} AND status = 'pending'
      RETURNING id
    `;
    if (!rows.length) return res.status(404).json({ error: 'Invitación no encontrada' });
    res.json(await staffList(sql, req.params.id));
  } catch (err) { next(err); }
});

// PATCH /api/clubs/:id/staff/:userId: { perms }
router.patch('/clubs/:id/staff/:userId', requireAuth, requireClubManage, async (req, res, next) => {
  try {
    const { perms, error } = parsePerms(req.body?.perms);
    if (error) return res.status(400).json({ error });
    const sql = getDb();
    const rows = await sql`
      UPDATE club_staff SET perms = ${perms}
      WHERE club_id = ${req.params.id} AND user_id = ${req.params.userId}
      RETURNING user_id, perms
    `;
    if (!rows.length) return res.status(404).json({ error: 'Encargado no encontrado' });
    res.json(rows[0]);
  } catch (err) { next(err); }
});

// DELETE /api/clubs/:id/staff/:userId: quita a un encargado; con 'me', el encargado se va solo
router.delete('/clubs/:id/staff/:userId', requireAuth, async (req, res, next) => {
  try {
    const sql = getDb();
    const self = req.params.userId === 'me' || req.params.userId === req.user.id;
    const userId = self ? req.user.id : req.params.userId;
    if (!self) {
      const [ctx] = await sql`
        SELECT (c.owner_id = ${req.user.id}) AS is_owner, (u.role = 'admin') AS is_admin,
               (SELECT 'config' = ANY(cs.perms) FROM club_staff cs WHERE cs.club_id = c.id AND cs.user_id = ${req.user.id}) AS is_config
        FROM clubs c JOIN users u ON u.id = ${req.user.id} WHERE c.id = ${req.params.id}
      `;
      if (!ctx) return res.status(404).json({ error: 'Club no encontrado' });
      if (!ctx.is_owner && !ctx.is_admin && !ctx.is_config) return res.status(403).json({ error: 'Sin permiso' });
    }
    const rows = await sql`DELETE FROM club_staff WHERE club_id = ${req.params.id} AND user_id = ${userId} RETURNING user_id`;
    if (!rows.length) return res.status(404).json({ error: 'Encargado no encontrado' });
    res.json({ ok: true });
  } catch (err) { next(err); }
});

// PATCH /api/club-staff-invites/:id: el invitado acepta o rechaza
router.patch('/club-staff-invites/:id', requireAuth, async (req, res, next) => {
  try {
    const { action } = req.body ?? {};
    if (!['accept', 'reject'].includes(action)) return res.status(400).json({ error: 'action debe ser accept o reject' });
    const sql = getDb();
    const [inv] = await sql`
      SELECT i.*, c.owner_id, c.name AS club_name FROM club_staff_invitations i JOIN clubs c ON c.id = i.club_id
      WHERE i.id = ${req.params.id}
    `;
    if (!inv) return res.status(404).json({ error: 'Invitación no encontrada' });
    if (inv.invited_user_id !== req.user.id) return res.status(403).json({ error: 'No autorizado' });
    if (inv.status !== 'pending') return res.status(409).json({ error: 'La invitación ya fue procesada' });
    if (action === 'accept') await acceptInvite(sql, inv, req.user.id);
    else await sql`UPDATE club_staff_invitations SET status = 'rejected' WHERE id = ${inv.id}`;
    res.json({ ok: true, status: action === 'accept' ? 'accepted' : 'rejected', club_id: inv.club_id });
  } catch (err) { next(err); }
});

// Suma al encargado y cierra la invitación en una sola sentencia
export async function acceptInvite(sql, inv, userId) {
  if (inv.owner_id === userId) {
    await sql`UPDATE club_staff_invitations SET status = 'accepted' WHERE id = ${inv.id}`;
    return;
  }
  await sql`
    WITH upd AS (
      UPDATE club_staff_invitations SET status = 'accepted', invited_user_id = ${userId} WHERE id = ${inv.id}
    ), notif AS (
      INSERT INTO notifications (id, user_id, type, actor_id, entity_id, body)
      VALUES (${uid()}, ${inv.invited_by}, 'club_staff_joined', ${userId}, ${inv.club_id}, ${permsText(inv.perms)})
    )
    INSERT INTO club_staff (club_id, user_id, perms, added_by)
    VALUES (${inv.club_id}, ${userId}, ${inv.perms}, ${inv.invited_by})
    ON CONFLICT (club_id, user_id) DO UPDATE SET perms = EXCLUDED.perms
  `;
}

export { hashToken };
export default router;
