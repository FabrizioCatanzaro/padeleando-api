// Baja de mails con un clic: link firmado que no vence y solo apaga un tipo de mail
import jwt from 'jsonwebtoken';

export const MAIL_KINDS = { bookings: 'mail_bookings', reminders: 'mail_reminders' };

export function unsubscribeUrl(userId, kind) {
  if (!process.env.JWT_SECRET || !MAIL_KINDS[kind]) return null;
  const t = jwt.sign({ u: userId, k: kind, p: 'unsub' }, process.env.JWT_SECRET);
  return `${process.env.API_PUBLIC_URL ?? ''}/api/mail/unsubscribe?t=${encodeURIComponent(t)}`;
}

/** { userId, column } del link, o null si no es válido. */
export function readUnsubscribe(token) {
  try {
    const p = jwt.verify(String(token ?? ''), process.env.JWT_SECRET);
    if (p?.p !== 'unsub' || !MAIL_KINDS[p.k] || !p.u) return null;
    return { userId: p.u, kind: p.k, column: MAIL_KINDS[p.k] };
  } catch {
    return null;
  }
}
