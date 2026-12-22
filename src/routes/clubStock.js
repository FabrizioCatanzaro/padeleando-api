import { Router } from 'express';
import { getDb, withTransaction } from '../db.js';
import { uid } from '../uid.js';
import { requireAuth } from '../middleware/auth.js';
import { requireClubCatalog, requireClubStockRead } from '../middleware/access.js';
import { parseAdjust, parsePurchase, parseSupplier, parseSupplierPayment, supplierBalance } from '../lib/clubPurchases.js';
import { arNow } from '../lib/friendlies.js';

const router = Router();
const money = (v) => (v == null ? null : Number(v));

/** Proveedores con su saldo, las últimas compras y las cajas abiertas para pagar. */
async function loadStock(sql, clubId) {
  const [suppliers, purchases, registers, methods] = await Promise.all([
    sql`
      SELECT s.id, s.name, s.contact, s.note, s.active,
             COALESCE((SELECT SUM(p.total) FROM club_purchases p WHERE p.supplier_id = s.id AND p.on_credit), 0) AS debt,
             COALESCE((SELECT SUM(x.amount) FROM club_supplier_payments x WHERE x.supplier_id = s.id), 0) AS paid,
             (SELECT MAX(p.date) FROM club_purchases p WHERE p.supplier_id = s.id) AS last_purchase
      FROM club_suppliers s WHERE s.club_id = ${clubId}
      ORDER BY s.active DESC, lower(s.name)
    `,
    sql`
      SELECT p.id, p.supplier_id, s.name AS supplier_name, p.date, p.total, p.units, p.on_credit, p.note, p.created_at,
             u.name AS created_by_name, r.name AS register_name, pm.name AS method_name,
             (SELECT COUNT(*)::int FROM club_purchase_items i WHERE i.purchase_id = p.id) AS items
      FROM club_purchases p
      LEFT JOIN club_suppliers s ON s.id = p.supplier_id
      LEFT JOIN users u ON u.id = p.created_by
      LEFT JOIN club_cash_movements m ON m.id = p.movement_id
      LEFT JOIN club_cash_sessions cs ON cs.id = m.session_id
      LEFT JOIN club_registers r ON r.id = cs.register_id
      LEFT JOIN club_payment_methods pm ON pm.id = m.method_id
      WHERE p.club_id = ${clubId}
      ORDER BY p.date DESC, p.created_at DESC LIMIT 50
    `,
    sql`
      SELECT r.id, r.name, r.is_main, s.id AS session_id
      FROM club_registers r LEFT JOIN club_cash_sessions s ON s.register_id = r.id AND s.closed_at IS NULL
      WHERE r.club_id = ${clubId} AND r.active ORDER BY r.sort_order, r.created_at
    `,
    sql`SELECT id, kind, name FROM club_payment_methods WHERE club_id = ${clubId} AND active AND kind <> 'account' ORDER BY sort_order, created_at`,
  ]);
  const shaped = suppliers.map(({ debt, paid, ...s }) => ({ ...s, balance: supplierBalance(debt, paid) }));
  return {
    suppliers: shaped,
    owed: shaped.reduce((a, s) => a + s.balance, 0),
    purchases: purchases.map((p) => ({ ...p, total: money(p.total) })),
    registers, payment_methods: methods,
  };
}

router.get('/clubs/:id/stock', requireAuth, requireClubStockRead, async (req, res, next) => {
  try { res.json(await loadStock(getDb(), req.params.id)); } catch (err) { next(err); }
});

