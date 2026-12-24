// Helpers del perfil público (GET /groups/user/:username). Los partidos de la
// fase eliminatoria viven en tournaments.bracket (JSONB), no en la tabla
// matches: acá se expanden para que el perfil mida lo mismo que el torneo.
import { comparePairRows } from './tournamentLogic.js';

const ROUNDS = ['dieciseisavos', 'octavos', 'cuartos', 'semis'];

// Todos los nodos de un cuadro con su ronda, tercer puesto incluido.
export function bracketNodes(bracket) {
  if (!bracket) return [];
  return [
    ...ROUNDS.flatMap((r) => (bracket[r] ?? []).map((m) => ({ ...m, round: r }))),
    ...(bracket.final ? [{ ...bracket.final, round: 'final' }] : []),
    ...(bracket.tercer ? [{ ...bracket.tercer, round: 'tercer' }] : []),
  ];
}

// El cuadro principal y, en la copa, el de plata.
const cuadrosDe = (row) => [[row.bracket, ''], [row.bracket_plata, 'plata:']].filter(([b]) => b);

/** Día comparable (YYYY-MM-DD): Neon devuelve las columnas DATE como Date. */
export function dayKey(value) {
  if (!value) return '';
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return String(value).slice(0, 10);
}

/**
 * Partidos ya jugados de un cuadro, sin importar quién los jugó. La página del
 * club necesita el total, no la vista de un jugador: sin esto un club que sólo
 * organiza americanos declara cero partidos, porque el cuadro no está en
 * `matches` sino en el JSONB de `tournaments.bracket`.
 */
export function countBracketPlayed(bracket) {
  return bracketNodes(bracket).filter((m) => m?.winner_id != null).length;
}

/**
 * Expande los partidos jugados del cuadro en los que participó el usuario, con
 * la misma forma que recent_matches.
 */
export function expandBracketMatches(rows) {
  const out = [];

  for (const row of rows) {
    const pairById = Object.fromEntries((row.pairs ?? []).map((p) => [String(p.id), p]));
    const matches = cuadrosDe(row).flatMap(([b, pre]) => bracketNodes(b).map((m) => ({ ...m, key: `${pre}${m.id}`, plata: pre === 'plata:' })));

    for (const m of matches) {
      if (m.winner_id == null || m.pair1_id == null || m.pair2_id == null) continue;
      if (m.score1 == null || m.score2 == null) continue;
      // Un W.O. no se jugó: no cuenta en las estadísticas del jugador.
      if (m.walkover) continue;

      const p1 = pairById[String(m.pair1_id)];
      const p2 = pairById[String(m.pair2_id)];
      if (!p1 || !p2) continue;

      const isMine1 = !!p1.mine;
      const isMine2 = !!p2.mine;
      if (!isMine1 && !isMine2) continue;

      const mine  = isMine1 ? p1 : p2;
      const other = isMine1 ? p2 : p1;
      const myScore  = isMine1 ? m.score1 : m.score2;
      const oppScore = isMine1 ? m.score2 : m.score1;

      const partnerIdx  = mine.my_index === 0 ? 1 : 0;
      const partnerName = mine.names?.[partnerIdx];
      const partnerKey  = mine.keys?.[partnerIdx];

      out.push({
        id:               `bracket:${row.tournament_id}:${m.key}`,
        played_at:        row.day,
        score1:           myScore,
        score2:           oppScore,
        tournament_id:    row.tournament_id,
        group_id:         row.group_id,
        tournament_name:  row.tournament_name,
        tournament_format: row.tournament_format ?? null,
        group_name:       row.group_name,
        visible:          row.visible !== false,
        result:           myScore > oppScore ? 'win' : myScore < oppScore ? 'loss' : 'draw',
        my_score:         myScore,
        opp_score:        oppScore,
        partner_name:     partnerName ?? null,
        partner_key:      partnerKey ?? null,
        duration_seconds: m.duration_seconds ?? null,
        // Los sets del cuadro se guardan desde la perspectiva de pair1: acá salen
        // ya orientados al jugador, por eso is_team1 es siempre true.
        sets_format:      m.sets_format ?? null,
        sets:             Array.isArray(m.sets)
          ? (isMine1 ? m.sets : m.sets.map((s) => ({ s1: s.s2, s2: s.s1 })))
          : [],
        is_team1:         true,
        won:              myScore > oppScore,
        club_id:          row.club_id ?? null,
        opp1_name:        other.names?.[0] ?? null,
        opp2_name:        other.names?.[1] ?? null,
        opp1_key:         other.keys?.[0] ?? null,
        opp2_key:         other.keys?.[1] ?? null,
        bracket_round:    m.round,
        bracket_plata:    !!m.plata,
      });
    }
  }

  return out;
}

