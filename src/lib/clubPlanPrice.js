import { uid } from '../uid.js';
import { ownerPlanPrice } from './planCatalog.js';

/** Canchas de todos los clubes de un dueño, para calcular su abono. */
export const ownerCourtsSql = (sql, ownerId) => sql`
  SELECT cc.club_id, cc.active, cc.price_60 FROM club_courts cc JOIN clubs c ON c.id = cc.club_id WHERE c.owner_id = ${ownerId}
`;

/**
 * Después de cambiar canchas o precios: si el dueño tiene el plan Club pago y su abono
 * con las canchas de hoy cambió, avisa a los admins. Deja una sola notificación sin leer por dueño.
 */
export async function checkClubPlanPrice(sql, clubId) {
  const [row] = await sql`
    SELECT c.name, c.owner_id,
           (SELECT s.amount FROM subscriptions s
            WHERE s.user_id = c.owner_id AND s.plan = 'club' AND s.status = 'active' AND (s.ends_at IS NULL OR s.ends_at > NOW())
            ORDER BY s.created_at DESC LIMIT 1) AS amount
    FROM clubs c WHERE c.id = ${clubId}
  `;
  if (!row?.owner_id || row.amount == null) return null;
  const price = ownerPlanPrice(await ownerCourtsSql(sql, row.owner_id));
  if (price === Number(row.amount)) return null;
  const body = JSON.stringify({ club: row.name, from: Number(row.amount), to: price });
  await sql`
    WITH old AS (
      DELETE FROM notifications WHERE type = 'club_plan_price' AND entity_id = ${row.owner_id} AND read = false
    )
    INSERT INTO notifications (id, user_id, type, entity_id, body)
    SELECT substr(md5(random()::text || u.id || ${uid()}), 1, 7), u.id, 'club_plan_price', ${row.owner_id}, ${body}
    FROM users u WHERE u.role = 'admin'
  `;
  return price;
}