// GET /api/clubs/:id/suppliers/:sid/ledger: compras y pagos de un proveedor, lo último primero
router.get('/clubs/:id/suppliers/:sid/ledger', requireAuth, requireClubStockRead, async (req, res, next) => {
  try {
    const sql = getDb();
    const { id, sid } = req.params;
    const rows = await sql`
      SELECT * FROM (
        SELECT 'purchase' AS kind, p.id, p.total AS amount, p.on_credit, p.units, p.created_at, p.date::text AS date,
               u.name AS by_name, r.name AS register_name, pm.name AS method_name
        FROM club_purchases p
        LEFT JOIN users u ON u.id = p.created_by
        LEFT JOIN club_cash_movements m ON m.id = p.movement_id
        LEFT JOIN club_cash_sessions cs ON cs.id = m.session_id
        LEFT JOIN club_registers r ON r.id = cs.register_id
        LEFT JOIN club_payment_methods pm ON pm.id = m.method_id
        WHERE p.club_id = ${id} AND p.supplier_id = ${sid}
        UNION ALL
        SELECT 'payment', x.id, x.amount, NULL, NULL, x.created_at,
               to_char(x.created_at AT TIME ZONE 'America/Argentina/Buenos_Aires', 'YYYY-MM-DD'),
               u.name, r.name, pm.name
        FROM club_supplier_payments x
        LEFT JOIN users u ON u.id = x.created_by
        LEFT JOIN club_cash_movements m ON m.id = x.movement_id
        LEFT JOIN club_cash_sessions cs ON cs.id = m.session_id
        LEFT JOIN club_registers r ON r.id = cs.register_id
        LEFT JOIN club_payment_methods pm ON pm.id = m.method_id
        WHERE x.club_id = ${id} AND x.supplier_id = ${sid}
      ) l ORDER BY date DESC, created_at DESC LIMIT 40
    `;
    res.json(rows.map((r) => ({ ...r, amount: money(r.amount) })));
  } catch (err) { next(err); }
});

// POST /api/clubs/:id/products/:productId/adjust: ajuste manual con motivo
router.post('/clubs/:id/products/:productId/adjust', requireAuth, requireClubCatalog, async (req, res, next) => {
  try {
    const clubId = req.params.id;
    const result = await withTransaction(async (client) => {
      const r = await client.query('SELECT stock_qty, track_stock FROM club_products WHERE id = $1 AND club_id = $2 FOR UPDATE', [req.params.productId, clubId]);
      const p = r.rows[0];
      if (!p) return { status: 404, error: 'Producto no encontrado' };
      if (!p.track_stock) return { status: 400, error: 'Este producto no controla stock' };
      const { adjust, error } = parseAdjust(req.body, { stock: p.stock_qty });
      if (error) return { status: 400, error };
      await client.query('UPDATE club_products SET stock_qty = $2, updated_at = NOW() WHERE id = $1', [req.params.productId, adjust.after]);
      await client.query(
        'INSERT INTO club_stock_moves (id, club_id, product_id, delta, qty_after, reason, note, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)',
        [uid(), clubId, req.params.productId, adjust.delta, adjust.after, adjust.reason, adjust.note, req.user.id],
      );
      return { product: { id: req.params.productId, stock_qty: adjust.after } };
    });
    if (result.error) return res.status(result.status).json({ error: result.error });
    res.json(result);
  } catch (err) { next(err); }
});

// POST /api/clubs/:id/suppliers: alta; PUT .../:sid edita o archiva
router.post('/clubs/:id/suppliers', requireAuth, requireClubCatalog, async (req, res, next) => {
  try {
    const sql = getDb();
    const { supplier, error } = parseSupplier(req.body);
    if (error) return res.status(400).json({ error });
    const id = uid();
    const [row] = await sql`
      INSERT INTO club_suppliers (id, club_id, name, contact, note, created_by)
      VALUES (${id}, ${req.params.id}, ${supplier.name}, ${supplier.contact}, ${supplier.note}, ${req.user.id})
      ON CONFLICT DO NOTHING RETURNING id
    `;
    if (!row) return res.status(409).json({ error: `Ya tenés un proveedor llamado ${supplier.name}` });
    res.status(201).json({ ...(await loadStock(sql, req.params.id)), supplier_id: id });
  } catch (err) { next(err); }
});

