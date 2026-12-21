import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixedRows, fixedConflict, turnSlotTimes, firstOnOrAfter, turnDates, turnCovers, turnsOverlap, parseFixedTurn, blocksDate } from '../src/lib/fixedTurns.js';

const T = { id: 't1', court_id: 'c2', weekday: 1, start_time: '19:00:00', slots: 3, starts_on: '2026-12-21', ends_on: null };

test('medias horas del turno', () => {
  assert.deepEqual(turnSlotTimes(T), ['19:00', '19:30', '20:00']);
});

test('primera fecha del día de la semana', () => {
  assert.equal(firstOnOrAfter(1, '2026-12-21'), '2026-12-21');
  assert.equal(firstOnOrAfter(1, '2026-12-22'), '2026-12-28');
  assert.equal(firstOnOrAfter(7, '2026-12-21'), '2026-12-27');
});

test('fechas con su estado y la vigencia del turno', () => {
  const skips = [{ date: '2026-12-28', kind: 'salteada' }, { date: '2027-01-04', kind: 'aviso' }];
  assert.deepEqual(turnDates(T, '2026-12-20', '2027-01-11', skips), [
    { date: '2026-12-21', state: 'activa' }, { date: '2026-12-28', state: 'salteada' },
    { date: '2027-01-04', state: 'aviso' }, { date: '2027-01-11', state: 'activa' },
  ]);
  assert.equal(turnDates({ ...T, ends_on: '2026-12-28' }, '2026-12-20', '2027-01-31').length, 2);
  assert.equal(blocksDate('aviso'), true);
  assert.equal(blocksDate('liberada'), false);
});

test('ocupa la cancha salvo fechas liberadas', () => {
  assert.equal(turnCovers(T, [], 'c2', '2026-12-28', '19:30'), true);
  assert.equal(turnCovers(T, [], 'c2', '2026-12-28', '20:30'), false);
  assert.equal(turnCovers(T, [], 'c1', '2026-12-28', '19:30'), false);
  assert.equal(turnCovers(T, [], 'c2', '2026-12-29', '19:30'), false);
  assert.equal(turnCovers(T, [{ date: '2026-12-28', kind: 'liberada' }], 'c2', '2026-12-28', '19:30'), false);
  assert.equal(turnCovers(T, [{ date: '2026-12-28', kind: 'aviso' }], 'c2', '2026-12-28', '19:30'), true);
});

test('dos turnos fijos que se pisan', () => {
  assert.equal(turnsOverlap(T, { ...T, id: 't2', start_time: '20:00', slots: 2 }), true);
  assert.equal(turnsOverlap(T, { ...T, id: 't2', start_time: '20:30', slots: 2 }), false);
  assert.equal(turnsOverlap(T, { ...T, id: 't2', starts_on: '2027-01-04', ends_on: null, weekday: 2 }), false);
  assert.equal(turnsOverlap({ ...T, ends_on: '2027-01-04' }, { ...T, id: 't2', starts_on: '2027-01-11' }), false);
});

test('valida el alta', () => {
  const ok = parseFixedTurn({ court_id: 'c2', weekday: 1, start_time: '19:00', slots: 3, starts_on: '2026-12-22', guest_name: ' Grupo Canning ' }, '2026-12-21');
  assert.equal(ok.fields.starts_on, '2026-12-28');
  assert.equal(ok.fields.guest_name, 'Grupo Canning');
  assert.ok(parseFixedTurn({ court_id: 'c2', weekday: 1, start_time: '23:30', slots: 2, guest_name: 'x' }, '2026-12-21').error);
  assert.ok(parseFixedTurn({ court_id: 'c2', weekday: 1, start_time: '19:00', slots: 3 }, '2026-12-21').error);
  assert.ok(parseFixedTurn({ court_id: 'c2', weekday: 8, start_time: '19:00', slots: 3, guest_name: 'x' }, '2026-12-21').error);
  assert.ok(parseFixedTurn({ court_id: 'c2', weekday: 1, start_time: '19:00', slots: 3, guest_name: 'x', starts_on: '2026-12-01' }, '2026-12-21').error);
  assert.ok(parseFixedTurn({ court_id: 'c2', weekday: 1, start_time: '19:00', slots: 3, user_id: 'u1', ends_on: '2026-12-01' }, '2026-12-21').error);
});

test('filas virtuales y choque con una reserva', () => {
  const rows = fixedRows([T], [{ turn_id: 't1', date: '2026-12-28', kind: 'liberada' }], '2026-12-21', '2027-01-04');
  assert.deepEqual([...new Set(rows.map((r) => r.date))], ['2026-12-21', '2027-01-04']);
  assert.equal(rows.length, 6);
  assert.equal(rows[0].group_id, 'fixed:t1:2026-12-21');
  assert.equal(fixedConflict([T], [], 'c2', [{ date: '2027-01-04', start_time: '20:00' }])?.id, 't1');
  assert.equal(fixedConflict([T], [], 'c2', [{ date: '2027-01-04', start_time: '20:30' }]), null);
});
