// Los mismos campos viven en groups y en tournaments; NULL = heredar.
// `level` (categoría del torneo, ver lib/category.js) viaja con la inscripción
// porque se configura en el mismo lugar y se hereda igual.
import { parseLevel } from './category.js';
import { profileContacts } from './profile.js';
import { FEE_PAYERS } from './commission.js';

const DEPOSIT_TYPES = ['amount', 'percent'];

export const CONTACT_TYPES = ['whatsapp', 'phone', 'email', 'instagram'];

const MAX_CONTACTS = 4;
const MAX_VALUE    = 80;
const MAX_PRICE    = 100_000_000;
export const MAX_RULES = 10_000;
export const MAX_PAYMENT_NOTE = 200;

class SignupError extends Error {}

// Sólo las claves presentes en el body: `undefined` no toca, `null` vuelve a heredar.
export function parseSignupFields(body) {
  const out = {};

  if ('signup_open' in body) {
    const v = body.signup_open;
    if (v !== null && typeof v !== 'boolean') throw new SignupError('signup_open debe ser booleano o null');
    out.signup_open = v;
  }

  if ('signup_price' in body) {
    const v = body.signup_price;
    if (v === null || v === '') out.signup_price = null;
    else {
      const n = Number(v);
      if (!Number.isInteger(n) || n < 0) throw new SignupError('El precio debe ser un número entero mayor o igual a 0');
      if (n > MAX_PRICE) throw new SignupError('El precio es demasiado alto');
      out.signup_price = n;
    }
  }

  if ('signup_price_unit' in body) {
    const v = body.signup_price_unit;
    if (v === null || v === '') out.signup_price_unit = null;
    else if (v !== 'player' && v !== 'pair') throw new SignupError('signup_price_unit debe ser "player" o "pair"');
    else out.signup_price_unit = v;
  }

  if ('signup_contacts' in body) {
    const v = body.signup_contacts;
    if (v === null) out.signup_contacts = null;
    else {
      if (!Array.isArray(v)) throw new SignupError('signup_contacts debe ser una lista');
      if (v.length > MAX_CONTACTS) throw new SignupError(`No se pueden cargar más de ${MAX_CONTACTS} contactos`);
      const clean = v.map((c) => {
        const type  = String(c?.type ?? '').trim();
        const value = String(c?.value ?? '').trim();
        if (!CONTACT_TYPES.includes(type)) throw new SignupError(`Tipo de contacto inválido: ${type}`);
        if (!value) throw new SignupError('Un contacto no puede quedar vacío');
        if (value.length > MAX_VALUE) throw new SignupError('El contacto es demasiado largo');
        if (type === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) throw new SignupError('El mail no es válido');
        if ((type === 'whatsapp' || type === 'phone') && !/^[+\d][\d\s()-]{5,}$/.test(value)) {
          throw new SignupError('El teléfono no es válido');
        }
        return { type, value };
      });
      // Un solo contacto por canal: dos WhatsApp distintos no aportan nada.
      const seen = new Set();
      for (const c of clean) {
        if (seen.has(c.type)) throw new SignupError('Hay dos contactos del mismo tipo');
        seen.add(c.type);
      }
      out.signup_contacts = clean.length ? clean : null;
    }
  }

  if ('level' in body) {
    try { out.level = parseLevel(body.level); }
    catch (e) { throw new SignupError(e.message); }
  }

  // Cupo de la inscripción: cantidad + si cuenta parejas o jugadores.
  if ('signup_capacity' in body) {
    const v = body.signup_capacity;
    if (v === null || v === '') out.signup_capacity = null;
    else {
      const n = Number(v);
      if (!Number.isInteger(n) || n < 1 || n > 512) throw new SignupError('El cupo debe ser un número entero entre 1 y 512');
      out.signup_capacity = n;
    }
  }
  if ('signup_capacity_unit' in body) {
    const v = body.signup_capacity_unit;
    if (v === null || v === '') out.signup_capacity_unit = null;
    else if (v !== 'pair' && v !== 'player') throw new SignupError('signup_capacity_unit debe ser "pair" o "player"');
    else out.signup_capacity_unit = v;
  }
  // Cierre automático de la inscripción: fecha y hora ISO, o null.
  if ('signup_closes_at' in body) {
    const v = body.signup_closes_at;
    if (v === null || v === '') out.signup_closes_at = null;
    else {
      const d = new Date(v);
      if (Number.isNaN(d.getTime())) throw new SignupError('La fecha de cierre no es válida');
      out.signup_closes_at = d.toISOString();
    }
  }

  // Cobro online: sólo del torneo, sin herencia.
  if ('signup_online' in body) {
    if (typeof body.signup_online !== 'boolean') throw new SignupError('signup_online debe ser booleano');
    out.signup_online = body.signup_online;
  }
  if ('signup_fee_payer' in body) {
    if (!FEE_PAYERS.includes(body.signup_fee_payer)) throw new SignupError('signup_fee_payer debe ser "player" u "organizer"');
    out.signup_fee_payer = body.signup_fee_payer;
  }
  if ('signup_deposit_type' in body) {
    const type = body.signup_deposit_type || null;
    if (type && !DEPOSIT_TYPES.includes(type)) throw new SignupError('signup_deposit_type debe ser "amount", "percent" o null');
    const value = type ? Number(body.signup_deposit_value) : null;
    if (type && !(Number.isInteger(value) && value > 0)) throw new SignupError('La seña debe ser un número entero mayor a 0');
    if (type === 'percent' && value > 99) throw new SignupError('La seña debe ser entre 1 y 99 % del precio');
    if (type === 'amount' && value > MAX_PRICE) throw new SignupError('La seña es demasiado alta');
    out.signup_deposit_type = type;
    out.signup_deposit_value = value;
  }
  for (const key of ['signup_deposit_refundable', 'signup_pay_later']) {
    if (!(key in body)) continue;
    if (typeof body[key] !== 'boolean') throw new SignupError(`${key} debe ser booleano`);
    out[key] = body[key];
  }
  if ('signup_payment_note' in body) {
    const v = body.signup_payment_note;
    if (v !== null && typeof v !== 'string') throw new SignupError('Los otros medios de pago deben ser texto');
    const clean = (v ?? '').trim();
    if (clean.length > MAX_PAYMENT_NOTE) throw new SignupError(`Los otros medios de pago no pueden superar los ${MAX_PAYMENT_NOTE} caracteres`);
    out.signup_payment_note = clean || null;
  }

  // Reglamento del torneo: texto libre; vacío vuelve a heredar.
  if ('rules' in body) {
    const v = body.rules;
    if (v === null) out.rules = null;
    else if (typeof v !== 'string') throw new SignupError('El reglamento debe ser texto');
    else {
      const clean = v.replace(/\r\n/g, '\n').trim();
      if (clean.length > MAX_RULES) throw new SignupError(`El reglamento no puede superar los ${MAX_RULES} caracteres`);
      out.rules = clean || null;
    }
  }

  return out;
}

