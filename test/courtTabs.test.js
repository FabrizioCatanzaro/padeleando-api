import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bookingBalance, courtName, dueCourtTabs, kitchenFlags, parsePart, parseSplit } from '../src/lib/courtTabs.js';

test('courtName agrega "Cancha" solo a un número', () => {
  assert.equal(courtName('2'), 'Cancha 2');
  assert.equal(courtName('Central'), 'Central');
  assert.equal(courtName(null), 'Cancha');
});

test('bookingBalance: pagado, seña y en el club', () => {
  assert.equal(bookingBalance({ pay_mode: 'full', total: 20000 }), 0);
  assert.equal(bookingBalance({ pay_mode: 'deposit', balance_amount: '14000', total: 20000 }), 14000);
  assert.equal(bookingBalance({ pay_mode: 'club', total: '20000' }), 20000);
  assert.equal(bookingBalance({ pay_mode: null, total: 18000 }), 18000);
  assert.equal(bookingBalance({ pay_mode: 'club', total: 20000, balance_paid: true }), 0);
});

const g = { group_id: 'g1', date: '2026-12-22', start: '18:00', minutes: 90, court_name: '2', guest_name: 'Juan', pay_mode: 'club', total: 30000 };

test('dueCourtTabs abre 15 min antes y hasta que termina el turno', () => {
  assert.equal(dueCourtTabs({ now: { date: '2026-12-22', time: '17:44' }, bookings: [g] }).length, 0);
  const [t] = dueCourtTabs({ now: { date: '2026-12-22', time: '17:45' }, bookings: [g] });
  assert.equal(t.court_label, 'Cancha 2 · 18:00');
  assert.equal(t.name, 'Juan');
  assert.equal(t.court_amount, 30000);
  assert.equal(t.starts_at, '2026-12-22T18:00:00-03:00');
  assert.equal(dueCourtTabs({ now: { date: '2026-12-22', time: '19:29' }, bookings: [g] }).length, 1);
  assert.equal(dueCourtTabs({ now: { date: '2026-12-22', time: '19:30' }, bookings: [g] }).length, 0);
  assert.equal(dueCourtTabs({ now: { date: '2026-12-22', time: '10:00' }, bookings: [g], force: true }).length, 1);
});

test('dueCourtTabs abre el turno fijo del día con su precio, salvo una fecha salteada o con aviso', () => {
  const turn = { id: 'f1', court_id: 'c1', court_name: 'Central', weekday: 2, start_time: '20:00:00', slots: 2, starts_on: '2026-12-01', ends_on: null, guest_name: 'Los martes', skips: [] };
  const courts = new Map([['c1', { id: 'c1', price_30: 8000, price_60: 15000 }]]);
  const now = { date: '2026-12-22', time: '19:50' };
  const [t] = dueCourtTabs({ now, turns: [turn], courts });
  assert.equal(t.fixed_turn_id, 'f1');
  assert.equal(t.turn_date, '2026-12-22');
  assert.equal(t.court_amount, 15000);
  assert.equal(t.court_minutes, 60);
  assert.equal(dueCourtTabs({ now, turns: [{ ...turn, skips: [{ date: '2026-12-22', kind: 'aviso' }] }], courts }).length, 0);
  assert.equal(dueCourtTabs({ now, turns: [{ ...turn, skips: [{ date: '2026-12-22', kind: 'salteada' }] }], courts }).length, 0);
});

test('parseSplit valida el modo y los nombres', () => {
  assert.deepEqual(parseSplit({ mode: 'items', names: [' Ana ', ''] }).split, { mode: 'items', names: ['Ana', 'Jugador 2'] });
  assert.ok(parseSplit({ mode: 'x', names: ['a'] }).error);
  assert.ok(parseSplit({ mode: 'equal', names: ['Ana', 'ana'] }).error);
  assert.equal(parseSplit(null).split, null);
  assert.equal(parsePart('  '), null);
  assert.equal(parsePart('Ana'), 'Ana');
});

test('kitchenFlags: categoría de cocina, producto sin cargar marcado y comandas apagadas', () => {
  const products = new Map([['p1', { category_id: 'comidas' }], ['p2', { category_id: 'bebidas' }]]);
  const items = [{ product_id: 'p1' }, { product_id: 'p2' }, { product_id: null }, { product_id: null }];
  const raw = [{}, {}, { kitchen: true }, {}];
  const opts = { enabled: true, kitchenCats: new Set(['comidas']), products };
  assert.deepEqual(kitchenFlags(items, raw, opts), ['pending', null, 'pending', null]);
  assert.deepEqual(kitchenFlags(items, raw, { ...opts, enabled: false }), [null, null, null, null]);
});
