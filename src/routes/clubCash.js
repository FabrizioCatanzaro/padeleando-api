import { Router } from 'express';
import { getDb, withTransaction } from '../db.js';
import { uid } from '../uid.js';
import { requireAuth } from '../middleware/auth.js';
import { requireClubCash, requireClubCashWrite } from '../middleware/access.js';
import { parseOpen, parseMovement, expectedByMethod, closeSummary, parseClientId, parseQueuedAt } from '../lib/cashRegister.js';
import { loadShop } from './clubShop.js';
import { parseSale } from '../lib/clubSales.js';
import { kitchenFlags } from '../lib/courtTabs.js';
import { splitAccount } from '../lib/clubCustomers.js';
import { chargeCustomer, customersQuery, shapeCustomer } from './clubCustomers.js';
import { openTabsQuery, shapeTab, ensureCourtTabs } from './clubBar.js';

const router = Router();
const money = (v) => (v == null ? null : Number(v));

function cashQueries(sql, clubId) {
  return Promise.all([
    sql`
      SELECT r.id, r.name, r.is_main, r.opening_float,
             s.id AS session_id, s.opened_at, s.opening_float AS session_float, u.name AS opened_by_name,
             (SELECT p.next_float FROM club_cash_sessions p
              WHERE p.register_id = r.id AND p.closed_at IS NOT NULL ORDER BY p.closed_at DESC LIMIT 1) AS last_next_float
      FROM club_registers r
      LEFT JOIN club_cash_sessions s ON s.register_id = r.id AND s.closed_at IS NULL
      LEFT JOIN users u ON u.id = s.opened_by
      WHERE r.club_id = ${clubId} AND r.active
      ORDER BY r.sort_order, r.created_at
    `,
    sql`SELECT id, kind, name, active FROM club_payment_methods WHERE club_id = ${clubId} ORDER BY sort_order, created_at`,
    sql`
      SELECT m.id, m.session_id, m.kind, m.method_id, m.amount, m.reason, m.note, m.ref_type, m.created_at, u.name AS created_by_name
      FROM club_cash_movements m
      JOIN club_cash_sessions s ON s.id = m.session_id AND s.closed_at IS NULL
      LEFT JOIN users u ON u.id = m.created_by
      WHERE m.club_id = ${clubId}
      ORDER BY m.created_at DESC
      LIMIT 1000
    `,
    sql`
      SELECT id, name, stock_qty, stock_min FROM club_products
      WHERE club_id = ${clubId} AND active AND track_stock AND (stock_qty <= 0 OR (stock_min IS NOT NULL AND stock_qty < stock_min))
      ORDER BY stock_qty, lower(name) LIMIT 6
    `,
    openTabsQuery(sql, clubId),
    sql`
      SELECT m.id, m.session_id, m.amount, m.note, m.ref_type, m.created_at, c.name AS customer_name, u.name AS created_by_name
      FROM club_customer_moves m
      JOIN club_cash_sessions s ON s.id = m.session_id AND s.closed_at IS NULL
      JOIN club_customers c ON c.id = m.customer_id
      LEFT JOIN users u ON u.id = m.created_by
      WHERE m.club_id = ${clubId} AND m.kind = 'charge'
      ORDER BY m.created_at DESC LIMIT 300
    `,
    customersQuery(sql, clubId),
  ]);
}

/** Cajas del club con su turno abierto, lo esperado por medio y los movimientos del turno. */
export async function loadCash(sql, clubId) {
  let rows = await cashQueries(sql, clubId);
  if (!rows[0].length) {
    await loadShop(sql, clubId);
    rows = await cashQueries(sql, clubId);
  }
  const [registers, methods, movements, lowStock, tabs, charges, customers] = rows;
  const mv = movements.map((m) => ({ ...m, amount: money(m.amount) }));
  return {
    registers: registers.map((r) => {
      const own = r.session_id ? mv.filter((m) => m.session_id === r.session_id) : [];
      return {
        id: r.id, name: r.name, is_main: r.is_main,
        suggested_float: money(r.last_next_float ?? r.opening_float),
        session: r.session_id ? {
          id: r.session_id, opened_at: r.opened_at, opened_by_name: r.opened_by_name, opening_float: money(r.session_float),
          expected: expectedByMethod(own), movements: own,
          account: charges.filter((c) => c.session_id === r.session_id).map((c) => ({ ...c, amount: money(c.amount) })),
        } : null,
      };
    }),
    payment_methods: methods,
    low_stock: lowStock,
    open_tabs: tabs.map(shapeTab),
    customers: customers.map(shapeCustomer),
  };
}

