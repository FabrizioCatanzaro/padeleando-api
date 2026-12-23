// Cierres y horarios especiales del club (feriados, vacaciones): validación y a qué turnos afectan; reglas puras
import { addDaysStr, timeToMinutes } from './bookingSlots.js';
import { turnDates } from './fixedTurns.js';

export const CLOSURE_MAX_DAYS = 120;
export const CLOSURE_KINDS = ['closed', 'hours'];
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const hhmm = (t) => (t == null ? null : String(t).slice(0, 5));
const text = (v, max) => (typeof v === 'string' ? v.trim().replace(/\s+/g, ' ').slice(0, max) : '');
const span = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000) + 1;

/** Un cierre: desde, hasta, cerrado todo el día o con otro horario, y el motivo que ve el jugador. */
export function parseClosure(body = {}, today) {
  const starts = String(body.starts_on ?? '');
  const ends = String(body.ends_on ?? body.starts_on ?? '');
  if (!DATE_RE.test(starts) || !DATE_RE.test(ends) || Number.isNaN(Date.parse(starts)) || Number.isNaN(Date.parse(ends))) return { error: 'Elegí las fechas' };
  if (starts > ends) return { error: 'La fecha de inicio va antes que la del final' };
  if (ends < today) return { error: 'Esas fechas ya pasaron' };
  if (span(starts, ends) > CLOSURE_MAX_DAYS) return { error: `Hasta ${CLOSURE_MAX_DAYS} días seguidos` };
  const kind = CLOSURE_KINDS.includes(body.kind) ? body.kind : null;
  if (!kind) return { error: 'Elegí si cierra o abre con otro horario' };
  let open = null;
  let close = null;
  if (kind === 'hours') {
    open = hhmm(body.open_time);
    close = hhmm(body.close_time);
    if (!TIME_RE.test(open ?? '') || !TIME_RE.test(close ?? '')) return { error: 'Elegí a qué hora abre y a qué hora cierra' };
    if (open === close) return { error: 'La apertura y el cierre no pueden ser iguales' };
  }
  const reason = text(body.reason, 60);
  if (!reason) return { error: 'Escribí el motivo, por ejemplo Feriado o Vacaciones' };
  return { closure: { starts_on: starts, ends_on: ends, kind, open_time: open, close_time: close, reason } };
}

/** El cierre que cae en esa fecha, o null; si se pisan, el último cargado. */
export function closureOn(closures, date) {
  let found = null;
  for (const c of closures) if (String(c.starts_on) <= date && String(c.ends_on) >= date) found = c;
  return found;
}

/** Ventana del horario especial en minutos; un cierre menor a la apertura es del día siguiente. */
export function closureWindow(c) {
  const start = timeToMinutes(hhmm(c.open_time));
  let end = timeToMinutes(hhmm(c.close_time));
  if (end <= start) end += 1440;
  return { start, end };
}

/** Si un turno de esa fecha y hora puede tomarse con los cierres del club. */
export function slotAllowed(closures, date, time, minutes) {
  const c = closureOn(closures, date);
  if (!c) return true;
  if (c.kind === 'closed') return false;
  const w = closureWindow(c);
  const m = timeToMinutes(hhmm(time));
  return m >= w.start && m + minutes <= w.end;
}

const fecha = (d) => `${d.slice(8, 10)}/${d.slice(5, 7)}`;

/** "El club cierra el 25/12 (Navidad)" o "El 31/12 el club abre de 10:00 a 18:00 (Fin de año)". */
export function closureMessage(c, date) {
  if (c.kind === 'closed') return `El club cierra el ${fecha(date)} (${c.reason})`;
  return `El ${fecha(date)} el club abre de ${hhmm(c.open_time)} a ${hhmm(c.close_time)} (${c.reason})`;
}

/** Primer turno de la reserva que el cierre no deja tomar, con su mensaje, o null. */
export function bookingClosureError(closures, items) {
  for (const it of items) {
    if (!slotAllowed(closures, it.date, it.start_time, Number(it.duration_minutes) || 30)) return closureMessage(closureOn(closures, it.date), it.date);
  }
  return null;
}

/** Fechas de turnos fijos que el cierre saltea: todo el día cerrado o fuera del horario especial. */
export function closureTurnSkips(closure, turns, skips = []) {
  const rows = [];
  for (const t of turns) {
    const own = skips.filter((s) => s.turn_id === t.id);
    for (const d of turnDates(t, String(closure.starts_on), String(closure.ends_on), own)) {
      if (d.state !== 'activa') continue;
      if (!slotAllowed([closure], d.date, String(t.start_time), Number(t.slots) * 30)) rows.push({ turn_id: t.id, date: d.date });
    }
  }
  return rows;
}

/** Reservas que quedan fuera de un cierre nuevo: un aviso para que el club decida. */
export function closureConflicts(closure, bookings) {
  return bookings.filter((b) => !slotAllowed([closure], String(b.date), String(b.start_time), Number(b.duration_minutes) || 30));
}

export const closureDays = (c) => span(String(c.starts_on), String(c.ends_on));
export { addDaysStr };
