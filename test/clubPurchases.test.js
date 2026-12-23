import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseAdjust, parseSupplier, parsePurchase, parseSupplierPayment, supplierBalance } from '../src/lib/clubPurchases.js';

test('parseAdjust: delta, motivo y nota', () => {
  assert.deepEqual(parseAdjust({ delta: -2, reason: 'rotura' }, { stock: 4 }).adjust, { delta: -2, reason: 'rotura', note: null, after: 2 });
  assert.ok(parseAdjust({ delta: 0, reason: 'rotura' }).error);
  assert.ok(parseAdjust({ delta: 1.5, reason: 'rotura' }).error);
  assert.ok(parseAdjust({ delta: 1, reason: 'robo' }).error);
  assert.ok(parseAdjust({ delta: 1, reason: 'otro' }).error);
  assert.equal(parseAdjust({ delta: 1, reason: 'otro', note: ' se encontró ' }).adjust.note, 'se encontró');
});

test('parseSupplier', () => {
  assert.deepEqual(parseSupplier({ name: '  Distribuidora  Sur ', contact: '' }).supplier, { name: 'Distribuidora Sur', contact: null, note: null });
  assert.ok(parseSupplier({ name: ' ' }).error);
});

const products = new Map([['g', { id: 'g', name: 'Gatorade', track_stock: true }], ['t', { id: 't', name: 'Tostado', track_stock: false }]]);
const ctx = { products, supplierIds: ['s1'], methodIds: ['cash'], today: '2026-12-22' };

test('parsePurchase: ítems, total y pago', () => {
  const { purchase } = parsePurchase({ supplier_id: 's1', date: '2026-12-20', items: [{ product_id: 'g', qty: 24, unit_cost: 1600 }, { product_id: 't', qty: 2, unit_cost: '$1.200' }], pay: { session_id: 'x', method_id: 'cash' } }, ctx);
  assert.equal(purchase.total, 24 * 1600 + 2400);
  assert.deepEqual(purchase.items.map((i) => [i.product_id, i.track_stock]), [['g', true], ['t', false]]);
  assert.deepEqual(purchase.pay, { session_id: 'x', method_id: 'cash' });
  assert.equal(parsePurchase({ supplier_id: 's1', items: [{ product_id: 'g', qty: 1, unit_cost: 10 }] }, ctx).purchase.date, '2026-12-22');
});

test('parsePurchase: errores', () => {
  const item = [{ product_id: 'g', qty: 1, unit_cost: 10 }];
  assert.ok(parsePurchase({ items: item }, ctx).error, 'deuda sin proveedor');
  assert.ok(parsePurchase({ supplier_id: 'zz', items: item }, ctx).error);
  assert.ok(parsePurchase({ supplier_id: 's1', items: [] }, ctx).error);
  assert.ok(parsePurchase({ supplier_id: 's1', items: [...item, ...item] }, ctx).error);
  assert.ok(parsePurchase({ supplier_id: 's1', items: [{ product_id: 'g', qty: 0, unit_cost: 10 }] }, ctx).error);
  assert.ok(parsePurchase({ supplier_id: 's1', items: [{ product_id: 'g', qty: 1, unit_cost: '' }] }, ctx).error);
  assert.ok(parsePurchase({ supplier_id: 's1', date: '2026-12-23', items: item }, ctx).error);
  assert.ok(parsePurchase({ supplier_id: 's1', date: '2025-11-01', items: item }, ctx).error);
  assert.ok(parsePurchase({ items: item, pay: { session_id: 'x', method_id: 'otro' } }, ctx).error);
});

test('parseSupplierPayment y supplierBalance', () => {
  assert.equal(supplierBalance('115000', '40000'), 75000);
  assert.equal(supplierBalance(1000, 2000), 0);
  const ok = parseSupplierPayment({ amount: 40000, session_id: 's', method_id: 'cash' }, { balance: 75000, methodIds: ['cash'] });
  assert.deepEqual(ok.payment, { amount: 40000, session_id: 's', method_id: 'cash', note: null });
  assert.equal(parseSupplierPayment({ amount: 1000 }, { balance: 5000 }).payment.session_id, null);
  assert.ok(parseSupplierPayment({ amount: 80000 }, { balance: 75000 }).error);
  assert.ok(parseSupplierPayment({ amount: 1 }, { balance: 0 }).error);
  assert.ok(parseSupplierPayment({ amount: 100, session_id: 's', method_id: 'x' }, { balance: 500, methodIds: ['cash'] }).error);
});
