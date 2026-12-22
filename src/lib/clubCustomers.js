import { parseMoney } from './clubShop.js';

const text = (v, max) => (typeof v === 'string' ? v.trim().replace(/\s+/g, ' ').slice(0, max) : '');

/** Cliente de la cuenta corriente: nombre, WhatsApp, nota y un límite opcional. */
export function parseCustomer(body) {
  const name = text(body?.name, 60);
  if (!name) return { error: 'El cliente necesita un nombre' };
  const phone = text(body?.phone, 30).replace(/[^\d+]/g, '') || null;
  const limit = body?.credit_limit == null || body.credit_limit === '' ? null : parseMoney(body.credit_limit);
  if (Number.isNaN(limit) || limit === 0) return { error: 'Revisá el límite: dejalo vacío para no poner límite' };
  return { customer: { name, phone, note: text(body?.note, 120) || null, credit_limit: limit } };
}

/** Lo que paga cada medio: la parte de cuenta corriente va al cliente, el resto a la caja. */
export function splitAccount(payments, accountIds = []) {
  const set = new Set(accountIds);
  const cash = payments.filter((p) => !set.has(p.method_id));
  const account = payments.filter((p) => set.has(p.method_id)).reduce((a, p) => a + p.amount, 0);
  return { cash, account };
}

/** Cargar a la cuenta: el cliente existe, está activo y no pasa su límite. */
export function accountChargeError(customer, amount) {
  if (!customer) return 'Elegí a qué cliente cargarlo';
  if (!customer.active) return `${customer.name} ya no tiene cuenta corriente`;
  const limit = customer.credit_limit == null ? null : Number(customer.credit_limit);
  if (limit != null && Number(customer.balance ?? 0) + amount > limit) {
    return `Supera el límite de ${customer.name}: puede cargar hasta $${Math.max(0, limit - Number(customer.balance ?? 0)).toLocaleString('es-AR')}`;
  }
  return null;
}

/** Pago de un cliente: no más de lo que debe; a una caja abierta o por fuera. */
export function parseCustomerPayment(body, { balance = 0, methodIds = [] } = {}) {
  if (balance <= 0) return { error: 'Este cliente no debe nada' };
  const amount = parseMoney(body?.amount);
  if (!amount || Number.isNaN(amount)) return { error: 'Poné cuánto paga' };
  if (amount > balance) return { error: 'Es más de lo que debe' };
  const session_id = body.session_id ?? null;
  if (session_id && !methodIds.includes(body.method_id)) return { error: 'Elegí el medio de pago' };
  return { payment: { amount, session_id, method_id: session_id ? body.method_id : null, note: text(body.note, 120) || null } };
}

export const customerBalance = (charged, paid) => Math.max(0, Number(charged ?? 0) - Number(paid ?? 0));
