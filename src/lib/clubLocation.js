const MAX_PLACE = 80;
const PROVINCE_ID_RE = /^\d{2}$/;

const text = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);

export const EMPTY_LOCATION = Object.freeze({ province_id: null, province: null, department: null, locality: null });

/** Minúsculas, sin tildes ni signos, con espacios simples. */
export function normalizePlace(value) {
  return String(value ?? '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/[^a-z0-9ñ ]+/g, ' ').replace(/\s+/g, ' ').trim();
}

/** Provincia, partido y localidad de Georef. Todo vacío vale; a medias, no. */
export function parseClubLocation(body = {}) {
  const fields = {
    province_id: text(body.province_id),
    province:    text(body.province),
    department:  text(body.department),
    locality:    text(body.locality),
  };
  if (!fields.province_id && !fields.province && !fields.locality) return { fields: { ...EMPTY_LOCATION } };
  if (!fields.province_id || !PROVINCE_ID_RE.test(fields.province_id) || !fields.province) return { error: 'Elegí la provincia del club' };
  if (!fields.locality) return { error: 'Elegí la localidad del club' };
  if ([fields.province, fields.department, fields.locality].some((v) => v && v.length > MAX_PLACE)) {
    return { error: 'La provincia o la localidad son demasiado largas' };
  }
  return { fields };
}

export const hasLocation = (loc) => Boolean(loc?.province_id && loc?.locality);

/** Filtro de listas: ?province_id=06&locality=Merlo. Una localidad sola no filtra. */
export function parseLocationFilter(query = {}) {
  const provinceId = text(query.province_id);
  if (!provinceId || !PROVINCE_ID_RE.test(provinceId)) return { province_id: null, locality: null };
  const locality = text(query.locality);
  return { province_id: provinceId, locality: locality && locality.length <= MAX_PLACE ? locality : null };
}

/** La dirección cargada nombra la localidad detectada: si no, la ubicación queda para revisar. */
export function addressMatchesLocality(locationName, locality) {
  const address = ` ${normalizePlace(locationName)} `;
  const place = normalizePlace(locality);
  return Boolean(place) && address.includes(` ${place} `);
}
