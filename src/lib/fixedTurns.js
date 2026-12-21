// Turnos fijos semanales: fechas, choques y validación; reglas puras
import { addDaysStr, timeToMinutes } from './bookingSlots.js';
import { isoWeekday } from './bookingPrice.js';

export const FIXED_HORIZON_DAYS = 180;
export const MAX_FIXED_SLOTS = 8;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const hhmm = (t) => String(t).slice(0, 5);
const pad = (n) => String(n).padStart(2, '0');
const toTime = (m) => `${pad(Math.floor(m / 60))}:${pad(m % 60)}`;

/** Horarios de inicio de cada media hora del turno. */
export function turnSlotTimes(turn, slotMinutes = 30) {
  const start = timeToMinutes(hhmm(turn.start_time));
  return Array.from({ length: Number(turn.slots) }, (_, i) => toTime(start + i * slotMinutes));
}

/** Primera fecha del día de la semana del turno desde `from`, inclusive. */
export function firstOnOrAfter(weekday, from) {
  const diff = (Number(weekday) - isoWeekday(from) + 7) % 7;
  return addDaysStr(from, diff);
}

/** Fechas del turno entre from y to (inclusive), con el estado de cada una. */
export function turnDates(turn, from, to, skips = []) {
  const start = String(turn.starts_on) > from ? String(turn.starts_on) : from;
  const end = turn.ends_on && String(turn.ends_on) < to ? String(turn.ends_on) : to;
  const byDate = new Map(skips.map((s) => [String(s.date), s.kind]));
  const out = [];
  for (let d = firstOnOrAfter(turn.weekday, start); d <= end; d = addDaysStr(d, 7)) {
    out.push({ date: d, state: byDate.get(d) ?? 'activa' });
  }
  return out;
}

/** Una fecha libera la cancha si el club la salteó o liberó un aviso de falta. */
export const blocksDate = (state) => state === 'activa' || state === 'aviso';

/** ¿El turno ocupa esa cancha, fecha y media hora? */
export function turnCovers(turn, skips, courtId, date, time) {
  if (turn.court_id !== courtId) return false;
  if (Number(turn.weekday) !== isoWeekday(date)) return false;
  if (String(turn.starts_on) > date || (turn.ends_on && String(turn.ends_on) < date)) return false;
  const skip = skips.find((s) => String(s.date) === date);
  if (skip && !blocksDate(skip.kind)) return false;
  return turnSlotTimes(turn).includes(hhmm(time));
}

/** Dos turnos fijos de la misma cancha y día que se pisan en horario y vigencia. */
export function turnsOverlap(a, b) {
  if (a.court_id !== b.court_id || Number(a.weekday) !== Number(b.weekday)) return false;
  const aEnd = a.ends_on ? String(a.ends_on) : '9999-12-31';
  const bEnd = b.ends_on ? String(b.ends_on) : '9999-12-31';
  if (String(a.starts_on) > bEnd || String(b.starts_on) > aEnd) return false;
  const as = turnSlotTimes(a);
  return turnSlotTimes(b).some((t) => as.includes(t));
}

/** Valida el alta; el turno no cruza la medianoche. */
export function parseFixedTurn(body = {}, today) {
  const weekday = Number(body.weekday);
  if (!(weekday >= 1 && weekday <= 7)) return { error: 'Elegí el día de la semana' };
  const start = hhmm(body.start_time ?? '');
  if (!TIME_RE.test(start)) return { error: 'Elegí la hora de inicio' };
  const slots = Number(body.slots);
  if (!Number.isInteger(slots) || slots < 1 || slots > MAX_FIXED_SLOTS) return { error: 'Duración inválida' };
  if (timeToMinutes(start) + slots * 30 > 24 * 60) return { error: 'Un turno fijo no puede pasar la medianoche' };
  if (!body.court_id) return { error: 'Elegí la cancha' };
  const startsOn = body.starts_on ?? today;
  if (!DATE_RE.test(startsOn) || startsOn < today) return { error: 'La fecha de inicio no es válida' };
  const endsOn = body.ends_on || null;
  if (endsOn && (!DATE_RE.test(endsOn) || endsOn < startsOn)) return { error: 'La fecha de fin no es válida' };
  const guestName = String(body.guest_name ?? '').trim().slice(0, 60);
  if (!body.user_id && !guestName) return { error: 'Escribí a nombre de quién va el turno' };
  return {
    fields: {
      court_id: body.court_id, weekday, start_time: start, slots,
      starts_on: firstOnOrAfter(weekday, startsOn), ends_on: endsOn,
      user_id: body.user_id || null, guest_name: guestName || null,
      guest_contact: String(body.guest_contact ?? '').trim().slice(0, 40) || null,
    },
  };
}

/** Filas virtuales de reserva para la grilla: una por media hora de cada fecha que bloquea. */
export function fixedRows(turns, skips, from, to, slotMinutes = 30) {
  const rows = [];
  for (const t of turns) {
    const own = skips.filter((s) => s.turn_id === t.id);
    for (const d of turnDates(t, from, to, own)) {
      if (!blocksDate(d.state)) continue;
      for (const time of turnSlotTimes(t, slotMinutes)) {
        rows.push({ group_id: `fixed:${t.id}:${d.date}`, court_id: t.court_id, date: d.date, start_time: `${time}:00`, duration_minutes: slotMinutes, status: 'confirmed', fixed: true });
      }
    }
  }
  return rows;
}

/** Primer turno fijo que ocupa alguno de estos turnos de una cancha, o null. */
export function fixedConflict(turns, skips, courtId, items) {
  for (const t of turns) {
    const own = skips.filter((s) => s.turn_id === t.id);
    if (items.some((it) => turnCovers(t, own, courtId, String(it.date), String(it.start_time)))) return t;
  }
  return null;
}
