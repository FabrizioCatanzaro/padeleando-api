import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeEntry, normalizeLive, parseLiveStart, liveConflict, applyLiveOp, applyLiveOps,
  liveScore, elapsedSeconds, finishData, MAX_GAMES,
} from '../src/lib/live.js';
import { generateBracket, applyBracketResult, findBracketMatch } from '../src/lib/tournamentLogic.js';

const NOW = 1_800_000_000_000;
const CTX = { status: 'active', format: 'liga' };
const BASE = { team1Ids: ['a', 'b'], team2Ids: ['c', 'd'], team1Label: 'Ana & Beto', team2Label: 'Ceci & Dani', court: 2 };

const start = (body = {}, ctx = CTX) => parseLiveStart({ ...BASE, ...body }, ctx, NOW);

test('parseLiveStart: arma la entrada con reloj corriendo y set en cero', () => {
  const { entry } = start();
  assert.equal(entry.source, 'match');
  assert.equal(entry.startedAt, NOW);
  assert.deepEqual(entry.sets, [{ s1: 0, s2: 0 }]);
  assert.equal(entry.setsFormat, 1);
  assert.equal(entry.version, 1);
  assert.equal(typeof entry.id, 'string');
});

test('parseLiveStart: start false deja el partido en cancha sin reloj', () => {
  assert.equal(start({ start: false }).entry.startedAt, null);
});

test('parseLiveStart: rechaza jugadores repetidos, faltantes, cancha inválida y torneo finalizado', () => {
  assert.ok(start({ team2Ids: ['a', 'd'] }).error);
  assert.ok(start({ team1Ids: ['a'] }).error);
  assert.ok(start({ court: 0 }).error);
  assert.ok(start({ team1Label: '  ' }).error);
  assert.ok(start({}, { ...CTX, status: 'finished' }).error);
});

test('parseLiveStart: el americano marca la previa y el cuadro pide su partido', () => {
  assert.equal(start({}, { ...CTX, format: 'americano' }).entry.phase, 'previa');
  assert.ok(start({ source: 'bracket' }).error);
  const { entry } = start({ source: 'bracket', bracketMatchId: 'sf1', phase: 'semis', cup: 'plata' });
  assert.equal(entry.cup, 'plata');
  assert.equal(entry.bracketMatchId, 'sf1');
});

test('liveConflict: mismo fixture, mismo cruce o jugador ocupado', () => {
  const { entry: a } = start({ scheduledId: 's1' });
  const otra = (b) => start({ team1Ids: ['e', 'f'], team2Ids: ['g', 'h'], ...b }).entry;
  assert.match(liveConflict([a], start({ scheduledId: 's1', team1Ids: ['e', 'f'], team2Ids: ['g', 'h'] }).entry), /ya está en juego/);
  assert.match(liveConflict([a], otra({ team1Ids: ['a', 'f'] })), /jugador/);
  assert.equal(liveConflict([a], otra({})), null);
  const c1 = start({ source: 'bracket', bracketMatchId: 'f', team1Ids: [], team2Ids: [] }).entry;
  const c2 = start({ source: 'bracket', bracketMatchId: 'f', team1Ids: [], team2Ids: [] }).entry;
  const plata = start({ source: 'bracket', bracketMatchId: 'f', cup: 'plata', team1Ids: [], team2Ids: [] }).entry;
  assert.ok(liveConflict([c1], c2));
  assert.equal(liveConflict([c1], plata), null);
});

test('applyLiveOp game: suma y resta en el set actual, sin bajar de cero ni pasar el tope', () => {
  const { entry } = start();
  const r1 = applyLiveOp(entry, { type: 'game', team: 1, delta: 1 }, NOW + 1);
  assert.deepEqual(r1.entry.sets, [{ s1: 1, s2: 0 }]);
  assert.equal(r1.entry.version, 2);
  assert.deepEqual(entry.sets, [{ s1: 0, s2: 0 }], 'no muta la original');
  const r2 = applyLiveOp(entry, { type: 'game', team: 2, delta: -1 }, NOW);
  assert.deepEqual(r2.entry.sets, [{ s1: 0, s2: 0 }]);
  const tope = applyLiveOp({ ...entry, sets: [{ s1: MAX_GAMES, s2: 0 }] }, { type: 'game', team: 1, delta: 1 }, NOW);
  assert.equal(tope.entry.sets[0].s1, MAX_GAMES);
  assert.ok(applyLiveOp(entry, { type: 'game', team: 3, delta: 1 }, NOW).error);
  assert.ok(applyLiveOp(entry, { type: 'game', team: 1, delta: 2 }, NOW).error);
});

test('nadie pasa de 7 games: ni sumando, ni cargando el set, ni en una entrada vieja', () => {
  const { entry } = start();
  assert.equal(MAX_GAMES, 7);
  const siete = { ...entry, sets: [{ s1: 7, s2: 5 }] };
  assert.deepEqual(applyLiveOp(siete, { type: 'game', team: 1, delta: 1 }, NOW).entry.sets, [{ s1: 7, s2: 5 }]);
  assert.ok(applyLiveOp(entry, { type: 'set', index: 0, s1: 8, s2: 6 }, NOW).error);
  assert.deepEqual(normalizeEntry({ ...entry, sets: [{ s1: 9, s2: 3 }] }).sets, [{ s1: 7, s2: 3 }]);
});

test('applyLiveOps: un cruce del cuadro pasa a 3 sets sin perder los games', () => {
  const { entry } = start({ source: 'bracket', bracketMatchId: 'sf1', phase: 'semis' });
  const r = applyLiveOps(entry, [
    { type: 'game', team: 1, delta: 1 }, { type: 'format', setsFormat: 3 },
    { type: 'set', index: 0, s1: 6, s2: 4 }, { type: 'next_set' }, { type: 'game', team: 2, delta: 1 },
  ], NOW);
  assert.equal(r.entry.setsFormat, 3);
  assert.deepEqual(r.entry.sets, [{ s1: 6, s2: 4 }, { s1: 0, s2: 1 }]);
});

