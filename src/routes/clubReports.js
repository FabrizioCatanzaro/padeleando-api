import { Router } from 'express';
import { getDb } from '../db.js';
import { requireAuth } from '../middleware/auth.js';
import { requireClubReports } from '../middleware/access.js';
import { addDaysStr } from '../lib/bookingSlots.js';
import { arNow } from '../lib/friendlies.js';
import { fixedRows } from '../lib/fixedTurns.js';
import { courtName } from '../lib/courtTabs.js';
import { tabLabel } from '../lib/clubTabs.js';
import { buildReport, parseReportRange, previousRange } from '../lib/clubReports.js';

const router = Router();
const TZ = 'America/Argentina/Buenos_Aires';
const ts = (d) => `${d}T00:00:00-03:00`;
const money = (v) => (v == null ? null : Number(v));
const sumObj = (o) => (o && typeof o === 'object' ? Object.values(o).reduce((a, v) => a + (Number(v) || 0), 0) : null);

// GET /clubs/:id/reports?from&to[&detail=1]: ventas, medios, productos, canchas y cierres del rango
router.get('/clubs/:id/reports', requireAuth, requireClubReports, async (req, res, next) => {
  try {
    const range = parseReportRange(req.query, arNow().date);
    if (range.error) return res.status(400).json({ error: range.error });
    const { from, to } = range;
    const prev = previousRange(from, to);
    const clubId = req.params.id;
    const lo = ts(prev.from);
    const fromTs = ts(from);
    const hi = ts(addDaysStr(to, 1));
    const sql = getDb();

    const [sales, saleItems, tabs, tabItems, payments, bookingsOnline, bookingsMarked, closes, bookings, turns, skips, courts] = await Promise.all([
      sql`
        SELECT s.id, to_char(s.created_at AT TIME ZONE ${TZ}, 'YYYY-MM-DD') AS day, to_char(s.created_at AT TIME ZONE ${TZ}, 'HH24:MI') AS time,
               s.total, s.summary, r.name AS register
        FROM club_sales s LEFT JOIN club_registers r ON r.id = s.register_id
        WHERE s.club_id = ${clubId} AND s.created_at >= ${lo} AND s.created_at < ${hi}`,
      sql`
        SELECT i.sale_id, i.product_id, i.name, i.unlisted, i.qty, i.line_total, COALESCE(i.unit_cost, p.cost) AS unit_cost, pc.name AS category
        FROM club_sale_items i JOIN club_sales s ON s.id = i.sale_id
        LEFT JOIN club_products p ON p.id = i.product_id LEFT JOIN club_product_categories pc ON pc.id = p.category_id
        WHERE i.club_id = ${clubId} AND s.created_at >= ${lo} AND s.created_at < ${hi}`,
      sql`
        SELECT t.id, t.kind, t.name, t.table_number, t.court_label, t.court_amount,
               to_char(t.closed_at AT TIME ZONE ${TZ}, 'YYYY-MM-DD') AS day, to_char(t.closed_at AT TIME ZONE ${TZ}, 'HH24:MI') AS time,
               cc.id AS court_id, cc.name AS court_name
        FROM club_tabs t
        LEFT JOIN LATERAL (SELECT court_id FROM bookings b WHERE b.club_id = t.club_id AND b.group_id = t.booking_group_id LIMIT 1) b ON true
        LEFT JOIN club_fixed_turns ft ON ft.id = t.fixed_turn_id
        LEFT JOIN club_courts cc ON cc.id = COALESCE(b.court_id, ft.court_id)
        WHERE t.club_id = ${clubId} AND t.status = 'closed' AND t.closed_at >= ${lo} AND t.closed_at < ${hi}`,
      sql`
        SELECT i.tab_id, i.product_id, i.name, i.unlisted, i.qty, i.line_total, COALESCE(i.unit_cost, p.cost) AS unit_cost, pc.name AS category
        FROM club_tab_items i JOIN club_tabs t ON t.id = i.tab_id
        LEFT JOIN club_products p ON p.id = i.product_id LEFT JOIN club_product_categories pc ON pc.id = p.category_id
        WHERE i.club_id = ${clubId} AND i.voided_at IS NULL AND t.status = 'closed' AND t.closed_at >= ${lo} AND t.closed_at < ${hi}`,
      sql`
        WITH refs AS (
          SELECT 'sale' AS ref_type, id FROM club_sales WHERE club_id = ${clubId} AND created_at >= ${fromTs} AND created_at < ${hi}
          UNION ALL
          SELECT 'tab', id FROM club_tabs WHERE club_id = ${clubId} AND status = 'closed' AND closed_at >= ${fromTs} AND closed_at < ${hi}
        )
        SELECT m.ref_type, m.ref_id, m.method_id AS method_key, pm.name AS method_name, m.amount
        FROM club_cash_movements m JOIN refs r ON r.ref_type = m.ref_type AND r.id = m.ref_id
        JOIN club_payment_methods pm ON pm.id = m.method_id
        WHERE m.club_id = ${clubId} AND m.kind = 'sale'
        UNION ALL
        SELECT c.ref_type, c.ref_id, 'account', 'Cuenta corriente', c.amount
        FROM club_customer_moves c JOIN refs r ON r.ref_type = c.ref_type AND r.id = c.ref_id
        WHERE c.club_id = ${clubId} AND c.kind = 'charge'`,
      sql`
        SELECT b.group_id, MIN(b.date)::text AS day, to_char(MIN(b.start_time), 'HH24:MI') AS time, MIN(b.court_id) AS court_id,
               MIN(cc.name) AS court_name, MIN(b.guest_name) AS name,
               MAX(b.amount_paid) - COALESCE(MAX(b.refund_amount) FILTER (WHERE b.refund_status IS NOT NULL), 0) AS amount
        FROM bookings b LEFT JOIN club_courts cc ON cc.id = b.court_id
        WHERE b.club_id = ${clubId} AND b.date >= ${prev.from}::date AND b.date <= ${to}::date
          AND b.payment_status = 'approved' AND b.amount_paid > 0
        GROUP BY b.group_id`,
      sql`
        SELECT b.group_id, MIN(b.date)::text AS day, to_char(MIN(b.start_time), 'HH24:MI') AS time, MIN(b.court_id) AS court_id,
               MIN(cc.name) AS court_name, MIN(b.guest_name) AS name,
               CASE WHEN MIN(b.pay_mode) = 'deposit' THEN MAX(b.balance_amount)
                    ELSE GREATEST(SUM(b.price) - COALESCE(MAX(b.amount_paid), 0), 0) END AS amount
        FROM bookings b LEFT JOIN club_courts cc ON cc.id = b.court_id
        WHERE b.club_id = ${clubId} AND b.date >= ${prev.from}::date AND b.date <= ${to}::date
          AND b.status = 'confirmed' AND b.balance_paid_at IS NOT NULL AND b.pay_mode IS DISTINCT FROM 'full'
          AND NOT EXISTS (SELECT 1 FROM club_tabs t WHERE t.club_id = b.club_id AND t.booking_group_id = b.group_id AND t.status = 'closed')
        GROUP BY b.group_id`,
      sql`
        SELECT s.id, r.name AS register, to_char(s.closed_at AT TIME ZONE ${TZ}, 'YYYY-MM-DD') AS day,
               to_char(s.opened_at AT TIME ZONE ${TZ}, 'YYYY-MM-DD HH24:MI') AS opened_at, to_char(s.closed_at AT TIME ZONE ${TZ}, 'YYYY-MM-DD HH24:MI') AS closed_at,
               s.opening_float, s.expected, s.counted, s.difference, s.close_note, uo.name AS opened_by, uc.name AS closed_by
        FROM club_cash_sessions s JOIN club_registers r ON r.id = s.register_id
        LEFT JOIN users uo ON uo.id = s.opened_by LEFT JOIN users uc ON uc.id = s.closed_by
        WHERE s.club_id = ${clubId} AND s.closed_at >= ${fromTs} AND s.closed_at < ${hi}
        ORDER BY s.closed_at`,
      sql`
        SELECT group_id, court_id, start_time::text AS start_time, duration_minutes
        FROM bookings WHERE club_id = ${clubId} AND status = 'confirmed' AND date >= ${from}::date AND date <= ${to}::date`,
      sql`
        SELECT id, court_id, weekday, start_time::text AS start_time, slots, starts_on::text AS starts_on, ends_on::text AS ends_on
        FROM club_fixed_turns WHERE club_id = ${clubId} AND starts_on <= ${to}::date AND (ends_on IS NULL OR ends_on >= ${from}::date)`,
      sql`
        SELECT k.turn_id, k.date::text AS date, k.kind FROM club_fixed_turn_skips k JOIN club_fixed_turns t ON t.id = k.turn_id
        WHERE t.club_id = ${clubId} AND k.date >= ${from}::date AND k.date <= ${to}::date`,
      sql`SELECT id, name FROM club_courts WHERE club_id = ${clubId} AND active ORDER BY sort_order, created_at`,
    ]);

    const courtLabel = (name) => (name == null ? null : courtName(name));
    const report = buildReport({
      from, to, prev,
      sales: sales.map((s) => ({ ...s, total: money(s.total) })),
      saleItems,
      tabs: tabs.map((t) => ({ ...t, court_name: courtLabel(t.court_name), label: tabLabel(t) })),
      tabItems,
      payments,
      bookingsOnline: bookingsOnline.filter((b) => Number(b.amount) > 0).map((b) => ({ ...b, court_name: courtLabel(b.court_name) })),
      bookingsMarked: bookingsMarked.filter((b) => Number(b.amount) > 0).map((b) => ({ ...b, court_name: courtLabel(b.court_name) })),
      closes: closes.map((c) => ({
        id: c.id, day: c.day, register: c.register, opened_at: c.opened_at, closed_at: c.closed_at, opened_by: c.opened_by, closed_by: c.closed_by,
        opening_float: money(c.opening_float), expected: sumObj(c.expected), counted: sumObj(c.counted), difference: money(c.difference), note: c.close_note,
      })),
      occupancyRows: [...bookings, ...fixedRows(turns, skips, from, to)],
      courts: courts.map((c) => ({ id: c.id, name: courtName(c.name) })),
      detail: req.query.detail === '1',
    });
    res.json(report);
  } catch (err) { next(err); }
});

export default router;
