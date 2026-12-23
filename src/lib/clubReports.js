// Reportes del club: rango de fechas y armado de los números a partir de las filas; reglas puras
import { addDaysStr } from './bookingSlots.js';

export const MAX_REPORT_DAYS = 93;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const round = (n) => Math.round(Number(n) * 100) / 100;
const num = (v) => Number(v ?? 0) || 0;

export const daySpan = (from, to) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000) + 1;

/** Rango pedido; por defecto el mes en curso hasta hoy. Nunca pasa de hoy ni de 93 días. */
export function parseReportRange(query = {}, today) {
  const from = query.from ?? `${today.slice(0, 7)}-01`;
  let to = query.to ?? today;
  if (!DATE_RE.test(from) || !DATE_RE.test(to) || Number.isNaN(Date.parse(from)) || Number.isNaN(Date.parse(to))) return { error: 'Fechas inválidas' };
  if (from > today) return { error: 'El rango no puede empezar después de hoy' };
  if (to > today) to = today;
  if (from > to) return { error: 'La fecha de inicio va antes que la del final' };
  if (daySpan(from, to) > MAX_REPORT_DAYS) return { error: `El rango va hasta ${MAX_REPORT_DAYS} días` };
  return { from, to };
}

const lastDay = (ym) => new Date(Date.UTC(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)), 0)).getUTCDate();

/** Período para comparar: el mes anterior hasta el mismo día si arranca el 1, o los mismos días justo antes. */
export function previousRange(from, to) {
  if (from.endsWith('-01') && from.slice(0, 7) === to.slice(0, 7)) {
    const prevMonth = addDaysStr(from, -1).slice(0, 7);
    const day = Math.min(Number(to.slice(8, 10)), lastDay(prevMonth));
    return { from: `${prevMonth}-01`, to: `${prevMonth}-${String(day).padStart(2, '0')}` };
  }
  const len = daySpan(from, to);
  return { from: addDaysStr(from, -len), to: addDaysStr(from, -1) };
}

export function dateList(from, to) {
  const out = [];
  for (let d = from; d <= to; d = addDaysStr(d, 1)) out.push(d);
  return out;
}

const isLight = (i) => i.tab_kind === 'court' && !i.product_id && i.name === 'Luz';
const productKey = (i) => i.product_id ?? `u:${String(i.name).trim().toLowerCase()}`;

/** Minutos ocupados por hora del día y por cancha; un turno que cruza de hora reparte sus minutos. */
export function occupancyOf(rows) {
  const hours = Array(24).fill(0);
  const courts = new Map();
  const turns = new Set();
  const fixed = new Set();
  for (const r of rows) {
    const [h, m] = String(r.start_time).split(':').map(Number);
    const start = h * 60 + m;
    const end = start + num(r.duration_minutes);
    for (let t = start; t < end; t += 30) {
      const chunk = Math.min(30, end - t);
      hours[Math.floor((t % 1440) / 60)] += chunk;
    }
    const c = courts.get(r.court_id) ?? { minutes: 0, turns: new Set() };
    c.minutes += num(r.duration_minutes);
    c.turns.add(r.group_id);
    courts.set(r.court_id, c);
    turns.add(r.group_id);
    if (r.fixed) fixed.add(r.group_id);
  }
  return { hours, courts, turns: turns.size, fixed_turns: fixed.size, minutes: hours.reduce((a, b) => a + b, 0) };
}

const methodsText = (list) => {
  const by = new Map();
  for (const p of list) by.set(p.name, (by.get(p.name) ?? 0) + p.amount);
  return [...by].map(([name, amount]) => `${name} $${Math.round(amount).toLocaleString('es-AR')}`).join(' · ');
};

/**
 * Arma el reporte. Lo vendido se cuenta al cobrarse: la venta de mostrador, la cuenta al cerrarse
 * y la reserva el día del turno (lo pagado por la app o el saldo marcado como cobrado fuera de una cuenta).
 */
