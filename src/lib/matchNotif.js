import { uid } from '../uid.js';
import { hasStarted } from './registrations.js';

const hora = (v) => (v ? String(v).slice(0, 5) : null);
const dia = (v) => (v ? String(v).slice(0, 10) : null);
const datos = (r) => [dia(r?.scheduled_date), hora(r?.scheduled_at), r?.court_id ?? r?.court ?? null];
export const hoyArgentina = (now = new Date()) => new Date(now.getTime() - 3 * 3600e3).toISOString().slice(0, 10);

/**
 * Qué se avisa al guardar un partido del fixture: `programado` la primera vez,
 * `cambio` si ya tenía día, hora o cancha, `postergado`, o null si no cambió nada.
 */
export function tipoDeAviso(antes, ahora, hoy) {
  const [a, b] = [datos(antes), datos(ahora)];
  if (b[0] && b[0] < hoy) return null;
  if (ahora.postponed) return antes?.postponed ? null : 'postergado';
  const tenia = a.some((v) => v != null);
  const equipos = (r) => [r?.team1_p1, r?.team1_p2, r?.team2_p1, r?.team2_p2].join('|');
  const cambio = a.some((v, i) => v !== b[i]) || (antes?.postponed ?? false)
    || (antes != null && equipos(antes) !== equipos(ahora));
  if (!cambio || (!tenia && b.every((v) => v == null))) return null;
  return tenia ? 'cambio' : 'programado';
}

/** Fila de scheduled_matches → partido a avisar. */
export const deProgramado = (row, kind) => ({
  ref: row.id, kind, teams: [[row.team1_p1, row.team1_p2], [row.team2_p1, row.team2_p2]],
  date: dia(row.scheduled_date), time: hora(row.scheduled_at), court: row.court, courtId: row.court_id, round: row.round ?? null,
});

const RONDAS = ['dieciseisavos', 'octavos', 'cuartos', 'semis', 'tercer', 'final'];
const nodos = (b) => RONDAS.flatMap((phase) => [b?.[phase] ?? []].flat().map((m) => ({ m, phase })));
// Los dos cuadros repiten los ids de sus cruces.
const refCruce = (id, plata) => (plata ? `plata:${id}` : id);

/** Cruce del cuadro → partido a avisar; `solo` limita el aviso a un lado. */
function deCruce({ m, phase }, kind, plata, solo) {
  const p = m.programado;
  return {
    ref: refCruce(m.id, plata), kind, pairs: [m.pair1_id, m.pair2_id], solo, phase,
    date: dia(p?.date), time: hora(p?.time), court: p?.court, courtId: p?.court_id,
  };
}

/** Aviso al programar un cruce, o null si no cambió nada o ya se jugó. */
export function avisoDeCruce(bracket, matchId, antes, { plata = false, hoy }) {
  const nodo = nodos(bracket).find(({ m }) => m.id === matchId);
  if (!nodo || nodo.m.winner_id != null) return null;
  const fila = (p) => ({ scheduled_date: p?.date, scheduled_at: p?.time, court: p?.court, court_id: p?.court_id });
  const kind = tipoDeAviso(antes && fila(antes), fila(nodo.m.programado), hoy);
  return kind && deCruce(nodo, kind, plata);
}

/** Parejas que al cargar un resultado llegaron a un cruce que ya estaba programado. */
export function avisosDeAvance(antes, despues, { plata = false, hoy }) {
  const previos = new Map(nodos(antes).map(({ m }) => [m.id, m]));
  return nodos(despues).flatMap((nodo) => {
    const { m } = nodo;
    const p = m.programado;
    if (!p || m.winner_id != null || (p.date && p.date < hoy)) return [];
    const solo = ['pair1_id', 'pair2_id'].flatMap((k, i) => (m[k] != null && previos.get(m.id)?.[k] !== m[k] ? [i] : []));
    return solo.length ? [deCruce(nodo, 'programado', plata, solo)] : [];
  });
}

