import { bookingPrice } from './bookingPrice.js';
import { turnDates, turnSlotTimes } from './fixedTurns.js';
import { toMinutes } from './friendlies.js';

export const COURT_TAB_LEAD = 15;
const SPLIT_MODES = ['equal', 'items'];
const MAX_PARTS = 12;
const hhmm = (t) => String(t).slice(0, 5);
const text = (v, max) => (typeof v === 'string' ? v.trim().replace(/\s+/g, ' ').slice(0, max) : '');

/** "2" → "Cancha 2"; un nombre propio queda igual. */
export const courtName = (n) => {
  const s = String(n ?? '').trim();
  return /^\d+$/.test(s) ? `Cancha ${s}` : s || 'Cancha';
};

/** Lo que falta cobrar en el club: nada si se pagó todo, el resto de la seña o el precio entero. */
export function bookingBalance(g) {
  if (g.balance_paid || g.pay_mode === 'full') return 0;
  if (g.pay_mode === 'deposit') return Math.max(0, Number(g.balance_amount ?? 0));
  return Math.max(0, Number(g.total ?? 0));
}

/** Cuentas de cancha para abrir: turnos que empiezan en los próximos 15 min o ya empezaron y no terminaron. */
export function dueCourtTabs({ now, bookings = [], turns = [], courts = new Map(), bands = [], lead = COURT_TAB_LEAD, force = false }) {
  const nowM = toMinutes(now.date, now.time);
  const inWindow = (date, start, minutes) => {
    const s = toMinutes(date, start);
    return force || (s <= nowM + lead && s + minutes > nowM);
  };
  const out = [];
  for (const g of bookings) {
    const start = hhmm(g.start);
    const minutes = Number(g.minutes);
    if (!inWindow(g.date, start, minutes)) continue;
    out.push({
      booking_group_id: g.group_id, fixed_turn_id: null, turn_date: null,
      court_label: `${courtName(g.court_name)} · ${start}`, name: text(g.guest_name, 40) || null,
      court_amount: bookingBalance(g), court_minutes: minutes, starts_at: `${g.date}T${start}:00-03:00`,
    });
  }
  for (const t of turns) {
    for (const d of turnDates(t, t.date ?? now.date, t.date ?? now.date, t.skips ?? [])) {
      if (d.state !== 'activa') continue;
      const start = hhmm(t.start_time);
      const minutes = Number(t.slots) * 30;
      if (!inWindow(d.date, start, minutes)) continue;
      const court = courts.get(t.court_id);
      const price = court ? bookingPrice(court, bands, turnSlotTimes(t).map((time) => ({ date: d.date, start_time: time }))).total : null;
      out.push({
        booking_group_id: null, fixed_turn_id: t.id, turn_date: d.date,
        court_label: `${courtName(t.court_name)} · ${start}`, name: text(t.guest_name ?? t.user_name, 40) || null,
        court_amount: price ?? 0, court_minutes: minutes, starts_at: `${d.date}T${start}:00-03:00`,
      });
    }
  }
  return out;
}

/** División de la cuenta: partes iguales o por consumo, con el nombre de cada parte. */
export function parseSplit(v) {
  if (v == null) return { split: null };
  const mode = SPLIT_MODES.includes(v.mode) ? v.mode : null;
  if (!mode || !Array.isArray(v.names)) return { error: 'División inválida' };
  if (!v.names.length || v.names.length > MAX_PARTS) return { error: `Dividí entre 1 y ${MAX_PARTS}` };
  const names = v.names.map((n, i) => text(n, 40) || `Jugador ${i + 1}`);
  if (new Set(names.map((n) => n.toLowerCase())).size !== names.length) return { error: 'Cada parte necesita un nombre distinto' };
  return { split: { mode, names } };
}

/** A quién va un consumo en la división por consumo; null lo reparte entre todos. */
export const parsePart = (v) => (v == null ? null : text(v, 40) || null);

/** Va a la cocina: con comandas activas, un producto de una categoría de cocina o uno sin cargar marcado así. */
export function kitchenFlags(items, raw = [], { enabled = false, kitchenCats = new Set(), products = new Map() } = {}) {
  return items.map((i, n) => {
    if (!enabled) return null;
    if (i.product_id) return kitchenCats.has(products.get(i.product_id)?.category_id) ? 'pending' : null;
    return raw[n]?.kitchen === true ? 'pending' : null;
  });
}