/**
 * Títulos de liga/parejas: gana quien tiene más victorias y, a igualdad, mejor
 * diferencia de games. Un empate en la cima cuenta como título para todos.
 * @param {Array} rows { tournament_id, mine, pj, pg, diff }
 */
export function leagueTitleIds(rows) {
  const byTournament = {};
  for (const r of rows) {
    if (r.pj <= 0) continue;
    (byTournament[r.tournament_id] ??= []).push(r);
  }

  // Mismo desempate que la tabla de la jornada (comparePairRows): victorias,
  // diferencia, % de victorias, games a favor. Empatados en todo, comparten título.
  const asRow = (p) => ({ points: p.pts ?? 0, wins: p.pg, diff: p.diff, played: p.pj, gf: p.gf ?? 0, pair_id: '' });
  const titles = [];
  for (const [id, players] of Object.entries(byTournament)) {
    const sorted = [...players].sort((a, b) => comparePairRows(asRow(a), asRow(b)));
    if (sorted[0].pg <= 0) continue;
    const won = sorted.some((p) => p.mine && comparePairRows(asRow(p), asRow(sorted[0])) === 0);
    if (won) titles.push(id);
  }
  return titles;
}

export const countLeagueTitles = (rows) => leagueTitleIds(rows).length;

/** Partidos de torneo, de cuadro y amistosos juntos, del más nuevo al más viejo. */
export function timeline(matchResults, bracketMatches, friendlyMatches) {
  // Dentro de una misma fecha el cuadro va primero: se juega al cierre.
  return [
    ...matchResults.map((r) => ({ ...r, day: dayKey(r.played_at), bracket: false })),
    ...bracketMatches.map((m) => ({ ...m, day: dayKey(m.played_at), bracket: true })),
    ...friendlyMatches.map((m) => ({ ...m, day: dayKey(m.played_at), bracket: false, friendly: true })),
  ].sort((a, b) => (a.day === b.day ? (b.bracket ? 1 : 0) - (a.bracket ? 1 : 0) : (a.day > b.day ? -1 : 1)));
}

/** Racha actual y máxima, sobre resultados ordenados del más reciente al más viejo. */
export function calcStreaks(results) {
  let racha = 0, rachaMax = 0, streak = 0, currentDone = false;
  for (const row of results) {
    if (row.won) {
      streak++;
      rachaMax = Math.max(rachaMax, streak);
      if (!currentDone) racha = streak;
    } else {
      currentDone = true;
      streak = 0;
    }
  }
  return { racha, racha_max: rachaMax };
}

/**
 * Suma los partidos del cuadro a los compañeros frecuentes, agrupando por
 * partner_key igual que la consulta SQL (por nombre fusionaría homónimos).
 */
export function mergeFrequentPartners(partners, bracketMatches, limit = 5) {
  const byKey = new Map();
  for (const p of partners) byKey.set(String(p.partner_key), { ...p });

  for (const m of bracketMatches) {
    if (m.partner_key == null) continue;
    const key = String(m.partner_key);
    const row = byKey.get(key);
    if (row) {
      row.partidos_juntos++;
    } else {
      // Sólo aparece en el cuadro: no tenemos su avatar ni username.
      byKey.set(key, {
        partner_key:     m.partner_key,
        name:            m.partner_name,
        username:        m.partner_username ?? null,
        avatar_url:      m.partner_avatar_url ?? null,
        is_premium:      false,
        partidos_juntos: 1,
      });
    }
  }

  return [...byKey.values()]
    .sort((a, b) => b.partidos_juntos - a.partidos_juntos)
    .slice(0, limit);
}

/**
 * Blanqueo: el rival no hizo ningún game. A un set, el marcador termina N-0;
 * al mejor de tres, el perdedor no ganó games en ningún set. Antes se pedía un
 * 6-0, pero las ligas se juegan a 3, 4 o 6 games y casi nunca aparecía.
 * @param {Array} rows { my_score, opp_score, sets, sets_format }
 */
