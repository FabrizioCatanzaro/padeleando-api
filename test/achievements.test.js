import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ACHIEVEMENTS, buildAchievements, bracketTitles } from '../src/lib/achievements.js';
import { newKeys } from '../src/lib/achievementsLoad.js';

const TODAY = '2026-12-24';
const m = (day, won, extra = {}) => ({ day, won, my_score: won ? 6 : 3, opp_score: won ? 3 : 6, is_team1: true, ...extra });
const tres = (day, sets, extra = {}) => {
  const mios = sets.filter(([a, b]) => a > b).length;
  return m(day, mios > sets.length - mios, { my_score: mios, opp_score: sets.length - mios, sets_format: 3, sets: sets.map(([s1, s2]) => ({ s1, s2 })), ...extra });
};
const build = (input) => {
  const r = buildAchievements({ today: TODAY, isOwner: true, ...input });
  return { ...r, by: Object.fromEntries(r.items.map((i) => [i.key, i])) };
};
const dias = (n, won = true, mes = '2026-03') => Array.from({ length: n }, (_, i) => m(`${mes}-${String(i + 1).padStart(2, '0')}`, won));

test('catálogo: 31 de jugador, 5 de organizador y Padelero, sin claves repetidas', () => {
  const n = (g) => ACHIEVEMENTS.filter((a) => a.group === g).length;
  assert.equal(new Set(ACHIEVEMENTS.map((a) => a.key)).size, 37);
  assert.equal(n('organizador'), 5);
  assert.equal(n('especial'), 1);
  assert.equal(build({}).total, 31);
});

test('partidos y victorias: la fecha es la del partido que lo alcanzó', () => {
  const { by } = build({ matches: [...dias(9), m('2026-04-02', false)] });
  assert.equal(by.habitual.date, '2026-04-02');
  assert.deepEqual(by.diegui, { key: 'diegui', group: 'victorias', earned: false, date: null, progress: [9, 10] });
});

test('rachas: la conseguida queda, el avance es la racha actual', () => {
  const { by } = build({ matches: [...dias(5), m('2026-04-01', false), m('2026-04-02', true)] });
  assert.equal(by.en_racha.date, '2026-03-05');
  assert.deepEqual(by.imparable.progress, [1, 10]);
});

test('remontada: exige perder el primero y 7-6 en el tercero', () => {
  const ok = (sets, extra) => build({ matches: [tres('2026-05-01', sets, extra)] }).by.remontada.earned;
  assert.equal(ok([[4, 6], [6, 2], [7, 6]]), true);
  assert.equal(ok([[4, 6], [6, 2], [7, 5]]), false);
  assert.equal(ok([[6, 4], [2, 6], [7, 6]]), false);
  assert.equal(ok([[4, 6], [6, 2], [6, 7]]), false);
});

test('remontada: con los sets guardados desde el otro equipo', () => {
  const match = { day: '2026-05-01', won: true, my_score: 2, opp_score: 1, sets_format: 3, is_team1: false, sets: [{ s1: 6, s2: 4 }, { s1: 2, s2: 6 }, { s1: 6, s2: 7 }] };
  assert.equal(build({ matches: [match] }).by.remontada.earned, true);
});

test('master en clutch: 10 con 7-6 en el tercero, sin importar el primer set', () => {
  const uno = tres('2026-05-01', [[6, 4], [2, 6], [7, 6]]);
  assert.deepEqual(build({ matches: Array(9).fill(uno) }).by.master_clutch.progress, [9, 10]);
  assert.equal(build({ matches: Array(10).fill(uno) }).by.master_clutch.earned, true);
});

test('bicicleta y zapatero', () => {
  const bici = build({ matches: [tres('2026-05-01', [[6, 0], [6, 0]])] }).by;
  assert.equal(bici.bicicleta.earned, true);
  assert.equal(bici.zapatero.earned, true);
  const corto = build({ matches: [m('2026-05-01', true, { my_score: 6, opp_score: 0 })] }).by;
  assert.equal(corto.zapatero.earned, true);
  assert.equal(corto.bicicleta.earned, false);
});

test('mes soñado: 5 o más, todos ganados y con el mes terminado', () => {
  const ok = (matches) => build({ matches }).by.mes_sonado.earned;
  assert.equal(ok(dias(5)), true);
  assert.equal(ok(dias(4)), false);
  assert.equal(ok([...dias(5), m('2026-03-20', false)]), false);
  assert.equal(ok(dias(5, true, '2026-12')), false);
});

