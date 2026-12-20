import { test } from 'node:test';
import assert from 'node:assert/strict';
import { safeBack, backWithResult, CONNECT_BACK } from '../src/lib/mpAccount.js';
import { linkVigente } from '../src/lib/registrationPayment.js';

test('vuelta de vincular: sólo rutas propias de torneos', () => {
  assert.equal(safeBack('/cat/abc/torneo/x1?tab=management'), '/cat/abc/torneo/x1?tab=management');
  for (const malo of [undefined, null, ['/cat/a'], 'https://otro.com', '//otro.com', '/cat//otro.com', '/cat/a@b', '/admin', '/cat/a#x']) {
    assert.equal(safeBack(malo), CONNECT_BACK);
  }
});

test('vuelta de vincular: suma el resultado a la ruta', () => {
  assert.equal(backWithResult('/cat/a/torneo/b?tab=management', 'connected'), '/cat/a/torneo/b?tab=management&mp=connected');
  assert.equal(backWithResult(undefined, 'error'), '/torneos/cobros?mp=error');
});

test('link de pago vigente: tiene que ser de la cuenta vinculada hoy', () => {
  const r = { mp_preference_id: '1381434211-c2648089-6d7b', mp_init_point: 'https://mp/x' };
  assert.equal(linkVigente(r, '1381434211'), true);
  assert.equal(linkVigente(r, '231742217'), false);
  assert.equal(linkVigente({ mp_preference_id: null, mp_init_point: null }, '231742217'), false);
  assert.equal(linkVigente(r, null), false);
});