router.get('/clubs/:id/cash', requireAuth, requireClubCash, async (req, res, next) => {
  try {
    const sql = getDb();
    await ensureCourtTabs(sql, req.params.id);
    res.json(await loadCash(sql, req.params.id));
  } catch (err) { next(err); }
});

// POST /api/clubs/:id/cash/open: abre un turno con su fondo en efectivo
router.post('/clubs/:id/cash/open', requireAuth, requireClubCashWrite, async (req, res, next) => {
  try {
    const { opening_float, error } = parseOpen(req.body);
    if (error) return res.status(400).json({ error });
    const sql = getDb();
    const clubId = req.params.id;
    const [opened] = await sql`
      WITH reg AS (SELECT id FROM club_registers WHERE id = ${req.body?.register_id ?? null} AND club_id = ${clubId} AND active),
      cash AS (SELECT id FROM club_payment_methods WHERE club_id = ${clubId} AND kind = 'cash'),
      s AS (
        INSERT INTO club_cash_sessions (id, club_id, register_id, opened_by, opening_float)
        SELECT ${uid()}, ${clubId}, reg.id, ${req.user.id}, ${opening_float} FROM reg
        ON CONFLICT DO NOTHING
        RETURNING id
      )
      INSERT INTO club_cash_movements (id, club_id, session_id, kind, method_id, amount, created_by)
      SELECT ${uid()}, ${clubId}, s.id, 'opening', cash.id, ${opening_float}, ${req.user.id} FROM s, cash
      RETURNING session_id
    `;
    if (!opened) return res.status(409).json({ error: 'Esa caja ya está abierta o no existe' });
    res.status(201).json(await loadCash(sql, clubId));
  } catch (err) { next(err); }
});

// POST /api/clubs/:id/cash/movements: ingreso o egreso a mano en un turno abierto
router.post('/clubs/:id/cash/movements', requireAuth, requireClubCashWrite, async (req, res, next) => {
  try {
    const sql = getDb();
    const clubId = req.params.id;
    const methods = await sql`SELECT id FROM club_payment_methods WHERE club_id = ${clubId} AND active AND kind <> 'account'`;
    const { movement: m, error } = parseMovement(req.body, { methodIds: methods.map((x) => x.id) });
    if (error) return res.status(400).json({ error });
    const clientId = parseClientId(req.body?.client_id);
    const queuedAt = parseQueuedAt(req.body?.queued_at);
    const [row] = await sql`
      INSERT INTO club_cash_movements (id, club_id, session_id, kind, method_id, amount, reason, note, created_by, client_id, created_at)
      SELECT ${uid()}, ${clubId}, s.id, ${m.kind}, ${m.method_id}, ${m.amount}, ${m.reason}, ${m.note}, ${req.user.id}, ${clientId},
             GREATEST(s.opened_at, COALESCE(${queuedAt}::timestamptz, NOW()))
      FROM club_cash_sessions s
      WHERE s.id = ${req.body?.session_id ?? null} AND s.club_id = ${clubId} AND s.closed_at IS NULL
      ON CONFLICT (club_id, client_id) WHERE client_id IS NOT NULL DO NOTHING
      RETURNING id
    `;
    if (!row) {
      const [dup] = clientId ? await sql`SELECT 1 FROM club_cash_movements WHERE club_id = ${clubId} AND client_id = ${clientId}` : [];
      if (!dup) return res.status(409).json({ error: 'La caja está cerrada' });
      return res.json({ ...(await loadCash(sql, clubId)), duplicate: true });
    }
    res.status(201).json(await loadCash(sql, clubId));
  } catch (err) { next(err); }
});

