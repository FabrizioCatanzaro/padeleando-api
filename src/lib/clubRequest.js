export const SIMILAR_CLUB_METERS = 300;
export const OWNER_RELATIONSHIPS = ['dueno', 'encargado'];
export const RELATIONSHIP_LABEL = { dueno: 'Dueño', encargado: 'Encargado' };

const MAX_PHONE = 40;
const MAX_NOTE = 300;
const text = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);

/** Cuerpo de la solicitud: JSON, o multipart con los datos en el campo `data`. */
export function requestBody(body = {}) {
  if (typeof body.data !== 'string') return body;
  try {
    const parsed = JSON.parse(body.data);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

/** Reclamo de dueño junto al alta: relación, teléfono y nota opcional. */
export function parseOwnerClaim(body = {}) {
  if (body.owner !== true && body.owner !== 'true') return { claim: null };
  const relationship = OWNER_RELATIONSHIPS.includes(body.relationship) ? body.relationship : null;
  if (!relationship) return { error: 'Contanos si sos el dueño o el encargado' };
  const phone = text(body.phone);
  if (!phone) return { error: 'Dejanos un teléfono de contacto' };
  if (phone.length > MAX_PHONE) return { error: 'El teléfono es demasiado largo' };
  const note = text(body.note);
  if (note && note.length > MAX_NOTE) return { error: `La nota admite hasta ${MAX_NOTE} caracteres` };
  return { claim: { relationship, phone, note } };
}

/** Las tres fotos del reclamo, en el orden de club_claims. */
export function claimPhotos(files = {}) {
  const front = files.photo_front?.[0];
  const proof = files.photo_proof?.[0];
  const social = files.photo_social?.[0];
  return front && proof && social ? { front, proof, social } : null;
}
