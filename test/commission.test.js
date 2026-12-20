import { test } from 'node:test';
import assert from 'node:assert/strict';
import { feePerPlayer, quote, onlinePriceError } from '../src/lib/commission.js';

test('comisión por jugador: 6 % con mínimo de $500 en Gratis, 3 % con mínimo de $300 en Organizador', () => {
  assert.equal(feePerPlayer(20000), 1200);
  assert.equal(feePerPlayer(5000), 500);
  assert.equal(feePerPlayer(20000, true), 600);
  assert.equal(feePerPlayer(8000, true), 300);
  assert.equal(feePerPlayer(12345), 741);
});

test('el jugador paga el cargo: el organizador recibe el precio entero', () => {
  assert.deepEqual(quote({ price: 20000 }), { players: 1, base: 20000, fee: 1200, total: 21200, net: 20000 });
  assert.deepEqual(quote({ price: 20000, kind: 'pair' }), { players: 2, base: 40000, fee: 2400, total: 42400, net: 40000 });
});

test('precio por pareja: la comisión se calcula por jugador', () => {
  assert.deepEqual(quote({ price: 40000, unit: 'pair', kind: 'pair', organizerPlan: true }),
    { players: 2, base: 40000, fee: 1200, total: 41200, net: 40000 });
  assert.deepEqual(quote({ price: 40000, unit: 'pair', kind: 'solo' }),
    { players: 1, base: 20000, fee: 1200, total: 21200, net: 20000 });
});

test('el organizador absorbe el cargo: el jugador ve el precio limpio', () => {
  assert.deepEqual(quote({ price: 20000, payer: 'organizer' }), { players: 1, base: 20000, fee: 1200, total: 20000, net: 18800 });
});

test('comisión cero durante el lanzamiento', () => {
  assert.deepEqual(quote({ price: 20000, waived: true }), { players: 1, base: 20000, fee: 0, total: 20000, net: 20000 });
});

test('precios que no se pueden cobrar online', () => {
  assert.match(onlinePriceError({ price: 0 }), /mayor a 0/);
  assert.match(onlinePriceError({ price: null }), /mayor a 0/);
  assert.match(onlinePriceError({ price: 400, payer: 'organizer' }), /supera/);
  assert.equal(onlinePriceError({ price: 400 }), null);
  assert.equal(onlinePriceError({ price: 20000, payer: 'organizer' }), null);
});

test('preferencia del cobro online', async () => {
  const { preferenceBody, externalRef } = await import('../src/lib/registrationPayment.js');
  const body = preferenceBody({
    registrationId: 'r1', groupId: 'g1', tournamentId: 't1', tournamentName: 'Liga', total: 21200, fee: 1200, kind: 'solo',
    expiresAt: '2026-11-27T12:30:00Z', apiUrl: 'https://api.test', frontendUrl: 'https://app.test',
  });
  assert.equal(body.items[0].unit_price, 21200);
  assert.equal(body.marketplace_fee, undefined);
  assert.equal(body.external_reference, externalRef('r1'));
  assert.equal(body.notification_url, 'https://api.test/api/registrations/mercadopago/webhook?reg=r1');
  assert.equal(body.auto_return, 'approved');
  assert.equal(body.back_urls.success, 'https://app.test/cat/g1/torneo/t1?pago=ok');
  assert.deepEqual(body.payment_methods.excluded_payment_types.map((t) => t.id), ['ticket', 'atm']);
  assert.equal(body.expiration_date_to, '2026-11-27T12:30:00.000Z');
  const local = preferenceBody({ registrationId: 'r1', tournamentId: 't1', tournamentName: 'L', total: 1, fee: 0, kind: 'pair',
    expiresAt: '2026-11-27T12:30:00Z', apiUrl: 'x', frontendUrl: 'http://localhost:5173' });
  assert.equal(local.auto_return, undefined);
  assert.match(local.items[0].title, /de pareja/);
});

test('lo que ve el público de un torneo con cobro online', async () => {
  const { publicSignup } = await import('../src/lib/registrations.js');
  const base = { open: true, price: 20000, unit: 'player', capacity: null, capacity_unit: 'pair', online: true, fee_payer: 'player' };
  assert.deepEqual(publicSignup(base, { format: 'liga', used: 0 }).online_quote,
    { solo: { total: 21200 }, pair: { total: 42400 } });
  assert.deepEqual(publicSignup({ ...base, fee_payer: 'organizer' }, { format: 'liga', used: 0 }).online_quote,
    { solo: { total: 20000 }, pair: { total: 40000 } });
  assert.equal(publicSignup({ ...base, online: false }, { format: 'liga', used: 0 }).online_quote, undefined);
});

