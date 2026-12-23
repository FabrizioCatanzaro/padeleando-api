import { parseMoney } from './clubShop.js';

export const ADJUST_REASONS = { rotura: 'Rotura', vencimiento: 'Vencimiento', consumo: 'Consumo del club', conteo: 'Conteo', otro: 'Otro' };
export const MAX_PURCHASE_ITEMS = 60;
const MAX_QTY = 9999;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const text = (v, max) => (typeof v === 'string' ? v.trim().replace(/\s+/g, ' ').slice(0, max) : '');
const intIn = (v, min, max) => {
  const n = Number(v);
  return Number.isInteger(n) && n >= min && n <= max ? n : NaN;
};
const daysBetween = (a, b) => Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 86400000);

/** Ajuste manual: cuánto sube o baja, con un motivo; "otro" pide una nota. */
export function parseAdjust(body, { stock = 0 } = {}) {
  const delta = intIn(body?.delta, -MAX_QTY, MAX_QTY);
  if (Number.isNaN(delta) || delta === 0) return { error: 'Elegí cuánto sumar o restar' };
  if (!ADJUST_REASONS[body?.reason]) return { error: 'Elegí el motivo' };
  const note = text(body?.note, 120) || null;
  if (body.reason === 'otro' && !note) return { error: 'Contá en una línea qué pasó' };
  return { adjust: { delta, reason: body.reason, note, after: stock + delta } };
}

/** Proveedor: nombre, y contacto y nota opcionales. */
export function parseSupplier(body) {
  const name = text(body?.name, 60);
  if (!name) return { error: 'El proveedor necesita un nombre' };
  return { supplier: { name, contact: text(body?.contact, 80) || null, note: text(body?.note, 160) || null } };
}

/** Una compra: productos del catálogo con cantidad y costo, fecha y cómo se paga (ahora desde una caja o como deuda). */
export function parsePurchase(body, { products = new Map(), supplierIds = [], methodIds = [], today }) {
  const supplier_id = body?.supplier_id ?? null;
  if (supplier_id && !supplierIds.includes(supplier_id)) return { error: 'Ese proveedor ya no está' };
  const date = DATE_RE.test(String(body?.date ?? '')) ? body.date : today;
  if (date > today) return { error: 'La fecha no puede ser futura' };
  if (daysBetween(date, today) > 366) return { error: 'La fecha es de hace más de un año' };
  const list = body?.items;
  if (!Array.isArray(list) || !list.length) return { error: 'Agregá al menos un producto' };
  if (list.length > MAX_PURCHASE_ITEMS) return { error: `Hasta ${MAX_PURCHASE_ITEMS} productos por compra` };
  const seen = new Set();
  const items = [];
  for (const raw of list) {
    const p = products.get(raw?.product_id);
    if (!p) return { error: 'Un producto ya no está en el catálogo' };
    if (seen.has(p.id)) return { error: `${p.name} está dos veces` };
    seen.add(p.id);
    const qty = intIn(raw.qty, 1, MAX_QTY);
    if (Number.isNaN(qty)) return { error: `Revisá la cantidad de ${p.name}` };
    const unit_cost = parseMoney(raw.unit_cost);
    if (unit_cost == null || Number.isNaN(unit_cost)) return { error: `Revisá el costo de ${p.name}` };
    items.push({ product_id: p.id, name: p.name, qty, unit_cost, line_total: qty * unit_cost, track_stock: !!p.track_stock });
  }
  const total = items.reduce((a, i) => a + i.line_total, 0);
  let pay = null;
  if (body.pay) {
    if (!body.pay.session_id) return { error: 'Elegí la caja de donde sale el pago' };
    if (!methodIds.includes(body.pay.method_id)) return { error: 'Elegí el medio de pago' };
    pay = { session_id: body.pay.session_id, method_id: body.pay.method_id };
  } else if (!supplier_id) {
    return { error: 'Para dejarla como deuda, elegí el proveedor' };
  }
  return { purchase: { supplier_id, date, items, total, pay, note: text(body.note, 160) || null } };
}

/** Pago a un proveedor: no más de lo que se le debe; desde una caja abierta o pagado por fuera. */
export function parseSupplierPayment(body, { balance = 0, methodIds = [] } = {}) {
  if (balance <= 0) return { error: 'No le debés nada a este proveedor' };
  const amount = parseMoney(body?.amount);
  if (!amount || Number.isNaN(amount)) return { error: 'Poné cuánto le pagás' };
  if (amount > balance) return { error: 'Es más de lo que le debés' };
  const session_id = body.session_id ?? null;
  if (session_id && !methodIds.includes(body.method_id)) return { error: 'Elegí el medio de pago' };
  return { payment: { amount, session_id, method_id: session_id ? body.method_id : null, note: text(body.note, 120) || null } };
}

/** Lo que se le debe: compras a cuenta menos pagos. */
export const supplierBalance = (debt, paid) => Math.max(0, Number(debt ?? 0) - Number(paid ?? 0));