test('sin descanso: 6 meses seguidos con 2 partidos, también al cruzar el año', () => {
  const meses = (l) => l.flatMap((x) => dias(2, false, x));
  assert.equal(build({ matches: meses(['2025-10', '2025-11', '2025-12', '2026-01', '2026-02', '2026-03']) }).by.sin_descanso.date, '2026-03-02');
  assert.deepEqual(build({ matches: meses(['2026-07', '2026-09', '2026-10', '2026-11']) }).by.sin_descanso.progress, [3, 6]);
  assert.deepEqual(build({ matches: meses(['2026-01', '2026-02']) }).by.sin_descanso.progress, [0, 6]);
});

test('títulos: por formato, con la fecha del último partido del torneo', () => {
  const t = (id, format) => ({ tournament_id: id, format, day: null });
  const span = (id, d) => ({ id, first_day: d, last_day: d });
  const { by } = build({
    titles: [t('c', 'copa'), t('a', 'liga'), t('b', 'americano')],
    tournaments: [span('a', '2026-01-10'), span('b', '2026-02-10'), span('c', '2026-03-10')],
  });
  assert.equal(by.campeon_liga.date, '2026-01-10');
  assert.equal(by.tricampeon.date, '2026-03-10');
  assert.equal(by.triple_corona.earned, true);
  assert.deepEqual(by.super_americano.progress, [1, 5]);
});

test('títulos por cuadro: sólo torneos finalizados y la pareja propia', () => {
  const row = (extra) => ({ tournament_id: 't', tournament_format: 'copa', tournament_status: 'finished', day: '2026-01-01', bracket: { final: { id: 'f', winner_id: 'p1' } }, pairs: [{ id: 'p1', mine: true }, { id: 'p2', mine: false }], ...extra });
  assert.equal(bracketTitles([row()]).length, 1);
  assert.equal(bracketTitles([row({ tournament_status: 'active' })]).length, 0);
  assert.equal(bracketTitles([row({ bracket: { final: { id: 'f', winner_id: 'p2' } } })]).length, 0);
});

test('comunidad: compañeros y clubes distintos, y versátil', () => {
  const matches = Array.from({ length: 10 }, (_, i) => m(`2026-03-${10 + i}`, false, { partner_key: `c${i}`, club_id: `k${i % 3}`, friendly: i === 9 }));
  const { by } = build({ matches, tournaments: [{ id: 't', first_day: '2026-03-10', last_day: '2026-03-10' }] });
  assert.equal(by.buen_companero.date, '2026-03-19');
  assert.equal(by.trotaclubes.date, '2026-03-12');
  assert.equal(by.versatil.date, '2026-03-19');
});

test('organizador: sólo torneos finalizados y jugados; sin torneos no aparece', () => {
  const t = (id, extra) => ({ id, format: 'liga', status: 'finished', match_count: 3, event_date: '2026-02-01', used_players: 8, ...extra });
  const { by, total } = build({
    organized: [t('a', { used_players: 32 }), t('b', { status: 'active' }), t('c', { match_count: 0 })],
    organizedPlayers: [{ tournament_id: 'a', player_key: 'x' }, { tournament_id: 'b', player_key: 'y' }],
  });
  assert.equal(by.casa_llena.earned, true);
  assert.deepEqual(by.gran_organizador.progress, [1, 10]);
  assert.deepEqual(by.anfitrion.progress, [1, 100]);
  assert.equal(total, 31);
  assert.equal(build({}).by.primera_en_casa, undefined);
});

test('visitante: sólo los conseguidos, sin avance; Padelero no suma al total', () => {
  const r = buildAchievements({ today: TODAY, matches: [m('2026-03-01', true)], planSince: '2026-06-01T10:00:00Z' });
  assert.deepEqual(r.items.map((i) => i.key), ['primer_partido', 'primera_victoria', 'padelero']);
  assert.ok(r.items.every((i) => i.earned && i.progress === null));
  assert.equal(r.earned, 2);
});

test('avisa solo los conseguidos que no se avisaron', () => {
  const items = [{ key: 'habitual', earned: true }, { key: 'diegui', earned: true }, { key: 'leyenda', earned: false }];
  assert.deepEqual(newKeys({ items }, ['habitual']), ['diegui']);
  assert.deepEqual(newKeys({ items }, ['habitual', 'diegui', 'zapatero']), []);
});