router.put('/clubs/:id/suppliers/:sid', requireAuth, requireClubCatalog, async (req, res, next) => {
  try {
    const sql = getDb();
    const { supplier, error } = parseSupplier(req.body);
    if (error) return res.status(400).json({ error });
    const active = req.body?.active !== false;
    try {
      const [row] = await sql`
        UPDATE club_suppliers SET name = ${supplier.name}, contact = ${supplier.contact}, note = ${supplier.note}, active = ${active}
        WHERE id = ${req.params.sid} AND club_id = ${req.params.id} RETURNING id
      `;
      if (!row) return res.status(404).json({ error: 'Proveedor no encontrado' });
    } catch (e) {
      if (e.code === '23505') return res.status(409).json({ error: `Ya tenés un proveedor llamado ${supplier.name}` });
      throw e;
    }
    res.json(await loadStock(sql, req.params.id));
  } catch (err) { next(err); }
});

// POST /api/clubs/:id/purchases: suma stock, actualiza el costo y paga desde una caja o deja la deuda
router.post('/clubs/:id/purchases', requireAuth, requireClubCatalog, async (req, res, next) => {
  try {
    const sql = getDb();
    const clubId = req.params.id;
    const [products, suppliers, methods] = await Promise.all([
      sql`SELECT id, name, track_stock FROM club_products WHERE club_id = ${clubId} AND active`,
      sql`SELECT id, name FROM club_suppliers WHERE club_id = ${clubId} AND active`,
      sql`SELECT id FROM club_payment_methods WHERE club_id = ${clubId} AND active AND kind <> 'account'`,
    ]);
    const { purchase, error } = parsePurchase(req.body, {
      products: new Map(products.map((p) => [p.id, p])), supplierIds: suppliers.map((s) => s.id),
      methodIds: methods.map((m) => m.id), today: arNow().date,
    });
    if (error) return res.status(400).json({ error });
    const supplierName = suppliers.find((s) => s.id === purchase.supplier_id)?.name ?? null;
    const purchaseId = uid();
    const units = purchase.items.reduce((a, i) => a + i.qty, 0);
    const result = await withTransaction(async (client) => {
      let movementId = null;
      if (purchase.pay) {
        const s = await client.query('SELECT 1 FROM club_cash_sessions WHERE id = $1 AND club_id = $2 AND closed_at IS NULL FOR UPDATE', [purchase.pay.session_id, clubId]);
        if (!s.rowCount) return { status: 409, error: 'Esa caja está cerrada' };
        movementId = uid();
        await client.query(
          `INSERT INTO club_cash_movements (id, club_id, session_id, kind, method_id, amount, reason, note, ref_type, ref_id, created_by)
           VALUES ($1, $2, $3, 'out', $4, $5, 'proveedor', $6, 'purchase', $7, $8)`,
          [movementId, clubId, purchase.pay.session_id, purchase.pay.method_id, purchase.total, `Compra${supplierName ? ` · ${supplierName}` : ''}`, purchaseId, req.user.id],
        );
      }
      await client.query(
        `INSERT INTO club_purchases (id, club_id, supplier_id, date, total, units, on_credit, movement_id, note, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [purchaseId, clubId, purchase.supplier_id, purchase.date, purchase.total, units, !purchase.pay, movementId, purchase.note, req.user.id],
      );
      const rows = JSON.stringify(purchase.items.map((i) => ({ ...i, id: uid() })));
      await client.query(
        `INSERT INTO club_purchase_items (id, purchase_id, club_id, product_id, name, qty, unit_cost, line_total)
         SELECT x.id, $1, $2, x.product_id, x.name, x.qty, x.unit_cost, x.line_total
         FROM jsonb_to_recordset($3::jsonb) AS x(id text, product_id text, name text, qty int, unit_cost numeric, line_total numeric)`,
        [purchaseId, clubId, rows],
      );
      const updated = await client.query(
        `UPDATE club_products p SET cost = x.unit_cost, stock_qty = p.stock_qty + CASE WHEN p.track_stock THEN x.qty ELSE 0 END, updated_at = NOW()
         FROM jsonb_to_recordset($2::jsonb) AS x(product_id text, qty int, unit_cost numeric)
         WHERE p.id = x.product_id AND p.club_id = $1
         RETURNING p.id, p.stock_qty, p.cost, p.track_stock, x.qty`,
        [clubId, rows],
      );
      const moves = updated.rows.filter((u) => u.track_stock).map((u) => ({ id: uid(), product_id: u.id, delta: u.qty, qty_after: u.stock_qty }));
      if (moves.length) {
        await client.query(
          `INSERT INTO club_stock_moves (id, club_id, product_id, delta, qty_after, reason, ref_id, created_by)
           SELECT x.id, $1, x.product_id, x.delta, x.qty_after, 'compra', $3, $4
           FROM jsonb_to_recordset($2::jsonb) AS x(id text, product_id text, delta int, qty_after int)`,
          [clubId, JSON.stringify(moves), purchaseId, req.user.id],
        );
      }
      return { products: updated.rows.map((u) => ({ id: u.id, stock_qty: u.stock_qty, cost: money(u.cost) })) };
    });
    if (result.error) return res.status(result.status).json({ error: result.error });
    res.status(201).json({ ...(await loadStock(sql, clubId)), products: result.products, purchase_id: purchaseId });
  } catch (err) { next(err); }
});

// POST /api/clubs/:id/suppliers/:sid/payments: pago a un proveedor desde una caja abierta o por fuera
router.post('/clubs/:id/suppliers/:sid/payments', requireAuth, requireClubCatalog, async (req, res, next) => {
  try {
    const sql = getDb();
    const { id: clubId, sid } = req.params;
    const methods = await sql`SELECT id FROM club_payment_methods WHERE club_id = ${clubId} AND active AND kind <> 'account'`;
    const result = await withTransaction(async (client) => {
      const s = await client.query('SELECT name FROM club_suppliers WHERE id = $1 AND club_id = $2 FOR UPDATE', [sid, clubId]);
      if (!s.rowCount) return { status: 404, error: 'Proveedor no encontrado' };
      const b = await client.query(
        `SELECT COALESCE((SELECT SUM(total) FROM club_purchases WHERE supplier_id = $1 AND on_credit), 0) AS debt,
                COALESCE((SELECT SUM(amount) FROM club_supplier_payments WHERE supplier_id = $1), 0) AS paid`,
        [sid],
      );
      const { payment, error } = parseSupplierPayment(req.body, { balance: supplierBalance(b.rows[0].debt, b.rows[0].paid), methodIds: methods.map((m) => m.id) });
      if (error) return { status: 400, error };
      let movementId = null;
      if (payment.session_id) {
        const open = await client.query('SELECT 1 FROM club_cash_sessions WHERE id = $1 AND club_id = $2 AND closed_at IS NULL FOR UPDATE', [payment.session_id, clubId]);
        if (!open.rowCount) return { status: 409, error: 'Esa caja está cerrada' };
        movementId = uid();
        await client.query(
          `INSERT INTO club_cash_movements (id, club_id, session_id, kind, method_id, amount, reason, note, ref_type, ref_id, created_by)
           VALUES ($1, $2, $3, 'out', $4, $5, 'proveedor', $6, 'supplier', $7, $8)`,
          [movementId, clubId, payment.session_id, payment.method_id, payment.amount, `Pago a ${s.rows[0].name}${payment.note ? ` · ${payment.note}` : ''}`, sid, req.user.id],
        );
      }
      await client.query(
        'INSERT INTO club_supplier_payments (id, club_id, supplier_id, amount, movement_id, note, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7)',
        [uid(), clubId, sid, payment.amount, movementId, payment.note, req.user.id],
      );
      return {};
    });
    if (result.error) return res.status(result.status).json({ error: result.error });
    res.status(201).json(await loadStock(sql, clubId));
  } catch (err) { next(err); }
});

export default router;
