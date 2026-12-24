import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gamesDe, gamesPropios, esAjustado } from '../src/lib/games.js';
import { computeStandings } from '../src/lib/tournamentLogic.js';

const sets = [{ s1: 6, s2: 4 }, { s1: 7, s2: 6 }];

test('a 1 set los games son el resultado; a 3 sets, los parciales', () => {
  assert.deepEqual(gamesDe({ score1: 6, score2: 2, sets_format: 1, sets: [{ s1: 6, s2: 2 }] }), [6, 2]);
  assert.deepEqual(gamesDe({ score1: 2, score2: 0, sets_format: 3, sets }), [13, 10]);
  assert.deepEqual(gamesDe({ score1: 6, score2: 0, sets: null }), [6, 0]);
});

test('en el perfil, ajustado mira los games', () => {
  const m = { my_score: 2, opp_score: 1, sets_format: 3, sets: [{ s1: 6, s2: 0 }, { s1: 5, s2: 7 }, { s1: 6, s2: 0 }], is_team1: true };
  assert.deepEqual(gamesPropios(m), [17, 7]);
  assert.equal(esAjustado(m), false);
  assert.equal(esAjustado({ my_score: 6, opp_score: 5, sets_format: 1, sets: [] }), true);
});

test('la tabla desempata por diferencia de games, no de sets', () => {
  const pairs = ['A', 'B', 'C', 'D'].map((x) => ({ id: x, p1_id: `${x}1`, p2_id: `${x}2`, p1_name: x, p2_name: x }));
  const m = (x, y, s) => ({ team1_p1: `${x}1`, team1_p2: `${x}2`, team2_p1: `${y}1`, team2_p2: `${y}2`, score1: 2, score2: 0, sets_format: 3, sets: s });
  const t = computeStandings(pairs, [m('A', 'C', sets), m('B', 'D', [{ s1: 6, s2: 0 }, { s1: 6, s2: 0 }])]);
  assert.deepEqual(t.slice(0, 2).map((r) => [r.pair_id, r.diff]), [['B', 12], ['A', 3]]);
});
