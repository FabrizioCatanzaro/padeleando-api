import { Router } from 'express';
import { getDb, withTransaction } from '../db.js';
import { uid } from '../uid.js';
import { requireAuth } from '../middleware/auth.js';
import { requireClubShopRead, requireClubCatalog, requireClubShopConfig } from '../middleware/access.js';
import { uploadClubPhoto } from '../middleware/upload.js';
import { uploadBuffer, deleteByPublicId } from '../lib/cloudinary.js';
import { DEFAULT_REGISTERS, DEFAULT_PAYMENT_METHODS, DEFAULT_CATEGORIES, parseShopConfig, parseProduct } from '../lib/clubShop.js';

const router = Router();

const money = (v) => (v == null ? null : Number(v));
const PRODUCT_COLS = 'p.id, p.category_id, p.name, p.price, p.cost, p.photo_url, p.track_stock, p.stock_qty, p.stock_min, p.register_ids, p.active';
const productRow = (p) => ({ ...p, price: money(p.price), cost: money(p.cost) });

// Crea cajas, medios de pago y categorías por defecto la primera vez; no hace nada si ya estaban
function seedShop(sql, clubId) {
  const withIds = (list) => list.map((x, i) => ({ ...x, id: uid(), sort_order: i }));
  return sql`
    WITH s AS (UPDATE clubs SET shop_seeded = true WHERE id = ${clubId} AND NOT shop_seeded RETURNING id),
    r AS (
      INSERT INTO club_registers (id, club_id, name, description, opening_float, is_main, sort_order)
      SELECT x.id, s.id, x.name, x.description, x.opening_float, x.is_main, x.sort_order
      FROM s, jsonb_to_recordset(${JSON.stringify(withIds(DEFAULT_REGISTERS))}::jsonb)
        AS x(id text, name text, description text, opening_float numeric, is_main boolean, sort_order int)
    ),
    m AS (
      INSERT INTO club_payment_methods (id, club_id, kind, name, active, sort_order)
      SELECT x.id, s.id, x.kind, x.name, x.active, x.sort_order
      FROM s, jsonb_to_recordset(${JSON.stringify(withIds(DEFAULT_PAYMENT_METHODS))}::jsonb)
        AS x(id text, kind text, name text, active boolean, sort_order int)
    )
    INSERT INTO club_product_categories (id, club_id, name, extras, kitchen, sort_order)
    SELECT x.id, s.id, x.name, x.extras, x.kitchen, x.sort_order
    FROM s, jsonb_to_recordset(${JSON.stringify(withIds(DEFAULT_CATEGORIES))}::jsonb)
      AS x(id text, name text, extras boolean, kitchen boolean, sort_order int)
  `;
}

function shopQueries(sql, clubId) {
  return Promise.all([
    sql`SELECT shop_seeded, bar_tables, court_tabs, kitchen_orders FROM clubs WHERE id = ${clubId}`,
    sql`SELECT id, name, description, opening_float, is_main FROM club_registers WHERE club_id = ${clubId} AND active ORDER BY sort_order, created_at`,
    sql`SELECT id, kind, name, active FROM club_payment_methods WHERE club_id = ${clubId} ORDER BY sort_order, created_at`,
    sql`SELECT id, name, extras, kitchen FROM club_product_categories WHERE club_id = ${clubId} ORDER BY sort_order, created_at`,
    sql`SELECT id, name, price FROM club_extras WHERE club_id = ${clubId} AND active ORDER BY sort_order, created_at`,
    sql.query(`SELECT ${PRODUCT_COLS} FROM club_products p WHERE p.club_id = $1 ORDER BY p.active DESC, lower(p.name)`, [clubId]),
  ]);
}

/** Catálogo y configuración de caja y bar; la primera vez crea los valores por defecto. */
export async function loadShop(sql, clubId) {
  let rows = await shopQueries(sql, clubId);
  if (!rows[0][0]?.shop_seeded) {
    await seedShop(sql, clubId);
    rows = await shopQueries(sql, clubId);
  }
  const [[club], registers, methods, categories, extras, products] = rows;
  return {
    bar: { tables: club.bar_tables, court_tabs: club.court_tabs, kitchen_orders: club.kitchen_orders },
    registers: registers.map((r) => ({ ...r, opening_float: money(r.opening_float) })),
    payment_methods: methods,
    categories,
    extras: extras.map((e) => ({ ...e, price: money(e.price) })),
    products: products.map(productRow),
  };
}

