// On-chain leverage (app/components/terminal/onchainLeverage.ts): the section's headline figures, the series behind
// its charts and what is said about them, and the charts' geometry (timePanes.ts).

import assert from "node:assert/strict";
import { test } from "node:test";
import { freeTiles, lateLines, LEVERAGE_FROM, LEVERAGE_RANGES, leverageNotes, loadingText, leverageTable, leverageView, sidesText, summaryTiles, trailingMean, zenexText } from "../app/components/terminal/onchainLeverage.ts";
import { denseDays, indexAt, lastKnown, paneDomain, paneTicks, paneValue, runs, stackOf, tickText } from "../app/components/terminal/timePanes.ts";

const T = Date.UTC(2026, 11, 23, 3, 6);
const now = (over = {}) => ({
  at: T, price: 0.1134, borrowed_usd: 25_222_588, long_usd: 13_882_661, short_usd: 118_040, other_usd: 11_294_160, top_usd: 12_333_459, top_label: "SDF chain", xlm_collateral: 745_763_717,
  near_usd: 6_319_621, near_xlm_usd: 20_518, liquidated_7d: { count: 20, sold_usd: 1_528, repaid_usd: 1_411 }, late: [], ...over,
});

// ─── The headline figures ────────────────────────────────────────────────────

test("now in five figures: borrowed, XLM posted, the largest wallet, what is near liquidation, what was liquidated", () => {
  assert.deepEqual(summaryTiles(now()), [
    { label: "Borrowed", value: "$25.2M", sub: "$13.9M of it backed by XLM" },
    { label: "XLM posted", value: "745.8M XLM", sub: "as collateral, worth $84.6M" },
    { label: "Largest wallet", value: "89%", sub: "of the debt backed by XLM: SDF chain, $12.3M" },
    { label: "Near liquidation", value: "$6.3M", sub: "if its collateral falls 10%; $20.5k if only XLM does" },
    { label: "Liquidated, 7 days", value: "$1.5k", sub: "20 liquidations, $1.4k repaid" },
  ]);
});

test("a figure without its detail still reads: no label, no price, nothing near, no debt", () => {
  const [, posted, top, near, sold] = summaryTiles(now({ price: null, top_label: null, near_usd: 0, near_xlm_usd: 0, liquidated_7d: { count: 0, sold_usd: 0, repaid_usd: 0 } }));
  assert.equal(posted.sub, "as collateral");
  assert.equal(top.sub, "of the debt backed by XLM: $12.3M");
  assert.deepEqual([near.value, near.sub], ["$0", "if its collateral falls 10%"]);
  assert.deepEqual([sold.value, sold.sub], ["$0", "no liquidation"]);
  assert.equal(summaryTiles(now({ near_usd: 400_000, near_xlm_usd: 0 }))[3].sub, "if its collateral falls 10%; none if only XLM does");
  assert.deepEqual(summaryTiles(now({ long_usd: 0, top_usd: 0, top_label: null }))[2], { label: "Largest wallet", value: "n/a", sub: "no debt is backed by XLM" });
  assert.deepEqual(summaryTiles(now({ at: null })), []); // nothing read yet: no zeros to show
});

test("the free plan's two figures come from the map's last day and the week's liquidations", () => {
  const row = (day, protocol, borrowed_usd) => ({ day, protocol, name: protocol, held_usd: 1, borrowed_usd });
  const rows = [row("2026-12-22", "blend-pools-v2", 9e9), row("2026-12-23", "blend-pools-v2", 12_500_000), row("2026-12-23", "templar-lending", 9_468_000), row("2026-12-23", "aquarius-stellar", null)];
  const week = { days: 7, count: 20, unpriced: 0, sold_usd: 1_528, repaid_usd: 1_411 };
  assert.deepEqual(freeTiles({ rows }, week), [
    { label: "Borrowed", value: "$22.0M", sub: "on Dec 23, at every lender measured" },
    { label: "Liquidated, 7 days", value: "$1.5k", sub: "20 liquidations, $1.4k repaid" },
  ]);
  // Only what has come back: the other card's answer can be late, or refused.
  assert.deepEqual(freeTiles(null, week).map((t) => t.label), ["Liquidated, 7 days"]);
  assert.deepEqual(freeTiles({ rows }, undefined).map((t) => t.label), ["Borrowed"]);
  assert.deepEqual(freeTiles({ rows: [] }, undefined), []);
});