export function buildReport({ from, to, prev, sales = [], saleItems = [], tabs = [], tabItems = [], payments = [], bookingsOnline = [], bookingsMarked = [], closes = [], occupancyRows = [], courts = [], detail = false }) {
  const inRange = (d) => d >= from && d <= to;
  const inPrev = (d) => prev && d >= prev.from && d <= prev.to;
  const days = new Map(dateList(from, to).map((d) => [d, { date: d, courts: 0, bar: 0 }]));
  const courtInfo = new Map(courts.map((c) => [c.id, { id: c.id, name: c.name, revenue: 0, minutes: 0, turns: 0 }]));
  const courtRow = (id, name) => {
    const key = id ?? 'none';
    if (!courtInfo.has(key)) courtInfo.set(key, { id: id ?? null, name: name ?? 'Sin cancha', revenue: 0, minutes: 0, turns: 0 });
    return courtInfo.get(key);
  };
  const products = new Map();
  const categories = new Map();
  let prevSales = 0;
  let profit = 0;
  let noCost = 0;

  const addBar = (i, day) => {
    const total = num(i.line_total);
    if (inPrev(day)) { prevSales += total; return; }
    if (!inRange(day)) return;
    days.get(day).bar += total;
    const k = productKey(i);
    const p = products.get(k) ?? { key: k, name: i.name, category: i.unlisted && !i.product_id ? 'Sin cargar' : i.category ?? 'Sin categoría', unlisted: !!i.unlisted && !i.product_id, qty: 0, total: 0, profit: 0, with_cost: false, no_cost_qty: 0 };
    p.qty += num(i.qty);
    p.total += total;
    if (i.unit_cost != null) {
      const gain = total - num(i.unit_cost) * num(i.qty);
      p.profit += gain; p.with_cost = true; profit += gain;
    } else { p.no_cost_qty += num(i.qty); noCost += num(i.qty); }
    products.set(k, p);
    const c = categories.get(p.category) ?? { name: p.category, qty: 0, total: 0 };
    c.qty += num(i.qty); c.total += total;
    categories.set(p.category, c);
  };
  const addCourt = (amount, day, courtId, courtName) => {
    const a = num(amount);
    if (inPrev(day)) { prevSales += a; return; }
    if (!inRange(day)) return;
    days.get(day).courts += a;
    courtRow(courtId, courtName).revenue += a;
  };

  const saleDay = new Map(sales.map((s) => [s.id, s.day]));
  for (const i of saleItems) addBar(i, saleDay.get(i.sale_id) ?? i.day);
  const tabById = new Map(tabs.map((t) => [t.id, t]));
  for (const t of tabs) if (t.kind === 'court') addCourt(t.court_amount, t.day, t.court_id, t.court_name);
  for (const i of tabItems) {
    const t = tabById.get(i.tab_id);
    if (!t) continue;
    if (isLight({ ...i, tab_kind: t.kind })) addCourt(i.line_total, t.day, t.court_id, t.court_name);
    else addBar(i, t.day);
  }
  for (const b of bookingsOnline) addCourt(b.amount, b.day, b.court_id, b.court_name);
  for (const b of bookingsMarked) addCourt(b.amount, b.day, b.court_id, b.court_name);

  const refDay = (p) => (p.ref_type === 'sale' ? saleDay.get(p.ref_id) : tabById.get(p.ref_id)?.day);
  const methods = new Map();
  const addMethod = (key, name, amount) => {
    const m = methods.get(key) ?? { key, name, amount: 0 };
    m.amount += num(amount);
    methods.set(key, m);
  };
  const byRef = new Map();
  for (const p of payments) {
    if (!inRange(refDay(p) ?? '')) continue;
    addMethod(p.method_key, p.method_name, p.amount);
    const k = `${p.ref_type}:${p.ref_id}`;
    byRef.set(k, [...(byRef.get(k) ?? []), { name: p.method_name, amount: num(p.amount) }]);
  }
  const online = bookingsOnline.filter((b) => inRange(b.day));
  const marked = bookingsMarked.filter((b) => inRange(b.day));
  if (online.length) addMethod('online', 'Online por la app', online.reduce((a, b) => a + num(b.amount), 0));
  if (marked.length) addMethod('marked', 'Saldo cobrado sin caja', marked.reduce((a, b) => a + num(b.amount), 0));

  const occ = occupancyOf(occupancyRows);
  for (const [id, c] of occ.courts) {
    const row = courtRow(id, null);
    row.minutes = c.minutes; row.turns = c.turns.size;
  }

  const dayList = [...days.values()].map((d) => ({ ...d, courts: round(d.courts), bar: round(d.bar) }));
  const totalCourts = dayList.reduce((a, d) => a + d.courts, 0);
  const totalBar = dayList.reduce((a, d) => a + d.bar, 0);
  const closed = closes.filter((c) => inRange(c.day));
  const withDiff = closed.filter((c) => Math.abs(num(c.difference)) >= 1);

  const report = {
    from, to, prev_from: prev?.from ?? null, prev_to: prev?.to ?? null,
    totals: {
      sales: round(totalCourts + totalBar), courts: round(totalCourts), bar: round(totalBar),
      profit: round(profit), no_cost_qty: noCost, prev_sales: prev ? round(prevSales) : null,
    },
    days: dayList,
    methods: [...methods.values()].map((m) => ({ ...m, amount: round(m.amount) })).filter((m) => m.amount > 0).sort((a, b) => b.amount - a.amount),
    products: [...products.values()]
      .map(({ with_cost, ...p }) => ({ ...p, total: round(p.total), profit: with_cost ? round(p.profit) : null }))
      .sort((a, b) => b.total - a.total || b.qty - a.qty),
    categories: [...categories.values()].map((c) => ({ ...c, total: round(c.total) })).sort((a, b) => b.total - a.total),
    courts: [...courtInfo.values()].map((c) => ({ ...c, revenue: round(c.revenue) })).filter((c) => c.id || c.revenue || c.minutes),
    occupancy: { hours: occ.hours, turns: occ.turns, fixed_turns: occ.fixed_turns, minutes: occ.minutes },
    cash: { closed: closed.length, with_difference: withDiff.length, difference: round(closed.reduce((a, c) => a + num(c.difference), 0)) },
    closes: closed.map((c) => ({ ...c, difference: c.difference == null ? null : round(c.difference) })),
  };
  if (!detail) return report;

  const rows = [];
  for (const s of sales) {
    if (!inRange(s.day)) continue;
    rows.push({ date: s.day, time: s.time, kind: 'Venta de mostrador', label: s.register ?? '', summary: s.summary, courts: 0, bar: round(s.total), total: round(s.total), methods: methodsText(byRef.get(`sale:${s.id}`) ?? []) });
  }
  for (const t of tabs) {
    if (!inRange(t.day)) continue;
    const items = tabItems.filter((i) => i.tab_id === t.id);
    const light = items.filter((i) => isLight({ ...i, tab_kind: t.kind })).reduce((a, i) => a + num(i.line_total), 0);
    const bar = items.reduce((a, i) => a + num(i.line_total), 0) - light;
    const court = t.kind === 'court' ? num(t.court_amount) + light : 0;
    rows.push({ date: t.day, time: t.time, kind: t.kind === 'court' ? 'Cuenta de cancha' : 'Cuenta de mesa', label: t.label ?? '', summary: items.map((i) => `${i.qty} ${i.name}`).join(', '), courts: round(court), bar: round(bar), total: round(court + bar), methods: methodsText(byRef.get(`tab:${t.id}`) ?? []) });
  }
  for (const b of online) rows.push({ date: b.day, time: b.time, kind: 'Reserva pagada por la app', label: b.court_name ?? '', summary: b.name ?? '', courts: round(b.amount), bar: 0, total: round(b.amount), methods: 'Online por la app' });
  for (const b of marked) rows.push({ date: b.day, time: b.time, kind: 'Saldo de reserva', label: b.court_name ?? '', summary: b.name ?? '', courts: round(b.amount), bar: 0, total: round(b.amount), methods: 'Saldo cobrado sin caja' });
  report.detail = rows.sort((a, b) => `${a.date} ${a.time}`.localeCompare(`${b.date} ${b.time}`));
  return report;
}
