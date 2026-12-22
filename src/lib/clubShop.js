export const MAX_MONEY = 99999999;
export const MAX_REGISTERS = 10;
export const MAX_CATEGORIES = 20;
export const MAX_EXTRAS = 40;
export const MAX_OTHER_METHODS = 5;
export const MAX_TABLES = 50;

export const PAYMENT_KINDS = ['cash', 'transfer', 'mercadopago', 'debit', 'credit', 'account', 'other'];

export const DEFAULT_REGISTERS = [{ name: 'Recepción', description: null, opening_float: 0, is_main: true }];
export const DEFAULT_PAYMENT_METHODS = [
  { kind: 'cash', name: 'Efectivo', active: true },
  { kind: 'transfer', name: 'Transferencia', active: true },
  { kind: 'mercadopago', name: 'Mercado Pago', active: true },
  { kind: 'debit', name: 'Débito', active: true },
  { kind: 'credit', name: 'Crédito', active: false },
  { kind: 'account', name: 'Cuenta corriente', active: false },
];
export const DEFAULT_CATEGORIES = [
  { name: 'Bebidas', extras: false, kitchen: false }, { name: 'Comidas', extras: true, kitchen: true },
  { name: 'Tienda', extras: false, kitchen: false }, { name: 'Alquiler de paletas', extras: false, kitchen: false },
];

const text = (v, max) => (typeof v === 'string' ? v.trim().replace(/\s+/g, ' ').slice(0, max) : '');
const key = (s) => s.toLocaleLowerCase('es');

/** Pesos enteros entre 0 y MAX_MONEY; vacío da null. */
export function parseMoney(v) {
  if (v == null || v === '') return null;
  const n = typeof v === 'number' ? v : Number(String(v).replace(/[$.\s]/g, '').replace(',', '.'));
  return Number.isFinite(n) && n >= 0 && n <= MAX_MONEY ? Math.round(n) : NaN;
}

const intIn = (v, min, max) => {
  const n = Number(v);
  return Number.isInteger(n) && n >= min && n <= max ? n : NaN;
};

function uniqueNames(list, what) {
  const seen = new Set();
  for (const it of list) {
    const k = key(it.name);
    if (seen.has(k)) return `Hay dos ${what} con el nombre "${it.name}"`;
    seen.add(k);
  }
  return null;
}

/** Cajas: entre 1 y MAX_REGISTERS activas, nombres únicos y una sola principal. */
export function parseRegisters(list, knownIds = []) {
  if (!Array.isArray(list)) return { error: 'Cajas inválidas' };
  const known = new Set(knownIds);
  const out = [];
  for (const r of list) {
    const name = text(r?.name, 40);
    if (!name) return { error: 'Cada caja necesita un nombre' };
    const opening_float = parseMoney(r.opening_float) ?? 0;
    if (Number.isNaN(opening_float)) return { error: `Revisá el fondo de la caja ${name}` };
    out.push({ id: known.has(r.id) ? r.id : null, name, description: text(r.description, 80) || null, opening_float, is_main: r.is_main === true });
  }
  if (!out.length) return { error: 'El club necesita al menos una caja' };
  if (out.length > MAX_REGISTERS) return { error: `Hasta ${MAX_REGISTERS} cajas` };
  const dup = uniqueNames(out, 'cajas');
  if (dup) return { error: dup };
  const main = out.findIndex((r) => r.is_main);
  out.forEach((r, i) => { r.is_main = i === (main === -1 ? 0 : main); r.sort_order = i; });
  return { registers: out };
}

/** Medios de pago: los fijos una vez cada uno, efectivo siempre activo, hasta MAX_OTHER_METHODS propios. */
export function parsePaymentMethods(list, knownIds = []) {
  if (!Array.isArray(list)) return { error: 'Medios de pago inválidos' };
  const known = new Set(knownIds);
  const out = [];
  const kinds = new Set();
  for (const m of list) {
    if (!PAYMENT_KINDS.includes(m?.kind)) return { error: 'Medio de pago inválido' };
    if (m.kind !== 'other') {
      if (kinds.has(m.kind)) return { error: 'Medio de pago repetido' };
      kinds.add(m.kind);
    }
    const fixed = DEFAULT_PAYMENT_METHODS.find((d) => d.kind === m.kind);
    const name = fixed ? fixed.name : text(m.name, 30);
    if (!name) return { error: 'Cada medio de pago necesita un nombre' };
    out.push({ id: known.has(m.id) ? m.id : null, kind: m.kind, name, active: m.kind === 'cash' ? true : m.active !== false });
  }
  if (!kinds.has('cash')) out.unshift({ id: null, kind: 'cash', name: 'Efectivo', active: true });
  if (out.filter((m) => m.kind === 'other').length > MAX_OTHER_METHODS) return { error: `Hasta ${MAX_OTHER_METHODS} medios propios` };
  const dup = uniqueNames(out, 'medios de pago');
  if (dup) return { error: dup };
  out.forEach((m, i) => { m.sort_order = i; });
  return { methods: out };
}