test('applyLiveOp: a 3 sets se pasa al siguiente solo con ganador', () => {
  const { entry } = start({ setsFormat: 3 });
  assert.ok(applyLiveOp(entry, { type: 'next_set' }, NOW).error);
  const { entry: e1 } = applyLiveOp(entry, { type: 'set', index: 0, s1: 6, s2: 4 }, NOW);
  const { entry: e2 } = applyLiveOp(e1, { type: 'next_set' }, NOW);
  assert.equal(e2.sets.length, 2);
  const { entry: e3 } = applyLiveOp(e2, { type: 'game', team: 2, delta: 1 }, NOW);
  assert.deepEqual(e3.sets, [{ s1: 6, s2: 4 }, { s1: 0, s2: 1 }]);
  assert.ok(applyLiveOp(start().entry, { type: 'next_set' }, NOW).error, 'a 1 set no hay siguiente');
});

test('applyLiveOp: pausa y reanuda descontando el tiempo parado', () => {
  const { entry } = start();
  const { entry: p } = applyLiveOp(entry, { type: 'pause' }, NOW + 60_000);
  assert.equal(elapsedSeconds(p, NOW + 600_000), 60);
  assert.ok(applyLiveOp(p, { type: 'pause' }, NOW).error);
  const { entry: r } = applyLiveOp(p, { type: 'resume' }, NOW + 120_000);
  assert.equal(elapsedSeconds(r, NOW + 180_000), 120);
  assert.ok(applyLiveOp(r, { type: 'resume' }, NOW).error);
});

test('applyLiveOp: start arranca un partido en cancha, court cambia la cancha', () => {
  const { entry } = start({ start: false });
  assert.ok(applyLiveOp(entry, { type: 'pause' }, NOW).error);
  assert.equal(applyLiveOp(entry, { type: 'start' }, NOW + 5).entry.startedAt, NOW + 5);
  assert.equal(applyLiveOp(entry, { type: 'court', court: 3 }, NOW).entry.court, 3);
  assert.ok(applyLiveOp(entry, { type: 'court', court: 120 }, NOW).error);
  assert.ok(applyLiveOp(entry, { type: 'otra' }, NOW).error);
});

test('applyLiveOps: aplica en orden y corta en el primer error', () => {
  const { entry } = start();
  const ok = applyLiveOps(entry, [{ type: 'game', team: 1, delta: 1 }, { type: 'game', team: 1, delta: 1 }], NOW);
  assert.deepEqual(ok.entry.sets, [{ s1: 2, s2: 0 }]);
  assert.equal(ok.entry.version, 3);
  assert.ok(applyLiveOps(entry, [{ type: 'game', team: 1, delta: 1 }, { type: 'x' }], NOW).error);
  assert.ok(applyLiveOps(entry, [], NOW).error);
});

test('liveScore: games a 1 set, sets ganados a 3', () => {
  assert.deepEqual(liveScore({ setsFormat: 1, sets: [{ s1: 4, s2: 3 }] }), [4, 3]);
  assert.deepEqual(liveScore({ setsFormat: 3, sets: [{ s1: 6, s2: 4 }, { s1: 3, s2: 6 }, { s1: 6, s2: 7 }] }), [1, 2]);
  assert.deepEqual(liveScore({ setsFormat: 3, sets: [{ s1: 6, s2: 4 }, { s1: 6, s2: 2 }] }), [2, 0]);
});

test('normalizeEntry: una entrada del cliente viejo recibe id estable y valores por defecto', () => {
  const vieja = { team1Label: 'A & B', team2Label: 'C & D', team1Ids: ['a', 'b'], team2Ids: ['c', 'd'], court: 1, startedAt: NOW };
  const n1 = normalizeEntry(vieja);
  const n2 = normalizeEntry({ ...vieja });
  assert.equal(n1.id, n2.id);
  assert.equal(n1.source, 'match');
  assert.deepEqual(n1.sets, [{ s1: 0, s2: 0 }]);
  assert.equal(normalizeEntry({ ...vieja, phase: 'semis' }).source, 'bracket');
  assert.equal(normalizeEntry({ ...vieja, phase: 'previa' }).source, 'match');
  assert.deepEqual(normalizeLive(null), []);
  assert.deepEqual(normalizeLive([null, 3]), []);
});

test('finishData: inicio en ISO y duración sin pausas', () => {
  const { entry } = start();
  const { entry: p } = applyLiveOp(entry, { type: 'pause' }, NOW + 30_000);
  const d = finishData(p, NOW + 90_000);
  assert.equal(d.started_at, new Date(NOW).toISOString());
  assert.equal(d.duration_seconds, 30);
  assert.deepEqual(finishData(null, NOW), { started_at: null, duration_seconds: null });
});

test('applyBracketResult guarda la hora de inicio y la conserva al editar sin ella', () => {
  const standings = Array.from({ length: 8 }, (_, i) => ({ pair_id: `p${i}`, pair_name: `P${i}`, wins: 8 - i, played: 2, diff: 0, gf: 0 }));
  const b = generateBracket(standings);
  const id = b.cuartos[0].id;
  const inicio = new Date(NOW).toISOString();
  const b1 = applyBracketResult(b, id, 6, 3, 1500, 1, { started_at: inicio });
  assert.equal(findBracketMatch(b1, id).started_at, inicio);
  const b2 = applyBracketResult(b1, id, 6, 4, 1500, 1, {});
  assert.equal(findBracketMatch(b2, id).started_at, inicio);
});
