import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseReportRange, previousRange, occupancyOf, buildReport } from '../src/lib/clubReports.js';

test('rango por defecto, tope de hoy y de 93 días', () => {
  assert.deepEqual(parseReportRange({}, '2026-12-23'), { from: '2026-12-01', to: '2026-12-23' });
  assert.deepEqual(parseReportRange({ from: '2026-12-20', to: '2027-01-10' }, '2026-12-23'), { from: '2026-12-20', to: '2026-12-23' });
  assert.match(parseReportRange({ from: '2026-12-24' }, '2026-12-23').error, /después de hoy/);
  assert.match(parseReportRange({ from: '2026-08-01', to: '2026-12-23' }, '2026-12-23').error, /93/);
  assert.match(parseReportRange({ from: '2026-12-10', to: '2026-12-01' }, '2026-12-23').error, /antes/);
  assert.match(parseReportRange({ from: 'ayer' }, '2026-12-23').error, /inválidas/);
});

test('comparación: mes anterior al mismo día o los días de antes', () => {
  assert.deepEqual(previousRange('2026-12-01', '2026-12-23'), { from: '2026-11-01', to: '2026-11-23' });
  assert.deepEqual(previousRange('2026-03-01', '2026-03-31'), { from: '2026-02-01', to: '2026-02-28' });
  assert.deepEqual(previousRange('2026-12-17', '2026-12-23'), { from: '2026-12-10', to: '2026-12-16' });
});

test('ocupación por hora reparte los turnos que cruzan de hora', () => {
  const o = occupancyOf([
    { group_id: 'a', court_id: 'c1', start_time: '18:30:00', duration_minutes: 90 },
    { group_id: 'fixed:t:1', court_id: 'c2', start_time: '23:30:00', duration_minutes: 60, fixed: true },
  ]);
  assert.equal(o.hours[18], 30);
  assert.equal(o.hours[19], 60);
  assert.equal(o.hours[23], 30);
  assert.equal(o.hours[0], 30);
  assert.equal(o.turns, 2);
  assert.equal(o.fixed_turns, 1);
  assert.equal(o.courts.get('c1').minutes, 90);
});

test('canchas, bar, medios, ganancia y comparación', () => {
  const r = buildReport({
    from: '2026-12-01', to: '2026-12-02', prev: { from: '2026-11-01', to: '2026-11-02' },
    sales: [{ id: 's1', day: '2026-12-01', total: 5000, time: '10:00' }, { id: 's0', day: '2026-11-01', total: 1000 }],
    saleItems: [
      { sale_id: 's1', product_id: 'gat', name: 'Gatorade', category: 'Bebidas', qty: 2, line_total: 4000, unit_cost: 1200 },
      { sale_id: 's1', product_id: null, name: 'Turrón', unlisted: true, qty: 1, line_total: 1000, unit_cost: null },
      { sale_id: 's0', product_id: 'gat', name: 'Gatorade', qty: 1, line_total: 1000, unit_cost: 1200 },
    ],
    tabs: [{ id: 't1', kind: 'court', day: '2026-12-02', court_amount: 28000, court_id: 'c1', court_name: 'Cancha 1', time: '21:00' }],
    tabItems: [
      { tab_id: 't1', product_id: null, name: 'Luz', unlisted: true, qty: 1, line_total: 4000 },
      { tab_id: 't1', product_id: 'gat', name: 'Gatorade', category: 'Bebidas', qty: 1, line_total: 2000, unit_cost: null },
    ],
    payments: [
      { ref_type: 'sale', ref_id: 's1', method_key: 'm1', method_name: 'Efectivo', amount: 5000 },
      { ref_type: 'tab', ref_id: 't1', method_key: 'm1', method_name: 'Efectivo', amount: 20000 },
      { ref_type: 'tab', ref_id: 't1', method_key: 'account', method_name: 'Cuenta corriente', amount: 14000 },
      { ref_type: 'sale', ref_id: 's0', method_key: 'm1', method_name: 'Efectivo', amount: 1000 },
    ],
    bookingsOnline: [{ group_id: 'g1', day: '2026-12-02', amount: 12000, court_id: 'c1', court_name: 'Cancha 1' }],
    closes: [{ day: '2026-12-01', difference: -300 }, { day: '2026-12-02', difference: 0 }],
    occupancyRows: [{ group_id: 'g1', court_id: 'c1', start_time: '21:00', duration_minutes: 90 }],
    courts: [{ id: 'c1', name: 'Cancha 1' }, { id: 'c2', name: 'Cancha 2' }],
    detail: true,
  });
  assert.deepEqual(r.totals, { sales: 51000, courts: 44000, bar: 7000, profit: 1600, no_cost_qty: 2, prev_sales: 1000 });
  assert.deepEqual(r.days, [{ date: '2026-12-01', courts: 0, bar: 5000 }, { date: '2026-12-02', courts: 44000, bar: 2000 }]);
  assert.deepEqual(r.methods.map((m) => [m.name, m.amount]), [['Efectivo', 25000], ['Cuenta corriente', 14000], ['Online por la app', 12000]]);
  const gat = r.products.find((p) => p.key === 'gat');
  assert.deepEqual([gat.qty, gat.total, gat.profit, gat.no_cost_qty], [3, 6000, 1600, 1]);
  assert.equal(r.products.find((p) => p.unlisted).category, 'Sin cargar');
  assert.deepEqual(r.courts.map((c) => [c.name, c.revenue, c.minutes, c.turns]), [['Cancha 1', 44000, 90, 1], ['Cancha 2', 0, 0, 0]]);
  assert.deepEqual(r.cash, { closed: 2, with_difference: 1, difference: -300 });
  assert.equal(r.detail.length, 3);
  assert.equal(r.detail[1].methods, 'Efectivo $20.000 · Cuenta corriente $14.000');
});
