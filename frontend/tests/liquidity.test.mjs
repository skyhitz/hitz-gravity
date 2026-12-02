// The liquidity snapshot's volume windows (functions/_lib/price-model.ts):
// 24h, 7d and 30d, and the all-time total behind the card's "Total volume",
// with the history the rebuild loads for it (functions/_lib/pool-history.ts).

import assert from "node:assert/strict";
import { test } from "node:test";
import { loadLiquidityInputs } from "../functions/_lib/pool-history.ts";
import { hourOf, summarizeLiquidity } from "../functions/_lib/price-model.ts";
import { testDb } from "./helpers/d1.mjs";

const U = 10_000_000n; // one whole token, 7 decimals
const DAY = 86_400;
const NOW = 1_796_227_200 + 1_800; // Dec 2, 2026, 16:30 UTC
const FROM_HOUR = hourOf(NOW - 30 * DAY);

// A USD-quoted AMM pool with a fixed 0.3% fee, so every fee is exact.
const AMM = { address: "CAMM", hitzIndex: 0, quoteKind: "usd", quoteId: null, label: "HITZ/USDC" };

const point = (n, ts, hitz, quote) => ({ pool: "CAMM", ts, eventId: String(n).padStart(10, "0"), hitz: hitz * U, quote: quote * U });

// Seeded 40 days ago; one swap before the 30-day window, a deposit and two swaps inside it.
const HISTORY = [
  point(1, NOW - 40 * DAY, 1_000_000n, 10_000n), // seed
  point(2, NOW - 35 * DAY, 991_000n, 10_100n), // swap: 100 USDC in
  point(3, NOW - 10 * DAY, 1_091_000n, 11_100n), // deposit: both sides up
  point(4, NOW - 2 * DAY, 1_096_000n, 11_050n), // swap: 50 USDC out
  point(5, NOW - 3_600, 1_094_200n, 11_070n), // swap: 20 USDC in
];

function summarize(reserves, seedReserves = new Map()) {
  return summarizeLiquidity({
    pools: [AMM],
    fromHour: FROM_HOUR,
    nowTs: NOW,
    reserves,
    seedReserves,
    quotes: new Map(),
    seedQuotes: new Map(),
    feeBps: new Map([["CAMM", 30]]),
    dislocation: new Map(),
    asOf: new Date(NOW * 1000).toISOString(),
  });
}

test("total volume counts every swap; the windows count recent ones", () => {
  const { volume } = summarize(HISTORY);
  assert.deepEqual(volume.all, { usd: 170, trades: 3, feesUsd: 0.51 });
  assert.deepEqual(volume.d30, { usd: 70, trades: 2, feesUsd: 0.21 });
  assert.deepEqual(volume.d7, { usd: 70, trades: 2, feesUsd: 0.21 });
  assert.deepEqual(volume.h24, { usd: 20, trades: 1, feesUsd: 0.06 });
});

test("history from before the window changes nothing but the total", () => {
  const full = summarize(HISTORY);
  // What the rebuild used to load: the window, seeded with the state at its start.
  const windowOnly = summarize(
    HISTORY.filter((r) => r.ts >= FROM_HOUR),
    new Map([["CAMM", { hitz: 991_000n * U, quote: 10_100n * U }]])
  );

  assert.equal(full.history[0][0], FROM_HOUR);
  assert.deepEqual(full.history, windowOnly.history);
  assert.deepEqual(full.pools, windowOnly.pools);
  assert.deepEqual(full.totals, windowOnly.totals);
  for (const w of ["h24", "d7", "d30"]) assert.deepEqual(full.volume[w], windowOnly.volume[w], w);
  assert.equal(full.volume.all.trades, 3);
  assert.equal(windowOnly.volume.all.trades, 2);
});

// ─── What the rebuild loads ──────────────────────────────────────────────────

// An XLM-quoted vault pool, so the XLM price series shows where loading starts.
const XLM_POOL = { address: "CVAULT:CXLM", hitzIndex: 0, quoteKind: "native", quoteId: "XLM", label: "HITZ/XLM" };
const QUOTES_FROM = hourOf(NOW - 41 * DAY);
/** The fixture's XLM price for an hour: a little higher every hour, so each hour is identifiable. */
const xlmUsd = (hour) => 0.1 + (hour - QUOTES_FROM) / 3_600 / 1e6;

function vaultDb({ reserves = [], others = [] } = {}) {
  const db = testDb();
  const insert = db.raw.prepare("INSERT INTO pool_reserves (pool, event_id, ts, hitz, quote) VALUES (?, ?, ?, ?, ?)");
  for (const [pool, n, ts, hitz, quote] of [...reserves.map((r) => ["CVAULT:CXLM", ...r]), ...others]) {
    insert.run(pool, String(n).padStart(10, "0"), ts, String(hitz * U), String(quote * U));
  }
  const quote = db.raw.prepare("INSERT INTO quote_prices (quote, hour, usd) VALUES ('XLM', ?, ?)");
  for (let h = QUOTES_FROM; h <= hourOf(NOW); h += 3_600) quote.run(h, xlmUsd(h));
  return db;
}

test("the liquidity inputs reach back to the pools' first event", async () => {
  const db = vaultDb({
    reserves: [
      [1, NOW - 40 * DAY, 1_000_000n, 100_000n], // seed
      [2, NOW - 35 * DAY, 991_000n, 101_000n], // swap: 1,000 XLM in
    ],
  });
  const inputs = await loadLiquidityInputs(db, [XLM_POOL], FROM_HOUR);

  assert.deepEqual(
    inputs.reserves.map((r) => r.ts),
    [NOW - 40 * DAY, NOW - 35 * DAY]
  );
  assert.equal(inputs.seedReserves.size, 0);
  const start = hourOf(NOW - 40 * DAY);
  assert.equal(inputs.quotes.get("XLM")[0][0], start);
  assert.equal(inputs.seedQuotes.get("XLM"), xlmUsd(start - 3_600));

  const { volume } = summarizeLiquidity({
    pools: [XLM_POOL],
    fromHour: FROM_HOUR,
    nowTs: NOW,
    ...inputs,
    feeBps: new Map(),
    dislocation: new Map(),
    asOf: new Date(NOW * 1000).toISOString(),
  });
  assert.equal(volume.all.trades, 1);
  assert.equal(volume.all.usd, Number((1_000 * xlmUsd(hourOf(NOW - 35 * DAY))).toFixed(2)));
  assert.equal(volume.d30.trades, 0);
});

test("another pool's older events don't move the start", async () => {
  const db = vaultDb({
    reserves: [[1, NOW - 40 * DAY, 1_000_000n, 100_000n]],
    others: [["COLDAMM", 1, NOW - 400 * DAY, 5_000_000n, 900_000n]], // an Aquarius-era pool, inactive
  });
  const inputs = await loadLiquidityInputs(db, [XLM_POOL], FROM_HOUR);

  assert.equal(inputs.quotes.get("XLM")[0][0], hourOf(NOW - 40 * DAY));
  assert.deepEqual(
    inputs.reserves.map((r) => r.pool),
    ["CVAULT:CXLM"]
  );
});

test("pools with no events yet load from the window start", async () => {
  const inputs = await loadLiquidityInputs(vaultDb(), [XLM_POOL], FROM_HOUR);

  assert.deepEqual(inputs.reserves, []);
  assert.equal(inputs.quotes.get("XLM")[0][0], FROM_HOUR);
  assert.equal(inputs.seedQuotes.get("XLM"), xlmUsd(FROM_HOUR - 3_600));
});