test("a lender that could not be read says since when, and that it still counts", () => {
  const late = (name, borrowed_usd, at = T - 2 * 86_400_000) => ({ name, at, borrowed_usd });
  assert.deepEqual(lateLines([]), []);
  assert.deepEqual(lateLines([late("Templar", 9_465_641)]), ["Templar was last read Dec 21, 03:06 UTC: its $9.5M counts as it was then."]);
  const many = ["Blend A", "Blend B", "Blend C", "Blend D", "Blend E"].map((n, i) => late(n, 5_000 - i));
  assert.equal(lateLines(many).length, 4);
  assert.equal(lateLines(many)[3], "2 more pools were last read over 3 hours ago.");
  assert.equal(lateLines(many.slice(0, 4))[3], "1 more pool was last read over 3 hours ago.");
});

test("who decides the debt: XLM falling, XLM rising, or neither", () => {
  assert.equal(
    sidesText(now()),
    "A fall in XLM would liquidate $13.9M of the debt, a rise $118.0k. XLM does not decide the other $11.3M: it is borrowed against assets such as BTC and tokenized funds.",
  );
  assert.equal(sidesText(now({ other_usd: 0 })), "A fall in XLM would liquidate $13.9M of the debt, a rise $118.0k.");
  // With a borrower not found yet, the three are not all of it.
  assert.equal(
    sidesText(now({ other_usd: 8_300_000, unmatched: [{ name: "Precept USPC/USDC", usd: 2_700_000 }, { name: "BLNT Fixed", usd: 298_000 }] })),
    "A fall in XLM would liquidate $13.9M of the debt, a rise $118.0k. XLM does not decide another $8.3M: it is borrowed against assets such as BTC and tokenized funds. No borrower is found yet for $3.0M.",
  );
});

test("Zenex in one line, and nothing when it was not read today", () => {
  assert.equal(zenexText({ at: T, long_usd: 5_383, short_usd: 1_189, funding_apr: 0.201 }), "Zenex, a perpetual on Stellar itself: $5.4k long and $1.2k short, funding 20.1% a year.");
  assert.equal(zenexText({ at: T, long_usd: 5_383, short_usd: 0, funding_apr: null }), "Zenex, a perpetual on Stellar itself: $5.4k long and $0 short.");
  assert.equal(zenexText(null), null);
});

// ─── The series ──────────────────────────────────────────────────────────────

const day = (d, over = {}) => ({ day: d, long_usd: 100, short_usd: 5, other_usd: 7, top_usd: 90, xlm_collateral: 1, xlm_borrowed: 1, borrowers: 3, unpriced: 0, price: 0.1, filled: false, late_usd: 0, ...over });
const answer = (rows, over = {}) => ({ rows, perps: [], rates: [], since: [], now: now(), zenex: null, ...over });

test("the charts share their days, and a day nobody recorded is a gap, not a line across it", () => {
  const a = answer([day("2026-12-18"), day("2026-12-19", { long_usd: 200, top_usd: 150, short_usd: 9 }), day("2026-12-21", { filled: true })], {
    perps: [{ day: "2026-12-19", oi_usd: 55e6 }, { day: "2026-12-22", oi_usd: 53e6 }],
    rates: [{ day: "2026-12-19", usdc_apr: 0.08, funding_apr: null }, { day: "2026-12-20", usdc_apr: 0.1, funding_apr: 0.02 }],
  });
  const v = leverageView(a, null);
  assert.deepEqual(v.days, ["2026-12-18", "2026-12-19", "2026-12-20", "2026-12-21", "2026-12-22"]);
  assert.deepEqual(v.panes.map((p) => p.series.map((s) => s.name)), [["Debt backed by XLM"], ["Without the largest wallet", "XLM borrowed"], ["Perpetual open interest"], ["Cost of borrowing USDC", "Perpetual funding"]]);
  const [[long], [rest, short], [oi], [usdc, funding]] = v.panes.map((p) => p.series);
  assert.deepEqual(long.values, [100, 200, null, 100, null]);
  assert.deepEqual(long.dashed, [false, false, false, true, false]);
  assert.deepEqual([rest.values, short.values], [[10, 50, null, 10, null], [5, 9, null, 5, null]]);
  assert.deepEqual(oi.values, [null, 55e6, null, null, 53e6]);
  // A week's average of the days recorded: one day's cost of USDC jumps about.
  assert.deepEqual(usdc.values.map((x) => x && Number(x.toFixed(4))), [null, 0.08, 0.09, 0.09, 0.09]);
  assert.deepEqual(funding.values, [null, null, 0.02, 0.02, 0.02]);
  assert.deepEqual(v.panes.map((p) => p.unit), ["usd", "usd", "usd", "rate"]);
});

