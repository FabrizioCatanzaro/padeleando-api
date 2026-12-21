// Reglas puras del panel de admin: filtros, órdenes, segmentos de envío y el último movimiento.
import { PLANS } from './planCatalog.js';

export const AR_TZ = 'America/Argentina/Buenos_Aires';

export function parsePage(query = {}, { limit = 25, max = 100 } = {}) {
  const page = Math.max(1, parseInt(query.page ?? '1', 10) || 1);
  const size = Math.min(max, Math.max(1, parseInt(query.limit ?? String(limit), 10) || limit));
  return { page, limit: size, offset: (page - 1) * size };
}

const pick = (value, allowed, fallback) => (allowed.includes(value) ? value : fallback);

const PAID_SUB = `b.plan IS NOT NULL AND b.plan <> 'free'`;

export const USER_FILTERS = {
  todos:        'TRUE',
  plan:         PAID_SUB,
  organizan:    'b.groups_count > 0',
  clubes:       'b.clubs_count > 0',
  sin_verificar: 'b.email_verified_at IS NULL',
  admins:       `b.role = 'admin'`,
};

export const USER_SORTS = {
  recientes: 'b.created_at DESC, b.id',
  actividad: 'b.last_seen_at DESC NULLS LAST, b.created_at DESC, b.id',
  torneos:   'b.tournaments_count DESC, b.created_at DESC, b.id',
};

export function parseUserList(query = {}) {
  return {
    q: String(query.q ?? '').trim(),
    filter: pick(query.filter, Object.keys(USER_FILTERS), 'todos'),
    sort: pick(query.sort, Object.keys(USER_SORTS), 'recientes'),
    ...parsePage(query),
  };
}

const LIVE = `(t.status <> 'finished' AND CASE WHEN jsonb_typeof(t.live_match) = 'array' THEN jsonb_array_length(t.live_match) > 0 ELSE false END)`;
const STARTED = `(t.bracket IS NOT NULL OR EXISTS (SELECT 1 FROM matches m WHERE m.tournament_id = t.id) OR ${LIVE})`;
export const SIGNUP_OPEN = `(t.status <> 'finished' AND t.bracket IS NULL
  AND COALESCE(t.signup_open, g.signup_open, false)
  AND (COALESCE(t.signup_closes_at, g.signup_closes_at) IS NULL OR COALESCE(t.signup_closes_at, g.signup_closes_at) > NOW()))`;

export const TOURNAMENT_STATUS = {
  todos:        'TRUE',
  vivo:         LIVE,
  en_curso:     `(t.status <> 'finished' AND ${STARTED})`,
  inscripcion:  SIGNUP_OPEN,
  sin_arrancar: `(t.status <> 'finished' AND NOT ${STARTED})`,
  finalizados:  `t.status = 'finished'`,
};

export const TOURNAMENT_SORTS = {
  fecha:    'COALESCE(t.event_date, t.created_at::date) DESC, t.created_at DESC, t.id',
  creado:   't.created_at DESC, t.id',
  partidos: 'matches_played DESC, t.created_at DESC, t.id',
};

export const FORMATS = ['liga', 'americano', 'copa'];

export function parseTournamentList(query = {}) {
  return {
    q: String(query.q ?? '').trim(),
    status: pick(query.status, Object.keys(TOURNAMENT_STATUS), 'todos'),
    format: pick(query.format, FORMATS, null),
    sort: pick(query.sort, Object.keys(TOURNAMENT_SORTS), 'fecha'),
    ...parsePage(query),
  };
}

export const CLUB_FILTERS = {
  todos:         'TRUE',
  con_dueno:     'c.owner_id IS NOT NULL',
  sin_dueno:     'c.owner_id IS NULL',
  reservas:      `(c.owner_id IS NOT NULL AND EXISTS (SELECT 1 FROM club_courts cc WHERE cc.club_id = c.id AND cc.active))`,
  mercado_pago:  'c.mp_access_token IS NOT NULL',
  sin_ubicacion: '(c.lat IS NULL OR c.lon IS NULL OR c.province_id IS NULL)',
};

export function parseClubList(query = {}) {
  return {
    q: String(query.q ?? '').trim(),
    filter: pick(query.filter, Object.keys(CLUB_FILTERS), 'todos'),
    ...parsePage(query),
  };
}

// Nodos jugados de un cuadro, sin W.O.: misma regla que el perfil.
export const BRACKET_PLAYED_PATH =
  'lax $.keyvalue() ? (@.key like_regex "^(dieciseisavos|octavos|cuartos|semis|final|tercer)$").value[*] ? (@.winner_id != null && !exists(@.walkover ? (@ == true)))';

export const SEGMENT_PLANS = ['free', ...PLANS];
export const SEGMENT_ROLES = ['organizadores', 'jugadores', 'clubes', 'inscripcion'];
export const MAX_TARGET_USERS = 200;

