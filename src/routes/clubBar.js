import { Router } from 'express';
import { getDb, withTransaction } from '../db.js';
import { uid } from '../uid.js';
import { requireAuth } from '../middleware/auth.js';
import { requireClubCash, requireClubCashWrite } from '../middleware/access.js';
import { parseItems } from '../lib/clubSales.js';
import { parseClientId, parseQueuedAt } from '../lib/cashRegister.js';
import { tabTotals, tabLabel, parseTabOpen, parseTabPayment, canVoid } from '../lib/clubTabs.js';

const router = Router();
const money = (v) => (v == null ? null : Number(v));

/** Cuentas abiertas con lo consumido y lo cobrado; la usan el bar y la caja. */
export const openTabsQuery = (sql, clubId) => sql`
  SELECT t.id, t.kind, t.table_number, t.name, t.booking_group_id, t.court_label, t.court_amount, t.asked_bill, t.opened_at,
         u.name AS opened_by_name,
         (SELECT COALESCE(SUM(i.line_total), 0) FROM club_tab_items i WHERE i.tab_id = t.id AND i.voided_at IS NULL) AS consumos,
         (SELECT COUNT(*)::int FROM club_tab_items i WHERE i.tab_id = t.id AND i.voided_at IS NULL) AS items,
         (SELECT COALESCE(SUM(m.amount), 0) FROM club_cash_movements m WHERE m.ref_type = 'tab' AND m.ref_id = t.id) AS paid
  FROM club_tabs t
  LEFT JOIN users u ON u.id = t.opened_by
  WHERE t.club_id = ${clubId} AND t.status = 'open'
  ORDER BY t.kind DESC, t.table_number NULLS LAST, t.opened_at
`;

export function shapeTab(t) {
  const consumos = money(t.consumos) ?? 0;
  const cancha = money(t.court_amount) ?? 0;
  const paid = money(t.paid) ?? 0;
  const total = consumos + cancha;
  return {
    id: t.id, kind: t.kind, table_number: t.table_number, name: t.name, label: tabLabel(t),
    booking_group_id: t.booking_group_id, asked_bill: t.asked_bill, opened_at: t.opened_at, opened_by_name: t.opened_by_name,
    items: t.items, consumos, cancha, total, paid, remaining: Math.max(0, total - paid),
  };
}

async function loadBar(sql, clubId) {
  const [[club], tabs, kitchen, registers, methods] = await Promise.all([
    sql`SELECT bar_tables, kitchen_orders, court_tabs FROM clubs WHERE id = ${clubId}`,
    openTabsQuery(sql, clubId),
    sql`
      SELECT i.id, i.tab_id, i.name, i.qty, i.extras, i.removals, i.note, i.added_at
      FROM club_tab_items i JOIN club_tabs t ON t.id = i.tab_id
      WHERE i.club_id = ${clubId} AND i.kitchen = 'pending' AND i.voided_at IS NULL AND t.status <> 'cancelled'
      ORDER BY i.added_at
    `,
    sql`
      SELECT r.id, r.name, r.is_main, s.id AS session_id
      FROM club_registers r LEFT JOIN club_cash_sessions s ON s.register_id = r.id AND s.closed_at IS NULL
      WHERE r.club_id = ${clubId} AND r.active ORDER BY r.sort_order, r.created_at
    `,
    sql`SELECT id, kind, name FROM club_payment_methods WHERE club_id = ${clubId} AND active AND kind <> 'account' ORDER BY sort_order, created_at`,
  ]);
  const shaped = tabs.map(shapeTab);
  const byId = new Map(shaped.map((t) => [t.id, t]));
  return {
    tables: club?.bar_tables ?? 0, kitchen_orders: !!club?.kitchen_orders, court_tabs: !!club?.court_tabs,
    tabs: shaped,
    kitchen: kitchen.map((k) => ({ ...k, tab_label: byId.get(k.tab_id)?.label ?? 'Cuenta cerrada' })),
    registers, payment_methods: methods,
  };
}

