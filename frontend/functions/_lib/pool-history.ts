// A set of pools' reserve and quote-price history, read from D1 for the
// price and liquidity rebuilds (_lib/ingest.ts), and the daily stored volume
// behind the liquidity snapshot's all-time total. Kept apart from the cron
// so the queries run under test against the real schema (tests/helpers/d1.mjs).

import { hourOf, swapVolumeBefore, type PoolMeta, type ReservePoint, type VolumeWindow } from "./price-model.ts";

export interface PoolHistory {
  reserves: ReservePoint[];
  /** Each pool's last reserves before the start, so forward-fill is right from the first hour. */
  seedReserves: Map<string, { hitz: bigint; quote: bigint }>;
  /** Quote id → [hour, USD], from the start on. */
  quotes: Map<string, [number, number][]>;
  /** Each quote's last USD price before the start. */
  seedQuotes: Map<string, number>;
}

/**
 * Reserves and quote prices from `from` onward, plus each series' last value
 * before it (so forward-fill is right at the window start).
 */
export async function loadPoolHistory(db: D1Database, pools: PoolMeta[], from: number): Promise<PoolHistory> {
  const seedReserves = new Map<string, { hitz: bigint; quote: bigint }>();
  const reserves: ReservePoint[] = [];
  for (const p of pools) {
    const seed = await db
      .prepare("SELECT hitz, quote FROM pool_reserves WHERE pool = ? AND ts < ? ORDER BY ts DESC, event_id DESC LIMIT 1")
      .bind(p.address, from)
      .first<{ hitz: string; quote: string }>();
    if (seed) seedReserves.set(p.address, { hitz: BigInt(seed.hitz), quote: BigInt(seed.quote) });
    const { results } = await db
      .prepare("SELECT event_id, ts, hitz, quote FROM pool_reserves WHERE pool = ? AND ts >= ? ORDER BY ts, event_id")
      .bind(p.address, from)
      .all<{ event_id: string; ts: number; hitz: string; quote: string }>();
    for (const r of results) {
      reserves.push({ pool: p.address, ts: r.ts, eventId: r.event_id, hitz: BigInt(r.hitz), quote: BigInt(r.quote) });
    }
  }

  const seedQuotes = new Map<string, number>();
  const quotes = new Map<string, [number, number][]>();
  for (const quoteId of new Set(pools.map((p) => p.quoteId).filter((q): q is string => !!q))) {
    const seed = await db
      .prepare("SELECT usd FROM quote_prices WHERE quote = ? AND hour < ? ORDER BY hour DESC LIMIT 1")
      .bind(quoteId, from)
      .first<{ usd: number }>();
    if (seed) seedQuotes.set(quoteId, seed.usd);
    const { results } = await db
      .prepare("SELECT hour, usd FROM quote_prices WHERE quote = ? AND hour >= ? ORDER BY hour")
      .bind(quoteId, from)
      .all<{ hour: number; usd: number }>();
    quotes.set(quoteId, results.map((r) => [r.hour, r.usd]));
  }
  return { reserves, seedReserves, quotes, seedQuotes };
}

/** The time (unix seconds) of the first reserve event among `pools`, or null while none has one. */
export async function firstReserveTs(db: D1Database, pools: PoolMeta[]): Promise<number | null> {
  const row = await db
    .prepare(`SELECT min(ts) AS ts FROM pool_reserves WHERE pool IN (${pools.map(() => "?").join(", ")})`)
    .bind(...pools.map((p) => p.address))
    .first<{ ts: number | null }>();
  return row?.ts ?? null;
}

/** Where `volumeCarry` keeps its figure, in `snapshots` (no route serves it). */
export const VOLUME_CARRY_KEY = "liquidity-volume-carry";

interface StoredCarry extends VolumeWindow {
  /** The cutoff it was added up to (exclusive). */
  before: number;
  /** The pools it covers, sorted. */
  pools: string[];
}

/**
 * The volume and fees of every swap `pools` had before `before`, a UTC
 * midnight, for the liquidity snapshot's all-time total. The stored figure
 * is reused while it's for the same cutoff and pools; otherwise it's added
 * up again from the pools' whole history (quote prices from their first
 * event, never the Aquarius era) and stored. The cutoff moves once a day,
 * so that is one whole-history read a day, and an old event indexed late
 * is counted at the next day's recompute.
 */
export async function volumeCarry(db: D1Database, pools: PoolMeta[], before: number, feeBps: Map<string, number>): Promise<VolumeWindow> {
  const ids = pools.map((p) => p.address).sort();
  const row = await db.prepare("SELECT json FROM snapshots WHERE key = ?").bind(VOLUME_CARRY_KEY).first<{ json: string }>();
  if (row) {
    const stored = JSON.parse(row.json) as StoredCarry;
    if (stored.before === before && stored.pools.join(" ") === ids.join(" ")) {
      return { usd: stored.usd, trades: stored.trades, feesUsd: stored.feesUsd };
    }
  }

  const first = await firstReserveTs(db, pools);
  const volume =
    first === null || first >= before
      ? { usd: 0, trades: 0, feesUsd: 0 }
      : swapVolumeBefore({ pools, ...(await loadPoolHistory(db, pools, hourOf(first))), feeBps, before });
  const stored: StoredCarry = { before, pools: ids, ...volume };
  await db
    .prepare("INSERT OR REPLACE INTO snapshots (key, json, updated_at) VALUES (?, ?, ?)")
    .bind(VOLUME_CARRY_KEY, JSON.stringify(stored), new Date().toISOString())
    .run();
  return volume;
}
