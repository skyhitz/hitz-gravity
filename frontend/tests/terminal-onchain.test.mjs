// The on-chain section's rows (app/components/terminal/onchainRows.ts): the numbers behind the lenders, the ladder,
// the liquidations and the borrowers. An older data worker sends no names, prices or totals: the cards must still read.

import assert from "node:assert/strict";
import { test } from "node:test";
import { units, usd } from "../app/components/terminal/format.ts";
import {
  assetsText, BAND_TEXT, bandPrice, borrowerTotals, gapText, holding, ladderPrice, lenderNotes, lenders, lenderTotals, liquidationLine, minutesText, movesText, pricedRows, rungs, SMALL_POOL_USD, sortBorrowers,
  shareText, splitLenders, sumRungs, totalTile,
} from "../app/components/terminal/onchainRows.ts";

const HOUR = 3_600_000;
const T = Date.UTC(2026, 11, 22, 12);
const XLM = "CAS3J7GYLGXMF6TDJBBYYSE3HQ6BBSMLNUQ34T6TZMYMW2EVH34XOWMA";
const USDC = "CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75";
const V21 = "CBAKAZUEJBAFA2DCGBRS2WKJT3FNIMJBHTFL76AY7XMAVEINQNNIQWAO";
const OLD = "CAJJZSGMMM3PD7N33TAPHGBUGTB43OC73HVIK2L2G6BNGGGYOSSYBXBD";

const reserve = (pool, asset, supplied, borrowed, over = {}) => ({
  t: T, pool, asset, symbol: asset === XLM ? "XLM" : asset === USDC ? "USDC" : null, supplied, borrowed, utilization: supplied ? borrowed / supplied : null, borrow_apr: 0.05, supply_apr: 0.03, price: asset === XLM ? 0.1 : 1, ...over,
});
const info = (pool, name, over = {}) => ({ pool, name, status: "active", borrowers: 16, covered: 0.9996, ...over });

// ─── Lenders ─────────────────────────────────────────────────────────────────

test("lenders: each pool's newest reading in dollars, the largest debt first", () => {
  const rows = [
    reserve(OLD, USDC, 900, 800, { t: T - HOUR }),
    reserve(OLD, USDC, 2_000_000, 40_000),
    reserve(OLD, XLM, 60_000_000, 100_000, { borrow_apr: 0.01 }),
    reserve(V21, XLM, 700_000_000, 1_000_000, { borrow_apr: 0.002 }),
    reserve(V21, USDC, 15_000_000, 12_400_000, { borrow_apr: 0.0458 }),
    reserve("CNODEBT_BIG", USDC, 5_000, 0),
    reserve("CNODEBT_SMALL", USDC, 10, 0),
  ];
  const out = lenders(rows, [info(V21, "Blend Fixed v2.1"), info(OLD, "Blend Fixed", { status: "on ice", borrowers: 90, covered: 0.4 })]);
  assert.deepEqual(out.map((l) => l.pool), [V21, OLD, "CNODEBT_BIG", "CNODEBT_SMALL"]);
  const [v21, old] = out;
  assert.deepEqual([v21.name, v21.status, v21.borrowers, v21.covered, v21.t], ["Blend Fixed v2.1", "active", 16, 0.9996, T]);
  assert.deepEqual([v21.suppliedUsd, v21.borrowedUsd], [85_000_000, 12_500_000]);
  assert.ok(Math.abs(v21.used - 12.5 / 85) < 1e-12);
  assert.deepEqual(v21.rate, { symbol: "USDC", apr: 0.0458 }); // what most of the debt pays, not XLM's 0.2%
  assert.deepEqual(v21.assets.map((a) => [a.symbol, a.suppliedUsd, a.borrowedUsd]), [["USDC", 15_000_000, 12_400_000], ["XLM", 70_000_000, 100_000]]);
  assert.deepEqual([old.status, old.suppliedUsd, old.borrowedUsd], ["on ice", 8_000_000, 50_000]);
  assert.equal(out[2].rate, null); // nothing borrowed: no rate to show
});

