import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildOrganizer, isStale, championsByTournament } from '../src/lib/organizerProfile.js';

const NOW = new Date('2026-12-03T15:00:00Z');

const t = (over) => ({
  id: 't', name: 'Liga', format: 'liga', status: 'active', group_id: 'g1', group_name: 'Cat',
  is_public: true, role: 'owner', created_at: '2026-11-20T10:00:00Z', event_date: null,
  match_count: 0, last_match_at: null, bracket: null, bracket_plata: null, used_players: 0, ...over,
});

test('sin torneos no hay perfil de organizador', () => {
  assert.equal(buildOrganizer([], [], { isOwner: false, now: NOW }), null);
});

test('isStale: sin finalizar y 60 días quieto', () => {
  assert.equal(isStale(t({ created_at: '2026-08-01' }), NOW), true);
  assert.equal(isStale(t({ created_at: '2026-08-01', last_match_at: '2026-11-30' }), NOW), false);
  assert.equal(isStale(t({ created_at: '2026-08-01', status: 'finished' }), NOW), false);
});

test('tasa de finalización sobre los que debían terminar, con piso de 3', () => {
  const rows = [
    t({ id: 'a', status: 'finished' }), t({ id: 'b', status: 'finished' }),
    t({ id: 'c', status: 'finished' }), t({ id: 'd', created_at: '2026-07-01' }),
    t({ id: 'e' }),
  ];
  const o = buildOrganizer(rows, [], { isOwner: false, now: NOW });
  assert.equal(o.finalizados, 3);
  assert.equal(o.abandonados, 1);
  assert.equal(o.en_curso, 1);
  assert.equal(o.tasa_finalizacion, 75);
  const pocos = buildOrganizer(rows.slice(0, 2), [], { isOwner: false, now: NOW });
  assert.equal(pocos.tasa_finalizacion, null);
});

test('jugadores distintos y los que vuelven', () => {
  const rows = [t({ id: 'a' }), t({ id: 'b' })];
  const players = [
    { tournament_id: 'a', player_key: 'u1' }, { tournament_id: 'b', player_key: 'u1' },
    { tournament_id: 'a', player_key: 'u2' }, { tournament_id: 'a', player_key: 'u3' },
    { tournament_id: 'b', player_key: 'u4' },
  ];
  const o = buildOrganizer(rows, players, { isOwner: false, now: NOW });
  assert.equal(o.jugadores, 4);
  assert.equal(o.jugadores_que_vuelven, 1);
  assert.equal(o.tasa_vuelven, null); // menos de 5 jugadores
});

test('propios y coorganizados, formatos y partidos con cuadro', () => {
  const bracket = { semis: [{ winner_id: 'p1' }, { winner_id: 'p2' }], final: { winner_id: null } };
  const rows = [
    t({ id: 'a', match_count: 10 }),
    t({ id: 'b', role: 'coorg', format: 'americano', match_count: 6, bracket }),
  ];
  const o = buildOrganizer(rows, [], { isOwner: false, now: NOW });
  assert.equal(o.propios, 1);
  assert.equal(o.coorganizados, 1);
  assert.deepEqual(o.formatos, { liga: 1, americano: 1, copa: 0 });
  assert.equal(o.partidos, 18);
});

test('un visitante no ve nombres de categorías privadas, pero sí las cifras', () => {
  const rows = [t({ id: 'a', is_public: false, club_id: 'c1', club_name: 'Club' }), t({ id: 'b' })];
  const visitor = buildOrganizer(rows, [], { isOwner: false, now: NOW });
  assert.equal(visitor.torneos, 2);
  assert.deepEqual(visitor.historial.map((h) => h.id), ['b']);
  assert.equal(visitor.sedes.length, 0);
  const owner = buildOrganizer(rows, [], { isOwner: true, now: NOW });
  assert.equal(owner.historial.length, 2);
  assert.equal(owner.sedes[0].torneos, 1);
});

test('próximos: inscripción abierta, sin números de cupo', () => {
  const rows = [
    t({ id: 'a', signup_open: true, event_date: '2026-12-13', signup_capacity: 4, signup_capacity_unit: 'pair', used_players: 6 }),
    t({ id: 'b', signup_open: true, event_date: '2026-11-01' }),
    t({ id: 'c', signup_open: true, signup_closes_at: '2026-12-01T00:00:00Z' }),
    t({ id: 'd', group_signup_open: true, status: 'finished' }),
  ];
  const o = buildOrganizer(rows, [], { isOwner: false, now: NOW });
  assert.deepEqual(o.proximos.map((p) => p.id), ['a']);
  assert.equal(o.proximos[0].signup.availability, 'few');
  assert.equal('capacity' in o.proximos[0].signup, false);
});

test('campeones: final del cuadro y primeros de la liga, con empate compartido', () => {
  const finals = [{ tournament_id: 'cup', p1_name: 'Gabi', p1_username: 'gabi', p2_name: 'Jorge', p2_username: null }];
  const row = (id, name, pts, pg, diff) => ({ tournament_id: 'lig', player_id: id, name, username: null, pj: 5, pg, diff, gf: 30, pts });
  const leagueRows = [row('a', 'Ana', 9, 3, 5), row('b', 'Bea', 9, 3, 5), row('c', 'Caro', 6, 2, 1)];
  const champs = championsByTournament(finals, leagueRows);
  assert.deepEqual(champs.get('cup').map((c) => c.name), ['Gabi', 'Jorge']);
  assert.deepEqual(champs.get('lig').map((c) => c.name), ['Ana', 'Bea']);

  const rows = [t({ id: 'cup', status: 'finished' }), t({ id: 'x' })];
  const o = buildOrganizer(rows, [], { isOwner: false, now: NOW, champions: champs });
  assert.equal(o.historial.find((h) => h.id === 'cup').champions.length, 2);
  assert.deepEqual(o.historial.find((h) => h.id === 'x').champions, []);
});
