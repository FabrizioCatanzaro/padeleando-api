// Logros del perfil: se calculan del historial, no se guardan. Nombres e íconos en src/utils/achievements.js del front.
import { bracketNodes, countBlowouts, countBracketPlayed, dayKey } from './profileStats.js';
import { esAjustado } from './games.js';

// key, grupo y meta de cada logro; sin meta no hay avance para mostrar.
export const ACHIEVEMENTS = [
  ['primer_partido', 'partidos'], ['habitual', 'partidos', 10], ['medio_centenar', 'partidos', 50],
  ['centenario', 'partidos', 100], ['sin_descanso', 'partidos', 6],
  ['primera_victoria', 'victorias'], ['diegui', 'victorias', 10], ['la_maquina', 'victorias', 50], ['leyenda', 'victorias', 100],
  ['debutante', 'torneos'], ['entusiasta', 'torneos', 10], ['fanatico', 'torneos', 25],
  ['campeon_liga', 'titulos'], ['campeon_americano', 'titulos'], ['campeon_copero', 'titulos'],
  ['tricampeon', 'titulos', 3], ['triple_corona', 'titulos', 3], ['super_americano', 'titulos', 5], ['dinastia', 'titulos', 10],
  ['en_racha', 'cancha', 5], ['imparable', 'cancha', 10], ['mes_sonado', 'cancha'], ['zapatero', 'cancha'], ['bicicleta', 'cancha'],
  ['remontada', 'cancha'], ['maestro_clutch', 'cancha', 10], ['sangre_fria', 'cancha', 10],
  ['primer_amistoso', 'comunidad'], ['versatil', 'comunidad'], ['buen_companero', 'comunidad', 10], ['trotaclubes', 'comunidad', 3],
  ['primera_en_casa', 'organizador'], ['gran_organizador', 'organizador', 10], ['todoterreno', 'organizador', 3],
  ['casa_llena', 'organizador'], ['anfitrion', 'organizador', 100],
  ['padelero', 'especial'],
].map(([key, group, goal = null]) => ({ key, group, goal }));

const CASA_LLENA = 32;
const MES_SONADO_MIN = 5;
const POR_MES = 2;

const no = { earned: false, date: null, count: 0 };
const at = (list, n) => ({ earned: list.length >= n, date: list[n - 1]?.day ?? null, count: list.length });
const byDay = (a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0);