export function countBlowouts(rows) {
  let dados = 0, sufridos = 0;
  for (const r of rows) {
    if (r.my_score === r.opp_score) continue;
    const sets = Array.isArray(r.sets) ? r.sets.filter((s) => s && s.s1 != null && s.s2 != null && (s.s1 > 0 || s.s2 > 0)) : [];
    const blank = r.sets_format === 3 && sets.length > 0
      ? sets.every((st) => Math.min(st.s1, st.s2) === 0 && (r.my_score > r.opp_score
          ? (r.is_team1 === false ? st.s1 : st.s2) === 0
          : (r.is_team1 === false ? st.s2 : st.s1) === 0))
      : Math.min(r.my_score, r.opp_score) === 0;
    if (!blank) continue;
    if (r.my_score > r.opp_score) dados++;
    else sufridos++;
  }
  return { blanqueos_dados: dados, blanqueos_sufridos: sufridos };
}

/**
 * Sets, sólo sobre partidos al mejor de tres. `disponible: false` mientras no
 * exista ninguno: con un set, "sets ganados" es igual a "partidos ganados".
 */
export function countSetStats(rows) {
  const threeSet = rows.filter((r) => r.sets_format === 3 && Array.isArray(r.sets) && r.sets.length > 0);
  if (threeSet.length === 0) return { disponible: false, partidos: 0, sets_favor: 0, sets_contra: 0, remontadas: 0 };

  let favor = 0, contra = 0, remontadas = 0;
  for (const r of threeSet) {
    const jugados = r.sets.filter((s) => s && s.s1 !== s.s2);
    let perdioPrimero = false;
    jugados.forEach((s, i) => {
      const mio = r.is_team1 ? s.s1 : s.s2;
      const suyo = r.is_team1 ? s.s2 : s.s1;
      if (mio > suyo) favor++;
      else {
        contra++;
        if (i === 0) perdioPrimero = true;
      }
    });
    if (perdioPrimero && r.won) remontadas++;
  }
  return { disponible: true, partidos: threeSet.length, sets_favor: favor, sets_contra: contra, remontadas };
}

/**
 * Suma los partidos del cuadro a las series por día de la semana y por club.
 * @param {Array} weekdays { dow, partidos, victorias } — DOW de Postgres, 0 = domingo
 */
export function mergeWeekdayAndClub(weekdays, clubs, bracketMatches) {
  const byDow = new Map((weekdays ?? []).map((w) => [w.dow, { ...w }]));
  const byClub = new Map((clubs ?? []).map((c) => [String(c.id), { ...c }]));

  for (const m of bracketMatches) {
    if (m.played_at) {
      // Mediodía para que el desplazamiento horario no corra el día.
      const dow = new Date(`${m.played_at}T12:00:00`).getDay();
      const row = byDow.get(dow) ?? { dow, partidos: 0, victorias: 0 };
      row.partidos++;
      if (m.result === 'win') row.victorias++;
      byDow.set(dow, row);
    }
    let club = m.club_id != null ? byClub.get(String(m.club_id)) : null;
    if (!club && m.club_id != null && m.club_name) {
      club = { id: m.club_id, name: m.club_name, location_name: m.club_location ?? null, photo_url: m.club_photo ?? null, partidos: 0, victorias: 0, torneos: 0 };
      byClub.set(String(m.club_id), club);
    }
    if (club) {
      club.partidos++;
      if (m.result === 'win') club.victorias++;
    }
  }

  return {
    weekdayStats: [...byDow.values()].sort((a, b) => a.dow - b.dow),
    clubStats: [...byClub.values()].sort((a, b) => b.partidos - a.partidos).slice(0, 5),
  };
}