test('liquidación de comisiones: saldo, vencimiento y saldo a favor', async () => {
  const { amountDue, isOverdue, creditToApply, settlementPreferenceBody } = await import('../src/lib/settlements.js');
  assert.equal(amountDue({ amount: '3600', credit_applied: '1200' }), 2400);
  assert.equal(amountDue({ amount: '500', credit_applied: '500' }), 0);
  const now = new Date('2026-12-10T12:00:00Z');
  assert.equal(isOverdue({ status: 'pending', amount: 100, credit_applied: 0, due_at: '2026-12-09T00:00:00Z' }, now), true);
  assert.equal(isOverdue({ status: 'pending', amount: 100, credit_applied: 0, due_at: '2026-12-11T00:00:00Z' }, now), false);
  assert.equal(isOverdue({ status: 'paid', amount: 100, credit_applied: 0, due_at: '2026-12-09T00:00:00Z' }, now), false);
  assert.equal(isOverdue({ status: 'pending', amount: 100, credit_applied: 100, due_at: '2026-12-09T00:00:00Z' }, now), false);
  assert.equal(creditToApply(3000, 1200), 1200);
  assert.equal(creditToApply(800, 1200), 800);
  assert.equal(creditToApply(800, -50), 0);
  const body = settlementPreferenceBody({ id: 's1', amount: 2400, tournamentName: 'Liga', apiUrl: 'https://api.test', frontendUrl: 'https://app.test' });
  assert.equal(body.items[0].unit_price, 2400);
  assert.equal(body.external_reference, 'set:s1');
  assert.equal(body.notification_url, 'https://api.test/api/payments/settlements/webhook?set=s1');
  assert.equal(body.back_urls.success, 'https://app.test/torneos/cobros?liquidacion=ok');
});

test('resumen financiero: estado de la cuenta, deuda y comisión que se va sumando', async () => {
  const { accountSummary } = await import('../src/lib/settlements.js');
  const t = (id, fee, collected) => ({ id, name: id, group_id: 'g', paid_count: 1, collected, refunded: '0', fee });
  const s = (id, status, amount_due, overdue, due_at) => ({ tournament_id: id, status, amount_due, overdue, due_at });
  const torneos = [t('a', '500', '2500'), t('b', '1000', '5000'), t('c', '600', '3000')];
  const r = accountSummary({ settlements: [s('b', 'pending', 1000, false, '2026-12-27'), s('c', 'paid', 600, false, '2026-12-01')], credit: 0 }, torneos);
  assert.deepEqual([r.status, r.due, r.next_due_at, r.accruing, r.collected, r.fees_paid], ['due', 1000, '2026-12-27', 500, 10500, 600]);
  assert.deepEqual(r.tournaments.map((x) => x.state), ['accruing', 'due', 'paid']);
  assert.equal(accountSummary({ settlements: [s('b', 'pending', 1000, true, '2026-12-01')], credit: 0 }, torneos).status, 'overdue');
  assert.equal(accountSummary({ settlements: [], credit: 300 }, []).status, 'ok');
});

test('el jugador ve un precio final en la unidad del organizador', async () => {
  const { playerPrice } = await import('../src/lib/commission.js');
  assert.equal(playerPrice({ price: 2000, online: true }), 2500);
  assert.equal(playerPrice({ price: 40000, unit: 'pair', online: true }), 42400);
  assert.equal(playerPrice({ price: 2000, online: true, payer: 'organizer' }), 2000);
  assert.equal(playerPrice({ price: 2000 }), 2000);
  assert.equal(playerPrice({ price: 0, online: true }), 0);
  assert.equal(playerPrice({ price: null, online: true }), null);
});

// ── Seña y pago en el club (2026-12-20) ─────────────────────────────────────

test('seña: porcentaje o monto, en la unidad del precio, y siempre menor que el precio', async () => {
  const { depositPerPlayer } = await import('../src/lib/commission.js');
  const d = (type, value) => ({ type, value });
  assert.equal(depositPerPlayer({ price: 20000, deposit: d('percent', 25) }), 5000);
  assert.equal(depositPerPlayer({ price: 20000, deposit: d('amount', 8000) }), 8000);
  assert.equal(depositPerPlayer({ price: 40000, unit: 'pair', deposit: d('amount', 10000) }), 5000);
  assert.equal(depositPerPlayer({ price: 5000, deposit: d('amount', 5000) }), null);
  assert.equal(depositPerPlayer({ price: 20000, deposit: null }), null);
});

