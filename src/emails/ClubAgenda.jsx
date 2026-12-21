import { Column, Row, Section, Text } from 'react-email';
import Layout from './Layout.jsx';
import { Cta, Eyebrow, Note, Title } from './parts.jsx';
import { color, font, text } from './theme.js';

const TAG = {
  fijo: { label: 'Fijo', tone: color.cyan },
  pendiente: { label: 'Por confirmar', tone: color.amber },
  confirmada: { label: 'Eventual', tone: color.muted },
};

export default function ClubAgenda({
  name = 'Fabrizio',
  club = 'Bela Padel Center',
  title = 'Mañana, martes 22/12',
  items = [
    { start: '19:00', end: '20:30', court: 'Cancha 2', who: 'Grupo Canning', tag: 'fijo', pay: 'Paga en el club' },
    { start: '20:00', end: '21:30', court: 'Cancha 1', who: 'Lucía P.', tag: 'confirmada', pay: 'Seña pagada $19.800' },
  ],
  url = 'https://padeleando.ar',
}) {
  return (
    <Layout preview={`${title}: ${items.length} turnos en ${club}`}>
      <Eyebrow>Agenda de {club}</Eyebrow>
      <Title>{title}</Title>
      <Text style={text.p}>Hola, {name}. Estos son los turnos de mañana.</Text>
      <Section style={{ margin: '0 0 20px' }}>
        {items.map((it, i) => {
          const tag = TAG[it.tag] ?? TAG.confirmada;
          return (
            <Row key={i} style={row}>
              <Column style={{ width: '92px', verticalAlign: 'top' }}>
                <Text style={time}>{it.start}</Text>
                <Text style={small}>a {it.end}</Text>
              </Column>
              <Column style={{ verticalAlign: 'top' }}>
                <Text style={who}>{it.who}</Text>
                <Text style={small}>{it.court}{it.pay ? ` · ${it.pay}` : ''}</Text>
                <Text style={{ ...badge, color: tag.tone, borderColor: tag.tone }}>{tag.label}</Text>
              </Column>
            </Row>
          );
        })}
      </Section>
      <Cta href={url} style={{ margin: '0 0 20px' }}>Ver las reservas</Cta>
      <Note>Podés apagar este mail en la configuración de reservas del club.</Note>
    </Layout>
  );
}

const row = { borderBottom: `1px solid ${color.border}`, padding: '12px 0' };
const time = { color: color.white, fontFamily: font.display, fontSize: '17px', lineHeight: '22px', fontWeight: 700, margin: 0 };
const who = { color: color.white, fontFamily: font.body, fontSize: '15px', lineHeight: '22px', fontWeight: 700, margin: 0 };
const small = { color: color.muted, fontFamily: font.body, fontSize: '13px', lineHeight: '18px', margin: '2px 0 0' };
const badge = {
  display: 'inline-block', border: '1px solid', borderRadius: '4px', padding: '1px 6px', margin: '6px 0 0',
  fontFamily: font.display, fontSize: '10px', lineHeight: '14px', fontWeight: 700, letterSpacing: '1px', textTransform: 'uppercase',
};