router.get('/clubs/:id/shop', requireAuth, requireClubShopRead, async (req, res, next) => {
  try {
    res.json(await loadShop(getDb(), req.params.id));
  } catch (err) { next(err); }
});

// Upsert de una lista: las filas que no vinieron se apagan (o se borran, en categorías)
async function upsertList(client, { table, cols, types, rows, clubId, onMissing }) {
  const data = rows.map((r) => ({ ...r, id: r.id ?? uid() }));
  const list = cols.join(', ');
  const sets = cols.filter((c) => c !== 'id').map((c) => `${c} = EXCLUDED.${c}`).join(', ');
  if (data.length) {
    await client.query(
      `INSERT INTO ${table} (club_id, ${list})
       SELECT $1, ${cols.map((c) => `x.${c}`).join(', ')}
       FROM jsonb_to_recordset($2::jsonb) AS x(${cols.map((c, i) => `${c} ${types[i]}`).join(', ')})
       ON CONFLICT (id) DO UPDATE SET ${sets}`,
      [clubId, JSON.stringify(data)],
    );
  }
  const ids = data.map((r) => r.id);
  await client.query(
    onMissing === 'delete'
      ? `DELETE FROM ${table} WHERE club_id = $1 AND NOT (id = ANY($2::text[]))`
      : `UPDATE ${table} SET active = false WHERE club_id = $1 AND NOT (id = ANY($2::text[]))`,
    [clubId, ids],
  );
}

// PUT /api/clubs/:id/shop/config: cajas, medios de pago, categorías, adicionales y bar, todo junto
router.put('/clubs/:id/shop/config', requireAuth, requireClubShopConfig, async (req, res, next) => {
  try {
    const clubId = req.params.id;
    const sql = getDb();
    await loadShop(sql, clubId);
    const known = await sql`
      SELECT 'registers' AS t, id FROM club_registers WHERE club_id = ${clubId}
      UNION ALL SELECT 'methods', id FROM club_payment_methods WHERE club_id = ${clubId}
      UNION ALL SELECT 'categories', id FROM club_product_categories WHERE club_id = ${clubId}
      UNION ALL SELECT 'extras', id FROM club_extras WHERE club_id = ${clubId}
    `;
    const ids = (t) => known.filter((k) => k.t === t).map((k) => k.id);
    const parsed = parseShopConfig(req.body, { registers: ids('registers'), methods: ids('methods'), categories: ids('categories'), extras: ids('extras') });
    if (parsed.error) return res.status(400).json({ error: parsed.error });

    await withTransaction(async (client) => {
      await upsertList(client, {
        table: 'club_registers', clubId, rows: parsed.registers.map((r) => ({ ...r, active: true })),
        cols: ['id', 'name', 'description', 'opening_float', 'is_main', 'sort_order', 'active'],
        types: ['text', 'text', 'text', 'numeric', 'boolean', 'int', 'boolean'],
      });
      await upsertList(client, {
        table: 'club_payment_methods', clubId, rows: parsed.methods,
        cols: ['id', 'kind', 'name', 'active', 'sort_order'], types: ['text', 'text', 'text', 'boolean', 'int'],
      });
      await upsertList(client, {
        table: 'club_product_categories', clubId, rows: parsed.categories, onMissing: 'delete',
        cols: ['id', 'name', 'extras', 'kitchen', 'sort_order'], types: ['text', 'text', 'boolean', 'boolean', 'int'],
      });
      await upsertList(client, {
        table: 'club_extras', clubId, rows: parsed.extras.map((e) => ({ ...e, active: true })),
        cols: ['id', 'name', 'price', 'sort_order', 'active'], types: ['text', 'text', 'numeric', 'int', 'boolean'],
      });
      await client.query(
        'UPDATE clubs SET bar_tables = $2, court_tabs = $3, kitchen_orders = $4 WHERE id = $1',
        [clubId, parsed.bar.tables, parsed.bar.court_tabs, parsed.bar.kitchen_orders],
      );
    });
    res.json(await loadShop(sql, clubId));
  } catch (err) { next(err); }
});