/** Partidos y victorias del cuadro por usuario, para el ranking entre seguidos. */
export function bracketStatsByUser(rows) {
  const out = new Map();
  const add = (uid, won) => {
    if (!uid) return;
    const row = out.get(String(uid)) ?? { partidos: 0, victorias: 0 };
    row.partidos++;
    if (won) row.victorias++;
    out.set(String(uid), row);
  };

  for (const row of rows) {
    const pairById = Object.fromEntries((row.pairs ?? []).map((p) => [String(p.id), p]));
    const matches = cuadrosDe(row).flatMap(([b]) => bracketNodes(b));
    for (const m of matches) {
      if (m.winner_id == null || m.pair1_id == null || m.pair2_id == null) continue;
      if (m.walkover) continue;
      for (const pairId of [m.pair1_id, m.pair2_id]) {
        const pair = pairById[String(pairId)];
        if (!pair) continue;
        const won = String(m.winner_id) === String(pairId);
        (pair.user_ids ?? []).forEach((uid) => add(uid, won));
      }
    }
  }
  return out;
}

/** Ranking entre el usuario y la gente que sigue, ordenado por victorias. */
export function buildFollowRanking(rows, bracketByUser, ownerId) {
  return rows
    .map((r) => {
      const extra = bracketByUser.get(String(r.id)) ?? { partidos: 0, victorias: 0 };
      const partidos = r.partidos + extra.partidos;
      const victorias = r.victorias + extra.victorias;
      return {
        id: r.id,
        name: r.name,
        username: r.username,
        avatar_url: r.avatar_url,
        is_premium: !!r.is_premium,
        is_me: String(r.id) === String(ownerId),
        partidos,
        victorias,
        win_rate: partidos > 0 ? Math.round((victorias / partidos) * 100) : 0,
      };
    })
    .filter((r) => r.partidos > 0)
    .sort((a, b) => b.victorias - a.victorias || b.win_rate - a.win_rate || b.partidos - a.partidos);
}

/** Suma los partidos del bracket a las series diaria y mensual. */
export function mergeActivity(dailyActivity, monthlyStats, bracketMatches) {
  const daily = Object.fromEntries((dailyActivity ?? []).map((d) => [d.day, d.partidos]));
  const monthly = Object.fromEntries(
    (monthlyStats ?? []).map((m) => [m.month, { partidos: m.partidos, victorias: m.victorias }])
  );

  for (const m of bracketMatches) {
    if (!m.played_at) continue;
    daily[m.played_at] = (daily[m.played_at] ?? 0) + 1;

    const month = m.played_at.slice(0, 7);
    const row = (monthly[month] ??= { partidos: 0, victorias: 0 });
    row.partidos++;
    if (m.result === 'win') row.victorias++;
  }

  return {
    dailyActivity: Object.entries(daily)
      .map(([day, partidos]) => ({ day, partidos }))
      .sort((a, b) => (a.day < b.day ? -1 : 1)),
    monthlyStats: Object.entries(monthly)
      .map(([month, v]) => ({ month, ...v }))
      .sort((a, b) => (a.month < b.month ? -1 : 1)),
  };
}

/**
 * Amistosos confirmados con la misma forma que los partidos del cuadro, para
 * sumarlos con las mismas funciones. Los sets salen orientados al jugador.
 * @param {Array} rows { id, day, score1, score2, sets_format, sets, club_id, club_name, players }
 */
export function expandFriendlyMatches(rows, ownerId, viewerId = null) {
  const out = [];
  for (const row of rows) {
    const players = row.players ?? [];
    const me = players.find((p) => p.user_id === ownerId);
    if (!me || row.score1 == null || row.score2 == null) continue;
    const mine1 = me.team === 1;
    const myScore = mine1 ? row.score1 : row.score2;
    const oppScore = mine1 ? row.score2 : row.score1;
    const partner = players.find((p) => p.team === me.team && p.position !== me.position) ?? null;
    const rivals = players.filter((p) => p.team !== me.team);
    // Por link: sólo lo abre quien jugó; el resto ve el resultado.
    const hidden = row.visibility === 'link' && !players.some((p) => viewerId && p.user_id === viewerId);
    out.push({
      id:               `friendly:${row.id}`,
      friendly_id:      row.id,
      source:           'amistoso',
      played_at:        row.day,
      score1:           myScore,
      score2:           oppScore,
      tournament_id:    null,
      group_id:         null,
      tournament_name:  null,
      group_name:       null,
      club_name:        row.club_name ?? null,
      club_location:    row.club_location ?? null,
      club_photo:       row.club_photo ?? null,
      visible:          true,
      private_friendly: hidden,
      result:           myScore > oppScore ? 'win' : 'loss',
      my_score:         myScore,
      opp_score:        oppScore,
      partner_name:     partner?.name ?? null,
      partner_key:      partner ? (partner.user_id ?? `amistoso:${String(partner.name ?? '').trim().toLowerCase()}`) : null,
      partner_username: partner?.username ?? null,
      partner_avatar_url: partner?.avatar_url ?? null,
      duration_seconds: null,
      sets_format:      row.sets_format ?? null,
      sets:             Array.isArray(row.sets) ? (mine1 ? row.sets : row.sets.map((s) => ({ s1: s.s2, s2: s.s1 }))) : [],
      is_team1:         true,
      won:              myScore > oppScore,
      club_id:          row.club_id ?? null,
      opp1_name:        rivals[0]?.name ?? null,
      opp2_name:        rivals[1]?.name ?? null,
      opp1_key:         rivals[0] ? (rivals[0].user_id ?? `amistoso:${String(rivals[0].name ?? '').trim().toLowerCase()}`) : null,
      opp2_key:         rivals[1] ? (rivals[1].user_id ?? `amistoso:${String(rivals[1].name ?? '').trim().toLowerCase()}`) : null,
      opp1_username:    rivals[0]?.username ?? null,
      opp2_username:    rivals[1]?.username ?? null,
    });
  }
  return out;
}

