// The Stellar DeFi card's totals line (app/components/terminal/defiSeries.ts): a protocol joining the map
// must not read as growth, so the line counts only days on which every protocol in today's table was measured.

import assert from "node:assert/strict";
import { test } from "node:test";
import { comparableTotals, heldView, joinedLate, joinedText } from "../app/components/terminal/defiSeries.ts";

const row = (day, protocol, held_usd) => ({ day, protocol, held_usd });
const at = (day) => Date.parse(`${day}T00:00:00Z`) / 1000;

test("the totals line starts on the first day every listed protocol was measured", () => {
  const rows = [
    row("2026-11-28", "blend-pools-v2", 93_500_000),
    row("2026-11-29", "blend-pools-v2", 92_700_000),
    row("2026-11-29", "aquarius-stellar", 20_000_000),
    row("2026-11-29", "aquarius-stellar", 11_900_000), // a second asset of the same protocol
    row("2026-11-30", "blend-pools-v2", 92_000_000),
    row("2026-11-30", "aquarius-stellar", 32_000_000),
  ];
  const out = comparableTotals(rows);
  assert.deepEqual(out.points, [
    [at("2026-11-29"), 124_600_000],
    [at("2026-11-30"), 124_000_000],
  ]);
  assert.equal(out.from, "2026-11-29");
});

test("a day a listed protocol was not measured is left out, not drawn as a dip", () => {
  const rows = [
    row("2026-11-28", "blend-pools-v2", 90),
    row("2026-11-28", "aquarius-stellar", 10),
    row("2026-11-29", "blend-pools-v2", 91), // Aquarius could not be read this day
    row("2026-11-30", "blend-pools-v2", 92),
    row("2026-11-30", "aquarius-stellar", 12),
  ];
  const out = comparableTotals(rows);
  assert.deepEqual(out.points.map(([, v]) => v), [100, 104]);
  assert.equal(out.from, null); // nothing joined later: no note needed
});

test("unpriced rows count as no dollars, and no rows give an empty line", () => {
  assert.deepEqual(comparableTotals([row("2026-11-30", "stellar-amm", null)]).points, [[at("2026-11-30"), 0]]);
  assert.deepEqual(comparableTotals([]), { points: [], from: null, short: null });
});

test("days on which a listed protocol was short of a pool are left out, and named", () => {
  const rows = [
    row("2026-12-09", "blend-pools-v2", 100),
    row("2026-12-10", "blend-pools-v2", 40), // its largest borrower moved to a pool not read yet
    row("2026-12-22", "blend-pools-v2", 10),
    row("2026-12-23", "blend-pools-v2", 95),
  ];
  const out = comparableTotals(rows, [{ protocol: "blend-pools-v2", from: "2026-12-10", to: "2026-12-22" }]);
  assert.deepEqual(out.points, [[at("2026-12-09"), 100], [at("2026-12-23"), 95]]);
  assert.deepEqual([out.from, out.short], [null, { from: "2026-12-10", to: "2026-12-22" }]);
  // The same days matter only to the protocol they concern, and an older worker names none.
  assert.equal(comparableTotals([row("2026-12-10", "aquarius-stellar", 5)], [{ protocol: "blend-pools-v2", from: "2026-12-10", to: "2026-12-22" }]).short, null);
  assert.deepEqual(comparableTotals(rows).points.length, 4);
  assert.equal(comparableTotals(rows, undefined).short, null);
});

test("the chart breaks where days are left out, and never draws a line across them", () => {
  const view = heldView([[at("2026-12-08"), 99], [at("2026-12-09"), 100], [at("2026-12-12"), 95]]);
  assert.deepEqual(view.days, ["2026-12-08", "2026-12-09", "2026-12-10", "2026-12-11", "2026-12-12"]);
  assert.deepEqual(view.panes.map((p) => [p.unit, p.series.map((s) => [s.name, s.values])]), [["usd", [["Held", [99, 100, null, null, 95]]]]]);
  assert.deepEqual(heldView([]), { days: [], panes: [] });
});

// ─── Protocols that joined the map lately ────────────────────────────────────

const days = (from, n) => Array.from({ length: n }, (_, i) => new Date(Date.parse(`${from}T00:00:00Z`) + i * 86_400_000).toISOString().slice(0, 10));
const map = [
  ...days("2026-11-28", 26).map((d) => row(d, "blend-pools-v2", 90)),
  ...days("2026-11-29", 25).map((d) => row(d, "aquarius-stellar", 30)), // a day later: the line starts there, as before
  ...days("2026-12-22", 2).map((d) => ({ ...row(d, "templar-lending", 10), name: "Templar Lending" })),
  ...days("2026-12-23", 1).map((d) => ({ ...row(d, "xoxno-lending", 1), name: "XOXNO Lending" })),
];

test("a protocol that joined over a week in stays out of the line, which goes on without it", () => {
  const late = joinedLate(map);
  assert.deepEqual(late, [{ protocol: "templar-lending", name: "Templar Lending", from: "2026-12-22", held: 10 }, { protocol: "xoxno-lending", name: "XOXNO Lending", from: "2026-12-23", held: 1 }]);
  const line = comparableTotals(map.filter((r) => !late.some((l) => l.protocol === r.protocol)));
  assert.equal(line.points.length, 25);
  assert.deepEqual(new Set(line.points.map(([, v]) => v)), new Set([120]));
});

test("it joins the line once the window starts within a week of its first day", () => {
  assert.deepEqual(joinedLate(map.filter((r) => r.day >= "2026-12-15")), [{ protocol: "xoxno-lending", name: "XOXNO Lending", from: "2026-12-23", held: 1 }]);
  assert.deepEqual(joinedLate(map.filter((r) => r.day >= "2026-12-16")), []);
  assert.deepEqual(joinedLate([]), []);
});

test("what the line leaves out is named with its dollars", () => {
  assert.equal(joinedText([]), null);
  assert.equal(joinedText([{ protocol: "t", name: "Templar Lending", from: "2026-12-23", held: 10_519_740 }]), "The line leaves out Templar Lending ($10.5M), measured since Dec 23, 2026.");
  assert.equal(
    joinedText([{ protocol: "t", name: "Templar Lending", from: "2026-12-23", held: 10_519_740 }, { protocol: "p", name: "Templar Precept", from: "2026-12-23", held: 3_598_551 }, { protocol: "x", name: "XOXNO Lending", from: "2026-12-24", held: 125_774 }]),
    "The line leaves out Templar Lending, Templar Precept and XOXNO Lending ($14.2M together), measured since Dec 23, 2026 or later.",
  );
});
