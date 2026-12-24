import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tipoDeAviso, armarAvisos, deProgramado, deVivo, avisoDeCruce, avisosDeAvance, hoyArgentina } from '../src/lib/matchNotif.js';

const hoy = '2026-12-20';
const eq = { team1_p1: 'a', team1_p2: 'b', team2_p1: 'c', team2_p2: 'd' };
const fila = (x = {}) => ({ id: 'm1', ...eq, scheduled_date: null, scheduled_at: null, court: null, court_id: null, postponed: false, ...x });

test('avisa la primera vez, los cambios y la postergación', () => {
  assert.equal(tipoDeAviso(null, fila(), hoy), null);
  assert.equal(tipoDeAviso(null, fila({ scheduled_date: '2026-12-26' }), hoy), 'programado');
  assert.equal(tipoDeAviso(fila(), fila({ court: 2 }), hoy), 'programado');
  assert.equal(tipoDeAviso(fila({ court: 2 }), fila({ court: 3 }), hoy), 'cambio');
  assert.equal(tipoDeAviso(fila({ court: 2 }), fila(), hoy), 'cambio');
  assert.equal(tipoDeAviso(fila({ court: 2 }), fila({ court: 2, postponed: true }), hoy), 'postergado');
  assert.equal(tipoDeAviso(fila({ court: 2 }), fila({ court: 2, team1_p1: 'z' }), hoy), 'cambio');
});

test('no avisa si nada cambió ni si el día ya pasó', () => {
  const f = fila({ scheduled_date: '2026-12-26', scheduled_at: '18:00:00' });
  assert.equal(tipoDeAviso(f, { ...f, scheduled_at: '18:00' }, hoy), null);
  assert.equal(tipoDeAviso(null, fila({ scheduled_date: '2026-12-19' }), hoy), null);
});

const players = new Map([
  ['a', { user_id: 'ua', name: 'Ana', notify: true }], ['b', { user_id: null, name: 'Bea', notify: true }],
  ['c', { user_id: 'uc', name: 'Caro', notify: false }], ['d', { user_id: 'ud', name: 'Dani', notify: true }],
]);

test('un aviso por jugador con cuenta que no lo apagó, con sus rivales', () => {
  const avisos = armarAvisos([deProgramado(fila({ court_id: 'k', court: 1, round: 2 }), 'programado')],
    { players, courts: new Map([['k', 'Central']]), actorId: 'org' });
  assert.deepEqual(avisos.map((x) => x.user_id), ['ua', 'ud']);
  const body = JSON.parse(avisos[0].body);
  assert.deepEqual([body.rival, body.court, body.round], ['Caro & Dani', 'Central', 2]);
});

test('no avisa a quien lo carga, y con el plantel oculto no nombra rivales', () => {
  const avisos = armarAvisos([deVivo({ id: 'e', team1Ids: ['a', 'b'], team2Ids: ['c', 'd'], court: 2 })],
    { players, courts: new Map(), actorId: 'ua', oculto: true });
  assert.equal(avisos.length, 1);
  assert.equal(JSON.parse(avisos[0].body).rival, null);
  assert.equal(JSON.parse(avisos[0].body).court, '2');
});

test('el día de Argentina a la medianoche UTC', () => {
  assert.equal(hoyArgentina(new Date('2026-12-21T01:00:00Z')), '2026-12-20');
});

const cuadro = (pair1, extra = {}) => ({
  semis: [{ id: 's0', pair1_id: 1, pair2_id: 2, winner_id: pair1 }],
  final: { id: 'f0', pair1_id: pair1, pair2_id: 4, winner_id: null, programado: { date: '2026-12-27', time: '19:00', court: 1, court_id: null }, ...extra },
});

test('quien gana y llega a un cruce ya programado recibe su aviso, el rival no de nuevo', () => {
  const [a, ...resto] = avisosDeAvance(cuadro(null), cuadro(1), { plata: true, hoy });
  assert.equal(resto.length, 0);
  assert.deepEqual([a.ref, a.solo, a.phase, a.time], ['plata:f0', [0], 'final', '19:00']);
  assert.deepEqual(avisosDeAvance(cuadro(1), cuadro(1), { hoy }), []);
});

test('programar un cruce avisa a los dos, salvo que ya se haya jugado', () => {
  const a = avisoDeCruce(cuadro(1), 'f0', null, { hoy });
  assert.deepEqual([a.kind, a.ref, a.pairs, a.solo], ['programado', 'f0', [1, 4], undefined]);
  assert.equal(avisoDeCruce(cuadro(1, { winner_id: 1 }), 'f0', null, { hoy }), null);
});