async function loadTab(sql, clubId, tabId) {
  const [[tab], items, payments] = await Promise.all([
    sql`SELECT t.*, u.name AS opened_by_name FROM club_tabs t LEFT JOIN users u ON u.id = t.opened_by WHERE t.id = ${tabId} AND t.club_id = ${clubId}`,
    sql`
      SELECT i.id, i.product_id, i.name, i.unit_price, i.qty, i.extras, i.removals, i.note, i.line_total, i.unlisted, i.kitchen,
             i.added_at, i.voided_at, a.name AS added_by_name
      FROM club_tab_items i LEFT JOIN users a ON a.id = i.added_by
      WHERE i.tab_id = ${tabId} ORDER BY i.added_at
    `,
    sql`
      SELECT m.id, m.method_id, pm.name AS method_name, m.amount, m.note, m.reason AS label, m.created_at, u.name AS created_by_name, s.register_id
      FROM club_cash_movements m
      JOIN club_payment_methods pm ON pm.id = m.method_id
      JOIN club_cash_sessions s ON s.id = m.session_id
      LEFT JOIN users u ON u.id = m.created_by
      WHERE m.ref_type = 'tab' AND m.ref_id = ${tabId} ORDER BY m.created_at
    `,
  ]);
  if (!tab) return null;
  const t = tabTotals(tab, items, payments);
  return {
    id: tab.id, kind: tab.kind, table_number: tab.table_number, name: tab.name, label: tabLabel(tab), status: tab.status,
    booking_group_id: tab.booking_group_id, asked_bill: tab.asked_bill, opened_at: tab.opened_at, opened_by_name: tab.opened_by_name,
    closed_at: tab.closed_at,
    items: items.map((i) => ({ ...i, unit_price: money(i.unit_price), line_total: money(i.line_total) })),
    payments: payments.map((p) => ({ ...p, amount: money(p.amount) })),
    ...t,
  };
}

const both = async (sql, clubId, tabId) => {
  const [bar, tab] = await Promise.all([loadBar(sql, clubId), tabId ? loadTab(sql, clubId, tabId) : null]);
  return { bar, tab };
};

router.get('/clubs/:id/bar', requireAuth, requireClubCash, async (req, res, next) => {
  try { res.json(await loadBar(getDb(), req.params.id)); } catch (err) { next(err); }
});

router.get('/clubs/:id/bar/tabs/:tabId', requireAuth, requireClubCash, async (req, res, next) => {
  try {
    const tab = await loadTab(getDb(), req.params.id, req.params.tabId);
    if (!tab) return res.status(404).json({ error: 'Cuenta no encontrada' });
    res.json(tab);
  } catch (err) { next(err); }
});

// POST /api/clubs/:id/bar/tabs: abre una mesa
router.post('/clubs/:id/bar/tabs', requireAuth, requireClubCashWrite, async (req, res, next) => {
  try {
    const sql = getDb();
    const [club] = await sql`SELECT bar_tables FROM clubs WHERE id = ${req.params.id}`;
    const { tab, error } = parseTabOpen(req.body, { tables: club?.bar_tables ?? 0 });
    if (error) return res.status(400).json({ error });
    const id = uid();
    const [row] = await sql`
      INSERT INTO club_tabs (id, club_id, kind, table_number, name, opened_by)
      VALUES (${id}, ${req.params.id}, 'table', ${tab.table_number}, ${tab.name}, ${req.user.id})
      ON CONFLICT DO NOTHING RETURNING id
    `;
    if (!row) return res.status(409).json({ error: `La mesa ${tab.table_number} ya está abierta` });
    res.status(201).json(await both(sql, req.params.id, id));
  } catch (err) { next(err); }
});