test("lenders: an older worker names no pools, and an asset without a price adds nothing to the dollars", () => {
  const out = lenders([reserve(V21, "CNOPRICE", 5e9, 4e9, { price: null }), reserve(V21, USDC, 100, 50), reserve("CALLUNPRICED0", "CNOPRICE", 5e9, 4e9, { price: null })], undefined);
  assert.deepEqual([out[0].name, out[0].status, out[0].borrowers, out[0].covered], ["CBAK…QWAO", null, null, null]);
  assert.deepEqual([out[0].suppliedUsd, out[0].borrowedUsd, out[0].used], [100, 50, 0.5]);
  assert.deepEqual(out[0].assets.map((a) => [a.symbol, a.borrowed, a.borrowedUsd]), [["USDC", 50, 50], ["CNOP…RICE", 4e9, null]]);
  assert.deepEqual([out[1].suppliedUsd, out[1].borrowedUsd, out[1].used, out[1].rate], [null, null, null, null]);
  assert.deepEqual(lenders([], undefined), []);
  assert.equal(SMALL_POOL_USD, 1_000);
});

test("lenders: small and unpriced pools step aside, and the total counts them all", () => {
  const list = lenders(
    [reserve(V21, USDC, 90_000, 12_000), reserve(OLD, USDC, 1_000, 0), reserve("CSMALL", USDC, 999, 999), reserve("CNOPRICE", "CX", 5e9, 4e9, { price: null })],
    undefined,
  );
  const { main, small } = splitLenders(list);
  assert.deepEqual([main.map((l) => l.pool), small.map((l) => l.pool)], [[V21, OLD], ["CSMALL", "CNOPRICE"]]);
  assert.deepEqual(lenderTotals(list), { suppliedUsd: 91_999, borrowedUsd: 12_999, used: 12_999 / 91_999 });
  assert.deepEqual(lenderTotals([]), { suppliedUsd: 0, borrowedUsd: 0, used: null });
});

test("lenders: a pool says when its borrowers do not add up yet, and when its reading is old", () => {
  const [v21] = lenders([reserve(V21, USDC, 100, 50)], [info(V21, "Blend Fixed v2.1", { covered: 0.62 })]);
  assert.deepEqual(lenderNotes(v21, T), ["62% of its debt matched to borrowers so far"]);
  assert.deepEqual(lenderNotes({ ...v21, covered: 0.95 }, T), []);
  assert.deepEqual(lenderNotes({ ...v21, covered: null }, T), []); // nothing owed, or an older worker
  assert.deepEqual(lenderNotes({ ...v21, covered: 0.999 }, T + 3 * HOUR), []);
  assert.deepEqual(lenderNotes({ ...v21, covered: 0.999 }, T + 4 * HOUR), ["last read Dec 22, 12:00 UTC"]);
  assert.deepEqual(lenderNotes({ ...v21, covered: 0.004 }, T), ["under 1% of its debt matched to borrowers so far"]);
});

// ─── The ladder ──────────────────────────────────────────────────────────────

const rung = (pool, band, debt_usd, over = {}) => ({ t: T, pool, side: "long", band, debt_usd, collateral_xlm: debt_usd * 12, accounts: 2, price: 0.1155, ...over });

test("the ladder: every pool's newest one added up by band, all nine bands there", () => {
  const rows = [
    rung(V21, 100, 9e9, { t: T - HOUR }), // an older ladder of the same pool
    rung(V21, 100, 12_334_098),
    rung(V21, 10, 1_000),
    rung(OLD, 10, 500, { t: T - 2 * HOUR }), // not read in the last hour, still recent
    rung("CSTALE", 10, 7_777, { t: T - 5 * HOUR }),
    rung(V21, 10, 4_444, { side: "short" }),
  ];
  const out = rungs(rows);
  assert.deepEqual(out.map((r) => r.band), [0, 2, 5, 10, 15, 20, 30, 50, 100]);
  assert.deepEqual(out.filter((r) => r.debtUsd).map((r) => [r.band, r.debtUsd, r.collateralXlm, r.accounts]), [[10, 1_500, 18_000, 4], [100, 12_334_098, 148_009_176, 2]]);
  assert.deepEqual(sumRungs(out.filter((r) => r.band <= 10)), { debtUsd: 1_500, collateralXlm: 18_000, accounts: 4 });
  assert.deepEqual(sumRungs(out.filter((r) => r.band <= 5)), { debtUsd: 0, collateralXlm: 0, accounts: 0 });
  assert.equal(ladderPrice(rows), 0.1155);
  // The accounts a rise would liquidate are the other side's.
  assert.deepEqual(rungs(rows, "short").filter((r) => r.debtUsd).map((r) => [r.band, r.debtUsd]), [[10, 4_444]]);
  assert.deepEqual(Object.keys(BAND_TEXT).map(Number), out.map((r) => r.band));
});

test("the ladder: nothing recorded is nine empty bands, not a crash", () => {
  assert.equal(rungs([]).length, 9);
  assert.ok(rungs([]).every((r) => r.debtUsd === 0 && r.accounts === 0));
  assert.equal(ladderPrice([]), null);
});

