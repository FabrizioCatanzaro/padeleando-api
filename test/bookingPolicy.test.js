import { test } from 'node:test';
import assert from 'node:assert/strict';
import { payConfig, payOptions, depositAmount, bookingPlan, cancelUntil, refundOnCancel, parsePayConfig } from '../src/lib/bookingPolicy.js';

test('un club con Mercado Pago y sin configurar cobra el total, como antes', () => {
  assert.deepEqual(payOptions(payConfig({ mp_access_token: 'x' }), { online: true, hasPrice: true }), ['full']);
  assert.deepEqual(payOptions(payConfig({}), { online: false, hasPrice: true }), ['club']);
});

test('sin precio o sin permiso de cobro, solo queda pagar en el club', () => {
  const cfg = payConfig({ mp_connected: true, booking_pay_full: true, booking_pay_deposit: true, booking_deposit_type: 'percent', booking_deposit_value: 30, booking_pay_club: false });
  assert.deepEqual(payOptions(cfg, { online: true, hasPrice: true }), ['full', 'deposit']);
  assert.deepEqual(payOptions(cfg, { online: true, hasPrice: false }), ['club']);
  assert.deepEqual(payOptions(cfg, { online: false, hasPrice: true }), ['club']);
});

test('seña en porcentaje o monto, nunca mayor al total', () => {
  assert.equal(depositAmount(66000, 'percent', 30), 19800);
  assert.equal(depositAmount(66000, 'amount', 10000), 10000);
  assert.equal(depositAmount(5000, 'amount', 10000), 5000);
  assert.equal(depositAmount(66000, null, 30), null);
});

test('plan de la reserva según cómo paga', () => {
  const cfg = payConfig({ mp_connected: true, booking_pay_deposit: true, booking_deposit_type: 'percent', booking_deposit_value: 30 });
  assert.deepEqual(bookingPlan('deposit', 66000, cfg), { status: 'awaiting_payment', online: 19800, deposit: 19800, balance: 46200 });
  assert.deepEqual(bookingPlan('full', 66000, cfg), { status: 'awaiting_payment', online: 66000, deposit: 19800, balance: 0 });
  assert.equal(bookingPlan('club', 66000, cfg).status, 'pending');
  assert.equal(bookingPlan('club', 66000, { ...cfg, autoConfirm: true }).status, 'confirmed');
});

test('plazo de cancelación en hora argentina', () => {
  assert.equal(cancelUntil('2026-12-22', '20:00', 24), '2026-12-21T23:00:00.000Z');
  assert.equal(cancelUntil('2026-12-22', '20:00:00', 0), '2026-12-22T23:00:00.000Z');
});

test('reintegro al cancelar', () => {
  const until = '2026-12-21T23:00:00.000Z';
  const before = new Date('2026-12-21T12:00:00Z');
  const after = new Date('2026-12-22T01:00:00Z');
  assert.deepEqual(refundOnCancel({ by: 'player', paid: 19800, deposit: 19800, cancelUntil: until, now: before }), { refund: 19800, kept: 0, late: false });
  assert.deepEqual(refundOnCancel({ by: 'player', paid: 19800, deposit: 19800, cancelUntil: until, now: after }), { refund: 0, kept: 19800, late: true });
  assert.deepEqual(refundOnCancel({ by: 'player', paid: 66000, deposit: 19800, cancelUntil: until, now: after }), { refund: 46200, kept: 19800, late: true });
  assert.deepEqual(refundOnCancel({ by: 'player', paid: 66000, deposit: null, cancelUntil: until, now: after }), { refund: 0, kept: 66000, late: true });
  assert.deepEqual(refundOnCancel({ by: 'club', paid: 66000, deposit: 19800, cancelUntil: until, now: after }), { refund: 66000, kept: 0, late: false });
  assert.deepEqual(refundOnCancel({ by: 'player', paid: 0, cancelUntil: until, now: after }), { refund: 0, kept: 0, late: false });
});

test('valida la configuración de cobro', () => {
  assert.deepEqual(parsePayConfig({ booking_pay_club: true, booking_cancel_hours: 24 }).fields, { booking_pay_club: true, booking_cancel_hours: 24 });
  assert.ok(parsePayConfig({ booking_cancel_hours: 5 }).error);
  assert.ok(parsePayConfig({ booking_deposit_type: 'percent', booking_deposit_value: 120 }).error);
  assert.ok(parsePayConfig({ booking_pay_deposit: true }).error);
  assert.ok(parsePayConfig({ booking_pay_full: false, booking_pay_deposit: false, booking_pay_club: false }).error);
  assert.ok(parsePayConfig({ booking_auto_confirm: 'si' }).error);
});
