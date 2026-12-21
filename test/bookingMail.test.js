import { test } from 'node:test';
import assert from 'node:assert/strict';
import { whenText, payText, cancelNote, bookingMailContent, agendaContent } from '../src/lib/bookingMail.js';

const G = { club: 'Bela Padel', court: 'Cancha 3', date: '2026-12-26', start: '10:00', end: '11:00', total: 40000, pay_mode: 'club', status: 'pending', guest: 'Lucía P.' };

test('cuándo y cómo paga', () => {
  assert.equal(whenText(G), 'Sáb 26/12 · 10:00 a 11:00 · Cancha 3');
  assert.equal(payText(G), 'Pagás $40.000 en el club');
  assert.equal(payText({ ...G, pay_mode: 'deposit', amount_paid: 12000, balance_amount: 28000 }), 'Seña pagada $12.000 · pagás $28.000 en el club');
  assert.equal(payText({ ...G, pay_mode: 'full', amount_paid: 40000 }), 'Pagado por la app $40.000');
});

test('plazo de cancelación en hora argentina', () => {
  const g = { ...G, amount_paid: 40000, cancel_until: '2026-12-25T13:00:00.000Z' };
  assert.equal(cancelNote(g, new Date('2026-12-24T12:00:00Z')), 'Cancelás con reintegro total hasta el vie 25/12 a las 10:00.');
  assert.equal(cancelNote(g, new Date('2026-12-25T14:00:00Z')), 'Ya pasó el plazo para cancelar con reintegro.');
  assert.equal(cancelNote(G), null);
});

test('cada evento tiene su asunto y destinatario', () => {
  assert.equal(bookingMailContent('requested', G).to, 'player');
  assert.equal(bookingMailContent('confirmed', G).subject, 'Turno confirmado en Bela Padel');
  assert.match(bookingMailContent('rejected', { ...G, reason: 'Lluvia' }).intro, /Lluvia/);
  assert.match(bookingMailContent('cancelled_club', { ...G, refund_amount: 40000, refund_status: 'refunded' }).detail, /Te devolvemos \$40\.000/);
  assert.equal(bookingMailContent('cancelled_player', { ...G, amount_paid: 12000 }).detail, 'Ya había pasado el plazo: el club conserva lo pagado.');
  assert.equal(bookingMailContent('club_new', G).subject, 'Lucía P. pidió un turno');
  assert.equal(bookingMailContent('club_new', { ...G, status: 'confirmed' }).subject, 'Lucía P. reservó un turno');
  assert.equal(bookingMailContent('club_cancelled', { ...G, kept: 12000 }).detail, 'El club conserva $12.000.');
  assert.equal(bookingMailContent('otro', G), null);
});

test('agenda ordenada por hora y cancha', () => {
  const a = agendaContent('Bela', '2026-12-22', [
    { start: '20:00', court: 'Cancha 2', who: 'B' }, { start: '19:00', court: 'Cancha 1', who: 'A' },
  ], 'u');
  assert.equal(a.subject, 'Agenda de mañana en Bela: 2 turnos');
  assert.equal(a.title, 'Mañana, martes 22/12');
  assert.deepEqual(a.items.map((i) => i.who), ['A', 'B']);
});

test('link de baja firmado: solo apaga el tipo pedido', async () => {
  process.env.JWT_SECRET = 'test-secret';
  process.env.API_PUBLIC_URL = 'https://api.test';
  const { unsubscribeUrl, readUnsubscribe } = await import('../src/lib/mailUnsubscribe.js');
  const url = unsubscribeUrl('u1', 'reminders');
  assert.match(url, /^https:\/\/api\.test\/api\/mail\/unsubscribe\?t=/);
  const t = decodeURIComponent(url.split('t=')[1]);
  assert.deepEqual(readUnsubscribe(t), { userId: 'u1', kind: 'reminders', column: 'mail_reminders' });
  assert.equal(readUnsubscribe('basura'), null);
  assert.equal(unsubscribeUrl('u1', 'otro'), null);
});
