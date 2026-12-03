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

test('peopleStats: compañeros desde 10, rivales desde 5, formatos y rondas', async () => {
  const { peopleStats } = await import('../src/lib/profileStats.js');
  const rows = [];
  for (let i = 0; i < 12; i++) rows.push({ won: i < 8, tournament_format: 'liga', partner_key: 'u-marce', partner_name: 'Marcelo', opp1_key: 'p-fabi', opp1_name: 'Fabi', opp2_key: `x${i}`, opp2_name: 'X' });
  for (let i = 0; i < 3; i++) rows.push({ result: 'loss', tournament_format: 'americano', bracket_round: 'final', partner_key: 'p-otro', opp1_key: 'p-fabi', opp2_key: 'z' });
  rows.push({ won: true, source: 'amistoso', partner_key: 'u-marce', opp1_key: 'a', opp2_key: 'b' });
  const out = peopleStats(rows);
  assert.deepEqual(out.partners.map((p) => [p.key, p.partidos, p.victorias]), [['u-marce', 13, 9]]);
  assert.deepEqual(out.rivals.map((r) => [r.key, r.partidos, r.victorias]), [['p-fabi', 15, 8]]);
  assert.deepEqual(out.formats, { liga: { partidos: 12, victorias: 8 }, americano: { partidos: 3, victorias: 0 }, amistoso: { partidos: 1, victorias: 1 } });
  assert.deepEqual(out.rounds, [{ round: 'final', partidos: 3, victorias: 0 }]);
});

test('peopleStats: mejor compañero, rival favorito y némesis', async () => {
  const { peopleStats } = await import('../src/lib/profileStats.js');
  const rows = [];
  const push = (n, won, partner, opp) => { for (let i = 0; i < n; i++) rows.push({ won, partner_key: partner, partner_name: partner, opp1_key: opp, opp1_name: opp, opp2_key: null }); };
  push(8, true, 'marce', 'fabi'); push(4, false, 'marce', 'fabi');      // Marcelo 8/12
  push(9, true, 'gabi', 'jorge'); push(1, false, 'gabi', 'jorge');      // Gabi 9/10, a Jorge le ganó 9
  push(1, true, 'otro', 'nemo'); push(6, false, 'otro', 'nemo');        // Nemo le ganó 6
  const out = peopleStats(rows);
  assert.equal(out.best_partner.key, 'gabi');
  assert.equal(out.favorite_rival.key, 'jorge');
  assert.equal(out.nemesis.key, 'nemo');
});