/** Categorías de productos, con o sin adicionales. */
export function parseCategories(list, knownIds = []) {
  if (!Array.isArray(list)) return { error: 'Categorías inválidas' };
  const known = new Set(knownIds);
  const out = [];
  for (const c of list) {
    const name = text(c?.name, 30);
    if (!name) return { error: 'Cada categoría necesita un nombre' };
    out.push({ id: known.has(c.id) ? c.id : null, name, extras: c.extras === true, kitchen: c.kitchen === true });
  }
  if (out.length > MAX_CATEGORIES) return { error: `Hasta ${MAX_CATEGORIES} categorías` };
  const dup = uniqueNames(out, 'categorías');
  if (dup) return { error: dup };
  out.forEach((c, i) => { c.sort_order = i; });
  return { categories: out };
}

/** Adicionales de comidas: nombre y precio. */
export function parseExtras(list, knownIds = []) {
  if (!Array.isArray(list)) return { error: 'Adicionales inválidos' };
  const known = new Set(knownIds);
  const out = [];
  for (const e of list) {
    const name = text(e?.name, 40);
    if (!name) return { error: 'Cada adicional necesita un nombre' };
    const price = parseMoney(e.price);
    if (price == null || Number.isNaN(price)) return { error: `Revisá el precio de ${name}` };
    out.push({ id: known.has(e.id) ? e.id : null, name, price });
  }
  if (out.length > MAX_EXTRAS) return { error: `Hasta ${MAX_EXTRAS} adicionales` };
  const dup = uniqueNames(out, 'adicionales');
  if (dup) return { error: dup };
  out.forEach((e, i) => { e.sort_order = i; });
  return { extras: out };
}

/** Mesas del bar, cuenta de cada cancha y comandas. */
export function parseBarSettings(b) {
  if (!b || typeof b !== 'object') return { error: 'Configuración del bar inválida' };
  const tables = intIn(b.tables, 0, MAX_TABLES);
  if (Number.isNaN(tables)) return { error: `Las mesas van de 0 a ${MAX_TABLES}` };
  return { bar: { tables, court_tabs: b.court_tabs !== false, kitchen_orders: b.kitchen_orders !== false } };
}

/** Toda la configuración de caja y bar en una sola validación. */
export function parseShopConfig(body, known = {}) {
  const r = parseRegisters(body?.registers, known.registers);
  if (r.error) return r;
  const m = parsePaymentMethods(body?.payment_methods, known.methods);
  if (m.error) return m;
  const c = parseCategories(body?.categories, known.categories);
  if (c.error) return c;
  const e = parseExtras(body?.extras, known.extras);
  if (e.error) return e;
  const b = parseBarSettings(body?.bar);
  if (b.error) return b;
  return { registers: r.registers, methods: m.methods, categories: c.categories, extras: e.extras, bar: b.bar };
}

/** Un producto. Al editar, el stock no cambia: se mueve con compras y ajustes. */
export function parseProduct(body, { categoryIds = [], registerIds = [], creating = true } = {}) {
  const name = text(body?.name, 60);
  if (!name) return { error: 'El producto necesita un nombre' };
  const price = parseMoney(body.price);
  if (price == null || Number.isNaN(price)) return { error: 'Revisá el precio de venta' };
  const cost = parseMoney(body.cost);
  if (Number.isNaN(cost)) return { error: 'Revisá el costo' };
  const category_id = body.category_id && categoryIds.includes(body.category_id) ? body.category_id : null;
  const track_stock = body.track_stock === true;
  const stock_min = track_stock && body.stock_min != null && body.stock_min !== '' ? intIn(body.stock_min, 0, 99999) : null;
  if (Number.isNaN(stock_min)) return { error: 'Revisá el mínimo de stock' };
  const regs = Array.isArray(body.register_ids) ? [...new Set(body.register_ids)].filter((r) => registerIds.includes(r)) : [];
  const out = { name, price, cost, category_id, track_stock, stock_min, register_ids: regs.length === registerIds.length ? [] : regs, active: body.active !== false };
  if (creating) {
    const stock_qty = track_stock && body.stock_qty != null && body.stock_qty !== '' ? intIn(body.stock_qty, 0, 99999) : 0;
    if (Number.isNaN(stock_qty)) return { error: 'Revisá el stock inicial' };
    out.stock_qty = stock_qty;
  }
  return { product: out };
}
