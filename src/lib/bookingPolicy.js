// Cobro y cancelación de reservas de cancha: reglas puras, espejadas en el front (utils/bookingPolicy.js)

export const HOLD_MINUTES = 10;
export const CANCEL_HOURS_OPTIONS = [0, 2, 4, 6, 12, 24, 48, 72];
export const PAY_MODES = ['full', 'deposit', 'club'];

/** Configuración de cobro del club. Sin elegir, un club con Mercado Pago cobra el total, como antes de B3. */
export function payConfig(club) {
  const mp = !!club.mp_connected || !!club.mp_access_token;
  return {
    full: club.booking_pay_full ?? mp,
    deposit: !!club.booking_pay_deposit && club.booking_deposit_type != null && Number(club.booking_deposit_value) > 0,
    club: club.booking_pay_club ?? !mp,
    depositType: club.booking_deposit_type ?? null,
    depositValue: club.booking_deposit_value != null ? Number(club.booking_deposit_value) : null,
    autoConfirm: !!club.booking_auto_confirm,
    cancelHours: club.booking_cancel_hours ?? 24,
  };
}

/** Formas de pago que puede elegir el jugador: lo online pide MP vinculado, permiso de cobro y precio. */
export function payOptions(cfg, { online, hasPrice }) {
  const canOnline = online && hasPrice;
  const list = [
    ...(canOnline && cfg.full ? ['full'] : []),
    ...(canOnline && cfg.deposit ? ['deposit'] : []),
    ...(cfg.club ? ['club'] : []),
  ];
  return list.length ? list : ['club'];
}

/** Seña en pesos enteros, nunca mayor que el total. */
export function depositAmount(total, type, value) {
  if (total == null || !type || !(Number(value) > 0)) return null;
  const n = type === 'percent' ? Math.round((Number(total) * Number(value)) / 100) : Math.round(Number(value));
  return Math.min(n, Math.round(Number(total)));
}

/** Estado y montos de una reserva nueva según cómo paga. */
export function bookingPlan(mode, total, cfg) {
  const t = total != null ? Math.round(Number(total)) : null;
  const sena = depositAmount(t, cfg.depositType, cfg.depositValue);
  if (mode === 'full') return { status: 'awaiting_payment', online: t, deposit: sena, balance: 0 };
  if (mode === 'deposit') return { status: 'awaiting_payment', online: sena, deposit: sena, balance: t - sena };
  return { status: cfg.autoConfirm ? 'confirmed' : 'pending', online: 0, deposit: null, balance: t };
}

/** Hasta cuándo se cancela con reintegro total, en hora argentina (UTC-3, sin horario de verano). */
export function cancelUntil(date, startTime, hours) {
  const start = new Date(`${date}T${String(startTime).slice(0, 5)}:00-03:00`);
  return new Date(start.getTime() - hours * 3600_000).toISOString();
}

/**
 * Cuánto se devuelve al cancelar. El club cancela: todo. El jugador antes del plazo: todo.
 * Después del plazo el club conserva la seña; sin seña configurada conserva lo pagado.
 */
export function refundOnCancel({ by, paid, deposit, cancelUntil: until, now = new Date() }) {
  const p = Math.round(Number(paid) || 0);
  if (!p) return { refund: 0, kept: 0, late: false };
  if (by === 'club') return { refund: p, kept: 0, late: false };
  const late = until != null && new Date(now) >= new Date(until);
  if (!late) return { refund: p, kept: 0, late: false };
  const keep = deposit != null ? Math.min(Math.round(Number(deposit)), p) : p;
  return { refund: p - keep, kept: keep, late: true };
}

/** Valida la configuración de cobro que manda el dueño; solo toca lo que llega. */
export function parsePayConfig(body = {}) {
  const out = {};
  for (const k of ['booking_auto_confirm', 'booking_pay_full', 'booking_pay_deposit', 'booking_pay_club', 'booking_daily_mail', 'booking_mail_each']) {
    if (k in body) {
      if (typeof body[k] !== 'boolean') return { error: 'Configuración de reservas inválida' };
      out[k] = body[k];
    }
  }
  if ('booking_deposit_type' in body) {
    if (body.booking_deposit_type != null && !['percent', 'amount'].includes(body.booking_deposit_type)) return { error: 'Tipo de seña inválido' };
    out.booking_deposit_type = body.booking_deposit_type ?? null;
  }
  if ('booking_deposit_value' in body) {
    const v = body.booking_deposit_value;
    if (v != null && v !== '' && !(Number(v) > 0)) return { error: 'La seña tiene que ser mayor a cero' };
    out.booking_deposit_value = v == null || v === '' ? null : Number(v);
  }
  const type = out.booking_deposit_type ?? body.booking_deposit_type;
  if (type === 'percent' && out.booking_deposit_value > 100) return { error: 'La seña no puede superar el 100 %' };
  if ('booking_cancel_hours' in body) {
    const h = Number(body.booking_cancel_hours);
    if (!CANCEL_HOURS_OPTIONS.includes(h)) return { error: 'Plazo de cancelación inválido' };
    out.booking_cancel_hours = h;
  }
  if (out.booking_pay_deposit === true && !(out.booking_deposit_type ?? body.booking_deposit_type)) return { error: 'Elegí cómo se calcula la seña' };
  if (out.booking_pay_full === false && out.booking_pay_deposit === false && out.booking_pay_club === false) {
    return { error: 'Dejá al menos una forma de pago' };
  }
  return { fields: out };
}
