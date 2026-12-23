import { parseMoney } from './clubShop.js';

export const IN_REASONS = { cambio: 'Cambio', aporte: 'Aporte', otro: 'Otro ingreso' };
export const OUT_REASONS = { gasto: 'Gasto', retiro: 'Retiro', cambio: 'Cambio para otra caja', proveedor: 'Pago a proveedor', otro: 'Otro egreso' };

/** Fondo con el que se abre la caja. */
export function parseOpen(body) {
  const opening_float = parseMoney(body?.opening_float) ?? 0;
  return Number.isNaN(opening_float) ? { error: 'Revisá el fondo inicial' } : { opening_float };
}

/** Ingreso o egreso a mano: monto mayor a cero, medio del club, motivo y nota (obligatoria en "otro"). */
export function parseMovement(body, { methodIds = [] } = {}) {
  const kind = body?.kind;
  if (kind !== 'in' && kind !== 'out') return { error: 'Movimiento inválido' };
  const amount = parseMoney(body.amount);
  if (!amount || Number.isNaN(amount)) return { error: 'Poné un monto mayor a cero' };
  if (!methodIds.includes(body.method_id)) return { error: 'Elegí el medio de pago' };
  const reasons = kind === 'in' ? IN_REASONS : OUT_REASONS;
  if (!reasons[body.reason]) return { error: 'Elegí el motivo' };
  const note = typeof body.note === 'string' ? body.note.trim().slice(0, 120) : '';
  if (body.reason === 'otro' && !note) return { error: 'Contá en una línea de qué se trata' };
  return { movement: { kind, amount, method_id: body.method_id, reason: body.reason, note: note || null } };
}

const signed = (m) => (m.kind === 'out' ? -1 : 1) * Number(m.amount);

/** Lo que la caja espera en cada medio: apertura, ingresos y ventas suman; egresos restan. */
export function expectedByMethod(movements) {
  const out = {};
  for (const m of movements) out[m.method_id] = (out[m.method_id] ?? 0) + signed(m);
  for (const k of Object.keys(out)) out[k] = Math.round(out[k]);
  return out;
}

/** Arqueo: cada medio contado, la diferencia, el fondo que queda y lo que se retira en efectivo. */
export function closeSummary({ expected = {}, counted = {}, methodIds = [], cashMethodId, nextFloat, note }) {
  const c = {};
  for (const id of methodIds) {
    const v = parseMoney(counted?.[id]);
    if (v == null || Number.isNaN(v)) return { error: 'Cargá lo contado en cada medio de pago' };
    c[id] = v;
  }
  const diff = {};
  let difference = 0;
  for (const id of methodIds) {
    diff[id] = c[id] - (expected[id] ?? 0);
    difference += diff[id];
  }
  const cash = c[cashMethodId] ?? 0;
  const next = parseMoney(nextFloat) ?? 0;
  if (Number.isNaN(next)) return { error: 'Revisá el fondo para la próxima apertura' };
  if (next > cash) return { error: 'El fondo que queda no puede ser mayor al efectivo contado' };
  const clean = typeof note === 'string' ? note.trim().slice(0, 300) : '';
  if (Object.values(diff).some((d) => d !== 0) && !clean) return { error: 'Contá por qué hay diferencia' };
  const exp = Object.fromEntries(methodIds.map((id) => [id, expected[id] ?? 0]));
  return { expected: exp, counted: c, difference, next_float: next, withdrawn: cash - next, note: clean || null };
}

const MAX_QUEUE_AGE = 24 * 60 * 60 * 1000;

/** Id que manda el navegador para que un reintento no duplique el cobro. */
export function parseClientId(v) {
  return typeof v === 'string' && /^[\w-]{8,40}$/.test(v) ? v : null;
}

/** Hora en que se cobró sin conexión: no futura ni de más de 24 h. */
export function parseQueuedAt(v, now = Date.now()) {
  if (typeof v !== 'string') return null;
  const t = Date.parse(v);
  if (Number.isNaN(t) || t > now + 60_000 || now - t > MAX_QUEUE_AGE) return null;
  return new Date(Math.min(t, now)).toISOString();
}
