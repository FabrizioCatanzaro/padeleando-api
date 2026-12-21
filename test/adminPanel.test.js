import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parsePage, parseUserList, parseTournamentList, parseClubList,
  parseSegment, segmentWhere, segmentDetail, recentFeed, MAX_TARGET_USERS,
} from '../src/lib/adminPanel.js';

test('parsePage acota página y tamaño', () => {
  assert.deepEqual(parsePage({}), { page: 1, limit: 25, offset: 0 });
  assert.deepEqual(parsePage({ page: '3', limit: '10' }), { page: 3, limit: 10, offset: 20 });
  assert.deepEqual(parsePage({ page: '-2', limit: '999' }), { page: 1, limit: 100, offset: 0 });
  assert.deepEqual(parsePage({ page: 'x', limit: 'y' }), { page: 1, limit: 25, offset: 0 });
});

test('las listas ignoran filtros y órdenes desconocidos', () => {
  const u = parseUserList({ q: '  ana ', filter: 'DROP', sort: 'x' });
  assert.equal(u.q, 'ana');
  assert.equal(u.filter, 'todos');
  assert.equal(u.sort, 'recientes');
  assert.equal(parseUserList({ filter: 'sin_verificar', sort: 'actividad' }).filter, 'sin_verificar');
  const t = parseTournamentList({ status: 'vivo', format: 'copa', sort: 'partidos' });
  assert.deepEqual([t.status, t.format, t.sort], ['vivo', 'copa', 'partidos']);
  const t2 = parseTournamentList({ status: 'otro', format: 'mixto' });
  assert.deepEqual([t2.status, t2.format, t2.sort], ['todos', null, 'fecha']);
  assert.equal(parseClubList({ filter: 'sin_dueno' }).filter, 'sin_dueno');
  assert.equal(parseClubList({ filter: '1=1' }).filter, 'todos');
});

test('parseSegment valida cada destino', () => {
  assert.deepEqual(parseSegment({ target: 'all' }), { target: 'all' });
  assert.deepEqual(parseSegment({ target: 'plan', plans: ['combo', 'combo', 'x'] }), { target: 'plan', plans: ['combo'] });
  assert.ok(parseSegment({ target: 'plan', plans: [] }).error);
  assert.deepEqual(parseSegment({ target: 'role', roles: ['clubes', 'nadie'] }), { target: 'role', roles: ['clubes'] });
  assert.ok(parseSegment({ target: 'role' }).error);
  assert.deepEqual(parseSegment({ target: 'user', user_ids: ['a', 'a', 'b', 3] }), { target: 'user', ids: ['a', 'b'] });
  assert.ok(parseSegment({ target: 'user', user_ids: [] }).error);
  const many = Array.from({ length: MAX_TARGET_USERS + 1 }, (_, i) => `u${i}`);
  assert.ok(parseSegment({ target: 'user', user_ids: many }).error);
  assert.ok(parseSegment({ target: 'premium' }).error);
});

test('segmentWhere parametriza y siempre excluye la cuenta anónima', () => {
  const all = segmentWhere({ target: 'all' }, 'anon');
  assert.deepEqual(all.params, ['anon']);
  assert.match(all.where, /email_verified_at IS NOT NULL/);

  const users = segmentWhere({ target: 'user', ids: ['a', 'b'] }, 'anon');
  assert.deepEqual(users.params, ['anon', ['a', 'b']]);
  assert.match(users.where, /ANY\(\$2\)/);

  const combo = segmentWhere({ target: 'plan', plans: ['combo'] }, 'anon');
  assert.deepEqual(combo.params[1], ['combo', 'premium']);

  const free = segmentWhere({ target: 'plan', plans: ['free'] }, 'anon');
  assert.equal(free.params.length, 1);
  assert.match(free.where, /NOT EXISTS/);

  const both = segmentWhere({ target: 'plan', plans: ['free', 'organizador'] }, 'anon');
  assert.match(both.where, / OR /);

  const roles = segmentWhere({ target: 'role', roles: ['organizadores', 'clubes'] }, 'anon');
  assert.match(roles.where, /groups g/);
  assert.match(roles.where, /clubs c/);
});

test('segmentDetail guarda solo planes o roles', () => {
  assert.deepEqual(segmentDetail({ target: 'plan', plans: ['free'] }), { plans: ['free'] });
  assert.deepEqual(segmentDetail({ target: 'role', roles: ['clubes'] }), { roles: ['clubes'] });
  assert.equal(segmentDetail({ target: 'all' }), null);
});

test('recentFeed mezcla, ordena y recorta', () => {
  const feed = recentFeed({
    users: [{ id: 'u1', name: 'Ana', username: 'ana', created_at: '2026-12-20T10:00:00Z' }],
    tournaments: [{ id: 't1', group_id: 'g1', name: 'Copa', owner_username: 'fabri', created_at: '2026-12-20T12:00:00Z' }],
    requests: [{ id: 'r1', club_id: 'c1', name: 'Olimpo', username: 'x', created_at: '2026-12-19T12:00:00Z' },
               { id: 'r2', club_id: null, name: 'Smash', username: 'y', created_at: null }],
    claims: [{ id: 'k1', club_name: 'Point', username: 'z', created_at: '2026-12-20T11:00:00Z' }],
  }, 3);
  assert.deepEqual(feed.map((i) => i.kind), ['tournament', 'club_claim', 'user']);
  assert.equal(feed[0].username, 'fabri');
});

test('lote de ubicaciones: descarta inválidos, repetidos y a medias', async () => {
  const { parseLocationBatch } = await import('../src/lib/adminPanel.js');
  const { parseClubLocation } = await import('../src/lib/clubLocation.js');
  const ok = { province_id: '06', province: 'Buenos Aires', department: 'Merlo', locality: 'Merlo' };
  const out = parseLocationBatch([
    { id: 'a', ...ok }, { id: 'a', ...ok }, { id: 'b', province_id: '06', province: 'Buenos Aires' },
    { id: 3, ...ok }, { id: 'c', ...ok, province_id: 'x' }, { id: 'd', ...ok, department: '' },
  ], parseClubLocation);
  assert.deepEqual(out.map((r) => r.id), ['a', 'd']);
  assert.equal(out[1].department, null);
  assert.deepEqual(parseLocationBatch(null, parseClubLocation), []);
});
