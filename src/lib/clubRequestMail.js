// Mail a quien pidió sumar un club cuando el admin decide; Resend y el JSX se cargan al enviar.

export const CLUB_DECISION_TEXT = {
  approved: { subject: 'Tu club ya está en Padeleando', line: 'Ya aparece en la búsqueda de clubes.' },
  owner:    { subject: 'Tu club ya está a tu nombre',   line: 'Lo gestionás desde "Tus clubes".' },
  unclaimed: { subject: 'Tu club ya está en Padeleando', line: 'No pudimos verificar que seas el dueño. Escribinos si querés reclamarlo de nuevo.' },
  rejected: { subject: 'No pudimos sumar tu club',      line: null },
};

/** Contenido del mail. Sin efectos: se prueba solo. */
export function clubDecisionMailContent({ kind, reason, clubName, clubId, base = '' }) {
  const meta = CLUB_DECISION_TEXT[kind];
  if (!meta) return null;
  const line = kind === 'rejected' ? (reason?.trim() || 'Revisá los datos y volvé a pedirlo.') : meta.line;
  const status = kind === 'owner' ? 'owner' : kind === 'rejected' ? 'rejected' : 'approved';
  const url = clubId ? `${base}/club/${clubId}` : `${base}/padeleros/clubes`;
  return { subject: `${meta.subject}: ${clubName}`, clubName, status, line, url };
}

export async function sendClubDecisionMail(sql, { userId, kind, reason, clubName, clubId }) {
  if (!process.env.RESEND_API_KEY) return;
  const [user] = await sql`SELECT name, email FROM users WHERE id = ${userId} AND email IS NOT NULL`;
  if (!user) return;
  const content = clubDecisionMailContent({ kind, reason, clubName, clubId, base: process.env.FRONTEND_URL ?? '' });
  if (!content) return;
  const [{ Resend }, { createElement }, { default: Template }] = await Promise.all([
    import('resend'), import('react'), import('../emails/ClubRequestDecision.jsx'),
  ]);
  const resend = new Resend(process.env.RESEND_API_KEY);
  const from = process.env.MAIL_FROM || 'Padeleando <onboarding@resend.dev>';
  await resend.emails.send({
    from, to: user.email, subject: content.subject,
    react: createElement(Template, { ...content, name: user.name }),
  }).catch((e) => console.error('mail de solicitud de club a', userId, e));
}
