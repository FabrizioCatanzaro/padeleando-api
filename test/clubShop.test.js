import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseMoney, parseRegisters, parsePaymentMethods, parseCategories, parseExtras, parseBarSettings, parseProduct, parseShopConfig } from '../src/lib/clubShop.js';

test('parseMoney: pesos enteros, vacío null', () => {
  assert.equal(parseMoney('$2.800'), 2800);
  assert.equal(parseMoney(1500.4), 1500);
  assert.equal(parseMoney(''), null);
  assert.ok(Number.isNaN(parseMoney(-1)));
  assert.ok(Number.isNaN(parseMoney('abc')));
});

test('parseRegisters: una principal, nombres únicos, ids conocidos', () => {
  const { registers } = parseRegisters([{ id: 'r1', name: 'Recepción' }, { id: 'zz', name: 'Bar', is_main: true, opening_float: '10000' }], ['r1']);
  assert.deepEqual(registers.map((r) => [r.id, r.is_main, r.opening_float]), [['r1', false, 0], [null, true, 10000]]);
  assert.equal(parseRegisters([{ name: 'A' }, { name: 'B' }]).registers[0].is_main, true);
  assert.ok(parseRegisters([]).error);
  assert.ok(parseRegisters([{ name: 'Bar' }, { name: 'bar' }]).error);
});

test('parsePaymentMethods: efectivo siempre activo y sin repetir los fijos', () => {
  const { methods } = parsePaymentMethods([{ kind: 'transfer', active: false }, { kind: 'other', name: 'Cripto' }]);
  assert.deepEqual(methods.map((m) => [m.kind, m.name, m.active]), [['cash', 'Efectivo', true], ['transfer', 'Transferencia', false], ['other', 'Cripto', true]]);
  assert.equal(parsePaymentMethods([{ kind: 'cash', active: false }]).methods[0].active, true);
  assert.ok(parsePaymentMethods([{ kind: 'debit' }, { kind: 'debit' }]).error);
  assert.ok(parsePaymentMethods([{ kind: 'other', name: '' }]).error);
});

test('parseCategories y parseExtras', () => {
  assert.deepEqual(parseCategories([{ name: 'Comidas', extras: true, kitchen: true }]).categories, [{ id: null, name: 'Comidas', extras: true, kitchen: true, sort_order: 0 }]);
  assert.ok(parseCategories([{ name: '' }]).error);
  assert.deepEqual(parseExtras([{ name: 'Huevo frito', price: '800' }]).extras, [{ id: null, name: 'Huevo frito', price: 800, sort_order: 0 }]);
  assert.ok(parseExtras([{ name: 'Huevo', price: '' }]).error);
});

test('parseBarSettings', () => {
  assert.deepEqual(parseBarSettings({ tables: 6, court_tabs: false }).bar, { tables: 6, court_tabs: false, kitchen_orders: true });
  assert.ok(parseBarSettings({ tables: 51 }).error);
});

test('parseProduct: stock inicial solo al crear, cajas vacías = todas', () => {
  const ctx = { categoryIds: ['c1'], registerIds: ['r1', 'r2'] };
  const { product } = parseProduct({ name: 'Gatorade', price: '2800', cost: '1600', category_id: 'c1', track_stock: true, stock_qty: '24', stock_min: '12', register_ids: ['r1', 'r2'] }, ctx);
  assert.deepEqual(product, { name: 'Gatorade', price: 2800, cost: 1600, category_id: 'c1', track_stock: true, stock_min: 12, register_ids: [], active: true, stock_qty: 24 });
  const edit = parseProduct({ name: 'Gatorade', price: 3000, stock_qty: 99, register_ids: ['r1', 'x'] }, { ...ctx, creating: false }).product;
  assert.equal(edit.stock_qty, undefined);
  assert.deepEqual(edit.register_ids, ['r1']);
  assert.equal(edit.category_id, null);
  assert.ok(parseProduct({ name: '', price: 1 }).error);
  assert.ok(parseProduct({ name: 'X', price: '' }).error);
});

test('parseShopConfig junta todo', () => {
  const r = parseShopConfig({ registers: [{ name: 'Recepción' }], payment_methods: [], categories: [], extras: [], bar: { tables: 0 } });
  assert.equal(r.registers.length, 1);
  assert.equal(r.methods[0].kind, 'cash');
  assert.ok(parseShopConfig({ registers: [] }).error);
});
