import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseSale, saleSummary } from '../src/lib/clubSales.js';

const products = new Map([
  ['gat', { id: 'gat', name: 'Gatorade', price: '2800', track_stock: true, active: true, register_ids: [] }],
  ['tos', { id: 'tos', name: 'Tostado', price: '4800', track_stock: false, active: true, register_ids: ['bar'] }],
  ['old', { id: 'old', name: 'Viejo', price: '100', track_stock: false, active: false, register_ids: [] }],
]);
const extras = new Map([['huevo', { name: 'Huevo frito', price: '800' }]]);
const ctx = { products, extras, methodIds: ['cash', 'tr'], registerId: 'bar' };

test('recalcula precios, adicionales y stock', () => {
  const { sale, error } = parseSale({
    items: [
      { product_id: 'gat', qty: 2 },
      { product_id: 'tos', qty: 1, extras: [{ id: 'huevo', price: 1 }, { name: 'Tomate', price: '300' }], removals: ['Sin manteca', 'Sin manteca'], note: 'bien tostado' },
      { product_id: 'gat', qty: 1 },
      { name: 'Hielo', price: '2200', qty: 1 },
    ],
    total: 16500,
    payments: [{ method_id: 'cash' }],
  }, ctx);
  assert.equal(error, undefined);
  assert.equal(sale.total, 5600 + 5900 + 2800 + 2200);
  assert.deepEqual(sale.items[1].extras.map((e) => e.price), [800, 300]);
  assert.deepEqual(sale.items[1].removals, ['Sin manteca']);
  assert.equal(sale.items[3].unlisted, true);
  assert.deepEqual(sale.stock, [['gat', 3]]);
  assert.deepEqual(sale.payments, [{ method_id: 'cash', amount: 16500 }]);
});

test('rechaza lo que no corresponde', () => {
  assert.match(parseSale({ items: [] }, ctx).error, /vacía/);
  assert.match(parseSale({ items: [{ product_id: 'old', qty: 1 }], payments: [{ method_id: 'cash' }] }, ctx).error, /ya no/);
  assert.match(parseSale({ items: [{ product_id: 'tos', qty: 1 }], payments: [{ method_id: 'cash' }] }, { ...ctx, registerId: 'rec' }).error, /no se vende/);
  assert.match(parseSale({ items: [{ product_id: 'gat', qty: 0 }], payments: [{ method_id: 'cash' }] }, ctx).error, /cantidades/);
  assert.equal(parseSale({ items: [{ product_id: 'gat', qty: 1 }], total: 2500, payments: [{ method_id: 'cash' }] }, ctx).code, 'price_changed');
  assert.match(parseSale({ items: [{ product_id: 'gat', qty: 1 }], payments: [{ method_id: 'mp' }] }, ctx).error, /medio/);
  assert.match(parseSale({ items: [{ name: 'X', price: '0', qty: 1 }], payments: [{ method_id: 'cash' }] }, ctx).error, /precio/);
});

test('dos medios', () => {
  const body = { items: [{ product_id: 'gat', qty: 2 }], payments: [{ method_id: 'cash', amount: 3000 }, { method_id: 'tr', amount: 2600 }] };
  assert.equal(parseSale(body, ctx).sale.payments.length, 2);
  assert.match(parseSale({ ...body, payments: [{ method_id: 'cash', amount: 3000 }, { method_id: 'tr', amount: 2000 }] }, ctx).error, /no suman/);
  assert.match(parseSale({ ...body, payments: [{ method_id: 'cash', amount: 3000 }, { method_id: 'cash', amount: 2600 }] }, ctx).error, /distintos/);
});

test('saleSummary', () => {
  assert.equal(saleSummary([{ qty: 2, name: 'Gatorade' }, { qty: 1, name: 'Tostado' }]), '2 Gatorade, 1 Tostado');
  assert.equal(saleSummary([{ qty: 1, name: 'x'.repeat(200) }]).length, 120);
});