// Los del perfil primero, y los cargados a mano pisan su canal.
export function mergeContacts(profile, own) {
  const ownTypes = new Set((own ?? []).map((c) => c.type));
  return [...(profile ?? []).filter((c) => !ownTypes.has(c.type)), ...(own ?? [])];
}

// Lo de la jornada, o lo de la categoría; los contactos suman los del perfil.
export function resolveSignup(tournament, group, ownerProfile = null) {
  const pick = (k) => (tournament?.[k] ?? group?.[k] ?? null);
  return {
    open:     pick('signup_open') ?? false,
    price:    pick('signup_price'),
    unit:     pick('signup_price_unit') ?? 'player',
    contacts: mergeContacts(profileContacts(ownerProfile), pick('signup_contacts') ?? []),
    level:    pick('level'),
    capacity:      pick('signup_capacity'),
    capacity_unit: pick('signup_capacity_unit') ?? 'pair',
    closes_at:     pick('signup_closes_at'),
    rules:         pick('rules'),
    online:        tournament?.signup_online === true,
    fee_payer:     tournament?.signup_fee_payer ?? 'player',
    payment_note:  tournament?.signup_payment_note ?? null,
    deposit:            tournament?.signup_deposit_type ? { type: tournament.signup_deposit_type, value: tournament.signup_deposit_value } : null,
    deposit_refundable: tournament?.signup_deposit_refundable !== false,
    pay_later:          tournament?.signup_pay_later === true,
  };
}

export { SignupError };
