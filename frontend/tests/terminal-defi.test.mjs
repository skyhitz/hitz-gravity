// The Stellar DeFi card's totals line (app/components/terminal/defiSeries.ts): a protocol joining the map
// must not read as growth, so the line counts only days on which every protocol in today's table was measured.

import assert from "node:assert/strict";
import { test } from "node:test";
import { comparableTotals } from "../app/components/terminal/defiSeries.ts";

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
