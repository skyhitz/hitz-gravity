// The liquidity snapshot's volume windows (functions/_lib/price-model.ts):
// 24h, 7d and 30d, and the all-time total behind the card's "Total volume",
// with the daily stored figure it builds on (functions/_lib/pool-history.ts).

import assert from "node:assert/strict";
import { test } from "node:test";
import { firstReserveTs, volumeCarry } from "../functions/_lib/pool-history.ts";
import { hourOf, liquidityDue, summarizeLiquidity, swapVolumeBefore } from "../functions/_lib/price-model.ts";
import { testDb } from "./helpers/d1.mjs";

const U = 10_000_000n; // one whole token, 7 decimals
const DAY = 86_400;
const NOW = 1_796_227_200 + 1_800; // Dec 2, 2026, 16:30 UTC
const FROM_HOUR = hourOf(NOW - 30 * DAY);
/** Where the rebuild starts reading: the UTC midnight at or before the 30-day window. */
const CUTOFF = Math.floor(FROM_HOUR / DAY) * DAY;

// A USD-quoted AMM pool with a fixed 0.3% fee, so every fee is exact.
const AMM = { address: "CAMM", hitzIndex: 0, quoteKind: "usd", quoteId: null, label: "HITZ/USDC" };
const FEES = new Map([["CAMM", 30]]);

const point = (n, ts, hitz, quote) => ({ pool: "CAMM", ts, eventId: String(n).padStart(10, "0"), hitz: hitz * U, quote: quote * U });

// Seeded 40 days ago; one swap before the 30-day window, a deposit and two swaps inside it.
const HISTORY = [
  point(1, NOW - 40 * DAY, 1_000_000n, 10_000n), // seed
  point(2, NOW - 35 * DAY, 991_000n, 10_100n), // swap: 100 USDC in
  point(3, NOW - 10 * DAY, 1_091_000n, 11_100n), // deposit: both sides up
  point(4, NOW - 2 * DAY, 1_096_000n, 11_050n), // swap: 50 USDC out
  point(5, NOW - 3_600, 1_094_200n, 11_070n), // swap: 20 USDC in
];

function summarize(reserves, seedReserves = new Map(), allBefore = undefined) {
  return summarizeLiquidity({
    pools: [AMM],
    fromHour: FROM_HOUR,
    nowTs: NOW,
    reserves,
    seedReserves,
    quotes: new Map(),
    seedQuotes: new Map(),
    feeBps: FEES,
    dislocation: new Map(),
    asOf: new Date(NOW * 1000).toISOString(),
    allBefore,
  });
}

const carryOf = (reserves, before) =>
  swapVolumeBefore({ pools: [AMM], reserves, seedReserves: new Map(), quotes: new Map(), seedQuotes: new Map(), feeBps: FEES, before });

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

test("the stored volume before the history adds into the total", () => {
  const carry = carryOf(HISTORY, CUTOFF);
  assert.equal(carry.trades, 1);
  assert.equal(carry.usd, 100);
  assert.equal(carry.feesUsd.toFixed(4), "0.3000");

  // What a rebuild loads: from the cutoff on, seeded with the state before it.
  const { volume } = summarize(
    HISTORY.filter((r) => r.ts >= CUTOFF),
    new Map([["CAMM", { hitz: 991_000n * U, quote: 10_100n * U }]]),
    carry
  );
  assert.deepEqual(volume.all, { usd: 170, trades: 3, feesUsd: 0.51 });
});

test("a swap at the cutoff counts once", () => {
  const atCutoff = [
    point(1, CUTOFF - 5 * DAY, 1_000_000n, 10_000n), // seed
    point(2, CUTOFF, 991_000n, 10_100n), // swap at the cutoff: 100 USDC in
    point(3, CUTOFF + DAY, 996_000n, 10_050n), // swap: 50 USDC out
  ];
  const carry = carryOf(atCutoff, CUTOFF);
  assert.equal(carry.trades, 0);

  const { volume } = summarize(
    atCutoff.filter((r) => r.ts >= CUTOFF),
    new Map([["CAMM", { hitz: 1_000_000n * U, quote: 10_000n * U }]]),
    carry
  );
  assert.equal(volume.all.trades, 2);
  assert.equal(volume.all.usd, 150);
});

// ─── The daily stored figure ─────────────────────────────────────────────────

