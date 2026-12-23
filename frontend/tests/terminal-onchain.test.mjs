// The on-chain section's rows (app/components/terminal/onchainRows.ts): the numbers behind the lenders, the ladder,
// the liquidations and the borrowers. An older data worker sends no names, prices or totals: the cards must still read.

import assert from "node:assert/strict";
import { test } from "node:test";
import { units, usd } from "../app/components/terminal/format.ts";
import {
  accountText, activityWords, assetsText, BAND_TEXT, bandPrice, borrowerTotals, byDay, explorerUrl, gapText, holding, isNear, ladderPrice, lenderGroups, lenderNotes, lenders, lenderTotals, liquidationLine, minutesText,
  movesText, poolHistory, poolHolds, pricedRows, rungs, sortBorrowers, shareText, splitAssets, splitDust, splitLenders, sumRungs, toLiquidation, totalTile, unmatchedText, unreadText,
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
});

test("lenders: pools with little lent step aside unless a lot is supplied, and the total counts them all", () => {
  const list = lenders(
    [reserve(V21, USDC, 90_000, 1_000), reserve(OLD, USDC, 250_000, 0), reserve("CIDLE", USDC, 99_989, 1), reserve("CSMALL", USDC, 999, 999), reserve("CNOPRICE", "CX", 5e9, 4e9, { price: null })],
    undefined,
  );
  const { main, small } = splitLenders(list);
  assert.deepEqual([main.map((l) => l.pool), small.map((l) => l.pool)], [[V21, OLD], ["CSMALL", "CIDLE", "CNOPRICE"]]);
  assert.deepEqual(lenderTotals(list), { suppliedUsd: 440_988, borrowedUsd: 2_000, used: 2_000 / 440_988 });
  assert.deepEqual(lenderTotals([]), { suppliedUsd: 0, borrowedUsd: 0, used: null });
});

test("lenders: each pool belongs to the lender its name starts with, and they add up by lender", () => {
  const near = "ibtc-ixlmusdc.v1.tmplr.near";
  const rows = [reserve(V21, USDC, 90, 50), reserve(OLD, USDC, 10, 7), reserve(near, USDC, 90, 20), reserve("CXOXNO", USDC, 4, 0)];
  const named = [info(V21, "Blend Fixed v2.1"), info(OLD, "Blend YieldBlox V1"), info(near, "Templar BTC/USDC"), info("CXOXNO", "XOXNO")];
  assert.deepEqual(lenderGroups(lenders(rows, named)), [{ name: "Blend", borrowedUsd: 57, pools: 2 }, { name: "Templar", borrowedUsd: 20, pools: 1 }, { name: "XOXNO", borrowedUsd: 0, pools: 1 }]);
  assert.equal(lenders(rows, named).find((l) => l.pool === near).lender, "Templar");
  assert.deepEqual(lenderGroups(lenders(rows, undefined)), []); // nobody named them: no lender to choose
});

test("lenders: what most of a pool is in, supplied and borrowed, and how many other assets", () => {
  const [v21, dust] = lenders([reserve(V21, XLM, 698_600_000, 10), reserve(V21, USDC, 13_800_000, 12_400_000), reserve(V21, "CEURC0000000", 50_000, 0, { symbol: "EURC", price: 1.1 }), reserve("CONE", USDC, 5, 0)], undefined);
  assert.deepEqual([poolHolds(v21, "supplied"), poolHolds(v21, "borrowed")], ["698.6M XLM +2", "12.4M USDC +1"]);
  assert.deepEqual([poolHolds(dust, "supplied"), poolHolds(dust, "borrowed")], ["5 USDC", ""]);
  const [unpriced] = lenders([reserve(V21, "CNOPRICE0000", 9, 4, { symbol: "ODD", price: null }), reserve(V21, USDC, 1, 0)], undefined);
  assert.equal(poolHolds(unpriced, "supplied"), "1 USDC +1"); // dollars known before dollars not known
  assert.equal(poolHolds(unpriced, "borrowed"), "4 ODD");
});

