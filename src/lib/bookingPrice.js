import { timeToMinutes } from './bookingSlots.js';

const DAY = 1440;
const EARLY_MORNING = 6 * 60;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const MAX_BANDS = 20;
const MAX_PRICE = 10_000_000;

const hhmm = (v) => (typeof v === 'string' ? v.slice(0, 5) : null);

/** Día ISO (1 lunes … 7 domingo) de una fecha YYYY-MM-DD. */
export function isoWeekday(date) {
  const d = new Date(`${date}T12:00:00Z`).getUTCDay();
  return d === 0 ? 7 : d;
}

/** La franja cubre la cancha, el día y la hora; sin fin, llega a medianoche; un fin menor al inicio cruza la medianoche. */
export function bandApplies(band, courtId, date, time) {
  if (band.court_ids?.length && !band.court_ids.includes(courtId)) return false;
  if (!band.days?.map(Number).includes(isoWeekday(date))) return false;
  const m = timeToMinutes(time);
  const from = timeToMinutes(hhmm(band.start_time));
  const to = band.end_time ? timeToMinutes(hhmm(band.end_time)) : DAY;
  return to > from ? m >= from && m < to : m >= from || m < to;
}

/** Cancha sin luz: no se reserva desde la hora fijada hasta la madrugada. */
export function isDark(court, time) {
  const from = hhmm(court?.no_light_from);
  if (!from) return false;
  const m = timeToMinutes(time);
  return m >= timeToMinutes(from) || m < EARLY_MORNING;
}

/** Bloques de 60 más un 30 suelto; si falta un precio se estima del otro. */
export function blockPrice(price30, price60, slots) {
  const p30 = price30 != null ? Number(price30) : null;
  const p60 = price60 != null ? Number(price60) : null;
  if (p30 == null && p60 == null) return null;
  return Math.floor(slots / 2) * (p60 ?? p30 * 2) + (slots % 2) * (p30 ?? p60 / 2);
}

/** Precio de turnos de 30 min: cada tramo con su franja (la primera que aplica) o el precio base. */
export function bookingPrice(court, bands, items) {
  const parts = [];
  for (const it of items) {
    const band = (bands ?? []).find((b) => bandApplies(b, court.id, it.date, it.start_time)) ?? null;
    const last = parts[parts.length - 1];
    if (last && last.band_id === (band?.id ?? null)) last.slots += 1;
    else parts.push({ band_id: band?.id ?? null, from: it.start_time, slots: 1, with_light: !!band?.with_light, band });
  }
  let total = 0;
  for (const p of parts) {
    const src = p.band ?? court;
    p.amount = blockPrice(src.price_30, src.price_60, p.slots);
    if (p.amount == null) total = null;
    else if (total != null) total += p.amount;
    delete p.band;
  }
  return { total, parts, with_light: parts.some((p) => p.with_light) };
}

function parsePrice(v) {
  if (v == null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 && n <= MAX_PRICE ? Math.round(n) : NaN;
}

/** Lista de franjas en el orden en que se aplican. */
export function parseBands(list, courtIds = []) {
  if (!Array.isArray(list)) return { error: 'Franjas inválidas' };
  if (list.length > MAX_BANDS) return { error: `Hasta ${MAX_BANDS} franjas por club` };
  const valid = new Set(courtIds);
  const bands = [];
  for (const [i, b] of list.entries()) {
    const days = [...new Set((Array.isArray(b?.days) ? b.days : []).map(Number))].filter((d) => d >= 1 && d <= 7).sort();
    if (!days.length) return { error: `Elegí los días de la franja ${i + 1}` };
    const start = hhmm(b.start_time);
    const end = b.end_time ? hhmm(b.end_time) : null;
    if (!start || !TIME_RE.test(start) || (end && !TIME_RE.test(end)) || end === start) return { error: `Revisá el horario de la franja ${i + 1}` };
    const court_ids = [...new Set(Array.isArray(b.court_ids) ? b.court_ids : [])].filter((c) => valid.has(c));
    const price_30 = parsePrice(b.price_30);
    const price_60 = parsePrice(b.price_60);
    if (Number.isNaN(price_30) || Number.isNaN(price_60) || (price_30 == null && price_60 == null)) return { error: `Revisá los precios de la franja ${i + 1}` };
    bands.push({ days, start_time: start, end_time: end, court_ids, price_30, price_60, with_light: b.with_light === true, sort_order: i });
  }
  return { bands };
}

/** "Sin luz desde": una hora o nada. */
export function parseNoLightFrom(v) {
  if (v == null || v === '') return { value: null };
  const t = hhmm(v);
  return t && TIME_RE.test(t) ? { value: t } : { error: 'La hora sin luz no es válida' };
}

/** Adicional de luz del club, por hora: un monto o nada. */
export function parseLightFee(v) {
  const n = parsePrice(v);
  return Number.isNaN(n) ? { error: 'El adicional de luz no es válido' } : { value: n };
}

/** Precio base de cada cancha: solo canchas del club, sin repetir. */
export function parseCourtPrices(list, courtIds = []) {
  if (!Array.isArray(list)) return { error: 'Precios de canchas inválidos' };
  const valid = new Set(courtIds);
  const seen = new Set();
  const prices = [];
  for (const c of list) {
    if (!valid.has(c?.id) || seen.has(c.id)) continue;
    seen.add(c.id);
    const price_30 = parsePrice(c.price_30);
    const price_60 = parsePrice(c.price_60);
    if (Number.isNaN(price_30) || Number.isNaN(price_60)) return { error: 'Revisá los precios de las canchas' };
    prices.push({ id: c.id, price_30, price_60 });
  }
  return { prices };
}