test("a range shows its last days, averaged over the days before them too", () => {
  const rows = denseDays("2026-09-01", "2026-12-22").map((d) => day(d));
  const a = answer(rows, { rates: [{ day: "2026-09-23", usdc_apr: 0.04, funding_apr: null }, { day: "2026-09-25", usdc_apr: 0.08, funding_apr: null }] });
  const v = leverageView(a, 90);
  assert.equal(v.days.length, 90);
  assert.deepEqual([v.days[0], v.days.at(-1)], ["2026-09-24", "2026-12-22"]);
  assert.deepEqual(v.panes[3].series[0].values.slice(0, 2), [0.04, 0.06]);
  assert.equal(leverageView(a, 365).days.length, 113); // no more than there is
  assert.deepEqual(leverageView(answer([]), 90), { days: [], panes: [] });
  assert.deepEqual(LEVERAGE_RANGES.map((r) => r.key), ["90D", "1Y", "All"]);
  assert.equal(LEVERAGE_FROM, "2024-05-01");
});

test("the on-chain charts mark the days other lenders begin to count, after the first day shown", () => {
  const since = [{ protocol: "blnt-v3", name: "BLNT", from: "2026-12-20" }, { protocol: "templar-lending", name: "Templar", from: "2026-12-20" }, { protocol: "xoxno-lending", name: "XOXNO", from: "2026-12-21" }];
  const a = answer(denseDays("2026-09-01", "2026-12-22").map((d) => day(d)), { since });
  const joins = [{ at: 87, text: "+ BLNT, Templar" }, { at: 88, text: "+ XOXNO" }];
  assert.deepEqual(leverageView(a, 90).panes.map((p) => p.marks), [joins, joins, undefined, undefined]);
  assert.deepEqual(leverageView({ ...a, rows: a.rows.filter((r) => r.day >= "2026-12-20") }, 90).panes[0].marks, [{ at: 1, text: "+ XOXNO" }]);
});

test("a trailing week's mean needs one day recorded in it", () => {
  assert.deepEqual(trailingMean([null, 1, 3, null, null, null, null, null, null, 5], 3), [null, 1, 2, 2, 3, null, null, null, null, 5]);
});

test("the table holds what the charts show, the newest day first", () => {
  const v = leverageView(answer([day("2026-12-21", { long_usd: 13_773_363, top_usd: 12_310_000, short_usd: 43_404 }), day("2026-12-22", { long_usd: 0, top_usd: 0, short_usd: 0 })], { perps: [{ day: "2026-12-21", oi_usd: 53_377_055 }], rates: [{ day: "2026-12-21", usdc_apr: 0.0911, funding_apr: -0.02 }] }), null);
  const t = leverageTable(v);
  assert.deepEqual(t.head, ["Debt backed by XLM", "Without the largest wallet", "XLM borrowed", "Perpetual open interest", "Cost of borrowing USDC", "Perpetual funding"]);
  assert.deepEqual(t.rows, [
    { day: "Dec 22, 2026", cells: ["$0", "$0", "$0", "n/a", "9.1%", "-2.0%"] },
    { day: "Dec 21, 2026", cells: ["$13.8M", "$1.5M", "$43.4k", "$53.4M", "9.1%", "-2.0%"] },
  ]);
});

// ─── What is said about them ─────────────────────────────────────────────────

