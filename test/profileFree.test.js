import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  countBlowouts, finalsSummary, tournamentSpan, recentMonthLimit, publicMatchList,
} from '../src/lib/profileStats.js';

test('blanqueos: el rival sin games, a un set o a tres', () => {
  const rows = [
    { my_score: 3, opp_score: 0 },                       // dado, liga a 3
    { my_score: 0, opp_score: 4 },                       // sufrido
    { my_score: 6, opp_score: 1 },                       // nada
    { my_score: 2, opp_score: 0, sets_format: 3, is_team1: true, sets: [{ s1: 6, s2: 0 }, { s1: 6, s2: 0 }] },
    { my_score: 2, opp_score: 0, sets_format: 3, is_team1: true, sets: [{ s1: 6, s2: 0 }, { s1: 6, s2: 2 }] },
    { my_score: 0, opp_score: 2, sets_format: 3, is_team1: false, sets: [{ s1: 6, s2: 0 }, { s1: 6, s2: 0 }] },
  ];
  assert.deepEqual(countBlowouts(rows), { blanqueos_dados: 2, blanqueos_sufridos: 2 });
});

test('finales: cuenta oro y plata, y las ganadas', () => {
  const m = [
    { bracket_round: 'final', result: 'win' },
    { bracket_round: 'final', result: 'loss', bracket_plata: true },
    { bracket_round: 'semis', result: 'win' },
  ];
  assert.deepEqual(finalsSummary(m), { finales_jugadas: 2, finales_ganadas: 1 });
  assert.deepEqual(finalsSummary([]), { finales_jugadas: 0, finales_ganadas: 0 });
});

test('trayectoria: primer y último torneo, sin nombre si es privado', () => {
  const rows = [
    { id: 'a', name: 'Liga A', group_id: 'g', visible: true,  first_day: '2026-03-10', last_day: '2026-04-01' },
    { id: 'b', name: 'Priv',   group_id: 'h', visible: false, first_day: '2026-07-01', last_day: '2026-08-12' },
  ];
  const t = tournamentSpan(rows);
  assert.equal(t.primer_torneo.name, 'Liga A');
  assert.equal(t.primer_torneo.date, '2026-03-10');
  assert.equal(t.ultimo_torneo.name, null);
  assert.equal(t.ultimo_torneo.date, '2026-08-12');
  assert.deepEqual(tournamentSpan([]), { primer_torneo: null, ultimo_torneo: null });
});

test('recentMonthLimit: los últimos n meses, cruzando el año', () => {
  assert.equal(recentMonthLimit(4, new Date(2026, 11, 3)), '2026-09');
  assert.equal(recentMonthLimit(4, new Date(2026, 1, 3)), '2025-11');
});

test('publicMatchList: ordena por fecha y oculta las categorías privadas', () => {
  const out = publicMatchList([
    { id: 1, played_at: '2026-08-01', visible: true, tournament_name: 'A' },
    { id: 2, played_at: '2026-08-12', visible: false, tournament_name: 'B', tournament_id: 't' },
    { id: 3, played_at: '2026-08-12', visible: true, bracket_round: 'final' },
  ]);
  assert.deepEqual(out.map((m) => m.id), [3, 2, 1]);
  assert.equal(out[1].tournament_name, null);
  assert.equal(out[1].private_group, true);
  assert.equal('visible' in out[0], false);
});
