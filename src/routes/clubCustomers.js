import { Router } from 'express';
import { getDb, withTransaction } from '../db.js';
import { uid } from '../uid.js';
import { requireAuth } from '../middleware/auth.js';
import { requireClubCash, requireClubCashWrite } from '../middleware/access.js';
import { accountChargeError, customerBalance, parseCustomer, parseCustomerPayment } from '../lib/clubCustomers.js';

const router = Router();
const money = (v) => (v == null ? null : Number(v));

/** Clientes activos con su saldo, para elegir a quién cargar una venta o una cuenta. */
export const customersQuery = (sql, clubId) => sql`
  SELECT c.id, c.name, c.credit_limit,
         COALESCE(SUM(m.amount) FILTER (WHERE m.kind = 'charge'), 0) - COALESCE(SUM(m.amount) FILTER (WHERE m.kind = 'payment'), 0) AS balance
  FROM club_customers c LEFT JOIN club_customer_moves m ON m.customer_id = c.id
  WHERE c.club_id = ${clubId} AND c.active
  GROUP BY c.id ORDER BY lower(c.name)
`;
export const shapeCustomer = (c) => ({ id: c.id, name: c.name, credit_limit: money(c.credit_limit), balance: Math.max(0, money(c.balance) ?? 0) });

/** Dentro de una transacción: bloquea al cliente, valida el límite y carga el monto a su cuenta. */
export async function chargeCustomer(client, { clubId, customerId, amount, sessionId, refType, refId, note, label = null, clientId = null, userId }) {
  const c = await client.query(
    `SELECT c.id, c.name, c.active, c.credit_limit,
            COALESCE((SELECT SUM(CASE WHEN kind = 'charge' THEN amount ELSE -amount END) FROM club_customer_moves WHERE customer_id = c.id), 0) AS balance
     FROM club_customers c WHERE c.id = $1 AND c.club_id = $2 FOR UPDATE`,
    [customerId ?? null, clubId],
  );
  const error = accountChargeError(c.rows[0], amount);
  if (error) return { error };
  await client.query(
    `INSERT INTO club_customer_moves (id, club_id, customer_id, kind, amount, session_id, ref_type, ref_id, note, label, client_id, created_by)
     VALUES ($1, $2, $3, 'charge', $4, $5, $6, $7, $8, $9, $10, $11)`,
    [uid(), clubId, customerId, amount, sessionId, refType, refId, note, label, clientId, userId],
  );
  return { customer: c.rows[0].name };
}

async function loadCustomers(sql, clubId) {
  const [customers, registers, methods] = await Promise.all([
    sql`
      SELECT c.id, c.name, c.phone, c.note, c.credit_limit, c.active,
             COALESCE((SELECT SUM(amount) FROM club_customer_moves WHERE customer_id = c.id AND kind = 'charge'), 0) AS charged,
             COALESCE((SELECT SUM(amount) FROM club_customer_moves WHERE customer_id = c.id AND kind = 'payment'), 0) AS paid,
             (SELECT MAX(created_at) FROM club_customer_moves WHERE customer_id = c.id) AS last_move
      FROM club_customers c WHERE c.club_id = ${clubId}
      ORDER BY c.active DESC, lower(c.name)
    `,
    sql`
      SELECT r.id, r.name, r.is_main, s.id AS session_id
      FROM club_registers r LEFT JOIN club_cash_sessions s ON s.register_id = r.id AND s.closed_at IS NULL
      WHERE r.club_id = ${clubId} AND r.active ORDER BY r.sort_order, r.created_at
    `,
    sql`SELECT id, kind, name, active FROM club_payment_methods WHERE club_id = ${clubId} AND (active OR kind = 'account') ORDER BY sort_order, created_at`,
  ]);
  const shaped = customers.map(({ charged, paid, ...c }) => ({ ...c, credit_limit: money(c.credit_limit), balance: customerBalance(charged, paid) }));
  const account = methods.find((m) => m.kind === 'account');
  return {
    customers: shaped,
    owed: shaped.reduce((a, c) => a + c.balance, 0),
    account_enabled: !!account?.active,
    registers,
    payment_methods: methods.filter((m) => m.active && m.kind !== 'account').map(({ active, ...m }) => m),
  };
}

router.get('/clubs/:id/customers', requireAuth, requireClubCash, async (req, res, next) => {
  try { res.json(await loadCustomers(getDb(), req.params.id)); } catch (err) { next(err); }
});