const catalogIds = (sql, clubId) => sql`
  SELECT COALESCE((SELECT array_agg(id) FROM club_product_categories WHERE club_id = ${clubId}), '{}') AS categories,
         COALESCE((SELECT array_agg(id) FROM club_registers WHERE club_id = ${clubId} AND active), '{}') AS registers
`;

router.post('/clubs/:id/products', requireAuth, requireClubCatalog, async (req, res, next) => {
  try {
    const sql = getDb();
    const [ids] = await catalogIds(sql, req.params.id);
    const { product: p, error } = parseProduct(req.body, { categoryIds: ids.categories, registerIds: ids.registers });
    if (error) return res.status(400).json({ error });
    const [row] = await sql.query(
      `INSERT INTO club_products AS p (id, club_id, category_id, name, price, cost, track_stock, stock_qty, stock_min, register_ids, active, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
       RETURNING ${PRODUCT_COLS}`,
      [uid(), req.params.id, p.category_id, p.name, p.price, p.cost, p.track_stock, p.stock_qty, p.stock_min, p.register_ids, p.active, req.user.id],
    );
    res.status(201).json(productRow(row));
  } catch (err) { next(err); }
});

router.put('/clubs/:id/products/:productId', requireAuth, requireClubCatalog, async (req, res, next) => {
  try {
    const sql = getDb();
    const [ids] = await catalogIds(sql, req.params.id);
    const { product: p, error } = parseProduct(req.body, { categoryIds: ids.categories, registerIds: ids.registers, creating: false });
    if (error) return res.status(400).json({ error });
    const [row] = await sql.query(
      `UPDATE club_products AS p SET category_id = $3, name = $4, price = $5, cost = $6, track_stock = $7,
              stock_min = $8, register_ids = $9, active = $10, updated_at = NOW()
       WHERE p.id = $2 AND p.club_id = $1
       RETURNING ${PRODUCT_COLS}`,
      [req.params.id, req.params.productId, p.category_id, p.name, p.price, p.cost, p.track_stock, p.stock_min, p.register_ids, p.active],
    );
    if (!row) return res.status(404).json({ error: 'Producto no encontrado' });
    res.json(productRow(row));
  } catch (err) { next(err); }
});

router.post('/clubs/:id/products/:productId/photo', requireAuth, requireClubCatalog, uploadClubPhoto, async (req, res, next) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'No se envió imagen' });
    const sql = getDb();
    const [prev] = await sql`SELECT photo_public_id FROM club_products WHERE id = ${req.params.productId} AND club_id = ${req.params.id}`;
    if (!prev) return res.status(404).json({ error: 'Producto no encontrado' });
    const up = await uploadBuffer(req.file.buffer, { folder: `padeliando/clubs/${req.params.id}/products` });
    const [row] = await sql.query(
      `UPDATE club_products AS p SET photo_url = $3, photo_public_id = $4, updated_at = NOW()
       WHERE p.id = $2 AND p.club_id = $1 RETURNING ${PRODUCT_COLS}`,
      [req.params.id, req.params.productId, up.secure_url, up.public_id],
    );
    if (prev.photo_public_id) await deleteByPublicId(prev.photo_public_id);
    res.json(productRow(row));
  } catch (err) { next(err); }
});

router.delete('/clubs/:id/products/:productId/photo', requireAuth, requireClubCatalog, async (req, res, next) => {
  try {
    const sql = getDb();
    const [prev] = await sql`SELECT photo_public_id FROM club_products WHERE id = ${req.params.productId} AND club_id = ${req.params.id}`;
    if (!prev) return res.status(404).json({ error: 'Producto no encontrado' });
    const [row] = await sql.query(
      `UPDATE club_products AS p SET photo_url = NULL, photo_public_id = NULL, updated_at = NOW()
       WHERE p.id = $2 AND p.club_id = $1 RETURNING ${PRODUCT_COLS}`,
      [req.params.id, req.params.productId],
    );
    if (prev.photo_public_id) await deleteByPublicId(prev.photo_public_id);
    res.json(productRow(row));
  } catch (err) { next(err); }
});

export default router;
