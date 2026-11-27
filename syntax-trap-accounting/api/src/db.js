import pg from 'pg';

// Money and dates stay strings end-to-end: no floats, no timezone shifts.
pg.types.setTypeParser(1700, v => v);   // numeric
pg.types.setTypeParser(1082, v => v);   // date

export function makePool(connectionString, max = 10) {
  return new pg.Pool({ connectionString, max });
}

/**
 * Run fn(client) in ONE transaction acting as the signed-in user, exactly like PostgREST:
 * request.jwt.claims is set (so auth.uid() works) and the role is switched to `authenticated`
 * (so RLS applies). Deferred constraint triggers (balance check) fire at COMMIT, so a commit
 * failure rolls everything back and surfaces as the request's error.
 */
export async function withUser(pool, claims, fn) {
  const client = await pool.connect();
  try {
    await client.query('begin');
    await client.query(
      `select set_config('request.jwt.claims', $1, true), set_config('request.jwt.claim.sub', $2, true)`,
      [JSON.stringify(claims), claims.sub]);
    await client.query('set local role authenticated');
    const out = await fn(client);
    await client.query('commit');
    return out;
  } catch (e) {
    try { await client.query('rollback'); } catch { /* connection already gone */ }
    throw e;
  } finally {
    client.release();
  }
}

export const rows = async (c, sql, params = []) => (await c.query(sql, params)).rows;
export const one = async (c, sql, params = []) => (await c.query(sql, params)).rows[0] ?? null;
