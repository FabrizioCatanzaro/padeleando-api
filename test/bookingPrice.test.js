import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isoWeekday, bandApplies, isDark, blockPrice, bookingPrice, parseBands, parseNoLightFrom, parseLightFee, parseCourtPrices } from '../src/lib/bookingPrice.js';
import { parseBookingHorizon } from '../src/lib/bookingSlots.js';

const C1 = { id: 'c1', price_30: 20000, price_60: 36000 };
const NOCHE = { id: 'b1', days: [1, 2, 3, 4, 5], start_time: '19:00', end_time: null, court_ids: ['c1', 'c2'], price_30: 24000, price_60: 42000, with_light: true };
const FINDE = { id: 'b2', days: [6, 7], start_time: '00:00', end_time: null, court_ids: [], price_30: 22000, price_60: 40000, with_light: false };
const slots = (date, from, n) => Array.from({ length: n }, (_, i) => {
  const m = Number(from.slice(0, 2)) * 60 + Number(from.slice(3)) + i * 30;
  return { date, start_time: `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}` };
});

test('día ISO', () => {
  assert.equal(isoWeekday('2026-12-21'), 1);
  assert.equal(isoWeekday('2026-12-27'), 7);
});

test('la franja mira cancha, día y hora, también cruzando la medianoche', () => {
  assert.equal(bandApplies(NOCHE, 'c1', '2026-12-21', '19:00'), true);
  assert.equal(bandApplies(NOCHE, 'c1', '2026-12-21', '18:30'), false);
  assert.equal(bandApplies(NOCHE, 'c3', '2026-12-21', '20:00'), false);
  assert.equal(bandApplies(NOCHE, 'c1', '2026-12-26', '20:00'), false);
  assert.equal(bandApplies(FINDE, 'c9', '2026-12-26', '10:00'), true);
  const madrugada = { ...NOCHE, start_time: '22:00', end_time: '02:00' };
  assert.equal(bandApplies(madrugada, 'c1', '2026-12-21', '23:30'), true);
  assert.equal(bandApplies(madrugada, 'c1', '2026-12-21', '01:00'), true);
  assert.equal(bandApplies(madrugada, 'c1', '2026-12-21', '02:00'), false);
});

test('sin luz desde la hora fijada hasta la madrugada', () => {
  const c4 = { no_light_from: '20:00:00' };
  assert.equal(isDark(c4, '19:30'), false);
  assert.equal(isDark(c4, '20:00'), true);
  assert.equal(isDark(c4, '00:30'), true);
  assert.equal(isDark(c4, '07:00'), false);
  assert.equal(isDark({}, '23:00'), false);
});

test('bloques de 60 y un 30 suelto, estimando el precio que falta', () => {
  assert.equal(blockPrice(20000, 36000, 3), 56000);
  assert.equal(blockPrice(null, 36000, 1), 18000);
  assert.equal(blockPrice(20000, null, 2), 40000);
  assert.equal(blockPrice(null, null, 2), null);
});

test('un turno que cruza una franja suma cada tramo con su precio', () => {
  const base = bookingPrice(C1, [NOCHE, FINDE], slots('2026-12-21', '15:00', 3));
  assert.equal(base.total, 56000);
  assert.equal(base.with_light, false);
  const noche = bookingPrice(C1, [NOCHE, FINDE], slots('2026-12-21', '20:00', 3));
  assert.equal(noche.total, 66000);
  assert.equal(noche.with_light, true);
  const cruza = bookingPrice(C1, [NOCHE], slots('2026-12-21', '18:00', 3));
  assert.deepEqual(cruza.parts.map((p) => [p.band_id, p.slots, p.amount]), [[null, 2, 36000], ['b1', 1, 24000]]);
  assert.equal(cruza.total, 60000);
  assert.equal(bookingPrice({ id: 'x' }, [], slots('2026-12-21', '10:00', 2)).total, null);
});

test('la primera franja que aplica gana', () => {
  const otra = { ...FINDE, id: 'b3', days: [1], price_60: 1 };
  assert.equal(bookingPrice(C1, [NOCHE, otra], slots('2026-12-21', '20:00', 2)).total, 42000);
});

test('valida franjas y descarta canchas ajenas', () => {
  const { bands } = parseBands([{ days: [5, 1, 1], start_time: '19:00:00', court_ids: ['c1', 'zz'], price_60: '42000', with_light: true }], ['c1']);
  assert.deepEqual(bands[0], { days: [1, 5], start_time: '19:00', end_time: null, court_ids: ['c1'], price_30: null, price_60: 42000, with_light: true, sort_order: 0 });
  assert.ok(parseBands([{ days: [], start_time: '19:00', price_60: 1 }]).error);
  assert.ok(parseBands([{ days: [1], start_time: '25:00', price_60: 1 }]).error);
  assert.ok(parseBands([{ days: [1], start_time: '19:00', end_time: '19:00', price_60: 1 }]).error);
  assert.ok(parseBands([{ days: [1], start_time: '19:00' }]).error);
  assert.ok(parseBands([{ days: [1], start_time: '19:00', price_60: -5 }]).error);
  assert.ok(parseBands('x').error);
  assert.deepEqual(parseNoLightFrom(''), { value: null });
  assert.deepEqual(parseNoLightFrom('20:00:00'), { value: '20:00' });
  assert.ok(parseNoLightFrom('8pm').error);
  assert.deepEqual(parseLightFee('4000'), { value: 4000 });
  assert.deepEqual(parseLightFee(''), { value: null });
  assert.ok(parseLightFee('-1').error);
});

test('anticipación entre las opciones del club', () => {
  assert.deepEqual(parseBookingHorizon('30'), { value: 30 });
  assert.deepEqual(parseBookingHorizon(undefined), { value: undefined });
  assert.ok(parseBookingHorizon(10).error);
});

test('parseCourtPrices: solo canchas del club, sin repetir', () => {
  assert.deepEqual(parseCourtPrices([{ id: 'a', price_30: '9000', price_60: '' }, { id: 'zz', price_60: 1 }, { id: 'a', price_60: 5 }], ['a', 'b']),
    { prices: [{ id: 'a', price_30: 9000, price_60: null }] });
  assert.ok(parseCourtPrices([{ id: 'a', price_60: -1 }], ['a']).error);
  assert.ok(parseCourtPrices('x', ['a']).error);
});
