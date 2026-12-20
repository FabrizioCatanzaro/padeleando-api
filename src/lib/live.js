import { uid } from '../uid.js';

// Un set de padel termina 7-5 o 7-6: nadie pasa de 7.
export const MAX_GAMES = 7;
const MAX_LABEL = 120;

const isInt = (v) => Number.isInteger(v);
const cleanLabel = (v) => (typeof v === 'string' ? v.trim().slice(0, MAX_LABEL) : '');

function hashId(str) {
  let h = 5381;
  for (let i = 0; i < str.length; i += 1) h = ((h << 5) + h + str.charCodeAt(i)) >>> 0;
  return `lg${h.toString(36)}`;
}

export function setWinner(s) {
  if (!s || s.s1 === s.s2) return null;
  return s.s1 > s.s2 ? 1 : 2;
}

export function visibleSetsCount(format, sets) {
  if (format === 1) return 1;
  if (format !== 3 || !sets?.length) return 0;
  if (!setWinner(sets[0])) return 1;
  if (!sets[1] || !setWinner(sets[1])) return 2;
  const w = [sets[0], sets[1]].map(setWinner);
  return w[0] === w[1] ? 2 : 3;
}

// Marcador que se guarda: a 1 set son los games, a 3 los sets ganados.
export function liveScore(entry) {
  const sets = entry.sets ?? [];
  if (entry.setsFormat !== 3) {
    const s = sets[0] ?? { s1: 0, s2: 0 };
    return [s.s1, s.s2];
  }
  return sets.slice(0, visibleSetsCount(3, sets)).reduce(([a, b], s) => {
    const w = setWinner(s);
    return [a + (w === 1 ? 1 : 0), b + (w === 2 ? 1 : 0)];
  }, [0, 0]);
}

export function elapsedSeconds(entry, now) {
  if (entry.startedAt == null) return null;
  const end = entry.pausedAt ?? now;
  return Math.max(0, Math.floor((end - entry.startedAt - (entry.pausedMs ?? 0)) / 1000));
}

function cleanSets(sets, format) {
  const max = format === 3 ? 3 : 1;
  const list = Array.isArray(sets) ? sets.slice(0, max) : [];
  const out = list
    .filter((s) => s && isInt(s.s1) && isInt(s.s2))
    .map((s) => ({ s1: Math.min(Math.max(s.s1, 0), MAX_GAMES), s2: Math.min(Math.max(s.s2, 0), MAX_GAMES) }));
  return out.length ? out : [{ s1: 0, s2: 0 }];
}

// Lleva cualquier entrada a la forma actual; a las del cliente viejo les da un id estable.
export function normalizeEntry(e) {
  if (!e || typeof e !== 'object') return null;
  const setsFormat = e.setsFormat === 3 ? 3 : 1;
  const id = typeof e.id === 'string' && e.id
    ? e.id
    : hashId(`${e.team1Label ?? ''}|${e.team2Label ?? ''}|${e.startedAt ?? ''}|${e.phase ?? ''}|${e.cup ?? ''}`);
  return {
    id,
    source: e.source === 'bracket' || (e.source == null && e.phase && e.phase !== 'previa') ? 'bracket' : 'match',
    bracketMatchId: e.bracketMatchId ?? null,
    cup: e.cup ?? null,
    phase: e.phase ?? null,
    scheduledId: e.scheduledId ?? null,
    team1Ids: Array.isArray(e.team1Ids) ? e.team1Ids : [],
    team2Ids: Array.isArray(e.team2Ids) ? e.team2Ids : [],
    team1Label: cleanLabel(e.team1Label),
    team2Label: cleanLabel(e.team2Label),
    court: e.court ?? null,
    courtId: e.courtId ?? null,
    setsFormat,
    sets: cleanSets(e.sets, setsFormat),
    startedAt: isInt(e.startedAt) ? e.startedAt : null,
    pausedAt: isInt(e.pausedAt) ? e.pausedAt : null,
    pausedMs: isInt(e.pausedMs) ? e.pausedMs : 0,
    version: isInt(e.version) ? e.version : 1,
    updatedAt: isInt(e.updatedAt) ? e.updatedAt : null,
  };
}

export function normalizeLive(list) {
  return Array.isArray(list) ? list.map(normalizeEntry).filter(Boolean) : [];
}

const courtOk = (c) => c == null || (isInt(c) && c >= 1 && c <= 99);