// POST /api/clubs/:id/cash/sessions/:sessionId/close: arqueo por medio y cierre
router.post('/clubs/:id/cash/sessions/:sessionId/close', requireAuth, requireClubCash, async (req, res, next) => {
  try {
    const sql = getDb();
    const clubId = req.params.id;
    const sessionId = req.params.sessionId;
    const [[session], movements, methods] = await Promise.all([
      sql`SELECT id FROM club_cash_sessions WHERE id = ${sessionId} AND club_id = ${clubId} AND closed_at IS NULL`,
      sql`SELECT kind, method_id, amount FROM club_cash_movements WHERE session_id = ${sessionId}`,
      sql`SELECT id, kind, active FROM club_payment_methods WHERE club_id = ${clubId} ORDER BY sort_order, created_at`,
    ]);
    if (!session) return res.status(409).json({ error: 'La caja ya está cerrada' });
    const used = new Set(movements.map((m) => m.method_id));
    const methodIds = methods.filter((m) => m.kind !== 'account' && (m.active || used.has(m.id))).map((m) => m.id);
    const cashId = methods.find((m) => m.kind === 'cash')?.id;
    const sum = closeSummary({
      expected: expectedByMethod(movements), counted: req.body?.counted, methodIds,
      cashMethodId: cashId, nextFloat: req.body?.next_float, note: req.body?.note,
    });
    if (sum.error) return res.status(400).json({ error: sum.error });
    const [closed] = await sql`
      UPDATE club_cash_sessions SET closed_at = NOW(), closed_by = ${req.user.id},
             expected = ${JSON.stringify(sum.expected)}::jsonb, counted = ${JSON.stringify(sum.counted)}::jsonb,
             difference = ${sum.difference}, close_note = ${sum.note}, next_float = ${sum.next_float}, withdrawn = ${sum.withdrawn}
      WHERE id = ${sessionId} AND club_id = ${clubId} AND closed_at IS NULL
        AND (SELECT COUNT(*) FROM club_cash_movements WHERE session_id = ${sessionId}) = ${movements.length}
      RETURNING id
    `;
    if (!closed) return res.status(409).json({ error: 'Entró un movimiento mientras cerrabas. Revisá el arqueo.' });
    res.json({ ...(await loadCash(sql, clubId)), closed: { id: sessionId, difference: sum.difference, withdrawn: sum.withdrawn, next_float: sum.next_float } });
  } catch (err) { next(err); }
});

// POST /api/clubs/:id/cash/sales: venta de mostrador cobrada en un turno abierto
router.post('/clubs/:id/cash/sales', requireAuth, requireClubCashWrite, async (req, res, next) => {
  try {
    const sql = getDb();
    const clubId = req.params.id;
    const sessionId = req.body?.session_id ?? null;
    const clientId = parseClientId(req.body?.client_id);
    const queuedAt = parseQueuedAt(req.body?.queued_at);
    const [[session], products, extras, methods, [dup], kitchenCats, [club]] = await Promise.all([
      sql`SELECT id, register_id FROM club_cash_sessions WHERE id = ${sessionId} AND club_id = ${clubId} AND closed_at IS NULL`,
      sql`SELECT id, name, price, cost, track_stock, register_ids, active, category_id FROM club_products WHERE club_id = ${clubId}`,
      sql`SELECT id, name, price FROM club_extras WHERE club_id = ${clubId} AND active`,
      sql`SELECT id, kind FROM club_payment_methods WHERE club_id = ${clubId} AND active`,
      clientId ? sql`SELECT id, total FROM club_sales WHERE club_id = ${clubId} AND client_id = ${clientId}` : [],
      sql`SELECT id FROM club_product_categories WHERE club_id = ${clubId} AND kitchen`,
      sql`SELECT kitchen_orders FROM clubs WHERE id = ${clubId}`,
    ]);
    if (dup) return res.json({ ...(await loadCash(sql, clubId)), sale: { id: dup.id, total: Number(dup.total) }, stock: [], duplicate: true });
    if (!session) return res.status(409).json({ error: 'La caja está cerrada' });
    const productMap = new Map(products.map((p) => [p.id, p]));
    const { sale, error, code, total } = parseSale(req.body, {
      products: productMap, extras: new Map(extras.map((e) => [e.id, e])),
      methodIds: methods.map((m) => m.id), registerId: session.register_id,
    });
    if (error) return res.status(code ? 409 : 400).json({ error, code, total });
    const split = splitAccount(sale.payments, methods.filter((m) => m.kind === 'account').map((m) => m.id));
    if (split.account && !req.body.customer_id) return res.status(400).json({ error: 'Elegí a qué cliente cargarlo' });
    const kitchen = kitchenFlags(sale.items, req.body.items, { enabled: !!club?.kitchen_orders, kitchenCats: new Set(kitchenCats.map((c) => c.id)), products: productMap });

    const saleId = uid();
    let stock
    try {
    stock = await withTransaction(async (client) => {
      const open = await client.query('SELECT opened_at FROM club_cash_sessions WHERE id = $1 AND closed_at IS NULL FOR UPDATE', [session.id]);
      if (!open.rowCount) return null;
      if (split.account) {
        const ch = await chargeCustomer(client, {
          clubId, customerId: req.body.customer_id, amount: split.account, sessionId: session.id,
          refType: 'sale', refId: saleId, note: sale.summary, userId: req.user.id,
        });
        if (ch.error) return { error: ch.error };
      }
      const at = await client.query(
        `INSERT INTO club_sales (id, club_id, session_id, register_id, total, summary, created_by, client_id, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, GREATEST($9::timestamptz, COALESCE($10::timestamptz, NOW())))
         RETURNING created_at`,
        [saleId, clubId, session.id, session.register_id, sale.total, sale.summary, req.user.id, clientId, open.rows[0].opened_at, queuedAt],
      );
      await client.query(
        `INSERT INTO club_sale_items (id, sale_id, club_id, product_id, name, unit_price, unit_cost, qty, extras, removals, note, line_total, unlisted, sort_order, kitchen)
         SELECT x.id, $1, $2, x.product_id, x.name, x.unit_price, x.unit_cost, x.qty, x.extras, x.removals, x.note, x.line_total, x.unlisted, x.sort_order, x.kitchen
         FROM jsonb_to_recordset($3::jsonb) AS x(id text, product_id text, name text, unit_price numeric, unit_cost numeric, qty int, extras jsonb, removals jsonb, note text, line_total numeric, unlisted boolean, sort_order int, kitchen text)`,
        [saleId, clubId, JSON.stringify(sale.items.map((i, n) => ({ ...i, id: uid(), sort_order: n, kitchen: kitchen[n] })))],
      );
      await client.query(
        `INSERT INTO club_cash_movements (id, club_id, session_id, kind, method_id, amount, note, ref_type, ref_id, created_by, created_at)
         SELECT x.id, $1, $2, 'sale', x.method_id, x.amount, $3, 'sale', $4, $5, $7
         FROM jsonb_to_recordset($6::jsonb) AS x(id text, method_id text, amount numeric)`,
        [clubId, session.id, sale.summary, saleId, req.user.id, JSON.stringify(split.cash.map((p) => ({ ...p, id: uid() }))), at.rows[0].created_at],
      );
      if (!sale.stock.length) return [];
      const r = await client.query(
        `UPDATE club_products p SET stock_qty = p.stock_qty - x.qty, updated_at = NOW()
         FROM jsonb_to_recordset($2::jsonb) AS x(id text, qty int)
         WHERE p.id = x.id AND p.club_id = $1
         RETURNING p.id, p.stock_qty`,
        [clubId, JSON.stringify(sale.stock.map(([id, qty]) => ({ id, qty })))],
      );
      return r.rows;
    });
    } catch (err) {
      if (err.code !== '23505' || !clientId) throw err;
      return res.json({ ...(await loadCash(sql, clubId)), sale: { id: null, total: sale.total }, stock: [], duplicate: true });
    }
    if (!stock) return res.status(409).json({ error: 'La caja se cerró mientras cobrabas' });
    if (stock.error) return res.status(409).json({ error: stock.error });
    res.status(201).json({ ...(await loadCash(sql, clubId)), sale: { id: saleId, total: sale.total }, stock });
  } catch (err) { next(err); }
});

