import { parseMoney } from './clubShop.js';

export const MAX_SALE_ITEMS = 50;
const MAX_QTY = 99;
const MAX_EXTRAS = 10;

const text = (v, max) => (typeof v === 'string' ? v.trim().replace(/\s+/g, ' ').slice(0, max) : '');
const qtyOf = (v) => (Number.isInteger(Number(v)) && Number(v) >= 1 && Number(v) <= MAX_QTY ? Number(v) : NaN);
const sellsIn = (p, registerId) => !registerId || !p.register_ids?.length || p.register_ids.includes(registerId);

function parseExtrasOf(list, extras) {
  if (list == null) return { extras: [] };
  if (!Array.isArray(list) || list.length > MAX_EXTRAS) return { error: `Hasta ${MAX_EXTRAS} adicionales por producto` };
  const out = [];
  for (const e of list) {
    if (e?.id) {
      const known = extras.get(e.id);
      if (!known) return { error: 'Un adicional ya no está disponible' };
      out.push({ id: e.id, name: known.name, price: Number(known.price) });
    } else {
      const name = text(e?.name, 40);
      const price = parseMoney(e?.price);
      if (!name) return { error: 'Cada adicional necesita un nombre' };
      if (price == null || Number.isNaN(price)) return { error: `Revisá el precio de ${name}` };
      out.push({ id: null, name, price });
    }
  }
  return { extras: out };
}

function parseRemovals(list) {
  if (!Array.isArray(list)) return [];
  return [...new Set(list.map((r) => text(r, 30)).filter(Boolean))].slice(0, MAX_EXTRAS);
}

/** "2 Gatorade, 1 Tostado"; corta en 120 caracteres. */
export function saleSummary(items) {
  const s = items.map((i) => `${i.qty} ${i.name}`).join(', ');
  return s.length > 120 ? `${s.slice(0, 117)}...` : s;
}

/** Valida los productos de una venta o de una cuenta y recalcula sus precios desde el catálogo. */
export function parseItems(list, { products = new Map(), extras = new Map(), registerId = null, empty = 'La venta está vacía' } = {}) {
  if (!Array.isArray(list) || !list.length) return { error: empty };
  if (list.length > MAX_SALE_ITEMS) return { error: `Hasta ${MAX_SALE_ITEMS} productos por venta` };
  const items = [];
  const stock = new Map();
  for (const raw of list) {
    const qty = qtyOf(raw?.qty);
    if (Number.isNaN(qty)) return { error: `Las cantidades van de 1 a ${MAX_QTY}` };
    const ex = parseExtrasOf(raw.extras, extras);
    if (ex.error) return ex;
    const removals = parseRemovals(raw.removals);
    const note = text(raw.note, 120) || null;
    let base;
    if (raw.product_id) {
      const p = products.get(raw.product_id);
      if (!p || !p.active) return { error: 'Un producto ya no está a la venta' };
      if (!sellsIn(p, registerId)) return { error: `${p.name} no se vende en esta caja` };
      base = { product_id: p.id, name: p.name, unit_price: Number(p.price), unit_cost: p.cost == null ? null : Number(p.cost), unlisted: raw.unlisted === true };
      if (p.track_stock) stock.set(p.id, (stock.get(p.id) ?? 0) + qty);
    } else {
      const name = text(raw.name, 60);
      const price = parseMoney(raw.price);
      if (!name) return { error: 'El producto sin cargar necesita un nombre' };
      if (!price || Number.isNaN(price)) return { error: `Revisá el precio de ${name}` };
      base = { product_id: null, name, unit_price: price, unit_cost: null, unlisted: true };
    }
    const unit = base.unit_price + ex.extras.reduce((a, e) => a + e.price, 0);
    items.push({ ...base, qty, extras: ex.extras, removals, note, line_total: unit * qty });
  }
  return { items, stock: [...stock] };
}

/** Uno o dos medios con su monto; cada uno mayor a cero y de un medio distinto. */
export function parsePayments(pays, { methodIds = [], total = null } = {}) {
  if (!Array.isArray(pays) || !pays.length || pays.length > 2) return { error: 'Elegí uno o dos medios de pago' };
  const payments = [];
  for (const p of pays) {
    if (!methodIds.includes(p?.method_id)) return { error: 'Elegí el medio de pago' };
    const amount = pays.length === 1 && p.amount == null && total != null ? total : parseMoney(p.amount);
    if (!amount || Number.isNaN(amount)) return { error: 'Cada medio necesita un monto mayor a cero' };
    payments.push({ method_id: p.method_id, amount });
  }
  if (payments.length === 2 && payments[0].method_id === payments[1].method_id) return { error: 'Elegí dos medios distintos' };
  return { payments, sum: payments.reduce((a, p) => a + p.amount, 0) };
}

/**
 * Valida una venta y recalcula sus precios desde el catálogo.
 * Devuelve los ítems, el total, los pagos, el resumen y lo que baja del stock.
 */
export function parseSale(body, { products = new Map(), extras = new Map(), methodIds = [], registerId } = {}) {
  const parsed = parseItems(body?.items, { products, extras, registerId });
  if (parsed.error) return parsed;
  const { items } = parsed;
  const total = items.reduce((a, i) => a + i.line_total, 0);
  if (body.total != null && Number(body.total) !== total) return { error: 'Cambió el precio de algún producto. Revisá la venta.', code: 'price_changed', total };

  const pay = parsePayments(body.payments, { methodIds, total });
  if (pay.error) return pay;
  if (pay.sum !== total) return { error: 'Los pagos no suman el total' };
  const { payments } = pay;

  return { sale: { items, total, payments, summary: saleSummary(items), stock: parsed.stock } };
}
