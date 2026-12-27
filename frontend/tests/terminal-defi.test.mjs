// The Stellar DeFi card (app/components/terminal/defiSeries.ts): what the protocols hold and have lent out, by day, as
// bands on each other. A protocol joining the map must not read as growth, nor one that could not be read as a fall.

import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFI_RANGES, defiDefault, defiView } from "../app/components/terminal/defiSeries.ts";
import { denseDays } from "../app/components/terminal/timePanes.ts";

const NAMES = {
  "blend-pools": ["Blend Pools", "lender"],
  "blend-pools-v2": ["Blend Pools V2", "lender"],
  "templar-lending": ["Templar Lending", "lender"],
  "xoxno-lending": ["XOXNO Lending", "lender"],
  "aquarius-stellar": ["Aquarius", "dex"],
  "curve-stellar": ["Curve", "dex"],
  "defindex": ["DeFindex", "vault"],
};
const row = (day, protocol, held_usd, borrowed_usd = null) => ({ day, protocol, name: NAMES[protocol][0], category: NAMES[protocol][1], held_usd, borrowed_usd });
const run = (from, to, protocol, held, lent) => denseDays(from, to).map((d) => row(d, protocol, held, lent));
const bands = (pane) => Object.fromEntries(pane.series.map((s) => [s.name, s.values]));

/** Blend from its first day, two DEXs from Nov 29, two lenders from Dec 23. */
const MAP = [
  ...run("2026-11-01", "2026-12-26", "blend-pools", 1, 0),
  ...run("2026-11-10", "2026-12-26", "blend-pools-v2", 90, 20),
  ...run("2026-11-29", "2026-12-26", "aquarius-stellar", 30),
  ...run("2026-11-29", "2026-12-26", "curve-stellar", 2),
  ...run("2026-12-23", "2026-12-26", "templar-lending", 10, 9),
  ...run("2026-12-23", "2026-12-26", "xoxno-lending", 1, 1),
];

test("the lenders and the DEXs are bands, each from the first day it was measured", () => {
  const v = defiView(MAP, null);
  assert.deepEqual([v.days[0], v.days.at(-1), v.days.length], ["2026-11-01", "2026-12-26", 56]);
  const [held, lent] = v.panes;
  assert.deepEqual([held.stack, lent.stack], ["Held", "Lent out"]);
  assert.deepEqual(held.series.map((s) => s.name), ["Blend", "Other lenders", "DEXs"]);
  assert.deepEqual(lent.series.map((s) => s.name), ["Blend", "Other lenders"]); // a DEX lends nothing out
  const at = (day) => v.days.indexOf(day);
  const read = (pane, day) => pane.series.map((s) => s.values[at(day)]);
  assert.deepEqual(read(held, "2026-11-01"), [1, null, null]);
  assert.deepEqual(read(held, "2026-11-28"), [91, null, null]);
  assert.deepEqual(read(held, "2026-11-29"), [91, null, 32]);
  assert.deepEqual(read(held, "2026-12-26"), [91, 11, 32]);
  assert.deepEqual([read(lent, "2026-12-22"), read(lent, "2026-12-23")], [[20, null], [20, 10]]);
  // Joining is marked, but not where Blend's own second version opened: that is Blend's history.
  assert.deepEqual(held.marks, [{ at: at("2026-11-29"), text: "+ DEXs" }, { at: at("2026-12-23"), text: "+ Other lenders" }]);
  assert.deepEqual(lent.marks, [{ at: at("2026-12-23"), text: "+ Other lenders" }]);
});

test("a tab shows its last days, and marks only who joined inside them", () => {
  assert.deepEqual(DEFI_RANGES.map((r) => r.key), ["30D", "90D", "1Y", "All"]);
  const month = defiView(MAP, 30);
  assert.deepEqual([month.days[0], month.days.length], ["2026-11-27", 30]);
  assert.deepEqual(month.panes[0].marks.map((m) => [m.at, m.text]), [[2, "+ DEXs"], [26, "+ Other lenders"]]);
  assert.equal(month.note, "First measured: DEXs on Nov 29, 2026; Other lenders on Dec 23, 2026. Blend alone before that.");
  const week = defiView(MAP, 7);
  assert.deepEqual(week.panes[0].marks.map((m) => [m.at, m.text]), [[3, "+ Other lenders"]]);
  assert.equal(week.note, "First measured: Other lenders on Dec 23, 2026.");
  const days = defiView(MAP, 3);
  assert.deepEqual([days.panes[0].marks, days.note], [[], null]);
  assert.equal(defiView(MAP, 365).days.length, 56); // no more than there is
});