// GET /api/clubs/:id/cash/history?register=&before=: cierres anteriores, de a 20
router.get('/clubs/:id/cash/history', requireAuth, requireClubCash, async (req, res, next) => {
  try {
    const sql = getDb();
    const register = typeof req.query.register === 'string' ? req.query.register : null;
    const before = typeof req.query.before === 'string' && !Number.isNaN(Date.parse(req.query.before)) ? req.query.before : null;
    const rows = await sql`
      SELECT s.id, s.register_id, r.name AS register_name, s.opened_at, s.closed_at, s.opening_float,
             s.expected, s.counted, s.difference, s.close_note, s.next_float, s.withdrawn,
             uo.name AS opened_by_name, uc.name AS closed_by_name,
             (SELECT COUNT(*)::int FROM club_cash_movements m WHERE m.session_id = s.id) AS movements
      FROM club_cash_sessions s
      JOIN club_registers r ON r.id = s.register_id
      LEFT JOIN users uo ON uo.id = s.opened_by
      LEFT JOIN users uc ON uc.id = s.closed_by
      WHERE s.club_id = ${req.params.id} AND s.closed_at IS NOT NULL
        AND (${register}::text IS NULL OR s.register_id = ${register})
        AND (${before}::timestamptz IS NULL OR s.closed_at < ${before}::timestamptz)
      ORDER BY s.closed_at DESC
      LIMIT 20
    `;
    res.json(rows.map((r) => ({ ...r, opening_float: money(r.opening_float), difference: money(r.difference), next_float: money(r.next_float), withdrawn: money(r.withdrawn) })));
  } catch (err) { next(err); }
});

export default router;
