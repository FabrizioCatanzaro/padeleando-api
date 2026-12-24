import { parsePayments } from './clubSales.js';

const text = (v, max) => (typeof v === 'string' ? v.trim().replace(/\s+/g, ' ').slice(0, max) : '');

/** Total de una cuenta: consumos sin anular más el saldo de la cancha; lo pagado y lo que falta. */
export function tabTotals(tab, items = [], payments = []) {
  const consumos = items.filter((i) => !i.voided_at).reduce((a, i) => a + Number(i.line_total), 0);
  const cancha = Number(tab?.court_amount ?? 0);
  const total = consumos + cancha;
  const paid = payments.reduce((a, p) => a + Number(p.amount), 0);
  return { consumos, cancha, total, paid, remaining: Math.max(0, total - paid) };
}

/** "Mesa 4 · Carla", "Mesa 2" o la etiqueta de la cancha. */
export function tabLabel(tab) {
  if (tab.kind === 'court') return `${tab.court_label ?? 'Cancha'}${tab.name ? ` · ${tab.name}` : ''}`;
  return `Mesa ${tab.table_number}${tab.name ? ` · ${tab.name}` : ''}`;
}

/** Abrir una mesa: un número entre las mesas del club y un nombre opcional. */
export const MAX_EXTRA_TABLES = 30;

export function parseTabOpen(body, { tables = 0 } = {}) {
  if (body?.extra === true) return { tab: { kind: 'table', table_number: null, extra: true, name: text(body?.name, 40) || null } };
  const n = Number(body?.table_number);
  if (!Number.isInteger(n) || n < 1 || n > tables) return { error: tables ? `Elegí una mesa del 1 al ${tables}` : 'El club no tiene mesas: cargalas en Configuración › Caja y bar' };
  return { tab: { kind: 'table', table_number: n, name: text(body?.name, 40) || null } };
}

/** Cobro de una parte o de lo que falta: uno o dos medios, sin pasarse de lo que falta. */
export function parseTabPayment(body, { methodIds = [], remaining = 0 } = {}) {
  if (remaining <= 0) return { error: 'La cuenta ya está paga' };
  const pay = parsePayments(body?.payments, { methodIds, total: remaining });
  if (pay.error) return pay;
  if (pay.sum > remaining) return { error: 'El cobro es mayor a lo que falta' };
  return { payments: pay.payments, sum: pay.sum, label: text(body?.label, 40) || null };
}

/** Anular un consumo: la cuenta no puede quedar por debajo de lo ya cobrado. */
export function canVoid(totals, lineTotal) {
  return totals.total - Number(lineTotal) >= totals.paid;
}