// Valida el cuerpo de POST /live y arma la entrada nueva.
export function parseLiveStart(body, ctx, now) {
  if (ctx.status === 'finished') return { error: 'El torneo está finalizado' };
  const b = body ?? {};
  const source = b.source === 'bracket' ? 'bracket' : 'match';
  const setsFormat = b.setsFormat === 3 ? 3 : 1;
  if (!courtOk(b.court)) return { error: 'Cancha inválida' };

  const team1Ids = Array.isArray(b.team1Ids) ? b.team1Ids.filter((x) => typeof x === 'string' && x) : [];
  const team2Ids = Array.isArray(b.team2Ids) ? b.team2Ids.filter((x) => typeof x === 'string' && x) : [];
  if (source === 'match') {
    if (team1Ids.length !== 2 || team2Ids.length !== 2) return { error: 'Faltan jugadores' };
    if (new Set([...team1Ids, ...team2Ids]).size !== 4) return { error: 'Los 4 jugadores deben ser distintos' };
  } else if (typeof b.bracketMatchId !== 'string' || !b.bracketMatchId) {
    return { error: 'Falta el partido del cuadro' };
  }
  const team1Label = cleanLabel(b.team1Label);
  const team2Label = cleanLabel(b.team2Label);
  if (!team1Label || !team2Label) return { error: 'Faltan los nombres de las parejas' };

  return {
    entry: {
      id: uid(),
      source,
      bracketMatchId: source === 'bracket' ? b.bracketMatchId : null,
      cup: source === 'bracket' && b.cup === 'plata' ? 'plata' : (source === 'bracket' ? 'oro' : null),
      phase: typeof b.phase === 'string' ? b.phase.slice(0, 30) : (source === 'match' && ctx.format === 'americano' ? 'previa' : null),
      scheduledId: typeof b.scheduledId === 'string' ? b.scheduledId : null,
      team1Ids, team2Ids, team1Label, team2Label,
      court: b.court ?? null,
      courtId: typeof b.courtId === 'string' ? b.courtId : null,
      setsFormat,
      sets: [{ s1: 0, s2: 0 }],
      startedAt: b.start === false ? null : now,
      pausedAt: null,
      pausedMs: 0,
      version: 1,
      updatedAt: now,
    },
  };
}

// Mismo partido del fixture, mismo cruce del cuadro o un jugador ocupado.
export function liveConflict(list, entry) {
  for (const e of list) {
    if (entry.scheduledId && e.scheduledId === entry.scheduledId) return 'Ese partido ya está en juego';
    if (entry.bracketMatchId && e.bracketMatchId === entry.bracketMatchId && (e.cup ?? 'oro') === (entry.cup ?? 'oro')) {
      return 'Ese partido del cuadro ya está en juego';
    }
    const ids = new Set([...e.team1Ids, ...e.team2Ids]);
    if ([...entry.team1Ids, ...entry.team2Ids].some((id) => ids.has(id))) return 'Un jugador ya está jugando otro partido';
  }
  return null;
}

// Devuelve una entrada nueva con la versión incrementada, o un error.
export function applyLiveOp(entry, op, now) {
  const e = { ...entry, sets: entry.sets.map((s) => ({ ...s })) };
  const o = op ?? {};
  switch (o.type) {
    case 'game': {
      if (o.team !== 1 && o.team !== 2) return { error: 'Equipo inválido' };
      if (o.delta !== 1 && o.delta !== -1) return { error: 'Solo se suma o resta un game' };
      const s = e.sets[e.sets.length - 1];
      const k = o.team === 1 ? 's1' : 's2';
      s[k] = Math.min(Math.max(s[k] + o.delta, 0), MAX_GAMES);
      break;
    }
    case 'set': {
      const max = e.setsFormat === 3 ? 3 : 1;
      if (!isInt(o.index) || o.index < 0 || o.index >= max || o.index > e.sets.length) return { error: 'Set inválido' };
      if (!isInt(o.s1) || !isInt(o.s2) || o.s1 < 0 || o.s2 < 0 || o.s1 > MAX_GAMES || o.s2 > MAX_GAMES) return { error: 'Games inválidos' };
      e.sets[o.index] = { s1: o.s1, s2: o.s2 };
      break;
    }
    case 'next_set': {
      if (e.setsFormat !== 3 || e.sets.length >= 3) return { error: 'No hay otro set' };
      if (!setWinner(e.sets[e.sets.length - 1])) return { error: 'El set actual no tiene ganador' };
      e.sets.push({ s1: 0, s2: 0 });
      break;
    }
    case 'format': {
      if (o.setsFormat !== 1 && o.setsFormat !== 3) return { error: 'Formato inválido' };
      e.setsFormat = o.setsFormat;
      e.sets = cleanSets(e.sets, o.setsFormat);
      break;
    }
    case 'start':
      if (e.startedAt == null) e.startedAt = now;
      break;
    case 'pause':
      if (e.startedAt == null || e.pausedAt != null) return { error: 'El reloj no está corriendo' };
      e.pausedAt = now;
      break;
    case 'resume':
      if (e.pausedAt == null) return { error: 'El reloj no está en pausa' };
      e.pausedMs += now - e.pausedAt;
      e.pausedAt = null;
      break;
    case 'court':
      if (!courtOk(o.court)) return { error: 'Cancha inválida' };
      e.court = o.court ?? null;
      e.courtId = typeof o.courtId === 'string' ? o.courtId : null;
      break;
    default:
      return { error: 'Operación desconocida' };
  }
  e.version += 1;
  e.updatedAt = now;
  return { entry: e };
}

// Aplica varias operaciones en orden; la primera que falla corta todo.
export function applyLiveOps(entry, ops, now) {
  const list = Array.isArray(ops) ? ops : [ops];
  if (list.length === 0 || list.length > 10) return { error: 'Entre 1 y 10 operaciones' };
  let cur = entry;
  for (const op of list) {
    const r = applyLiveOp(cur, op, now);
    if (r.error) return r;
    cur = r.entry;
  }
  return { entry: cur };
}

// Hora de inicio y duración sin pausas que el resultado guardado toma de la entrada.
export function finishData(entry, now) {
  if (!entry) return { started_at: null, duration_seconds: null };
  return {
    started_at: entry.startedAt != null ? new Date(entry.startedAt).toISOString() : null,
    duration_seconds: elapsedSeconds(entry, now),
  };
}