test("the days counted another way are marked, and the lenders that joined are named", () => {
  const since = ["BLNT", "Templar", "XOXNO"].map((name) => ({ protocol: name, name, from: "2026-12-23" }));
  const rows = [day("2026-11-12"), day("2026-11-13", { filled: true }), day("2026-12-22", { filled: true }), day("2026-12-23", { unpriced: 9 }), day("2026-12-24", { unpriced: 2 })];
  const { marked, more } = leverageNotes(rows, since, []);
  assert.deepEqual(marked, [
    "Dashed, Nov 13 to Dec 22, 2026: the largest wallet's newest loan is counted from its own public transfers, because its pool was not read yet. The others who borrowed there are not counted.",
    "Blend alone before Dec 23, 2026; BLNT, Templar and XOXNO count from then.",
  ]);
  assert.deepEqual(more, ["Up to 9 borrowers a day also owe a token with no price: that part is left out.", "The cost of USDC and the funding are 7-day averages."]);
});

test("lenders that joined on different days each have theirs, and those there from the start need no word", () => {
  const since = [{ protocol: "b", name: "BLNT", from: "2026-12-23" }, { protocol: "x", name: "XOXNO", from: "2026-12-23" }, { protocol: "t", name: "Templar", from: "2026-12-25" }];
  assert.equal(leverageNotes([day("2026-12-01"), day("2026-12-25")], since, []).marked[0], "Blend alone before Dec 23, 2026; BLNT and XOXNO count from then, Templar from Dec 25, 2026.");
  assert.deepEqual(leverageNotes([day("2026-12-25"), day("2026-12-26")], since, []).marked, []);
  // From the middle of it: those that joined later only.
  assert.equal(leverageNotes([day("2026-12-24"), day("2026-12-26")], since, []).marked[0], "Templar counts from Dec 25, 2026.");
});

test("days that count a lender as last read before them say how much of the debt that is", () => {
  const noted = (rows) => leverageNotes(rows, [], []).marked;
  assert.deepEqual(noted([day("2026-12-24"), day("2026-12-25", { long_usd: 13e6, late_usd: 9_465_641 }), day("2026-12-26")]), ["On Dec 25, 2026, $9.5M of the debt could not be read and counts as last read before."]);
  assert.deepEqual(noted([day("2026-12-25", { long_usd: 13e6, late_usd: 9.4e6 }), day("2026-12-26", { long_usd: 13e6, late_usd: 9.5e6 })]), ["On 2 days from Dec 25 to Dec 26, 2026, up to $9.5M of the debt could not be read and counts as last read before."]);
  assert.deepEqual(noted([day("2026-12-25", { long_usd: 13e6, late_usd: 900 })]), []); // too little to change a line
});

test("days with no record yet are said while the history loads, a missed night or two is not", () => {
  const days = denseDays("2025-12-23", "2026-12-22");
  const rows = (from, to) => denseDays(from, to).map((d) => day(d));
  // The history loads its oldest days first: at first none of the last year is there, then part of it.
  assert.equal(loadingText(days, rows("2024-05-03", "2024-08-08")), "Not recorded yet: Dec 23, 2025 to Dec 22, 2026. The history fills in from its oldest day.");
  assert.equal(loadingText(days, rows("2024-05-03", "2026-03-14")), "Not recorded yet: Mar 15 to Dec 22, 2026. The history fills in from its oldest day.");
  // The night's own row comes before the history has reached it.
  assert.equal(loadingText(days, [...rows("2024-05-03", "2026-03-14"), day("2026-12-22")]), "Not recorded yet: Mar 15 to Dec 21, 2026. The history fills in from its oldest day.");
  assert.equal(loadingText(days, rows("2024-05-03", "2026-12-22")), null);
  assert.equal(loadingText(days, rows("2024-05-03", "2026-12-19")), null); // three nights missed: a gap in the lines says it
  assert.equal(loadingText([], []), null);
});

test("funding says from when it is recorded, when that is inside the range", () => {
  const rates = [{ day: "2026-10-22", usdc_apr: 0.1, funding_apr: null }, { day: "2026-10-23", usdc_apr: 0.1, funding_apr: 0.05 }];
  assert.equal(leverageNotes([day("2026-01-01"), day("2026-12-22")], [], rates).more.at(-1), "The cost of USDC and the funding are 7-day averages; funding is recorded since Oct 23, 2026.");
  assert.equal(leverageNotes([day("2026-11-01"), day("2026-12-22")], [], rates).more.at(-1), "The cost of USDC and the funding are 7-day averages.");
});