/** Partidos y victorias de amistosos por usuario, en el formato de bracketStatsByUser. */
export function addFriendlyStatsByUser(byUser, rows) {
  for (const r of rows) {
    const key = String(r.id);
    const row = byUser.get(key) ?? { partidos: 0, victorias: 0 };
    row.partidos += r.partidos;
    row.victorias += r.victorias;
    byUser.set(key, row);
  }
  return byUser;
}

/** Finales del cuadro (oro y plata) que jugó el usuario. Van en el plan gratis. */
export function finalsSummary(bracketMatches = []) {
  const finals = bracketMatches.filter((m) => m.bracket_round === 'final');
  return {
    finales_jugadas: finals.length,
    finales_ganadas: finals.filter((m) => m.result === 'win').length,
  };
}

/**
 * Primer y último torneo jugado, a partir de tournamentSpanQuery. Un torneo de
 * una categoría privada da la fecha pero no el nombre.
 */
export function tournamentSpan(rows = []) {
  if (!rows.length) return { primer_torneo: null, ultimo_torneo: null };
  const pick = (r, day) => ({
    date: day,
    tournament_id: r.visible ? r.id : null,
    group_id:      r.visible ? r.group_id : null,
    name:          r.visible ? r.name : null,
  });
  const first = [...rows].sort((a, b) => (a.first_day < b.first_day ? -1 : a.first_day > b.first_day ? 1 : 0))[0];
  const last  = [...rows].sort((a, b) => (a.last_day > b.last_day ? -1 : a.last_day < b.last_day ? 1 : 0))[0];
  return { primer_torneo: pick(first, first.first_day), ultimo_torneo: pick(last, last.last_day) };
}