test("lenders: an opened pool lists the assets somebody uses, and counts the rest", () => {
  const listed = (rows) => splitAssets(lenders(rows, undefined)[0].assets);
  const { main, idle } = listed([
    reserve(V21, USDC, 100, 0),
    reserve(V21, "CDUST", 0.4, 0, { symbol: "DUST" }),
    reserve(V21, "CNOPRICE", 4_165, 0, { symbol: "SUSDE", price: null }),
    reserve(V21, "COWED", 5, 2, { symbol: "ODD", price: null }),
  ]);
  assert.deepEqual([main.map((a) => a.symbol), idle], [["USDC", "ODD"], 2]);
  const empty = listed([reserve(V21, USDC, 0, 0), reserve(V21, XLM, 0, 0)]);
  assert.deepEqual([empty.main.length, empty.idle], [2, 0]); // a pool nobody uses still shows what it is for
});

test("lenders: a pool that could not be read keeps its line, with what it held when it was", () => {
  const near = "ibtc-ixlmusdc.v1.tmplr.near";
  const list = lenders(
    [reserve(V21, USDC, 100, 50)],
    [info(V21, "Blend Fixed v2.1", { read: T, supplied_usd: 100, borrowed_usd: 50 }), info(near, "Templar BTC/USDC", { status: null, borrowers: 6, covered: 1, read: T - 30 * HOUR, supplied_usd: 5_238_106, borrowed_usd: 1_699_373 })],
  );
  assert.deepEqual(list.map((l) => l.name), ["Templar BTC/USDC", "Blend Fixed v2.1"]);
  const [templar] = list;
  assert.deepEqual([templar.suppliedUsd, templar.borrowedUsd, templar.rate, templar.borrowers, templar.assets], [5_238_106, 1_699_373, null, 6, []]);
  assert.deepEqual(lenderNotes(templar, T), ["last read Dec 21, 06:00 UTC"]);
  assert.equal(lenderTotals(list).borrowedUsd, 1_699_423); // it still owes what it owed
});