// ─── The charts' geometry ────────────────────────────────────────────────────

test("a line breaks where a day is missing, and is dashed into each day counted another way", () => {
  assert.deepEqual(runs([1, 2, null, 4, 5, 6]), [{ from: 0, to: 1, dashed: false }, { from: 3, to: 5, dashed: false }]);
  assert.deepEqual(runs([1, 2, 3, 4], [false, false, true, true]), [{ from: 0, to: 1, dashed: false }, { from: 1, to: 3, dashed: true }]);
  assert.deepEqual(runs([1, 2, 3, 4], [true, true, false, false]), [{ from: 0, to: 1, dashed: true }, { from: 1, to: 3, dashed: false }]);
  assert.deepEqual(runs([null, 7, null]), [{ from: 1, to: 1, dashed: false }]); // one day alone is a dot
  assert.deepEqual(runs([null, null]), []);
});

test("stacked series lie on each other: one not begun adds nothing, a missing day leaves no edge above it", () => {
  const s = (values) => ({ name: "", color: "", values });
  const { edges, total } = stackOf([s([10, 10, 10, 10]), s([null, 5, null, 5]), s([null, null, 1, 1])]);
  assert.deepEqual(edges, [
    { from: [0, 0, 0, 0], to: [10, 10, 10, 10] },
    { from: [10, 10, 10, 10], to: [null, 15, null, 15] },
    { from: [10, 15, null, 15], to: [null, null, null, 16] },
  ]);
  assert.deepEqual(total, [10, 15, null, 16]);
});

test("dollars start at zero, and a rate can go under it", () => {
  assert.deepEqual(paneDomain([[10, null, 50]]), [0, 54]);
  const [lo, hi] = paneDomain([[-0.2, 0.3], [0.1, null]]);
  assert.ok(lo < -0.2 && lo > -0.25 && hi > 0.3 && hi < 0.35);
  assert.deepEqual(paneDomain([[null], [0, 0]]), [0, 1]); // nothing owed: an empty chart, not a division by zero
});

test("an axis has round labels inside it, two at the least", () => {
  assert.deepEqual(paneTicks([0, 54e6], 3), [0, 20e6, 40e6]);
  assert.deepEqual(paneTicks([0, 1], 2), [0, 0.5, 1]);
  assert.deepEqual(paneTicks([-0.17, 0.243], 2), [0, 0.2]); // two steps would be 25% each and leave 0% alone
});

test("a value and an axis label read in dollars or in percent a year, with the decimal they need", () => {
  assert.deepEqual([13_773_363, 0, null].map((v) => paneValue(v, "usd")), ["$13.8M", "$0", "n/a"]);
  assert.deepEqual([0.0911, -0.034, 0, null].map((v) => paneValue(v, "rate")), ["9.1%", "-3.4%", "0.0%", "n/a"]);
  assert.deepEqual([0, 500_000, 2_500_000, 20e6, 300e6].map((v) => tickText(v, "usd")), ["$0", "$500k", "$2.5M", "$20M", "$300M"]);
  assert.deepEqual([-0.2, 0, 0.025, 0.1].map((v) => tickText(v, "rate")), ["-20%", "0%", "2.5%", "10%"]);
  assert.equal(tickText(0.1 + 0.2, "rate"), "30%");
});

test("at rest a chart reads the last day its first line has a value, or the last day when it has none", () => {
  assert.deepEqual([[1, 2, null], [null], [], [3], [null, null, null]].map(lastKnown), [1, 0, 0, 0, 2]);
});

test("the pointer finds the nearest day, and stays on the chart", () => {
  assert.deepEqual([-20, 0, 49, 51, 100, 500].map((x) => indexAt(x, 100, 3)), [0, 0, 1, 1, 2, 2]);
  assert.equal(indexAt(30, 100, 1), 0);
  assert.deepEqual(denseDays("2026-02-27", "2026-03-02"), ["2026-02-27", "2026-02-28", "2026-03-01", "2026-03-02"]);
});