// PATCH /api/clubs/:id/bar/tabs/:tabId: nombre de la mesa y "pidió la cuenta"
router.patch('/clubs/:id/bar/tabs/:tabId', requireAuth, requireClubCashWrite, async (req, res, next) => {
  try {
    const sql = getDb();
    const name = typeof req.body?.name === 'string' ? req.body.name.trim().slice(0, 40) || null : undefined;
    const asked = typeof req.body?.asked_bill === 'boolean' ? req.body.asked_bill : undefined;
    const [row] = await sql`
      UPDATE club_tabs SET name = CASE WHEN ${name !== undefined} THEN ${name ?? null} ELSE name END,
             asked_bill = COALESCE(${asked ?? null}::boolean, asked_bill)
      WHERE id = ${req.params.tabId} AND club_id = ${req.params.id} AND status = 'open'
      RETURNING id
    `;
    if (!row) return res.status(409).json({ error: 'La cuenta ya no está abierta' });
    res.json(await both(sql, req.params.id, req.params.tabId));
  } catch (err) { next(err); }
});

// POST /api/clubs/:id/bar/tabs/:tabId/items: suma consumos; las comidas van a la cocina y el stock baja
router.post('/clubs/:id/bar/tabs/:tabId/items', requireAuth, requireClubCashWrite, async (req, res, next) => {
  try {
    const sql = getDb();
    const clubId = req.params.id;
    const [products, extras, cats, [club]] = await Promise.all([
      sql`SELECT id, name, price, track_stock, register_ids, active, category_id FROM club_products WHERE club_id = ${clubId}`,
      sql`SELECT id, name, price FROM club_extras WHERE club_id = ${clubId} AND active`,
      sql`SELECT id FROM club_product_categories WHERE club_id = ${clubId} AND extras`,
      sql`SELECT kitchen_orders FROM clubs WHERE id = ${clubId}`,
    ]);
    const byId = new Map(products.map((p) => [p.id, p]));
    const parsed = parseItems(req.body?.items, { products: byId, extras: new Map(extras.map((e) => [e.id, e])), empty: 'Elegí qué sumar' });
    if (parsed.error) return res.status(400).json({ error: parsed.error });
    const food = new Set(cats.map((c) => c.id));
    const rows = parsed.items.map((i) => ({
      ...i, id: uid(),
      kitchen: club?.kitchen_orders && i.product_id && food.has(byId.get(i.product_id)?.category_id) ? 'pending' : null,
    }));
    const ok = await withTransaction(async (client) => {
      const open = await client.query("SELECT 1 FROM club_tabs WHERE id = $1 AND club_id = $2 AND status = 'open' FOR UPDATE", [req.params.tabId, clubId]);
      if (!open.rowCount) return false;
      await client.query(
        `INSERT INTO club_tab_items (id, tab_id, club_id, product_id, name, unit_price, qty, extras, removals, note, line_total, unlisted, kitchen, added_by)
         SELECT x.id, $1, $2, x.product_id, x.name, x.unit_price, x.qty, x.extras, x.removals, x.note, x.line_total, x.unlisted, x.kitchen, $4
         FROM jsonb_to_recordset($3::jsonb) AS x(id text, product_id text, name text, unit_price numeric, qty int, extras jsonb, removals jsonb, note text, line_total numeric, unlisted boolean, kitchen text)`,
        [req.params.tabId, clubId, JSON.stringify(rows), req.user.id],
      );
      if (parsed.stock.length) {
        await client.query(
          `UPDATE club_products p SET stock_qty = p.stock_qty - x.qty, updated_at = NOW()
           FROM jsonb_to_recordset($2::jsonb) AS x(id text, qty int) WHERE p.id = x.id AND p.club_id = $1`,
          [clubId, JSON.stringify(parsed.stock.map(([id, qty]) => ({ id, qty })))],
        );
      }
      return true;
    });
    if (!ok) return res.status(409).json({ error: 'La cuenta ya no está abierta' });
    res.status(201).json(await both(sql, clubId, req.params.tabId));
  } catch (err) { next(err); }
});