test("a pool's history: supplied and borrowed by day in dollars, and what its main asset costs to borrow", () => {
  const on = (i) => T - 12 * HOUR + i * 24 * HOUR;
  const h = poolHistory([
    reserve(V21, XLM, 1_000, 10, { t: on(0), borrow_apr: 0.002 }),
    reserve(V21, USDC, 100, 40, { t: on(0), borrow_apr: 0.04 }),
    reserve(V21, "CNOPRICE", 9e9, 9e9, { t: on(0), price: null, borrow_apr: 0.5 }),
    reserve(V21, XLM, 2_000, 10, { t: on(2), borrow_apr: 0.003 }), // nothing was read on the day between
    reserve(V21, USDC, 100, 90, { t: on(2), borrow_apr: 0.09 }),
    reserve(OLD, USDC, 5e6, 4e6, { t: on(1) }), // an older worker answers with every pool
  ], V21);
  assert.deepEqual(h.days, ["2026-12-22", "2026-12-23", "2026-12-24"]);
  assert.deepEqual(h.panes.map((p) => [p.unit, p.series.map((s) => [s.name, s.values])]), [["usd", [["Supplied", [200, null, 300]], ["Borrowed", [41, null, 91]]]], ["rate", [["USDC borrow rate", [0.04, null, 0.09]]]]]);
  // Nothing was ever borrowed: no rate to draw.
  assert.deepEqual(poolHistory([reserve(OLD, USDC, 100, 0)], OLD).panes.map((p) => p.series.map((s) => s.name)), [["Supplied", "Borrowed"]]);
  assert.deepEqual(poolHistory([reserve(OLD, USDC, 100, 0)], V21), { days: [], panes: [] });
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

test("the ladder: what it leaves out is named, and nothing is said when it leaves out nothing", () => {
  const late = (name) => ({ name, at: T - 5 * HOUR, borrowed_usd: 1 });
  assert.equal(unreadText([]), null);
  assert.equal(unreadText([late("Templar")]), "Without Templar, not read for over 3 hours.");
  assert.equal(unreadText([late("Templar"), late("XOXNO")]), "Without Templar and XOXNO, not read for over 3 hours.");
  assert.equal(unreadText(["A", "B", "C", "D", "E"].map(late)), "Without A, B, C and 2 others, not read for over 3 hours.");
});

test("debt whose borrower is not found yet is said, with where it is: no loan by loan figure has it", () => {
  const some = (name, usd) => ({ name, usd });
  assert.equal(unmatchedText([]), null);
  assert.equal(unmatchedText(undefined), null); // a data worker that does not say it yet
  assert.equal(unmatchedText([some("Precept USPC/USDC", 2_700_000)]), "No borrower found yet for $2.7M of the debt, in Precept USPC/USDC.");
  assert.equal(unmatchedText([some("Precept USPC/USDC", 2_700_000), some("BLNT Fixed", 298_000)]), "No borrower found yet for $3.0M of the debt, in Precept USPC/USDC and BLNT Fixed.");
  assert.equal(unmatchedText(["A", "B", "C", "D"].map((n) => some(n, 1_000))), "No borrower found yet for $4.0k of the debt, in A, B, C and 1 other.");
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

test("a lender that sells at once has no time to show, and a Blend one that opened unseen has none known", () => {
  const unseen = { opened: null, minutes: null };
  assert.deepEqual(["templar-lending", "xoxno-lending", "blend-pools-v2", undefined].map((protocol) => liquidationLine(liquidation({ ...unseen, protocol })).outcome), ["at once", "at once", "n/a", "n/a"]);
  assert.equal(liquidationLine(liquidation({ protocol: "blnt-v3", minutes: 15.2 })).outcome, "15 min");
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

test("borrowers sort by debt, health or distance, those without a value last either way", () => {
  const rows = [borrower("A", 5, 1.2, 0.09, -0.2), borrower("B", null, null, null, null, { side: "none" }), borrower("C", 90, 4.7, 0.02, -0.8), borrower("D", 40, 1.05, 0.12, 0.05, { side: "short" })];
  const order = (key, desc) => sortBorrowers(rows, key, desc).map((r) => r.account).join("");
  assert.equal(order("debt", true), "CDAB");
  assert.equal(order("debt", false), "ADCB");
  assert.equal(order("health", false), "DACB");
  assert.equal(order("distance", false), "DACB"); // a short 5% away is closer than a long 20% away
  assert.equal(order("distance", true), "CADB");
  assert.equal(rows.map((r) => r.account).join(""), "ABCD"); // the rows given stay as they were
});

test("how far a loan is from liquidation: by XLM's price, or by its collateral's where XLM does not decide it", () => {
  const none = (account, debt, health, collateral) => borrower(account, debt, health, null, null, { side: "none", collateral });
  const rows = [
    borrower("FAR", 5, 1.2, 0.09, -0.2),
    borrower("PAST", 17_689, 0.968, 0.1177, 0.032), // past its price already, and nobody has done it yet
    borrower("SHORT", 7, 0.9, 0.05, -0.4, { side: "short" }),
    borrower("CLOSE", 40, 1.05, 0.12, 0.05, { side: "short" }),
    none("FUND", 3_085_565, 1.1104, { CDEJAAA: 3.4e6 }),
    none("BTC", 9, 0.97, { CBTC: 1 }),
    none("BAD_DEBT", 182, 0, {}),
    none("NO_PRICE", 40, null, { CODD: 1 }),
  ];
  assert.deepEqual(rows.map((r) => toLiquidation(r)?.of ?? null), ["XLM", "XLM", "XLM", "XLM", "collateral", "collateral", null, null]);
  assert.deepEqual(rows.map((r) => movesText(toLiquidation(r)?.move ?? null)), ["-20.0%", "now", "now", "+5.0%", "-9.9%", "now", "n/a", "n/a"]);
  assert.deepEqual(rows.map(isNear), [false, true, true, true, true, true, false, false]);
  assert.deepEqual(sortBorrowers(rows, "distance", false).map((r) => r.account), ["PAST", "SHORT", "BTC", "CLOSE", "FUND", "FAR", "BAD_DEBT", "NO_PRICE"]);
  assert.deepEqual(borrowerTotals(rows).near, { accounts: 5, debtUsd: 3_103_310 });
});

test("loans under a dollar are counted, not listed, and one without a price is not one of them", () => {
  const rows = [borrower("A", 5, 1.2, 0.09, -0.2), borrower("CENTS", 0.53, 0.84, 0.13, -0.1), borrower("NO_PRICE", null, null, null, null), borrower("ONE", 1, 2, 0.05, -0.5), borrower("NONE", 0, 2, 0.05, -0.5)];
  const { main, dust } = splitDust(rows);
  assert.deepEqual([main.map((r) => r.account), dust], [["A", "NO_PRICE", "ONE"], 2]);
});

test("an account by its label, its name on NEAR, or the ends of its id", () => {
  const G = "GCTSFIICPYZW2R6HWA25IWDHQYSFBJJUAXVYHGUQ7K64G54ZQ6OOJUF6";
  assert.equal(accountText(G), "GCTS…JUF6");
  assert.deepEqual(["orangepilled.near", "jp_morgan_chase.near", "elvisjay007.tg"].map(accountText), ["orangepilled.near", "jp_morgan_chase.near", "elvisjay007.tg"]);
  assert.equal(accountText("ab5bd33bc088.user0.tmplr.near"), "ab5bd33bc088"); // Templar opened it: the rest is alike for all
  assert.equal(accountText("e9d293158b02f9ce55b59359dfe9e4add28239372d3bf50f49a582d0b163c5ed"), "e9d2…c5ed");
  assert.equal(accountText("a-very-long-name-somebody-chose.near"), "a-ve…near");
});

test("an account or a transaction opens on its own chain's explorer", () => {
  const G = "GCTSFIICPYZW2R6HWA25IWDHQYSFBJJUAXVYHGUQ7K64G54ZQ6OOJUF6";
  const hash = "571c265fffc289342961b4a0a0091d3f64e080bdae9c8534eb7c0774cdc9cc5a";
  assert.equal(explorerUrl(G), `https://stellar.expert/explorer/public/account/${G}`);
  assert.equal(explorerUrl(V21), `https://stellar.expert/explorer/public/contract/${V21}`);
  assert.equal(explorerUrl(hash, true), `https://stellar.expert/explorer/public/tx/${hash}`);
  assert.equal(explorerUrl("orangepilled.near"), "https://nearblocks.io/address/orangepilled.near");
  assert.equal(explorerUrl(hash), `https://nearblocks.io/address/${hash}`); // 64 hex digits are an account on NEAR
  assert.equal(explorerUrl("5yxqUKqH4ieQxEhc4cXiZBEzZdVQgtSZBi2ycqkzzU3C", true), "https://nearblocks.io/txns/5yxqUKqH4ieQxEhc4cXiZBEzZdVQgtSZBi2ycqkzzU3C");
});

// ─── Activity ────────────────────────────────────────────────────────────────

test("a move reads as what the wallet did that day, net, and in how many moves", () => {
  const move = (action, net, over = {}) => ({ day: "2026-12-22", t: T, protocol: "blend-pools-v2", pool: OLD, pool_name: "Blend Fixed", account: "CDB2", label: null, asset: USDC, symbol: "USDC", action, net, net_usd: net, moves: 1, tx_hash: "ab", ...over });
  assert.deepEqual([move("withdraw", 437_744.68), move("deposit", 74_205), move("borrow", 557_000), move("repay", 100_000, { asset: XLM, symbol: null })].map(activityWords), [["Withdrew", "437.7k USDC"], ["Deposited", "74.2k USDC"], ["Borrowed", "557.0k USDC"], ["Repaid", "100.0k XLM"]]);
  assert.deepEqual(activityWords(move("deposit", 5, { asset: "CNONAMEATALL", symbol: null })), ["Deposited", "5 CNON…TALL"]);
});

test("moves come under their day, in the order they came", () => {
  const rows = [{ day: "2026-12-23", n: 1 }, { day: "2026-12-22", n: 2 }, { day: "2026-12-22", n: 3 }, { day: "2026-12-20", n: 4 }];
  assert.deepEqual(byDay(rows).map((g) => [g.day, g.rows.map((r) => r.n)]), [["2026-12-23", [1]], ["2026-12-22", [2, 3]], ["2026-12-20", [4]]]);
  assert.deepEqual(byDay([]), []);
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