// An XLM-quoted vault pool: its swaps are valued with the XLM price of their hour.
const XLM_POOL = { address: "CVAULT:CXLM", hitzIndex: 0, quoteKind: "native", quoteId: "XLM", label: "HITZ/XLM" };
const USDC_POOL = { address: "CVAULT:CUSDC", hitzIndex: 0, quoteKind: "usd", quoteId: null, label: "HITZ/USDC" };
const QUOTES_FROM = hourOf(NOW - 41 * DAY);
/** The fixture's XLM price for an hour: a little higher every hour, so each hour is identifiable. */
const xlmUsd = (hour) => 0.1 + (hour - QUOTES_FROM) / 3_600 / 1e6;

function addReserve(db, pool, n, ts, hitz, quote) {
  db.raw
    .prepare("INSERT INTO pool_reserves (pool, event_id, ts, hitz, quote) VALUES (?, ?, ?, ?, ?)")
    .run(pool, String(n).padStart(10, "0"), ts, String(hitz * U), String(quote * U));
}

function vaultDb({ reserves = [], others = [] } = {}) {
  const db = testDb();
  for (const r of reserves) addReserve(db, "CVAULT:CXLM", ...r);
  for (const r of others) addReserve(db, ...r);
  const quote = db.raw.prepare("INSERT INTO quote_prices (quote, hour, usd) VALUES ('XLM', ?, ?)");
  for (let h = QUOTES_FROM; h <= hourOf(NOW); h += 3_600) quote.run(h, xlmUsd(h));
  return db;
}

const XLM_SEED_AND_SWAP = [
  [1, NOW - 40 * DAY, 1_000_000n, 100_000n], // seed
  [2, NOW - 35 * DAY, 991_000n, 101_000n], // swap: 1,000 XLM in
];

test("the carry adds up the pools' swaps before the cutoff, from their first event", async () => {
  const db = vaultDb({ reserves: [...XLM_SEED_AND_SWAP, [3, NOW - DAY, 992_000n, 100_900n]] }); // the last: after the cutoff
  const carry = await volumeCarry(db, [XLM_POOL], CUTOFF, new Map());

  assert.equal(carry.trades, 1);
  assert.equal(carry.usd, 1_000 * xlmUsd(hourOf(NOW - 35 * DAY)));
});

test("the stored carry holds for the day and catches late events the next", async () => {
  const db = vaultDb({ reserves: XLM_SEED_AND_SWAP });
  assert.equal((await volumeCarry(db, [XLM_POOL], CUTOFF, new Map())).trades, 1);

  addReserve(db, "CVAULT:CXLM", 3, NOW - 34 * DAY, 990_000n, 101_100n); // an older swap, indexed late
  assert.equal((await volumeCarry(db, [XLM_POOL], CUTOFF, new Map())).trades, 1);
  assert.equal((await volumeCarry(db, [XLM_POOL], CUTOFF + DAY, new Map())).trades, 2);
});

test("a different pool set recomputes the carry", async () => {
  const db = vaultDb({
    reserves: XLM_SEED_AND_SWAP,
    others: [
      ["CVAULT:CUSDC", 1, NOW - 40 * DAY, 1_000_000n, 10_000n], // seed
      ["CVAULT:CUSDC", 2, NOW - 36 * DAY, 990_000n, 10_101n], // swap: 101 USDC in
    ],
  });
  assert.equal((await volumeCarry(db, [XLM_POOL], CUTOFF, new Map())).trades, 1);
  assert.equal((await volumeCarry(db, [XLM_POOL, USDC_POOL], CUTOFF, new Map())).trades, 2);
});

test("pools with no events yet carry nothing", async () => {
  assert.deepEqual(await volumeCarry(vaultDb(), [XLM_POOL], CUTOFF, new Map()), { usd: 0, trades: 0, feesUsd: 0 });
});

test("another pool's older events don't move the first event", async () => {
  const db = vaultDb({
    reserves: XLM_SEED_AND_SWAP,
    others: [["COLDAMM", 1, NOW - 400 * DAY, 5_000_000n, 900_000n]], // an Aquarius-era pool, inactive
  });
  assert.equal(await firstReserveTs(db, [XLM_POOL]), NOW - 40 * DAY);
});

// ─── When the rebuild runs ───────────────────────────────────────────────────

test("the card rebuilds on vault events and once an hour", () => {
  const earlierThisHour = new Date((hourOf(NOW) + 60) * 1000).toISOString();
  const lastHour = new Date((hourOf(NOW) - 60) * 1000).toISOString();

  assert.equal(liquidityDue(earlierThisHour, NOW, true), true); // new reserve points: right away
  assert.equal(liquidityDue(earlierThisHour, NOW, false), false); // only the XLM price re-read: wait
  assert.equal(liquidityDue(lastHour, NOW, false), true); // the first run of a new hour
  assert.equal(liquidityDue(null, NOW, false), true); // no snapshot yet
});