// DELETE /api/clubs/:id/bar/tabs/:tabId/items/:itemId: anula un consumo y devuelve el stock
router.delete('/clubs/:id/bar/tabs/:tabId/items/:itemId', requireAuth, requireClubCashWrite, async (req, res, next) => {
  try {
    const sql = getDb();
    const clubId = req.params.id;
    const tabId = req.params.tabId;
    const result = await withTransaction(async (client) => {
      const tab = await client.query("SELECT court_amount FROM club_tabs WHERE id = $1 AND club_id = $2 AND status = 'open' FOR UPDATE", [tabId, clubId]);
      if (!tab.rowCount) return 'closed';
      const [items, pays] = await Promise.all([
        client.query('SELECT id, product_id, qty, line_total, voided_at FROM club_tab_items WHERE tab_id = $1', [tabId]),
        client.query("SELECT amount FROM club_cash_movements WHERE ref_type = 'tab' AND ref_id = $1", [tabId]),
      ]);
      const item = items.rows.find((i) => i.id === req.params.itemId && !i.voided_at);
      if (!item) return 'missing';
      if (!canVoid(tabTotals(tab.rows[0], items.rows, pays.rows), item.line_total)) return 'paid';
      await client.query('UPDATE club_tab_items SET voided_at = NOW(), voided_by = $2 WHERE id = $1', [item.id, req.user.id]);
      if (item.product_id) {
        await client.query('UPDATE club_products SET stock_qty = stock_qty + $2, updated_at = NOW() WHERE id = $1 AND track_stock', [item.product_id, item.qty]);
      }
      return 'ok';
    });
    if (result === 'closed') return res.status(409).json({ error: 'La cuenta ya no está abierta' });
    if (result === 'missing') return res.status(404).json({ error: 'Ese consumo ya no está' });
    if (result === 'paid') return res.status(409).json({ error: 'Ese consumo ya está cobrado: no se puede quitar' });
    res.json(await both(sql, clubId, tabId));
  } catch (err) { next(err); }
});

// POST /api/clubs/:id/bar/kitchen/delivered: marca comandas como entregadas
router.post('/clubs/:id/bar/kitchen/delivered', requireAuth, requireClubCashWrite, async (req, res, next) => {
  try {
    const sql = getDb();
    const ids = Array.isArray(req.body?.item_ids) ? req.body.item_ids.filter((x) => typeof x === 'string').slice(0, 100) : [];
    if (!ids.length) return res.status(400).json({ error: 'Elegí qué comandas se entregaron' });
    await sql`UPDATE club_tab_items SET kitchen = 'delivered' WHERE club_id = ${req.params.id} AND id = ANY(${ids}) AND kitchen = 'pending'`;
    res.json(await loadBar(sql, req.params.id));
  } catch (err) { next(err); }
});

// POST /api/clubs/:id/bar/tabs/:tabId/cancel: cierra una mesa abierta por error, sin consumos ni cobros
router.post('/clubs/:id/bar/tabs/:tabId/cancel', requireAuth, requireClubCashWrite, async (req, res, next) => {
  try {
    const sql = getDb();
    const [row] = await sql`
      UPDATE club_tabs t SET status = 'cancelled', closed_at = NOW(), closed_by = ${req.user.id}
      WHERE t.id = ${req.params.tabId} AND t.club_id = ${req.params.id} AND t.status = 'open' AND t.kind = 'table'
        AND NOT EXISTS (SELECT 1 FROM club_tab_items i WHERE i.tab_id = t.id AND i.voided_at IS NULL)
        AND NOT EXISTS (SELECT 1 FROM club_cash_movements m WHERE m.ref_type = 'tab' AND m.ref_id = t.id)
      RETURNING t.id
    `;
    if (!row) return res.status(409).json({ error: 'Solo se cierra sin cobrar una mesa sin consumos' });
    res.json(await both(sql, req.params.id, null));
  } catch (err) { next(err); }
});