/** 'YYYY-MM' del primero de los últimos `n` meses, contando el actual. */
export function recentMonthLimit(n, now = new Date()) {
  const d = new Date(now.getFullYear(), now.getMonth() - (n - 1), 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

/**
 * Historial público: intercala por fecha (dentro de un día, el cuadro primero)
 * y le saca nombre e ids a los partidos de categorías privadas.
 */
export function publicMatchList(list) {
  return [...list]
    .sort((a, b) => {
      const da = dayKey(a.played_at), db = dayKey(b.played_at);
      if (da !== db) return da > db ? -1 : 1;
      return (b.bracket_round ? 1 : 0) - (a.bracket_round ? 1 : 0);
    })
    .map(({ visible, ...m }) => (visible === false
      ? { ...m, tournament_id: null, group_id: null, tournament_name: null, tournament_format: null, group_name: null, private_group: true }
      : m));
}

/** Compañeros con los que jugó al menos esta cantidad de partidos para mostrar su %. */
export const MIN_PARTNER = 10;
/** Rivales enfrentados al menos esta cantidad de veces. */
export const MIN_RIVAL = 5;
/** Partidos mínimos contra alguien para ser rival favorito o némesis. */
export const MIN_HIGHLIGHT_RIVAL = 3;
const ROUND_ORDER = ['dieciseisavos', 'octavos', 'cuartos', 'semis', 'final'];

/**
 * Compañeros, rivales, formatos y rondas del cuadro (Jugador+). Una persona
 * se identifica por su usuario si tiene cuenta y, si no, por su ficha en cada
 * categoría (decisión de Fabri 2026-12-03: no fusionar homónimos).
 * @param {Array} matches filas con { won|result, tournament_format, source,
 *   partner_key, partner_name, partner_username, opp1_key, opp1_name,
 *   opp1_username, opp2_key, opp2_name, opp2_username, bracket_round }
 */
export function peopleStats(matches = [], { limit = 6 } = {}) {
  const partners = new Map();
  const rivals = new Map();
  const formats = {};
  const rounds = {};
  const add = (map, key, name, username, won) => {
    if (!key) return;
    const k = String(key);
    const row = map.get(k) ?? { key: k, name: name ?? null, username: username ?? null, partidos: 0, victorias: 0 };
    row.partidos += 1;
    if (won) row.victorias += 1;
    if (!row.username && username) row.username = username;
    if (!row.name && name) row.name = name;
    map.set(k, row);
  };
  for (const m of matches) {
    const won = m.won ?? m.result === 'win';
    add(partners, m.partner_key, m.partner_name, m.partner_username, won);
    add(rivals, m.opp1_key, m.opp1_name, m.opp1_username, won);
    add(rivals, m.opp2_key, m.opp2_name, m.opp2_username, won);
    const f = m.source === 'amistoso' ? 'amistoso' : m.tournament_format;
    if (f) {
      formats[f] ??= { partidos: 0, victorias: 0 };
      formats[f].partidos += 1;
      if (won) formats[f].victorias += 1;
    }
    if (m.bracket_round && ROUND_ORDER.includes(m.bracket_round)) {
      rounds[m.bracket_round] ??= { partidos: 0, victorias: 0 };
      rounds[m.bracket_round].partidos += 1;
      if (won) rounds[m.bracket_round].victorias += 1;
    }
  }
  const pct = (r) => (r.partidos > 0 ? r.victorias / r.partidos : 0);
  const losses = (r) => r.partidos - r.victorias;
  const pickBy = (list, cmp) => (list.length ? [...list].sort(cmp)[0] : null);
  const allPartners = [...partners.values()].filter((r) => r.partidos >= MIN_PARTNER);
  const allRivals = [...rivals.values()].filter((r) => r.partidos >= MIN_HIGHLIGHT_RIVAL);
  const favorite = pickBy(allRivals.filter((r) => r.victorias > 0), (a, b) => b.victorias - a.victorias || losses(a) - losses(b));
  const nemesis = pickBy(allRivals.filter((r) => losses(r) > 0), (a, b) => losses(b) - losses(a) || a.victorias - b.victorias);
  return {
    // Mejor compañero: el % más alto desde 10 partidos juntos. Rival favorito:
    // al que más veces le ganó. Némesis: el que más veces le ganó a él.
    best_partner: pickBy(allPartners, (a, b) => pct(b) - pct(a) || b.partidos - a.partidos),
    favorite_rival: favorite,
    nemesis: nemesis && (!favorite || nemesis.key !== favorite.key) ? nemesis : null,
    partners: [...partners.values()].filter((r) => r.partidos >= MIN_PARTNER)
      .sort((a, b) => b.partidos - a.partidos).slice(0, limit),
    // Los que más enfrentó; a igualdad, el balance más parejo primero no importa.
    rivals: [...rivals.values()].filter((r) => r.partidos >= MIN_RIVAL)
      .sort((a, b) => b.partidos - a.partidos || pct(a) - pct(b)).slice(0, limit),
    formats,
    rounds: ROUND_ORDER.filter((r) => rounds[r]).map((r) => ({ round: r, ...rounds[r] })),
  };
}

// Suma las tres filas de playedRowsQueries: tabla de partidos, cuadros y amistosos.
export function sumPlayed(userId, base, bracketRows, friendly) {
  const bracket = bracketStatsByUser(bracketRows).get(String(userId)) ?? { partidos: 0, victorias: 0 };
  return {
    partidos: base.partidos + bracket.partidos + friendly.partidos,
    victorias: base.victorias + bracket.victorias + friendly.victorias,
  };
}
