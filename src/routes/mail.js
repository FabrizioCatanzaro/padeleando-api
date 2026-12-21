import { Router } from 'express';
import { getDb } from '../db.js';
import { readUnsubscribe } from '../lib/mailUnsubscribe.js';

const router = Router();

async function unsubscribe(token) {
  const data = readUnsubscribe(token);
  if (!data) return null;
  const sql = getDb();
  if (data.column === 'mail_bookings') await sql`UPDATE users SET mail_bookings = false WHERE id = ${data.userId}`;
  else await sql`UPDATE users SET mail_reminders = false WHERE id = ${data.userId}`;
  return data;
}

// GET desde el link del mail: apaga y lleva a la confirmación en la web
router.get('/unsubscribe', async (req, res, next) => {
  try {
    const data = await unsubscribe(req.query.t);
    const front = process.env.FRONTEND_URL ?? '';
    res.redirect(302, data ? `${front}/mails/baja?tipo=${data.kind}` : `${front}/mails/baja?error=1`);
  } catch (err) { next(err); }
});

// POST de un clic (List-Unsubscribe-Post) que mandan Gmail y otros clientes
router.post('/unsubscribe', async (req, res, next) => {
  try {
    const data = await unsubscribe(req.query.t);
    res.status(data ? 200 : 400).end();
  } catch (err) { next(err); }
});

export default router;
