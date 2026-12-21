import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parsePerms, canHaveStaff, clubAccess, permsText } from '../src/lib/clubStaff.js';

test('permisos en el orden del catálogo, sin repetir', () => {
  assert.deepEqual(parsePerms(['config', 'reservas', 'reservas', 'otro']), { perms: ['reservas', 'config'] });
  assert.ok(parsePerms([]).error);
  assert.ok(parsePerms('reservas').error);
});

test('encargados libres hasta que se prende el plan Club', () => {
  assert.equal(canHaveStaff(false, false), true);
  assert.equal(canHaveStaff(false, true), false);
  assert.equal(canHaveStaff(true, true), true);
});

test('acceso por área', () => {
  assert.equal(clubAccess({ is_owner: true }, 'caja'), true);
  assert.equal(clubAccess({ is_admin: true, perms: null }, 'config'), true);
  assert.equal(clubAccess({ perms: ['reservas'] }, 'reservas'), true);
  assert.equal(clubAccess({ perms: ['caja'] }, ['stock', 'caja']), true);
  assert.equal(clubAccess({ perms: ['caja'] }, ['stock', 'config']), false);
  assert.equal(clubAccess({ perms: ['caja'] }, null), false);
  assert.equal(clubAccess({ perms: ['reservas'] }, 'config'), false);
  assert.equal(clubAccess({ perms: null }, 'reservas'), false);
  assert.equal(clubAccess(null, 'reservas'), false);
  assert.equal(permsText(['reservas', 'caja']), 'Reservas, Caja y bar');
});