test("one that joins a band later is marked by its own name", () => {
  const v = defiView([...MAP.filter((r) => r.protocol !== "xoxno-lending"), row("2026-12-25", "xoxno-lending", 1, 1), row("2026-12-26", "xoxno-lending", 1, 1)], 5);
  assert.deepEqual(v.panes[0].marks, [{ at: 1, text: "+ Other lenders" }, { at: 3, text: "+ XOXNO Lending" }]);
  assert.equal(v.note, "First measured: Other lenders on Dec 23, 2026; XOXNO Lending on Dec 25, 2026.");
});

test("a day one of them could not be read is a gap in its band, not a fall", () => {
  const without = (...days) => defiView(MAP.filter((r) => r.protocol !== "aquarius-stellar" || !days.includes(r.day)), 5);
  const v = without("2026-12-24");
  assert.deepEqual(bands(v.panes[0]), { Blend: [91, 91, 91, 91, 91], "Other lenders": [null, 11, 11, 11, 11], DEXs: [32, 32, null, 32, 32] });
  assert.equal(v.day, "2026-12-26");
  // Not read on the newest day: the table is of the last day everything was.
  const late = without("2026-12-26");
  assert.deepEqual([bands(late.panes[0]).DEXs, late.day], [[32, 32, 32, 32, null], "2026-12-25"]);
  assert.equal(late.protocols.find((p) => p.name === "Aquarius").held, 30);
  // Nor does a tab start on one: the band would look like it began a day later.
  assert.deepEqual([without("2026-12-22").days[0], without("2026-12-22").panes[0].marks.length], ["2026-12-23", 0]);
});

test("one not read for a week is gone: the rest goes on without it, and its last day is marked", () => {
  const v = defiView(MAP.filter((r) => r.protocol !== "aquarius-stellar" || r.day < "2026-12-20"), 9);
  assert.deepEqual(bands(v.panes[0]).DEXs, [32, 32, 2, 2, 2, 2, 2, 2, 2]);
  assert.deepEqual(v.panes.map((p) => p.marks), [[{ at: 1, text: "- Aquarius" }, { at: 5, text: "+ Other lenders" }], [{ at: 5, text: "+ Other lenders" }]]);
  assert.equal(v.note, "First measured: Other lenders on Dec 23, 2026. Last measured: Aquarius on Dec 19, 2026.");
  assert.equal(v.day, "2026-12-26");
  assert.ok(!v.protocols.some((p) => p.name === "Aquarius"));
  const none = defiView(MAP.filter((r) => r.category !== "dex" || r.day < "2026-12-20"), 9);
  assert.deepEqual(bands(none.panes[0]).DEXs, [32, 32, 0, 0, 0, 0, 0, 0, 0]);
});

test("the table lists the newest day's protocols by band, the largest first", () => {
  const { day, protocols } = defiView(MAP, 30);
  assert.equal(day, "2026-12-26");
  assert.deepEqual(protocols.map((p) => [p.name, p.held, p.lent]), [
    ["Blend Pools V2", 90, 20],
    ["Blend Pools", 1, 0],
    ["Templar Lending", 10, 9],
    ["XOXNO Lending", 1, 1],
    ["Aquarius", 30, null],
    ["Curve", 2, null],
  ]);
  const colorOf = (name) => protocols.find((p) => p.name === name).color;
  const [blend, others, dexs] = defiView(MAP, 30).panes[0].series.map((s) => s.color);
  assert.deepEqual([colorOf("Blend Pools"), colorOf("Templar Lending"), colorOf("Curve")], [blend, others, dexs]);
});

test("a protocol that is neither gets a band of its own, and one without a price holds no dollars", () => {
  const v = defiView([...MAP, row("2026-12-25", "defindex", null), row("2026-12-26", "defindex", 4)], 3);
  assert.deepEqual(bands(v.panes[0]).Others, [null, 0, 4]);
  assert.deepEqual(defiView([], null), { days: [], panes: [], day: null, protocols: [], note: null });
});

test("a viewer starts on a year, or on the month their plan has", () => {
  const as_of = "2026-12-27T04:00:00Z";
  const month = MAP.filter((r) => r.day >= "2026-11-27");
  assert.equal(defiDefault(month, { limited: ["history starts 2026-11-27 on the Free plan"], from: "2026-11-27", as_of }), "30D");
  assert.equal(defiDefault(MAP, { from: "2015-01-01", as_of }), "1Y");
  assert.equal(defiDefault(run("2025-12-27", "2026-12-26", "blend-pools-v2", 1, 1), { limited: ["history starts 2025-12-27 on the Trader plan"], from: "2025-12-27", as_of }), "1Y");
});
