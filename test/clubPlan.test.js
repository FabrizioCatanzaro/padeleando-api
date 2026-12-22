import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clubPlanState, parsePlanRequest, parseClubGrant } from '../src/lib/clubPlan.js';
import { clubPlanBlock } from '../src/lib/clubStaff.js';

const now = Date.parse('2026-12-22T00:00:00Z');

test('clubPlanState', () => {
  assert.equal(clubPlanState({ enabled: false, now }).via, 'free');
  const trial = clubPlanState({ enabled: true, trialEndsAt: '2026-12-29T00:00:00Z', now });
  assert.deepEqual([trial.active, trial.via, trial.trial_days_left], [true, 'trial', 7]);
  const paid = clubPlanState({ enabled: true, paid: true, sub: { starts_at: 'a', ends_at: 'b', amount: '90000.00', billing_period: 'monthly' }, trialEndsAt: '2026-12-29T00:00:00Z', now });
  assert.deepEqual([paid.via, paid.plan_ends_at, paid.plan_amount, paid.plan_billing], ['plan', 'b', 90000, 'monthly']);
  const off = clubPlanState({ enabled: true, trialEndsAt: '2026-12-01T00:00:00Z', requestedAt: 'r', now });
  assert.deepEqual([off.active, off.via, off.trial_days_left, off.requested_at], [false, null, null, 'r']);
});

test('clubPlanBlock', () => {
  assert.equal(clubPlanBlock({ is_owner: false, perms: ['caja'] }, { enabled: false }), null);
  assert.equal(clubPlanBlock({ is_owner: false, perms: ['caja'], club_plan: true }, { enabled: true }), null);
  assert.match(clubPlanBlock({ is_owner: false, perms: ['caja'] }, { enabled: true }).error, /encargados/);
  assert.equal(clubPlanBlock({ is_owner: true }, { enabled: true }), null);
  assert.equal(clubPlanBlock({ is_owner: true }, { enabled: true, needsPlan: true }).code, 'club_plan');
});

test('parsePlanRequest', () => {
  assert.deepEqual(parsePlanRequest({ phone: ' +54 9 11 1234-5678 <b>', note: '  hola ', club_name: ' Bela ' }), { phone: '+54 9 11 1234-5678', note: 'hola', club_name: 'Bela', locality: null });
  assert.deepEqual(parsePlanRequest({}), { phone: null, note: null, club_name: null, locality: null });
});

test('parseClubGrant', () => {
  const g = parseClubGrant({ billing_period: 'monthly', starts_at: '2026-12-01', amount: 90000 }, now).grant;
  assert.equal(g.starts_at, '2026-12-01T03:00:00.000Z');
  assert.equal(g.ends_at, '2027-01-01T03:00:00.000Z');
  assert.equal(parseClubGrant({ billing_period: 'annual', starts_at: '2026-02-28', amount: 900000 }, now).grant.ends_at, '2027-02-28T03:00:00.000Z');
  assert.equal(parseClubGrant({ billing_period: 'monthly', starts_at: '2026-01-31', amount: 1 }, Date.parse('2026-02-10T00:00:00Z')).grant.ends_at, '2026-02-28T03:00:00.000Z');
  assert.match(parseClubGrant({ billing_period: 'monthly', starts_at: '2026-12-30', amount: 1 }, now).error, /futura/);
  assert.match(parseClubGrant({ billing_period: 'monthly', starts_at: '2026-10-01', amount: 1 }, now).error, /ya terminó/);
  assert.match(parseClubGrant({ billing_period: 'weekly', starts_at: '2026-12-01', amount: 1 }, now).error, /mensual/);
  assert.match(parseClubGrant({ billing_period: 'monthly', starts_at: '2026-12-01', amount: 0 }, now).error, /monto/);
});