// GET /api/clubs/:id/customers/:cid/moves: lo cargado y lo pagado, lo último primero
router.get('/clubs/:id/customers/:cid/moves', requireAuth, requireClubCash, async (req, res, next) => {
  try {
    const sql = getDb();
    const rows = await sql`
      SELECT m.id, m.kind, m.amount, m.ref_type, m.note, m.created_at, u.name AS by_name, r.name AS register_name, pm.name AS method_name
      FROM club_customer_moves m
      LEFT JOIN users u ON u.id = m.created_by
      LEFT JOIN club_cash_movements cm ON cm.id = m.movement_id
      LEFT JOIN club_cash_sessions cs ON cs.id = COALESCE(cm.session_id, m.session_id)
      LEFT JOIN club_registers r ON r.id = cs.register_id
      LEFT JOIN club_payment_methods pm ON pm.id = cm.method_id
      WHERE m.club_id = ${req.params.id} AND m.customer_id = ${req.params.cid}
      ORDER BY m.created_at DESC LIMIT 60
    `;
    res.json(rows.map((r) => ({ ...r, amount: money(r.amount) })));
  } catch (err) { next(err); }
});

router.post('/clubs/:id/customers', requireAuth, requireClubCashWrite, async (req, res, next) => {
  try {
    const sql = getDb();
    const { customer, error } = parseCustomer(req.body);
    if (error) return res.status(400).json({ error });
    const id = uid();
    const [row] = await sql`
      INSERT INTO club_customers (id, club_id, name, phone, note, credit_limit, created_by)
      VALUES (${id}, ${req.params.id}, ${customer.name}, ${customer.phone}, ${customer.note}, ${customer.credit_limit}, ${req.user.id})
      ON CONFLICT DO NOTHING RETURNING id
    `;
    if (!row) return res.status(409).json({ error: `Ya tenés un cliente llamado ${customer.name}` });
    res.status(201).json({ ...(await loadCustomers(sql, req.params.id)), customer_id: id });
  } catch (err) { next(err); }
});

router.put('/clubs/:id/customers/:cid', requireAuth, requireClubCashWrite, async (req, res, next) => {
  try {
    const sql = getDb();
    const { customer, error } = parseCustomer(req.body);
    if (error) return res.status(400).json({ error });
    try {
      const [row] = await sql`
        UPDATE club_customers SET name = ${customer.name}, phone = ${customer.phone}, note = ${customer.note},
               credit_limit = ${customer.credit_limit}, active = ${req.body?.active !== false}
        WHERE id = ${req.params.cid} AND club_id = ${req.params.id} RETURNING id
      `;
      if (!row) return res.status(404).json({ error: 'Cliente no encontrado' });
    } catch (e) {
      if (e.code === '23505') return res.status(409).json({ error: `Ya tenés un cliente llamado ${customer.name}` });
      throw e;
    }
    res.json(await loadCustomers(sql, req.params.id));
  } catch (err) { next(err); }
});

// POST /api/clubs/:id/customers/:cid/payments: el cliente paga lo que debe, a una caja abierta o por fuera
router.post('/clubs/:id/customers/:cid/payments', requireAuth, requireClubCashWrite, async (req, res, next) => {
  try {
    const sql = getDb();
    const { id: clubId, cid } = req.params;
    const methods = await sql`SELECT id FROM club_payment_methods WHERE club_id = ${clubId} AND active AND kind <> 'account'`;
    const result = await withTransaction(async (client) => {
      const c = await client.query(
        `SELECT c.name, COALESCE((SELECT SUM(CASE WHEN kind = 'charge' THEN amount ELSE -amount END) FROM club_customer_moves WHERE customer_id = c.id), 0) AS balance
         FROM club_customers c WHERE c.id = $1 AND c.club_id = $2 FOR UPDATE`,
        [cid, clubId],
      );
      if (!c.rowCount) return { status: 404, error: 'Cliente no encontrado' };
      const { payment, error } = parseCustomerPayment(req.body, { balance: Math.max(0, Number(c.rows[0].balance)), methodIds: methods.map((m) => m.id) });
      if (error) return { status: 400, error };
      let movementId = null;
      if (payment.session_id) {
        const open = await client.query('SELECT 1 FROM club_cash_sessions WHERE id = $1 AND club_id = $2 AND closed_at IS NULL FOR UPDATE', [payment.session_id, clubId]);
        if (!open.rowCount) return { status: 409, error: 'Esa caja está cerrada' };
        movementId = uid();
        await client.query(
          `INSERT INTO club_cash_movements (id, club_id, session_id, kind, method_id, amount, reason, note, ref_type, ref_id, created_by)
           VALUES ($1, $2, $3, 'in', $4, $5, 'cuenta', $6, 'customer', $7, $8)`,
          [movementId, clubId, payment.session_id, payment.method_id, payment.amount, `${c.rows[0].name}${payment.note ? ` · ${payment.note}` : ''}`, cid, req.user.id],
        );
      }
      await client.query(
        `INSERT INTO club_customer_moves (id, club_id, customer_id, kind, amount, session_id, movement_id, note, created_by)
         VALUES ($1, $2, $3, 'payment', $4, $5, $6, $7, $8)`,
        [uid(), clubId, cid, payment.amount, payment.session_id, movementId, payment.note, req.user.id],
      );
      return {};
    });
    if (result.error) return res.status(result.status).json({ error: result.error });
    res.status(201).json(await loadCustomers(sql, clubId));
  } catch (err) { next(err); }
});

export default router;