test('seña: la comisión es sobre la seña y el saldo queda para el club', async () => {
  const { depositQuote } = await import('../src/lib/commission.js');
  const deposit = { type: 'amount', value: 5000 };
  assert.deepEqual(depositQuote({ price: 20000, deposit }),
    { players: 1, base: 20000, deposit: 5000, fee: 500, total: 5500, net: 5000, balance: 15000 });
  assert.deepEqual(depositQuote({ price: 20000, kind: 'pair', deposit, payer: 'organizer' }),
    { players: 2, base: 40000, deposit: 10000, fee: 1000, total: 10000, net: 9000, balance: 30000 });
  assert.equal(depositQuote({ price: 20000, deposit: { type: 'percent', value: 50 }, organizerPlan: true }).fee, 300);
});

test('seña: errores de configuración', async () => {
  const { depositError } = await import('../src/lib/commission.js');
  assert.equal(depositError({ price: 20000, deposit: { type: null } }), null);
  assert.match(depositError({ price: 20000, deposit: { type: 'amount', value: null } }), /de cuánto/);
  assert.match(depositError({ price: 5000, deposit: { type: 'amount', value: 6000 } }), /menor que el precio/);
  assert.match(depositError({ price: 5000, payer: 'organizer', deposit: { type: 'percent', value: 10 } }), /supera lo que cobrás/);
  assert.equal(depositError({ price: 5000, deposit: { type: 'percent', value: 10 } }), null);
});

test('seña: validación de los campos del torneo', async () => {
  const { parseSignupFields, resolveSignup } = await import('../src/lib/signup.js');
  assert.deepEqual(parseSignupFields({ signup_deposit_type: 'percent', signup_deposit_value: 30, signup_deposit_refundable: false, signup_pay_later: true }),
    { signup_deposit_type: 'percent', signup_deposit_value: 30, signup_deposit_refundable: false, signup_pay_later: true });
  assert.deepEqual(parseSignupFields({ signup_deposit_type: null, signup_deposit_value: 30 }), { signup_deposit_type: null, signup_deposit_value: null });
  assert.throws(() => parseSignupFields({ signup_deposit_type: 'percent', signup_deposit_value: 100 }), /99/);
  assert.throws(() => parseSignupFields({ signup_deposit_type: 'amount' }), /entero/);
  const s = resolveSignup({ signup_deposit_type: 'amount', signup_deposit_value: 500, signup_pay_later: true }, {});
  assert.deepEqual([s.deposit, s.deposit_refundable, s.pay_later], [{ type: 'amount', value: 500 }, true, true]);
});

test('el jugador recibe los montos de cada forma de pago, sin la configuración', async () => {
  const { publicSignup } = await import('../src/lib/registrations.js');
  const out = publicSignup({ online: true, price: 20000, unit: 'player', fee_payer: 'player', pay_later: true, deposit: { type: 'amount', value: 5000 } }, { format: 'liga', used: 0 });
  assert.deepEqual(out.online_quote, {
    solo: { total: 21200, deposit: { total: 5500, balance: 15000 }, club: 20000 },
    pair: { total: 42400, deposit: { total: 11000, balance: 30000 }, club: 40000 },
  });
  assert.equal('deposit' in out, false);
});

test('cómo arranca la inscripción según la forma de pago', async () => {
  const { paymentPlan, keepsDeposit } = await import('../src/lib/registrations.js');
  const s = { price: 20000, unit: 'player', fee_payer: 'player', deposit: { type: 'amount', value: 5000 }, deposit_refundable: false, pay_later: true };
  const pick = ({ status, fee, total, balance, payAtClub, refundable }) => [status, fee, total, balance, payAtClub, refundable];
  assert.deepEqual(pick(paymentPlan(s, { kind: 'solo' })), ['awaiting_payment', 1200, 21200, null, false, true]);
  assert.deepEqual(pick(paymentPlan(s, { kind: 'solo', pay: 'deposit' })), ['awaiting_payment', 500, 5500, 15000, false, false]);
  assert.deepEqual(pick(paymentPlan(s, { kind: 'pair', pay: 'club' })), ['waitlist', null, null, null, true, true]);
  assert.throws(() => paymentPlan({ ...s, deposit: null }, { kind: 'solo', pay: 'deposit' }), /no acepta seña/);
  assert.throws(() => paymentPlan({ ...s, pay_later: false }, { kind: 'solo', pay: 'club' }), /no acepta pagar en el club/);
  assert.throws(() => paymentPlan(s, { kind: 'solo', pay: 'x' }));
  const r = { balance_amount: '15000', deposit_refundable: false, status: 'pending' };
  assert.equal(keepsDeposit(r), true);
  assert.equal(keepsDeposit({ ...r, status: 'waitlist' }), false);
  assert.equal(keepsDeposit({ ...r, deposit_refundable: true }), false);
  assert.equal(keepsDeposit({ ...r, balance_amount: null }), false);
});
