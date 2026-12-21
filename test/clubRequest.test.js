import { test } from 'node:test';
import assert from 'node:assert/strict';
import { requestBody, parseOwnerClaim, claimPhotos } from '../src/lib/clubRequest.js';

test('lee el cuerpo en JSON o en el campo data del multipart', () => {
  assert.deepEqual(requestBody({ name: 'Club' }), { name: 'Club' });
  assert.deepEqual(requestBody({ data: '{"name":"Club","owner":true}' }), { name: 'Club', owner: true });
  assert.deepEqual(requestBody({ data: 'no es json' }), {});
  assert.deepEqual(requestBody({ data: '[1,2]' }), {});
});

test('el reclamo es opcional y, si viene, pide relación y teléfono', () => {
  assert.deepEqual(parseOwnerClaim({ name: 'x' }), { claim: null });
  assert.deepEqual(parseOwnerClaim({ owner: false, relationship: 'dueno' }), { claim: null });
  assert.ok(parseOwnerClaim({ owner: true, phone: '11 5555 5555' }).error);
  assert.ok(parseOwnerClaim({ owner: true, relationship: 'socio', phone: '11' }).error);
  assert.ok(parseOwnerClaim({ owner: true, relationship: 'dueno' }).error);
  assert.ok(parseOwnerClaim({ owner: true, relationship: 'dueno', phone: '1'.repeat(41) }).error);
  assert.deepEqual(parseOwnerClaim({ owner: 'true', relationship: 'encargado', phone: ' 11 5555 5555 ', note: '' }).claim,
    { relationship: 'encargado', phone: '11 5555 5555', note: null });
});

test('las tres fotos son obligatorias', () => {
  const f = (n) => ({ [n]: [{ buffer: Buffer.from('x') }] });
  assert.equal(claimPhotos({ ...f('photo_front'), ...f('photo_proof') }), null);
  assert.ok(claimPhotos({ ...f('photo_front'), ...f('photo_proof'), ...f('photo_social') }).social);
  assert.equal(claimPhotos(undefined), null);
});

test('el mail de la decisión elige texto y link', async () => {
  const { clubDecisionMailContent } = await import('../src/lib/clubRequestMail.js');
  const owner = clubDecisionMailContent({ kind: 'owner', clubName: 'La Esquina', clubId: 'abc', base: 'https://x' });
  assert.equal(owner.status, 'owner');
  assert.equal(owner.url, 'https://x/club/abc');
  assert.match(owner.subject, /a tu nombre: La Esquina/);
  const rejected = clubDecisionMailContent({ kind: 'rejected', reason: ' Ya existe ', clubName: 'La Esquina' });
  assert.equal(rejected.line, 'Ya existe');
  assert.equal(rejected.url, '/padeleros/clubes');
  assert.equal(clubDecisionMailContent({ kind: 'rejected', clubName: 'X' }).line, 'Revisá los datos y volvé a pedirlo.');
  assert.equal(clubDecisionMailContent({ kind: 'unclaimed', clubName: 'X', clubId: 'c' }).status, 'approved');
  assert.equal(clubDecisionMailContent({ kind: 'otro', clubName: 'X' }), null);
});