test("the ladder: XLM's price at the end of each band", () => {
  assert.deepEqual([0, 2, 10, 50, 100].map((b) => bandPrice(0.115, b)), ["$0.1150", "$0.1127", "$0.1035", "$0.0575", "under $0.0575"]);
  assert.equal(bandPrice(null, 10), "n/a");
});

// ─── Liquidations ────────────────────────────────────────────────────────────

const liquidation = (over = {}) => ({
  id: "a", t: T, pool: OLD, pool_name: "Blend Fixed", account: "GBUYER", opened: T - 16 * 60_000, filled: T, status: "filled", minutes: 16.1, percent: 49, collateral: ["XLM", "USDC", "EURC"], debt: ["USDC"],
  offered_usd: 1_464, owed_usd: 1_173.6, sold_usd: 1_251.9, repaid_usd: 1_173.6, discount: 0.0625, fills: 1, tx_hash: "abc", ...over,
});

test("a liquidation: what was sold and repaid, or what is offered while nothing has sold", () => {
  assert.deepEqual(liquidationLine(liquidation()), { collateralUsd: 1_251.9, debtUsd: 1_173.6, sold: true, outcome: "16 min" });
  assert.deepEqual(liquidationLine(liquidation({ status: "open", filled: null, minutes: null, fills: 0, sold_usd: null, repaid_usd: null })), { collateralUsd: 1_464, debtUsd: 1_173.6, sold: false, outcome: "open" });
  assert.equal(liquidationLine(liquidation({ status: "open" })).outcome, "open, part sold");
  assert.equal(liquidationLine(liquidation({ status: "cancelled" })).outcome, "cancelled, part sold");
  assert.deepEqual(liquidationLine(liquidation({ status: "cancelled", fills: 0, sold_usd: null, repaid_usd: null })), { collateralUsd: 1_464, debtUsd: 1_173.6, sold: false, outcome: "cancelled" });
});

test("the assets of a liquidation: the first by name, and how many others", () => {
  assert.equal(assetsText(["XLM", "USDC", "EURC"]), "XLM +2");
  assert.equal(assetsText([V21]), "CBAK…QWAO"); // an asset nobody has named yet
  assert.equal(assetsText([]), "");
});

test("the totals in three figures, with the liquidations nobody could price said apart", () => {
  const total = (over) => ({ days: 7, from: T, count: 33, unpriced: 0, sold_usd: 12_663, repaid_usd: 11_650, ...over });
  assert.deepEqual(totalTile(total({ days: 30 })), { label: "Sold, 30 days", value: "$12.7k", sub: "33 liquidations, $11.7k repaid" });
  assert.deepEqual(totalTile(total({ count: 1, sold_usd: 0.1, repaid_usd: 0.09 })), { label: "Sold, 7 days", value: "$0.10", sub: "1 liquidation, $0.09 repaid" });
  assert.deepEqual(totalTile(total({ days: null, count: 209, unpriced: 96, sold_usd: 1_522_898, repaid_usd: 1_046_382 })), { label: "Sold, all time", value: "$1.52M", sub: "209 liquidations, $1.05M repaid; 96 had no price" });
  assert.deepEqual(totalTile(total({ count: 0, sold_usd: 0, repaid_usd: 0 })), { label: "Sold, 7 days", value: "$0", sub: "no liquidation" });
  assert.deepEqual(totalTile(total({ count: 2, unpriced: 2, sold_usd: 0, repaid_usd: 0 })), { label: "Sold, 7 days", value: "n/a", sub: "2 liquidations, none with a price" });
  assert.equal(gapText({ from: Date.UTC(2025, 2, 12), to: Date.UTC(2026, 10, 29) }), "All time leaves out Mar 12, 2025 to Nov 29, 2026: those months are still being loaded.");
});

// ─── Borrowers ───────────────────────────────────────────────────────────────

const borrower = (account, debt_usd, health, liq_price, move, over = {}) => ({ pool: V21, account, label: null, collateral: {}, debt: {}, collateral_usd: null, debt_usd, health, liq_price, side: "long", move, ...over });

test("borrowers sort by debt, health, liquidation price or distance, those without a value last either way", () => {
  const rows = [borrower("A", 5, 1.2, 0.09, -0.2), borrower("B", null, null, null, null, { side: "none" }), borrower("C", 90, 4.7, 0.02, -0.8), borrower("D", 40, 1.05, 0.12, 0.05, { side: "short" })];
  const order = (key, desc) => sortBorrowers(rows, key, desc).map((r) => r.account).join("");
  assert.equal(order("debt", true), "CDAB");
  assert.equal(order("debt", false), "ADCB");
  assert.equal(order("health", false), "DACB");
  assert.equal(order("price", true), "DACB");
  assert.equal(order("distance", false), "DACB"); // a short 5% away is closer than a long 20% away
  assert.equal(order("distance", true), "CADB");
  assert.equal(rows.map((r) => r.account).join(""), "ABCD"); // the rows given stay as they were
});

