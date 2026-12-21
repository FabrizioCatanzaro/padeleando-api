import { Link, Text } from 'react-email';
import Layout from './Layout.jsx';
import { Callout, Cta, Eyebrow, Note, Title } from './parts.jsx';
import { color, font, text } from './theme.js';

const TONE = { brand: color.brand, green: color.green, amber: color.amber, danger: color.danger, muted: color.muted };

export default function BookingNotice({
  name = 'Lucía',
  to = 'player',
  tone = 'brand',
  eyebrow = 'Recordatorio',
  title = 'Tu turno en Bela Padel Center',
  intro = 'Te recordamos tu reserva.',
  when = 'Sáb 26/12 · 10:00 a 11:00 · Cancha 3',
  detail = 'Pagado por la app $40.000',
  note = '¿No podés ir? Cancelá desde la app así el club puede ofrecer el turno.',
  url = 'https://padeleando.ar',
  unsubscribeUrl = null,
}) {
  const t = TONE[tone] ?? color.brand;
  return (
    <Layout preview={`${title} · ${when}`}>
      <Eyebrow tone={t}>{eyebrow}</Eyebrow>
      <Title>{title}</Title>
      <Text style={text.p}>{name ? `Hola, ${name}. ` : ''}{intro}</Text>

      <Callout style={{ borderLeft: `4px solid ${t}` }}>
        <Text style={kicker}>Reserva</Text>
        <Text style={big}>{when}</Text>
        {detail ? <Text style={line}>{detail}</Text> : null}
      </Callout>

      <Cta href={url} style={{ margin: '0 0 20px' }}>{to === 'club' ? 'Ver las reservas' : 'Ver mi reserva'}</Cta>
      {note ? <Note>{note}</Note> : null}
      {unsubscribeUrl ? (
        <Text style={unsub}>
          ¿No querés recibir estos mails? <Link href={unsubscribeUrl} style={{ color: color.muted }}>Desactivalos</Link>.
        </Text>
      ) : null}
    </Layout>
  );
}

const unsub = { color: color.muted, fontFamily: font.body, fontSize: '12px', lineHeight: '18px', margin: '16px 0 0' };
const kicker = {
  color: color.muted, fontFamily: font.display, fontSize: '10px', lineHeight: '14px',
  fontWeight: 700, letterSpacing: '2px', textTransform: 'uppercase', margin: '0 0 6px',
};
const big = { color: color.white, fontFamily: font.display, fontSize: '17px', lineHeight: '24px', fontWeight: 700, margin: 0 };
const line = { color: color.content, fontFamily: font.body, fontSize: '15px', lineHeight: '22px', margin: '10px 0 0' };
