// Ids that are no longer good (D1 table `spent`, migration 0008): sign-in
// tokens that were used, and sessions that were signed out.
//
// In D1 because it can say "only the first one": two requests that spend the
// same id at the same moment, anywhere in the world, get one yes and one no.
// KV can't. It has no such write, and its reads can be a minute behind.

/** Spend an id. True for the one caller who does it first, false for everyone after. */
export async function spend(db: D1Database, id: string, expiresAt: number): Promise<boolean> {
  const row = await db
    .prepare("INSERT INTO spent (id, expires_at) VALUES (?1, ?2) ON CONFLICT (id) DO NOTHING RETURNING id")
    .bind(id, Math.ceil(expiresAt))
    .first();
  return row !== null;
}

export async function isSpent(db: D1Database, id: string): Promise<boolean> {
  return (await db.prepare("SELECT 1 AS spent FROM spent WHERE id = ?1").bind(id).first()) !== null;
}

/** Forget ids whose token or session has expired on its own. Run by the cron. */
export async function pruneSpent(db: D1Database, nowMs: number = Date.now()): Promise<void> {
  await db.prepare("DELETE FROM spent WHERE expires_at < ?1").bind(Math.floor(nowMs / 1000) - 3600).run();
}
