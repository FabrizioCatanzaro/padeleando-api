import { CLUB_PLAN_ENABLED } from './planCatalog.js';

export const STAFF_PERMS = ['reservas', 'caja', 'stock', 'config'];
export const STAFF_PERM_LABEL = { reservas: 'Reservas', caja: 'Caja y bar', stock: 'Stock y compras', config: 'Configuración' };

/** Permisos válidos, sin repetir y en el orden del catálogo; al menos uno. */
export function parsePerms(list) {
  if (!Array.isArray(list)) return { error: 'Permisos inválidos' };
  const perms = STAFF_PERMS.filter((p) => list.includes(p));
  if (!perms.length) return { error: 'Elegí al menos un permiso' };
  return { perms };
}

/** Encargados: libres mientras el plan Club está apagado; después, solo con el plan. */
export const canHaveStaff = (ownerHasClubPlan, enabled = CLUB_PLAN_ENABLED) => !enabled || !!ownerHasClubPlan;

/** Quién puede gestionar un área: el dueño, el admin según el caso, o el encargado con ese permiso (o alguno de la lista). */
export function clubAccess(ctx, perm) {
  if (!ctx) return false;
  if (ctx.is_owner || ctx.is_admin) return true;
  return Array.isArray(ctx.perms) && [].concat(perm ?? []).some((p) => ctx.perms.includes(p));
}

/** "Reservas, Caja y bar" */
export const permsText = (perms) => perms.map((p) => STAFF_PERM_LABEL[p]).filter(Boolean).join(', ');