function firstOfEach(list, keyOf) {
  const seen = new Set();
  return list.filter((x) => {
    const k = keyOf(x);
    if (k == null || seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/** Sets jugados de un partido al mejor de tres, como [propios, del rival]. */
export function ownSets(m) {
  if (m.sets_format !== 3 || !Array.isArray(m.sets)) return [];
  return m.sets
    .filter((s) => s && s.s1 != null && s.s2 != null && s.s1 !== s.s2)
    .map((s) => (m.is_team1 === false ? [s.s2, s.s1] : [s.s1, s.s2]));
}

// 2-1 con 7-6 en el tercero: sólo ese resultado asegura que hubo tiebreak.
const wonInTiebreak = (m) => {
  const s = ownSets(m);
  return m.won && s.length === 3 && s[2][0] === 7 && s[2][1] === 6;
};
const isComeback = (m) => wonInTiebreak(m) && ownSets(m)[0][0] < ownSets(m)[0][1];
const isBike = (m) => {
  const s = ownSets(m);
  return m.won && s.length === 2 && s.every(([a, b]) => a === 6 && b === 0);
};

function streak(matches, goal) {
  let run = 0, date = null;
  for (const m of matches) {
    run = m.won ? run + 1 : 0;
    if (run === goal && !date) date = m.day;
  }
  return { earned: !!date, date, count: run };
}

const nextMonth = (ym) => {
  const [y, m] = ym.split('-').map(Number);
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
};

function monthsOf(matches) {
  const out = new Map();
  for (const m of matches) {
    if (!m.day) continue;
    const ym = m.day.slice(0, 7);
    if (!out.has(ym)) out.set(ym, []);
    out.get(ym).push(m);
  }
  return out;
}

function steadyMonths(months, goal, today) {
  let run = 0, prev = null, date = null;
  for (const [ym, list] of months) {
    if (list.length < POR_MES) continue;
    run = prev && nextMonth(prev) === ym ? run + 1 : 1;
    prev = ym;
    if (run === goal && !date) date = list[POR_MES - 1].day;
  }
  // La serie sigue viva si llega al mes en curso o al anterior.
  const now = today.slice(0, 7);
  const alive = prev && (prev >= now || nextMonth(prev) === now);
  return { earned: !!date, date, count: alive ? run : 0 };
}

// Se entrega con el mes terminado: antes, una derrota lo sacaría.
function dreamMonth(months, today) {
  for (const [ym, list] of months) {
    if (ym < today.slice(0, 7) && list.length >= MES_SONADO_MIN && list.every((m) => m.won)) {
      return { earned: true, date: list.at(-1).day, count: 1 };
    }
  }
  return no;
}

/** Títulos por cuadro (oro) de un torneo finalizado, a partir de bracketRowsQuery. */
export function bracketTitles(rows = []) {
  return rows.filter((r) => {
    if (r.tournament_status !== 'finished') return false;
    const final = bracketNodes(r.bracket).find((m) => m.round === 'final');
    return final?.winner_id != null && (r.pairs ?? []).some((p) => p.mine && String(p.id) === String(final.winner_id));
  }).map((r) => ({ tournament_id: r.tournament_id, format: r.tournament_format, day: r.day }));
}

function organizerResults(rows, players) {
  const done = rows
    .filter((t) => t.status === 'finished'
      && (t.match_count ?? 0) + countBracketPlayed(t.bracket) + countBracketPlayed(t.bracket_plata) > 0)
    .map((t) => ({ ...t, day: dayKey(t.last_match_at ?? t.event_date ?? t.created_at) }))
    .sort(byDay);
  const dayById = new Map(done.map((t) => [t.id, t.day]));
  const guests = players
    .filter((p) => dayById.has(p.tournament_id))
    .map((p) => ({ key: p.player_key, day: dayById.get(p.tournament_id) }))
    .sort(byDay);
  return {
    primera_en_casa:  at(done, 1),
    gran_organizador: at(done, 10),
    todoterreno:     at(firstOfEach(done, (t) => t.format), 3),
    casa_llena:      at(done.filter((t) => (t.used_players ?? 0) >= CASA_LLENA), 1),
    anfitrion:       at(firstOfEach(guests, (g) => g.key), 100),
  };
}

/** Logros del perfil. matches va del más viejo al más nuevo; earned y total cuentan sólo los de jugador. */
export function buildAchievements({
  matches = [], titles = [], tournaments = [], organized = [], organizedPlayers = [], planSince = null, isOwner = false, today,
}) {
  const wins = matches.filter((m) => m.won);
  const months = monthsOf(matches);
  const played = tournaments.map((t) => ({ day: dayKey(t.first_day) })).sort(byDay);
  const lastDay = new Map(tournaments.map((t) => [t.id, dayKey(t.last_day)]));
  const cups = titles.map((t) => ({ ...t, day: lastDay.get(t.tournament_id) ?? t.day })).sort(byDay);
  const cupsOf = (format) => cups.filter((t) => t.format === format);
  const friendlies = matches.filter((m) => m.friendly);
  const both = [friendlies[0], played[0]].filter(Boolean).sort(byDay);

  const results = {
    primer_partido: at(matches, 1), habitual: at(matches, 10), medio_centenar: at(matches, 50), centenario: at(matches, 100),
    sin_descanso: steadyMonths(months, 6, today),
    primera_victoria: at(wins, 1), diegui: at(wins, 10), la_maquina: at(wins, 50), leyenda: at(wins, 100),
    debutante: at(played, 1), entusiasta: at(played, 10), fanatico: at(played, 25),
    campeon_liga: at(cupsOf('liga'), 1), campeon_americano: at(cupsOf('americano'), 1), campeon_copero: at(cupsOf('copa'), 1),
    tricampeon: at(cups, 3), triple_corona: at(firstOfEach(cups, (t) => t.format), 3),
    super_americano: at(cupsOf('americano'), 5), dinastia: at(cupsOf('americano'), 10),
    en_racha: streak(matches, 5), imparable: streak(matches, 10), mes_sonado: dreamMonth(months, today),
    zapatero: at(wins.filter((m) => countBlowouts([m]).blanqueos_dados > 0), 1),
    bicicleta: at(wins.filter(isBike), 1), remontada: at(wins.filter(isComeback), 1),
    maestro_clutch: at(wins.filter(wonInTiebreak), 10), sangre_fria: at(wins.filter(esAjustado), 10),
    primer_amistoso: at(friendlies, 1), versatil: at(both, 2),
    buen_companero: at(firstOfEach(matches, (m) => m.partner_key), 10),
    trotaclubes: at(firstOfEach(matches, (m) => m.club_id), 3),
    ...(organized.length > 0 && organizerResults(organized, organizedPlayers)),
    padelero: planSince ? { earned: true, date: dayKey(planSince), count: 1 } : no,
  };

  const all = ACHIEVEMENTS.filter((a) => results[a.key]).map((a) => ({ ...a, ...results[a.key] }));
  const ofPlayer = all.filter((a) => a.group !== 'organizador' && a.group !== 'especial');
  return {
    earned: ofPlayer.filter((a) => a.earned).length,
    total: ofPlayer.length,
    items: all.filter((a) => isOwner || a.earned).map((a) => ({
      key: a.key, group: a.group, earned: a.earned, date: a.earned ? a.date || null : null,
      progress: !a.earned && a.goal ? [a.count, a.goal] : null,
    })),
  };
}
