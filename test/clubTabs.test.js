import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tabTotals, tabLabel, parseTabOpen, parseTabPayment, canVoid } from '../src/lib/clubTabs.js';

test('tabTotals', () => {
  const t = tabTotals({ court_amount: '36000' }, [{ line_total: '5600' }, { line_total: '2200', voided_at: 'x' }], [{ amount: '15000' }]);
  assert.deepEqual(t, { consumos: 5600, cancha: 36000, total: 41600, paid: 15000, remaining: 26600 });
  assert.equal(tabTotals({}, [], [{ amount: 500 }]).remaining, 0);
});

test('tabLabel', () => {
  assert.equal(tabLabel({ kind: 'table', table_number: 4, name: 'Carla' }), 'Mesa 4 · Carla');
  assert.equal(tabLabel({ kind: 'table', table_number: 2 }), 'Mesa 2');
  assert.equal(tabLabel({ kind: 'court', court_label: 'Cancha 3 · 21:00' }), 'Cancha 3 · 21:00');
});

test('parseTabOpen', () => {
  assert.deepEqual(parseTabOpen({ table_number: 3, name: '  Carla ' }, { tables: 6 }), { tab: { kind: 'table', table_number: 3, name: 'Carla' } });
  assert.match(parseTabOpen({ table_number: 7 }, { tables: 6 }).error, /del 1 al 6/);
  assert.match(parseTabOpen({ table_number: 1 }, { tables: 0 }).error, /no tiene mesas/);
  assert.deepEqual(parseTabOpen({ extra: true, name: 'Cumple' }, { tables: 0 }), { tab: { kind: 'table', table_number: null, extra: true, name: 'Cumple' } });
});

test('parseTabPayment', () => {
  const ctx = { methodIds: ['c', 't'], remaining: 10000 };
  assert.deepEqual(parseTabPayment({ payments: [{ method_id: 'c' }] }, ctx), { payments: [{ method_id: 'c', amount: 10000 }], sum: 10000, label: null });
  assert.equal(parseTabPayment({ payments: [{ method_id: 'c', amount: 2500 }], label: 'Martina' }, ctx).label, 'Martina');
  assert.match(parseTabPayment({ payments: [{ method_id: 'c', amount: 12000 }] }, ctx).error, /mayor a lo que falta/);
  assert.match(parseTabPayment({ payments: [{ method_id: 'c' }] }, { ...ctx, remaining: 0 }).error, /paga/);
});

test('canVoid', () => {
  assert.equal(canVoid({ total: 10000, paid: 5000 }, 5000), true);
  assert.equal(canVoid({ total: 10000, paid: 6000 }, 5000), false);
});