/** Una notificación por jugador con cuenta; `players` y `courts` son Maps por id. */
export function armarAvisos(items, { players, courts, actorId, oculto = false }) {
  const out = [];
  for (const it of items) {
    const nombre = it.courtId ? courts.get(it.courtId) : null;
    const court = nombre ?? (it.court != null ? String(it.court) : null);
    it.teams.forEach((team, i) => {
      if (it.solo && !it.solo.includes(i)) return;
      const rivales = it.teams[1 - i].map((id) => players.get(id)?.name).filter(Boolean);
      for (const id of team) {
        const p = players.get(id);
        if (!p?.user_id || p.user_id === actorId || !p.notify) continue;
        out.push({
          user_id: p.user_id, ref: it.ref,
          body: JSON.stringify({
            ref: it.ref, kind: it.kind, date: it.date ?? null, time: it.time ?? null, court,
            round: it.round ?? null, phase: it.phase ?? null, rival: oculto ? null : rivales.join(' & ') || null,
          }),
        });
      }
    });
  }
  return out;
}

/**
 * Avisa a los jugadores con cuenta de esos partidos. Reemplaza el aviso sin leer
 * del mismo partido, y nunca lanza: un aviso no puede tirar abajo el guardado.
 * Cada partido lleva `teams` (ids de jugadores) o `pairs` (ids de parejas).
 */
export async function notifyMatches(sql, tournamentId, actorId, items) {
  try {
    if (!items.length) return 0;
    const [rows, pairs, courts, [t]] = await Promise.all([
      sql`SELECT p.id, p.user_id, COALESCE(u.name, p.name) AS name, COALESCE(u.notify_matches, true) AS notify
          FROM tournament_players tp JOIN players p ON p.id = tp.player_id LEFT JOIN users u ON u.id = p.user_id
          WHERE tp.tournament_id = ${tournamentId}`,
      sql`SELECT id, p1_id, p2_id FROM pairs WHERE tournament_id = ${tournamentId}`,
      sql`SELECT cc.id, cc.name FROM club_courts cc JOIN tournaments t ON t.club_id = cc.club_id WHERE t.id = ${tournamentId}`,
      sql`SELECT t.status, t.bracket, t.live_match, t.event_date::text AS event_date, t.event_time,
                 (SELECT COUNT(*)::int FROM matches m WHERE m.tournament_id = t.id) AS jugados,
                 (SELECT COUNT(*)::int FROM tournament_fechas f WHERE f.tournament_id = t.id) AS fechas
          FROM tournaments t WHERE t.id = ${tournamentId}`,
    ]);
    if (!t || t.status === 'finished') return 0;
    const byPair = new Map(pairs.map((p) => [String(p.id), [p.p1_id, p.p2_id]]));
    const avisos = armarAvisos(
      items.map((it) => ({ ...it, teams: it.teams ?? it.pairs.map((id) => byPair.get(String(id)) ?? []) })),
      {
        players: new Map(rows.map((r) => [r.id, r])), courts: new Map(courts.map((c) => [c.id, c.name])), actorId,
        oculto: !hasStarted(t, t.jugados) && t.fechas === 0,
      },
    );
    if (!avisos.length) return 0;
    const users = avisos.map((a) => a.user_id);
    await sql.transaction([
      sql`DELETE FROM notifications n USING UNNEST(${users}::text[], ${avisos.map((a) => `%"ref":"${a.ref}"%`)}::text[]) AS v(user_id, ref)
          WHERE n.type = 'match_scheduled' AND n.read = false AND n.entity_id = ${tournamentId}
            AND n.user_id = v.user_id AND n.body LIKE v.ref`,
      sql`INSERT INTO notifications (id, user_id, type, actor_id, entity_id, body)
          SELECT v.id, v.user_id, 'match_scheduled', ${actorId}, ${tournamentId}, v.body
          FROM UNNEST(${avisos.map(() => uid())}::text[], ${users}::text[], ${avisos.map((a) => a.body)}::text[]) AS v(id, user_id, body)`,
    ]);
    return avisos.length;
  } catch (err) {
    console.error('No se pudo avisar de los partidos:', err.message);
    return 0;
  }
}

/** Partido en vivo que recibe cancha. */
export const deVivo = (e) => ({
  ref: e.scheduledId ?? (e.bracketMatchId ? refCruce(e.bracketMatchId, e.cup === 'plata') : e.id), kind: 'cancha', teams: [e.team1Ids, e.team2Ids], court: e.court, courtId: e.courtId, phase: e.phase,
});
