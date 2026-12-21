// Cobro de reservas con la cuenta de Mercado Pago del club: preferencia, vencimiento del turno guardado y reintegros
import { MercadoPagoConfig, Preference, PaymentRefund } from 'mercadopago';
import { HOLD_MINUTES } from './bookingPolicy.js';

const clubMp = (token) => new MercadoPagoConfig({ accessToken: token, options: { timeout: 8000 } });

/** Preferencia de Checkout Pro que vence con el turno guardado; sin efectivo ni cajero. */
export async function createBookingCheckout({ token, groupId, clubId, title, amount, holdUntil }) {
  const front = process.env.FRONTEND_URL || '';
  const back = `${front}/club/${clubId}?tab=reservar`;
  const pref = await new Preference(clubMp(token)).create({
    body: {
      items: [{ id: groupId, title: title.slice(0, 250), quantity: 1, unit_price: Number(amount), currency_id: 'ARS' }],
      external_reference: groupId,
      notification_url: `${process.env.API_PUBLIC_URL}/api/clubs/mercadopago/webhook`,
      back_urls: { success: `${back}&pago=exito`, pending: `${back}&pago=pendiente`, failure: `${back}&pago=error` },
      ...(front.startsWith('https://') && { auto_return: 'approved' }),
      payment_methods: { excluded_payment_types: [{ id: 'ticket' }, { id: 'atm' }] },
      expires: true,
      expiration_date_to: new Date(holdUntil).toISOString(),
      statement_descriptor: 'PADELEANDO',
    },
  });
  return { preference_id: pref.id, init_point: pref.init_point ?? pref.sandbox_init_point ?? null };
}

export const holdUntilFrom = (now = new Date()) => new Date(now.getTime() + HOLD_MINUTES * 60_000).toISOString();

/** Libera los turnos guardados que no se pagaron a tiempo; deja un minuto de margen al webhook. */
export const expireHolds = (sql, clubId) => sql`
  UPDATE bookings SET status = 'expired'
  WHERE club_id = ${clubId} AND status = 'awaiting_payment' AND hold_until < NOW() - INTERVAL '1 minute'
`;

/** Devuelve un monto de un pago del club. Nunca lanza: deja el resultado en las filas del grupo. */
export async function refundBooking(sql, { groupId, token, paymentId, amount, total }) {
  if (!(Number(amount) > 0) || !paymentId) return null;
  try {
    if (!token) throw new Error('El club ya no tiene Mercado Pago vinculado');
    const refunds = new PaymentRefund(clubMp(token));
    if (Number(amount) >= Number(total)) await refunds.total({ payment_id: paymentId });
    else await refunds.create({ payment_id: paymentId, body: { amount: Number(amount) } });
    await sql`
      UPDATE bookings SET refund_amount = ${amount}, refund_status = 'refunded', refund_error = NULL
      WHERE group_id = ${groupId}`;
    return 'refunded';
  } catch (e) {
    const reason = String(e?.message ?? e).slice(0, 300);
    console.error('Reintegro de reserva fallido:', groupId, reason);
    await sql`
      UPDATE bookings SET refund_amount = ${amount}, refund_status = 'refund_failed', refund_error = ${reason}
      WHERE group_id = ${groupId}`;
    return 'refund_failed';
  }
}