export function parseSegment(body = {}) {
  const target = body.target;
  if (target === 'all') return { target: 'all' };
  if (target === 'plan') {
    const plans = [...new Set((body.plans ?? []).filter((p) => SEGMENT_PLANS.includes(p)))];
    if (!plans.length) return { error: 'Elegí al menos un plan' };
    return { target, plans };
  }
  if (target === 'role') {
    const roles = [...new Set((body.roles ?? []).filter((r) => SEGMENT_ROLES.includes(r)))];
    if (!roles.length) return { error: 'Elegí al menos un rol' };
    return { target, roles };
  }
  if (target === 'user') {
    const ids = [...new Set((Array.isArray(body.user_ids) ? body.user_ids : []).filter((id) => typeof id === 'string' && id))];
    if (!ids.length) return { error: 'Elegí al menos una persona' };
    if (ids.length > MAX_TARGET_USERS) return { error: `Hasta ${MAX_TARGET_USERS} personas por envío` };
    return { target, ids };
  }
  return { error: 'Destinatarios inválidos' };
}

const ACTIVE_PAID = `s.status = 'active' AND (s.ends_at IS NULL OR s.ends_at > NOW())`;

const ROLE_SQL = {
  organizadores: 'EXISTS (SELECT 1 FROM groups g WHERE g.user_id = u.id)',
  jugadores: `(EXISTS (SELECT 1 FROM players p JOIN tournament_players tp ON tp.player_id = p.id WHERE p.user_id = u.id)
    OR EXISTS (SELECT 1 FROM friendly_match_players fp WHERE fp.user_id = u.id))`,
  clubes: 'EXISTS (SELECT 1 FROM clubs c WHERE c.owner_id = u.id)',
  inscripcion: `EXISTS (SELECT 1 FROM tournaments t JOIN groups g ON g.id = t.group_id WHERE g.user_id = u.id AND ${SIGNUP_OPEN})`,
};

// WHERE de los destinatarios: siempre con email verificado y nunca la cuenta anónima.
export function segmentWhere(seg, anonId) {
  const params = [anonId];
  const base = `u.email_verified_at IS NOT NULL AND u.id <> $1`;
  if (seg.target === 'all') return { where: base, params };
  if (seg.target === 'user') {
    params.push(seg.ids);
    return { where: `u.id <> $1 AND u.id = ANY($2)`, params };
  }
  if (seg.target === 'plan') {
    const paid = seg.plans.filter((p) => p !== 'free');
    const parts = [];
    if (paid.length) {
      params.push(paid.includes('combo') ? [...paid, 'premium'] : paid);
      parts.push(`EXISTS (SELECT 1 FROM subscriptions s WHERE s.user_id = u.id AND s.plan = ANY($${params.length}) AND ${ACTIVE_PAID})`);
    }
    if (seg.plans.includes('free')) {
      parts.push(`NOT EXISTS (SELECT 1 FROM subscriptions s WHERE s.user_id = u.id AND s.plan <> 'free' AND ${ACTIVE_PAID})`);
    }
    return { where: `${base} AND (${parts.join(' OR ')})`, params };
  }
  return { where: `${base} AND (${seg.roles.map((r) => ROLE_SQL[r]).join(' OR ')})`, params };
}

// Lo que se guarda en admin_broadcasts.target: los envíos viejos siguen con all, free, premium y user.
export const segmentDetail = (seg) =>
  seg.target === 'plan' ? { plans: seg.plans } : seg.target === 'role' ? { roles: seg.roles } : null;

export function recentFeed({ users = [], tournaments = [], requests = [], claims = [] }, limit = 6) {
  const items = [
    ...users.map((u) => ({ kind: 'user', at: u.created_at, id: u.id, name: u.name, username: u.username })),
    ...tournaments.map((t) => ({ kind: 'tournament', at: t.created_at, id: t.id, group_id: t.group_id, name: t.name, username: t.owner_username })),
    ...requests.map((r) => ({ kind: r.club_id ? 'club_edit' : 'club_new', at: r.created_at, id: r.id, name: r.name, username: r.username })),
    ...claims.map((c) => ({ kind: 'club_claim', at: c.created_at, id: c.id, name: c.club_name, username: c.username })),
  ];
  return items
    .filter((i) => i.at)
    .sort((a, b) => new Date(b.at) - new Date(a.at))
    .slice(0, limit);
}

export const ADMIN_ACTIONS = ['grant_plan', 'extend_plan', 'revoke_plan', 'set_gender', 'allow_username', 'delete_user'];

export const LOCATION_BATCH_MAX = 200;

/** Lote de ubicaciones de Georef para varios clubes: descarta los inválidos y repetidos. */
export function parseLocationBatch(items, parseClubLocation) {
  if (!Array.isArray(items)) return [];
  const seen = new Set();
  const out = [];
  for (const item of items.slice(0, LOCATION_BATCH_MAX)) {
    const id = typeof item?.id === 'string' ? item.id : null;
    if (!id || seen.has(id)) continue;
    const { fields, error } = parseClubLocation(item);
    if (error || !fields.province_id || !fields.locality) continue;
    seen.add(id);
    out.push({ id, ...fields });
  }
  return out;
}
