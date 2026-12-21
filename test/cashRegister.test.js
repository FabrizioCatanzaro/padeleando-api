import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseOpen, parseMovement, expectedByMethod, closeSummary } from '../src/lib/cashRegister.js';

test('parseOpen', () => {
  assert.deepEqual(parseOpen({ opening_float: '20.000' }), { opening_float: 20000 });
  assert.deepEqual(parseOpen({}), { opening_float: 0 });
  assert.ok(parseOpen({ opening_float: -5 }).error);
});

test('parseMovement: monto, medio, motivo y nota', () => {
  const ctx = { methodIds: ['cash', 'mp'] };
  assert.deepEqual(parseMovement({ kind: 'out', amount: '15000', method_id: 'cash', reason: 'retiro' }, ctx).movement,
    { kind: 'out', amount: 15000, method_id: 'cash', reason: 'retiro', note: null });
  assert.ok(parseMovement({ kind: 'out', amount: 0, method_id: 'cash', reason: 'retiro' }, ctx).error);
  assert.ok(parseMovement({ kind: 'in', amount: 100, method_id: 'zz', reason: 'cambio' }, ctx).error);
  assert.ok(parseMovement({ kind: 'in', amount: 100, method_id: 'cash', reason: 'proveedor' }, ctx).error);
  assert.ok(parseMovement({ kind: 'out', amount: 100, method_id: 'cash', reason: 'otro' }, ctx).error);
  assert.equal(parseMovement({ kind: 'out', amount: 100, method_id: 'cash', reason: 'otro', note: ' hielo ' }, ctx).movement.note, 'hielo');
  assert.ok(parseMovement({ kind: 'sale', amount: 1, method_id: 'cash', reason: 'otro' }, ctx).error);
});

test('expectedByMethod', () => {
  const mv = [
    { kind: 'opening', method_id: 'cash', amount: '20000.00' },
    { kind: 'sale', method_id: 'cash', amount: 9800 },
    { kind: 'out', method_id: 'cash', amount: 15000 },
    { kind: 'in', method_id: 'mp', amount: 45000 },
  ];
  assert.deepEqual(expectedByMethod(mv), { cash: 14800, mp: 45000 });
});

test('closeSummary: diferencias, fondo y retiro', () => {
  const base = { expected: { cash: 167500, tr: 96000 }, methodIds: ['cash', 'tr', 'deb'], cashMethodId: 'cash' };
  assert.match(closeSummary({ ...base, counted: { cash: 167000, tr: 96000 } }).error, /cada medio/);
  assert.match(closeSummary({ ...base, counted: { cash: 167000, tr: 96000, deb: 0 } }).error, /diferencia/);
  const ok = closeSummary({ ...base, counted: { cash: '167.000', tr: 96000, deb: 0 }, nextFloat: 20000, note: 'Faltó cambio' });
  assert.deepEqual(ok, { expected: { cash: 167500, tr: 96000, deb: 0 }, counted: { cash: 167000, tr: 96000, deb: 0 }, difference: -500, next_float: 20000, withdrawn: 147000, note: 'Faltó cambio' });
  assert.match(closeSummary({ ...base, counted: { cash: 10000, tr: 96000, deb: 0 }, nextFloat: 20000, note: 'x' }).error, /fondo/);
  assert.equal(closeSummary({ expected: { cash: 100 }, methodIds: ['cash'], cashMethodId: 'cash', counted: { cash: 100 } }).note, null);
});

test('parseClientId y parseQueuedAt', async () => {
  const { parseClientId, parseQueuedAt } = await import('../src/lib/cashRegister.js');
  assert.equal(parseClientId('q-lx3k9-ab12'), 'q-lx3k9-ab12');
  assert.equal(parseClientId('x'), null);
  assert.equal(parseClientId('con espacios y más'), null);
  const now = Date.parse('2026-12-21T23:00:00Z');
  assert.equal(parseQueuedAt('2026-12-21T22:00:00Z', now), '2026-12-21T22:00:00.000Z');
  assert.equal(parseQueuedAt('2026-12-20T22:00:00Z', now), null);
  assert.equal(parseQueuedAt('2026-12-21T23:30:00Z', now), null);
  assert.equal(parseQueuedAt('2026-12-21T23:00:30Z', now), '2026-12-21T23:00:00.000Z');
  assert.equal(parseQueuedAt(123, now), null);
});
