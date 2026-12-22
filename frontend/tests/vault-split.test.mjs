// A purchase of HITZ split over two pools (splitPurchase in app/lib/vaultMath.ts, offered on the Trade
// tab). The pools are the vault's own at ledger 66137802 (Dec 22, 2026), when one swap of $20 got 11%
// less HITZ than the vault's price. The expected figures come from the repo's Python port of the
// contract's math (research/vault-backtest/vaultmath.py), by brute force over the same 5% steps.

import assert from "node:assert/strict";
import { test } from "node:test";
import { rate, splitPurchase, swap } from "../app/lib/vaultMath.ts";

const XLM = "XLM";
const USDC = "USDC";
const HITZ = "HITZ";
const POOLS = [
  { asset: XLM, hitz: 472_659_246_727_260n, reserve: 117_483_408_684n, deviation: -1_460_016_147_956_063n, updated: 0n },
  { asset: USDC, hitz: 411_501_716_736_905n, reserve: 11_634_221_267n, deviation: 1_699_806_642_653_919n, updated: 0n },
];
const inOneSwap = (asset, amount) => swap(POOLS, asset, HITZ, amount, 0n, HITZ).amountOut;
const paid = (split) => split.parts.map((p) => [p.asset, p.amountIn]);

test("$20 paid half in XLM and half in USDC gets 9% more HITZ than in one swap", () => {
  const amount = 1_758_299_000n; // 175.8299 XLM
  const split = splitPurchase(POOLS, XLM, amount, 0n, HITZ);
  assert.deepEqual(paid(split), [[XLM, 879_149_500n], [USDC, 100_000_004n]]);
  assert.equal(split.amountOut, 6_842_436_115_103n);
  assert.equal(inOneSwap(XLM, amount), 6_272_710_004_768n);
});

test("whichever asset the buyer starts from, the pool that is behind goes first", () => {
  // Its HITZ is the cheaper one, and buying it first brings the two pools back in line.
  const split = splitPurchase(POOLS, USDC, 200_000_000n, 0n, HITZ);
  assert.deepEqual(paid(split), [[XLM, 879_149_457n], [USDC, 100_000_000n]]);
  assert.equal(split.amountOut, 6_842_435_820_566n);
  // $5 in USDC: a third of it is enough.
  assert.deepEqual(paid(splitPurchase(POOLS, USDC, 50_000_000n, 0n, HITZ)), [[XLM, 285_723_573n], [USDC, 17_500_000n]]);
});

test("each part pays what the contract would, the second after the first", () => {
  const { parts, amountOut } = splitPurchase(POOLS, XLM, 880_000_000n, 0n, HITZ);
  const first = swap(POOLS, parts[0].asset, HITZ, parts[0].amountIn, 0n, HITZ);
  const second = swap(first.pools, parts[1].asset, HITZ, parts[1].amountIn, 0n, HITZ);
  assert.deepEqual(parts.map((p) => p.amountOut), [first.amountOut, second.amountOut]);
  assert.equal(amountOut, first.amountOut + second.amountOut);
});

test("the parts are worth what they replace, at the vault's own rate", () => {
  for (const amount of [30_000_000n, 880_000_000n, 50_000_000_000n]) {
    const { parts } = splitPurchase(POOLS, XLM, amount, 0n, HITZ);
    const xlm = parts.find((p) => p.asset === XLM).amountIn;
    const usdc = parts.find((p) => p.asset === USDC).amountIn;
    const worth = xlm + (usdc * 1_000_000_000n) / rate(POOLS, XLM, USDC);
    assert.ok(worth <= amount && amount - worth <= 10n, `${worth} of ${amount}`);
  }
});

test("a small purchase gains nothing from it", () => {
  assert.ok(splitPurchase(POOLS, XLM, 80_000_000n, 0n, HITZ).amountOut <= inOneSwap(XLM, 80_000_000n));
});

test("there is no split without two pools to buy from, or with too little to share", () => {
  const empty = { ...POOLS[1], hitz: 0n, reserve: 0n };
  assert.equal(splitPurchase([POOLS[0]], XLM, 880_000_000n, 0n, HITZ), null);
  assert.equal(splitPurchase([POOLS[0], empty], XLM, 880_000_000n, 0n, HITZ), null);
  assert.equal(splitPurchase([POOLS[0], empty], USDC, 100_000_000n, 0n, HITZ), null);
  assert.equal(splitPurchase(POOLS, XLM, 1n, 0n, HITZ), null);
});
