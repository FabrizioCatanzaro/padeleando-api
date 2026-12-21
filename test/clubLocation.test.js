import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizePlace, parseClubLocation, parseLocationFilter, addressMatchesLocality, hasLocation } from '../src/lib/clubLocation.js';

const MERLO = { province_id: '06', province: 'Buenos Aires', department: 'Merlo', locality: 'Merlo' };

test('normaliza tildes, mayúsculas y signos', () => {
  assert.equal(normalizePlace('  San Martín, (B1722) '), 'san martin b1722');
  assert.equal(normalizePlace(null), '');
});

test('ubicación completa, vacía o a medias', () => {
  assert.deepEqual(parseClubLocation({ ...MERLO, province: ' Buenos Aires ' }).fields, MERLO);
  assert.deepEqual(parseClubLocation({}).fields, { province_id: null, province: null, department: null, locality: null });
  assert.ok(parseClubLocation({ province_id: '06', province: 'Buenos Aires' }).error);
  assert.ok(parseClubLocation({ locality: 'Merlo' }).error);
  assert.ok(parseClubLocation({ ...MERLO, province_id: 'BA' }).error);
  assert.ok(parseClubLocation({ ...MERLO, locality: 'x'.repeat(81) }).error);
  assert.equal(parseClubLocation({ ...MERLO, department: '' }).fields.department, null);
  assert.equal(hasLocation(MERLO), true);
  assert.equal(hasLocation({ province_id: '06' }), false);
});

test('el filtro pide provincia válida antes que localidad', () => {
  assert.deepEqual(parseLocationFilter({ province_id: '06', locality: 'Merlo' }), { province_id: '06', locality: 'Merlo' });
  assert.deepEqual(parseLocationFilter({ province_id: '06' }), { province_id: '06', locality: null });
  assert.deepEqual(parseLocationFilter({ locality: 'Merlo' }), { province_id: null, locality: null });
  assert.deepEqual(parseLocationFilter({ province_id: "06'; --", locality: 'Merlo' }), { province_id: null, locality: null });
});

test('la dirección coincide con la localidad por palabras completas', () => {
  assert.equal(addressMatchesLocality('Av. José de San Martín 3551, Merlo (B1722)', 'Merlo'), true);
  assert.equal(addressMatchesLocality('11 de Noviembre 1055, Merlo (B1718)', 'San Antonio de Padua'), false);
  assert.equal(addressMatchesLocality('Empedrado 480, Mariano Acosta (B1723)', 'Mariano Acosta'), true);
  assert.equal(addressMatchesLocality('Av Rivadavia 22800', 'Merlo'), false);
  assert.equal(addressMatchesLocality('Merlotti 100, Moreno', 'Merlo'), false);
  assert.equal(addressMatchesLocality('Calle 1', null), false);
});