// POST /api/clubs/:id/bar/tabs/:tabId/payments: cobra una parte o lo que falta en una caja abierta
router.post('/clubs/:id/bar/tabs/:tabId/payments', requireAuth, requireClubCashWrite, async (req, res, next) => {
  try {
    const sql = getDb();
    const clubId = req.params.id;
    const tabId = req.params.tabId;
    const clientId = parseClientId(req.body?.client_id);
    const queuedAt = parseQueuedAt(req.body?.queued_at);
    const [[session], methods, [dup]] = await Promise.all([
      sql`SELECT id, opened_at FROM club_cash_sessions WHERE id = ${req.body?.session_id ?? null} AND club_id = ${clubId} AND closed_at IS NULL`,
      sql`SELECT id FROM club_payment_methods WHERE club_id = ${clubId} AND active AND kind <> 'account'`,
      clientId ? sql`SELECT 1 FROM club_cash_movements WHERE club_id = ${clubId} AND client_id = ${clientId}` : [],
    ]);
    if (dup) return res.json({ ...(await both(sql, clubId, tabId)), duplicate: true });
    if (!session) return res.status(409).json({ error: 'Abrí una caja para cobrar' });
    const methodIds = methods.map((m) => m.id);

    let result;
    try {
      result = await withTransaction(async (client) => {
        const tab = await client.query("SELECT * FROM club_tabs WHERE id = $1 AND club_id = $2 AND status = 'open' FOR UPDATE", [tabId, clubId]);
        if (!tab.rowCount) return { error: 'La cuenta ya no está abierta', status: 409 };
        const s = await client.query('SELECT 1 FROM club_cash_sessions WHERE id = $1 AND closed_at IS NULL FOR UPDATE', [session.id]);
        if (!s.rowCount) return { error: 'La caja se cerró', status: 409 };
        const [items, pays] = await Promise.all([
          client.query('SELECT line_total, voided_at FROM club_tab_items WHERE tab_id = $1', [tabId]),
          client.query("SELECT amount FROM club_cash_movements WHERE ref_type = 'tab' AND ref_id = $1", [tabId]),
        ]);
        const totals = tabTotals(tab.rows[0], items.rows, pays.rows);
        const pay = parseTabPayment(req.body, { methodIds, remaining: totals.remaining });
        if (pay.error) return { error: pay.error, status: 400 };
        const note = `${tabLabel(tab.rows[0])}${pay.label ? ` · ${pay.label}` : ''}`;
        const rows = pay.payments.map((p, n) => ({ ...p, id: uid(), client_id: clientId ? (n ? `${clientId}-${n + 1}` : clientId) : null }));
        await client.query(
          `INSERT INTO club_cash_movements (id, club_id, session_id, kind, method_id, amount, note, reason, ref_type, ref_id, created_by, client_id, created_at)
           SELECT x.id, $1, $2, 'sale', x.method_id, x.amount, $3, $9, 'tab', $4, $5, x.client_id, GREATEST($7::timestamptz, COALESCE($8::timestamptz, NOW()))
           FROM jsonb_to_recordset($6::jsonb) AS x(id text, method_id text, amount numeric, client_id text)`,
          [clubId, session.id, note, tabId, req.user.id, JSON.stringify(rows), session.opened_at, queuedAt, pay.label],
        );
        if (pay.sum >= totals.remaining) {
          await client.query("UPDATE club_tabs SET status = 'closed', closed_at = NOW(), closed_by = $2 WHERE id = $1", [tabId, req.user.id]);
          if (tab.rows[0].booking_group_id) {
            await client.query(
              'UPDATE bookings SET balance_paid_at = NOW(), balance_paid_by = $3 WHERE club_id = $1 AND group_id = $2 AND balance_paid_at IS NULL',
              [clubId, tab.rows[0].booking_group_id, req.user.id],
            );
          }
        }
        return { closed: pay.sum >= totals.remaining };
      });
    } catch (err) {
      if (err.code !== '23505' || !clientId) throw err;
      return res.json({ ...(await both(sql, clubId, tabId)), duplicate: true });
    }
    if (result.error) return res.status(result.status).json({ error: result.error });
    res.status(201).json({ ...(await both(sql, clubId, tabId)), closed: result.closed });
  } catch (err) { next(err); }
});

export default router;
