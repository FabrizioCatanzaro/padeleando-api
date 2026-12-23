const DAY = 24 * 60 * 60 * 1000;
const text = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

/** Estado del plan Club que ve quien gestiona el club. */
export function clubPlanState({ enabled, paid, sub, trialEndsAt, requestedAt, now = Date.now() }) {
  const trialEnd = trialEndsAt ? new Date(trialEndsAt).getTime() : null;
  const inTrial = !!trialEnd && trialEnd > now;
  const via = !enabled ? 'free' : paid ? 'plan' : inTrial ? 'trial' : null;
  return {
    enabled: !!enabled,
    active: !!via,
    via,
    trial_ends_at: trialEndsAt ?? null,
    trial_days_left: inTrial ? Math.ceil((trialEnd - now) / DAY) : null,
    plan_ends_at: paid ? sub?.ends_at ?? null : null,
    plan_starts_at: paid ? sub?.starts_at ?? null : null,
    plan_amount: paid && sub?.amount != null ? Number(sub.amount) : null,
    plan_billing: paid ? sub?.billing_period ?? null : null,
    requested_at: requestedAt ?? null,
  };
}

/** Pedido del plan: teléfono y una nota opcionales; sin club propio, el nombre del club. */
export function parsePlanRequest(body) {
  const phone = text(body?.phone, 30).replace(/[^\d+\s()-]/g, '').trim();
  return {
    phone: phone || null, note: text(body?.note, 300) || null,
    club_name: text(body?.club_name, 80) || null, locality: text(body?.locality, 80) || null,
  };
}

const AR_OFFSET = '-03:00';
const isDate = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00${AR_OFFSET}`));

function addMonths(date, months) {
  const [y, m, d] = date.split('-').map(Number);
  const target = new Date(Date.UTC(y, m - 1 + months, 1));
  const last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(d, last));
  return target.toISOString().slice(0, 10);
}

/** Abono del plan Club cargado por el admin: período, desde qué día y cuánto. */
export function parseClubGrant(body, now = Date.now()) {
  const billing = body?.billing_period;
  if (billing !== 'monthly' && billing !== 'annual') return { error: 'Elegí si el abono es mensual o anual' };
  const start = body?.starts_at;
  if (!isDate(start)) return { error: 'Elegí la fecha de inicio' };
  const startsAt = Date.parse(`${start}T00:00:00${AR_OFFSET}`);
  if (startsAt > now) return { error: 'La fecha de inicio no puede ser futura' };
  if (now - startsAt > 366 * DAY) return { error: 'La fecha de inicio es de hace más de un año' };
  const amount = Number(body?.amount);
  if (!Number.isInteger(amount) || amount <= 0 || amount > 99_999_999) return { error: 'Revisá el monto del abono' };
  const end = addMonths(start, billing === 'annual' ? 12 : 1);
  const endsAt = Date.parse(`${end}T00:00:00${AR_OFFSET}`);
  if (endsAt <= now) return { error: 'Con esa fecha de inicio el período ya terminó' };
  return { grant: { billing_period: billing, starts_at: new Date(startsAt).toISOString(), ends_at: new Date(endsAt).toISOString(), amount } };
}
