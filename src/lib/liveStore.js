import { normalizeLive } from './live.js';

// Escritura optimista: si otro organizador cambió live_match entre lectura y escritura, reintenta.
export async function mutateLive(sql, tournamentId, fn) {
  for (let i = 0; i < 4; i += 1) {
    const [row] = await sql`SELECT live_match FROM tournaments WHERE id = ${tournamentId}`;
    if (!row) return { status: 404, error: 'Torneo no encontrado' };
    const r = fn(normalizeLive(row.live_match), Date.now());
    if (r.error) return { status: r.status ?? 400, error: r.error };
    const next = r.list.length ? JSON.stringify(r.list) : null;
    const prev = row.live_match == null ? null : JSON.stringify(row.live_match);
    const [ok] = await sql`
      UPDATE tournaments SET live_match = ${next}::jsonb
      WHERE id = ${tournamentId} AND live_match IS NOT DISTINCT FROM ${prev}::jsonb
      RETURNING id
    `;
    if (ok) return { list: r.list, entry: r.entry ?? null };
  }
  return { status: 409, error: 'Otro organizador cambió los partidos en vivo. Probá de nuevo.' };
}
