import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseClosure, closureOn, slotAllowed, bookingClosureError, closureTurnSkips, closureConflicts } from '../src/lib/clubClosures.js';

const today = '2026-12-23';

test('valida fechas, tipo, horario y motivo', () => {
  assert.deepEqual(parseClosure({ starts_on: '2026-12-25', kind: 'closed', reason: ' Navidad ' }, today).closure,
    { starts_on: '2026-12-25', ends_on: '2026-12-25', kind: 'closed', open_time: null, close_time: null, reason: 'Navidad' });
  assert.match(parseClosure({ starts_on: '2026-12-26', ends_on: '2026-12-25', kind: 'closed', reason: 'x' }, today).error, /antes/);
  assert.match(parseClosure({ starts_on: '2026-12-20', ends_on: '2026-12-21', kind: 'closed', reason: 'x' }, today).error, /pasaron/);
  assert.match(parseClosure({ starts_on: '2026-12-31', kind: 'hours', reason: 'Fin de año' }, today).error, /hora/);
  assert.match(parseClosure({ starts_on: '2026-12-31', kind: 'closed' }, today).error, /motivo/);
  assert.match(parseClosure({ starts_on: '2027-01-01', ends_on: '2027-06-01', kind: 'closed', reason: 'x' }, today).error, /120/);
});

test('turnos permitidos con un cierre y un horario especial', () => {
  const cs = [
    { starts_on: '2026-12-25', ends_on: '2026-12-25', kind: 'closed', reason: 'Navidad' },
    { starts_on: '2026-12-31', ends_on: '2026-12-31', kind: 'hours', open_time: '10:00', close_time: '18:00', reason: 'Fin de año' },
  ];
  assert.equal(closureOn(cs, '2026-12-24'), null);
  assert.equal(slotAllowed(cs, '2026-12-25', '10:00', 60), false);
  assert.equal(slotAllowed(cs, '2026-12-31', '17:00', 60), true);
  assert.equal(slotAllowed(cs, '2026-12-31', '17:30', 60), false);
  assert.equal(bookingClosureError(cs, [{ date: '2026-12-25', start_time: '18:00', duration_minutes: 30 }]), 'El club cierra el 25/12 (Navidad)');
  assert.equal(bookingClosureError(cs, [{ date: '2026-12-31', start_time: '20:00', duration_minutes: 30 }]), 'El 31/12 el club abre de 10:00 a 18:00 (Fin de año)');
  assert.equal(bookingClosureError(cs, [{ date: '2026-12-26', start_time: '20:00', duration_minutes: 30 }]), null);
});

test('turnos fijos salteados y reservas que chocan', () => {
  const c = { starts_on: '2026-12-21', ends_on: '2027-01-03', kind: 'closed', reason: 'Vacaciones' };
  const turns = [{ id: 't1', weekday: 5, start_time: '20:00:00', slots: 3, starts_on: '2026-01-01', ends_on: null }];
  assert.deepEqual(closureTurnSkips(c, turns, [{ turn_id: 't1', date: '2027-01-01', kind: 'aviso' }]), [{ turn_id: 't1', date: '2026-12-25' }]);
  const h = { starts_on: '2026-12-25', ends_on: '2026-12-25', kind: 'hours', open_time: '09:00', close_time: '21:00', reason: 'Navidad' };
  assert.deepEqual(closureTurnSkips(h, turns), [{ turn_id: 't1', date: '2026-12-25' }]);
  const b = [{ date: '2026-12-25', start_time: '20:00:00', duration_minutes: 90 }, { date: '2026-12-25', start_time: '10:00:00', duration_minutes: 60 }];
  assert.equal(closureConflicts(h, b).length, 1);
});
