// The liquidity snapshot's volume windows (functions/_lib/price-model.ts):
// 24h, 7d and 30d, and the all-time total behind the card's "Total volume".

import assert from "node:assert/strict";
import { test } from "node:test";
import { hourOf, summarizeLiquidity } from "../functions/_lib/price-model.ts";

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
