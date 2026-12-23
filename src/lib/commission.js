// Comisión del cobro online de inscripciones. Espejo en padeleando/src/utils/commission.js.
export const RATES = {
  free:        { pct: 0.06, min: 500 },
  organizador: { pct: 0.03, min: 300 },
};

export const FEE_PAYERS = ['player', 'organizer'];

export const rateFor = (organizerPlan) => (organizerPlan ? RATES.organizador : RATES.free);

/** Comisión por jugador: porcentaje del precio por jugador, con mínimo, en pesos enteros. */
export function feePerPlayer(pricePerPlayer, organizerPlan = false) {
  const { pct, min } = rateFor(organizerPlan);
  return Math.round(Math.max(pricePerPlayer * pct, min));
}

/**
 * Montos de una inscripción. `price` es el que cargó el organizador, por jugador o por pareja.
 * @returns {{ players, base, fee, total, net }}
 */
export function quote({ price, unit = 'player', kind = 'solo', payer = 'player', organizerPlan = false, waived = false }) {
  const players = kind === 'pair' ? 2 : 1;
  const perPlayer = unit === 'pair' ? price / 2 : price;
  const base = Math.round(perPlayer * players);
  const fee = waived ? 0 : feePerPlayer(perPlayer, organizerPlan) * players;
  if (payer === 'organizer') return { players, base, fee, total: base, net: base - fee };
  return { players, base, fee, total: base + fee, net: base };
}

/** El precio que ve el jugador: el final, en la unidad que cargó el organizador. Sin cobro por la app es el cargado. */
export function playerPrice({ price, unit = 'player', online = false, payer = 'player', organizerPlan = false }) {
  if (!online || !(price > 0)) return price;
  return quote({ price, unit, kind: unit === 'pair' ? 'pair' : 'solo', payer, organizerPlan }).total;
}

/** Seña por jugador en pesos enteros, o null si no hay o no es menor que el precio. `deposit`: { type, value }. */
export function depositPerPlayer({ price, unit = 'player', deposit = null }) {
  if (!deposit?.type || !(deposit.value > 0) || !(price > 0)) return null;
  const perPlayer = unit === 'pair' ? price / 2 : price;
  const fixed = unit === 'pair' ? deposit.value / 2 : deposit.value;
  const amount = Math.round(deposit.type === 'percent' ? perPlayer * deposit.value / 100 : fixed);
  return amount > 0 && amount < perPlayer ? amount : null;
}

/**
 * Montos de una inscripción señada: la comisión es sobre la seña (Fabri, 2026-12-20) y el saldo se paga en el club.
 * @returns {{ players, base, deposit, fee, total, net, balance } | null}
 */
export function depositQuote({ price, unit = 'player', kind = 'solo', deposit, ...rest }) {
  const amount = depositPerPlayer({ price, unit, deposit });
  if (amount == null) return null;
  const q = quote({ ...rest, price: amount, kind });
  const { base } = quote({ price, unit, kind });
  return { players: q.players, base, deposit: q.base, fee: q.fee, total: q.total, net: q.net, balance: base - q.base };
}

/** null si la seña se puede cobrar; el motivo si no. */
export function depositError({ price, unit = 'player', payer = 'player', organizerPlan = false, deposit = null }) {
  if (!deposit?.type) return null;
  if (!(deposit.value > 0)) return 'Cargá de cuánto es la seña';
  const q = depositQuote({ price, unit, payer, organizerPlan, deposit });
  if (!q) return 'La seña tiene que ser menor que el precio';
  if (q.net <= 0) return 'Con esa seña la comisión supera lo que cobrás. Subí la seña o que la pague el jugador';
  return null;
}

/** null si se puede cobrar online; el motivo si no. */
export function onlinePriceError({ price, unit = 'player', payer = 'player', organizerPlan = false }) {
  if (!Number.isInteger(price) || price <= 0) return 'Para cobrar online, cargá un precio mayor a 0';
  const { net } = quote({ price, unit, kind: unit === 'pair' ? 'pair' : 'solo', payer, organizerPlan });
  if (net <= 0) return 'Con ese precio la comisión supera lo que cobrás. Subí el precio o que la pague el jugador';
  return null;
}