test("a position its pool could not price has unknown dollars, not zero, and goes last", () => {
  const unpriced = { ...borrower("FOREX", 0, null, null, null, { side: "none", unpriced: true }), collateral_usd: 0 };
  const badDebt = { ...borrower("BACKSTOP", 182, 0, null, null, { side: "none", unpriced: false }), collateral_usd: 0 };
  const rows = pricedRows([unpriced, badDebt, { ...borrower("PART", 40, null, null, null), collateral_usd: 90, unpriced: true }]);
  assert.deepEqual(rows.map((r) => [r.collateral_usd, r.debt_usd]), [[null, null], [0, 182], [90, 40]]);
  assert.deepEqual(sortBorrowers(rows, "debt", false).map((r) => r.account), ["PART", "BACKSTOP", "FOREX"]);
  assert.equal(borrowerTotals(rows).debtUsd, 222);
});

test("borrowers in all: what they owe, the largest account's share across pools, and what is within 10%", () => {
  const rows = [borrower("WHALE", 900, 4.7, 0.02, -0.8), borrower("WHALE", 60, 4.7, 0.02, -0.8, { pool: OLD }), borrower("B", 30, 1.05, 0.11, -0.05), borrower("C", 10, 1.1, 0.13, 0.1, { side: "short" }), borrower("D", null, null, null, null, { side: "none" })];
  const t = borrowerTotals(rows);
  assert.deepEqual([t.accounts, t.debtUsd, t.largestShare], [4, 1_000, 0.96]);
  assert.deepEqual(t.near, { accounts: 2, debtUsd: 40 });
  assert.deepEqual(borrowerTotals([]), { accounts: 0, debtUsd: 0, largestShare: null, near: { accounts: 0, debtUsd: 0 } });
});

test("a position reads by its main asset in dollars, with how many others", () => {
  const symbols = { [XLM]: "XLM", [USDC]: "USDC", CJUNK: "JUNK" };
  const prices = { [XLM]: 0.1155, [USDC]: 1, CJUNK: 0.0000001 };
  assert.equal(holding({ [XLM]: 698_500_000 }, symbols, prices), "698.5M XLM");
  assert.equal(holding({ CJUNK: 9e9, [USDC]: 12_334_098, [XLM]: 100 }, symbols, prices), "12.3M USDC +2");
  assert.equal(holding({ [XLM]: 1_000, [USDC]: 500 }, symbols, prices), "500 USDC +1"); // $500 is more than $115.50
  assert.equal(holding({ [XLM]: 1_000, [USDC]: 500 }, undefined, undefined), "1.0k XLM +1"); // an older worker: by units, the known names
  assert.equal(holding({ CNONAMEATALL: 5 }, {}, {}), "5 CNON…TALL");
  assert.equal(holding({}, symbols, prices), "none");
});

// ─── Words and numbers ───────────────────────────────────────────────────────

test("times to fill and distances read in plain words", () => {
  assert.deepEqual([0.3, 16.4, 60, 125, 60 * 24 * 3, null].map(minutesText), ["under 1 min", "16 min", "1 h", "2 h 5 min", "3 days", "n/a"]);
  assert.equal(minutesText(119.7), "2 h"); // never "1 h 60 min"
  assert.deepEqual([-0.785, 0.05, 0, null].map(movesText), ["-78.5%", "+5.0%", "now", "n/a"]);
});

test("a share keeps a decimal while it is small, and never rounds to nothing", () => {
  assert.deepEqual([0.1324, 0.0042, 0.0004, 0, 1, null].map(shareText), ["13%", "0.4%", "<0.1%", "0%", "100%", "n/a"]);
});

test("amounts of any asset, and dollars too small to round", () => {
  assert.deepEqual([698_500_000, 12_334_098, 1_234, 315.4, 2.5, 0.01324, 0.00000004, 0].map(units), ["698.5M", "12.3M", "1.2k", "315", "2.5", "0.0132", "<0.0001", "0"]);
  assert.equal(units(null), "n/a");
  assert.deepEqual([0.1, 0.004, 0, 12.5].map((v) => usd(v)), ["$0.10", "<$0.01", "$0.00", "$12.50"]);
});
