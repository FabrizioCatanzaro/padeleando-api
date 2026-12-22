import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseCustomer, splitAccount, accountChargeError, parseCustomerPayment, customerBalance } from '../src/lib/clubCustomers.js';

test('parseCustomer', () => {
  assert.deepEqual(parseCustomer({ name: ' Diego  Martínez ', phone: '+54 9 11 2503-1107', credit_limit: '$60.000' }).customer,
    { name: 'Diego Martínez', phone: '+5491125031107', note: null, credit_limit: 60000 });
  assert.equal(parseCustomer({ name: 'Pablo', credit_limit: '' }).customer.credit_limit, null);
  assert.ok(parseCustomer({ name: '' }).error);
  assert.ok(parseCustomer({ name: 'X', credit_limit: 0 }).error);
});

test('splitAccount', () => {
  const r = splitAccount([{ method_id: 'cash', amount: 3000 }, { method_id: 'cc', amount: 2000 }], ['cc']);
  assert.deepEqual(r, { cash: [{ method_id: 'cash', amount: 3000 }], account: 2000 });
  assert.equal(splitAccount([{ method_id: 'cash', amount: 1 }], []).account, 0);
});

test('accountChargeError: cliente, activo y límite', () => {
  assert.ok(accountChargeError(null, 100));
  assert.ok(accountChargeError({ name: 'A', active: false }, 100));
  assert.equal(accountChargeError({ name: 'A', active: true, credit_limit: null, balance: 999999 }, 100), null);
  assert.equal(accountChargeError({ name: 'A', active: true, credit_limit: '60000', balance: 46000 }, 14000), null);
  assert.match(accountChargeError({ name: 'A', active: true, credit_limit: '60000', balance: 46000 }, 14001), /hasta \$14\.000/);
});

test('parseCustomerPayment y customerBalance', () => {
  assert.equal(customerBalance('86000', '40000'), 46000);
  assert.deepEqual(parseCustomerPayment({ amount: 20000, session_id: 's', method_id: 'cash' }, { balance: 46000, methodIds: ['cash'] }).payment,
    { amount: 20000, session_id: 's', method_id: 'cash', note: null });
  assert.ok(parseCustomerPayment({ amount: 50000 }, { balance: 46000 }).error);
  assert.ok(parseCustomerPayment({ amount: 1 }, { balance: 0 }).error);
  assert.ok(parseCustomerPayment({ amount: 10, session_id: 's', method_id: 'cc' }, { balance: 100, methodIds: ['cash'] }).error);
});
