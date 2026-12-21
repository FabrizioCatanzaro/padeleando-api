import { Text } from 'react-email';
import Layout from './Layout.jsx';
import { Callout, Cta, Eyebrow, Title } from './parts.jsx';
import { color, font, text } from './theme.js';

const STATUS = {
  approved: { title: 'Tu club ya está en Padeleando', label: 'Aprobado', tone: color.green, cta: 'Ver el club' },
  owner:    { title: 'Tu club ya está a tu nombre',   label: 'Aprobado', tone: color.green, cta: 'Gestionar el club' },
  rejected: { title: 'No pudimos sumar tu club',      label: 'No aprobado', tone: color.danger, cta: 'Ver los clubes' },
};

export default function ClubRequestDecision({
  name = 'Alex',
  clubName = 'La Esquina Padel',
  status = 'approved',
  line = 'Ya aparece en la búsqueda de clubes.',
  url = 'https://padeleando.ar',
}) {
  const s = STATUS[status] ?? STATUS.approved;
  return (
    <Layout preview={`${s.title}: ${clubName}`}>
      <Eyebrow tone={s.tone}>{s.label}</Eyebrow>
      <Title>{s.title}</Title>
      <Text style={text.p}>Hola, {name}. Revisamos el club que pediste sumar.</Text>

      <Callout style={{ borderLeft: `4px solid ${s.tone}` }}>
        <Text style={kicker}>Club</Text>
        <Text style={club}>{clubName}</Text>
        {line ? <Text style={detail}>{line}</Text> : null}
      </Callout>

      <Cta href={url} style={{ margin: 0 }}>{s.cta}</Cta>
    </Layout>
  );
}

const kicker = {
  color: color.muted,
  fontFamily: font.display,
  fontSize: '10px',
  lineHeight: '14px',
  fontWeight: 700,
  letterSpacing: '2px',
  textTransform: 'uppercase',
  margin: '0 0 6px',
};

const club = {
  color: color.white,
  fontFamily: font.display,
  fontSize: '17px',
  lineHeight: '24px',
  fontWeight: 700,
  margin: 0,
};

const detail = {
  color: color.content,
  fontFamily: font.body,
  fontSize: '15px',
  lineHeight: '22px',
  margin: '10px 0 0',
};
