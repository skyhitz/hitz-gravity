// The HITZ Terminal's line of least resistance: what each plan sees of it (the plan gate), its alerts on paid
// webhooks, and the card's pure helpers (app/components/terminal/resistance.ts). The data worker computes the
// call, its record and its accuracy (stellar-arbitrage src/services/terminalResistance.ts).

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { cheapestWith, PLANS, publicPlans, RESISTANCE_MODELS } from "../functions/_lib/terminal/plans.ts";
import { gate } from "../functions/_lib/terminal/gate.ts";
import { ALERT_KINDS, webhookAlerts } from "../functions/_lib/terminal/webhooks.ts";
import {
  agreement,
  callWord,
  dayAt,
  delayed,
  hoursText,
  ledgerCells,
  levelsOf,
  liftText,
  needleAngle,
  nowMark,
  outcomeLine,
  pctText,
  sourceBase,
  summary,
  upgradePlan,
  weightRows,
  ZONES,
  zoneIndex,
} from "../app/components/terminal/resistance.ts";

const HOUR = 3_600_000;
const T0 = Date.UTC(2026, 11, 6, 18, 0, 0);
const DASHES = new RegExp(`[${String.fromCharCode(0x2013, 0x2014)}]`);

// ─── What each plan sees ─────────────────────────────────────────────────────

test("resistance: Free sees calls 72 hours back, whose windows are over, and never the vote now, whatever is asked", () => {
  const g = gate(PLANS.free, "resistance", {}, T0);
  assert.equal(g.ok, true);
  assert.equal(g.method, "terminalResistance");
  assert.deepEqual(g.args, { model: "v1", callsUntilMs: T0 - 72 * HOUR, live: false });
  assert.equal(g.meta.delayed_by_minutes, 72 * 60);
  const asked = gate(PLANS.free, "resistance", { live: "true", to: String(T0), callsUntilMs: String(T0), calls_until: String(T0) }, T0);
  assert.deepEqual(asked.args, { model: "v1", callsUntilMs: T0 - 72 * HOUR, live: false });
});

test("resistance: paid plans see the call as recorded and the vote now", () => {
  for (const id of ["trader", "pro", "institutional"]) {
    const g = gate(PLANS[id], "resistance", {}, T0);
    assert.deepEqual(g.args, { model: "v1", callsUntilMs: T0, live: true }, id);
    assert.equal(g.meta.delayed_by_minutes, 0, id);
  }
});

test("resistance: every plan has the record; a model is one the data worker lists", () => {
  assert.equal(cheapestWith("resistance"), "free");
  for (const p of Object.values(PLANS)) assert.ok(p.datasets.includes("resistance"), p.id);
  assert.deepEqual(RESISTANCE_MODELS, ["v1"]);
  assert.equal(gate(PLANS.pro, "resistance", { model: "v1" }, T0).args.model, "v1");
  assert.equal(gate(PLANS.pro, "resistance", { model: "" }, T0).args.model, "v1");
  const bad = gate(PLANS.free, "resistance", { model: "v9" }, T0);
  assert.deepEqual([bad.ok, bad.status, bad.code], [false, 400, "invalid_model"]);
});

test("resistance: the plans say how late each sees the call, and promise no returns", () => {
  const shown = Object.fromEntries(publicPlans().map((p) => [p.id, p]));
  assert.deepEqual(Object.values(shown).map((p) => p.call_delay_hours), [72, 0, 0, 0]);
  assert.ok(shown.free.features.some((f) => /line of least resistance/i.test(f) && /72 hours/.test(f)), shown.free.features.join(" | "));
  assert.ok(shown.trader.features.some((f) => /line of least resistance/i.test(f) && /live/i.test(f)), shown.trader.features.join(" | "));
  for (const p of Object.values(shown)) {
    for (const f of [p.tagline, ...p.features]) {
      assert.doesNotMatch(f, DASHES);
      assert.doesNotMatch(f, /profit|returns?\b|win rate|accura|guarantee|beat/i, f);
    }
  }
});

// ─── Alerts ──────────────────────────────────────────────────────────────────

const alert = (id, kind) => ({ id, kind, at: T0, title: "t", text: "x", data: {} });

test("webhooks carry each call and each outcome; the free alert feed never does", async () => {
  assert.ok(ALERT_KINDS.includes("resistance_call"));
  assert.ok(ALERT_KINDS.includes("resistance_outcome"));
  const asked = [];
  const m = {
    terminalAlerts: async (a) => (asked.push(["feed", a]), { alerts: [alert("xfer:1", "exchange_deposit")] }),
    terminalResistanceAlerts: async (a) => (asked.push(["calls", a]), { alerts: [alert("resistance:v1:call:2026-12-05", "resistance_call"), alert("resistance:v1:outcome:2026-12-02", "resistance_outcome")] }),
  };
  const all = await webhookAlerts(m, T0 - HOUR, T0);
  assert.deepEqual(all.map((a) => a.kind), ["exchange_deposit", "resistance_call", "resistance_outcome"]);
  assert.deepEqual(asked, [["feed", { fromMs: T0 - HOUR, toMs: T0, limit: 500 }], ["calls", { fromMs: T0 - HOUR, toMs: T0, limit: 500 }]]);
  // The free feed (/data/alerts) is the data worker's terminalAlerts alone.
  assert.equal(gate(PLANS.free, "alerts", {}, T0).method, "terminalAlerts");
});

test("webhooks: a data worker without the call's alerts yet (deployed out of order) leaves the rest flowing", async () => {
  const feed = async () => ({ alerts: [alert("xfer:1", "exchange_deposit")] });
  const missing = { terminalAlerts: feed, terminalResistanceAlerts: async () => { throw new Error("The RPC receiver does not implement the method"); } };
  assert.deepEqual((await webhookAlerts(missing, T0 - HOUR, T0)).map((a) => a.id), ["xfer:1"]);
  assert.deepEqual((await webhookAlerts({ terminalAlerts: feed }, T0 - HOUR, T0)).map((a) => a.id), ["xfer:1"]);
  await assert.rejects(webhookAlerts({ terminalAlerts: async () => { throw new Error("down"); } }, T0 - HOUR, T0), /down/);
});

// ─── The card (app/components/terminal/resistance.ts) ────────────────────────

/** The data worker's answer at 18:00 UTC on Dec 6, 2026, for a paid plan and for Free (see the file's note). */
const FIX = JSON.parse(readFileSync(new URL("./fixtures/resistance.json", import.meta.url), "utf8"));
const v1 = FIX.paid.model;

test("the meter: five equal zones, the needle at the score inside its zone", () => {
  assert.deepEqual(ZONES.map((z) => z.label), ["Strong down", "Down", "Neutral", "Up", "Strong up"]);
  assert.deepEqual([-5, -4, -3, -2, -1, 0, 1, 2, 3, 4, 5].map((s) => zoneIndex(s, v1)), [0, 0, 1, 1, 2, 2, 2, 3, 3, 4, 4]);
  assert.deepEqual([-9, -5, -4, -3, -2, 0, 1, 2, 4, 5, 9].map((s) => needleAngle(s, v1)), [-90, -90, -66, -45, -27, 0, 12, 27, 66, 90, 90]);
  // The zone a needle points into is the zone of its score.
  for (let s = -5; s <= 5; s++) assert.equal(Math.min(4, Math.floor((needleAngle(s, v1) + 90) / 36)), zoneIndex(s, v1), String(s));
});

test("the meter's words: the call, how strong, and its levels", () => {
  const call = FIX.paid.call;
  assert.equal(call.day, "2026-12-05");
  assert.equal(callWord(call, v1), "Up");
  assert.equal(callWord({ ...call, direction: "down", score: -4 }, v1), "Strong down");
  assert.equal(callWord({ ...call, direction: "neutral", score: 1 }, v1), "Neutral");
  const l = levelsOf(call);
  assert.deepEqual([l.first.price.toFixed(4), l.first.pct, l.other.price.toFixed(4), l.other.pct], ["0.1220", "+3.7%", "0.1134", "-3.6%"]);
  assert.equal(levelsOf({ ...call, direction: "neutral" }).first, null);
  assert.equal("target" in l, false, "the level it calls first, never a target (LEGAL.md, Section VI)");
  assert.match(outcomeLine(call, FIX.paid.asOf), /^Its 72 hours end Dec 9, 12:25 UTC\.$/);
  assert.match(outcomeLine(FIX.free.call, FIX.free.asOf), /^Missed: the up level, \$0\.1158, came first on Dec \d+, \d\d:\d\d UTC\.$/);
  assert.match(outcomeLine(FIX.paid.record[0], FIX.paid.asOf), /^Hit: the down level, \$0\.1604, came first on Nov 4, 00:26 UTC\.$/);
  assert.match(outcomeLine({ ...call, endsAt: FIX.paid.asOf - 1 }, FIX.paid.asOf), /being scored/);
});

test("the now mark: paid plans see the vote now on the meter when it differs from the call", () => {
  assert.deepEqual(nowMark(FIX.paid), { score: -3, angle: -45, word: "Down" });
  assert.equal(nowMark(FIX.free), null);
  assert.equal(nowMark({ ...FIX.paid, live: { ...FIX.paid.live, score: 2, direction: "up" } }), null);
  assert.equal(nowMark({ ...FIX.paid, live: { ...FIX.paid.live, direction: null } }), null);
});

test("what carries the weight: each source's vote, its share of the call's side, its reading now and its record", () => {
  const rows = weightRows(FIX.paid.call, v1, FIX.paid.live, FIX.paid.accuracy);
  assert.deepEqual(rows.map((r) => [r.key, r.vote, r.side, r.carries === null ? null : +r.carries.toFixed(3), r.against]), [
    ["trend", "up", "up", 0.667, false],
    ["ma200", "down", "down", null, true],
    ["stretch", "none", null, null, false],
    ["squeeze", "up", "up", 0.333, false],
    ["leverage", "neutral", null, null, false],
  ]);
  assert.match(rows[0].reading, /^Out of XLM since/);
  assert.equal(rows[0].now, "down");
  assert.deepEqual(rows[0].record, { votes: 31, withOutcome: 21, share: 21 / 31, up: 0, down: 31, expected: 21 / 31, lift: 0 });
  assert.deepEqual(rows[4].record, { votes: 14, withOutcome: 4, share: 4 / 14, up: 14, down: 0, expected: 10 / 31, lift: 4 / 14 - 10 / 31 });
  assert.equal(rows[2].record, null);
  assert.equal(rows[0].tested, v1.sources[0].tested);
  // Free: the votes as recorded, with no reading now.
  const free = weightRows(FIX.free.call, v1, null, FIX.free.accuracy);
  assert.ok(free.every((r) => r.reading === null && r.now === null));
  assert.deepEqual(free.map((r) => r.side), ["down", "down", null, null, null]);
});

test("the ledger: every call, its result in a glyph as well as a color, and the registered sample's days", () => {
  const cells = ledgerCells(FIX.paid.record, v1, FIX.paid.asOf);
  assert.equal(cells.length, 34);
  const count = (g) => cells.filter((c) => c.glyph === g).length;
  assert.deepEqual([count("✓"), count("✗"), count("…")], [21, 10, 3]);
  assert.deepEqual(cells.filter((c) => c.sample).map((c) => c.key).slice(0, 3), ["2026-11-02", "2026-11-05", "2026-11-08"]);
  assert.match(cells[0].label, /^Nov 2 close, called Nov 3, 12:25 UTC: Down at \$0\.1645, score -3\. Hit: the down level/);
  assert.match(cells[0].label, /A registered-sample day\.$/);
  assert.match(cells[1].label, /Missed: the up level/);
  assert.match(cells.at(-1).label, /Up at \$0\.1176, score \+2\. Its 72 hours end/);
  for (const c of cells) assert.doesNotMatch(c.label, DASHES);
});

test("the accuracy figures: hits next to the trend rule, the base rate, a coin flip and the registered sample", () => {
  const s = summary(FIX.paid.accuracy);
  assert.deepEqual(s.hit, { value: "68%", sub: "21 of 31 hit" });
  assert.deepEqual(s.trend, { value: "68%", sub: "21 of 31 hit" });
  assert.deepEqual(s.base, { value: "68%", sub: "Down came first on 21 of 31" });
  assert.deepEqual(s.sample, { value: "64%", sub: "7 of 11, p 0.27" });
  assert.equal(s.sampleOutcome, "Not significant yet (it needs p at or below 0.05)");
  assert.deepEqual(agreement(FIX.paid.record), { same: 31, n: 31 });
  assert.deepEqual([hoursText(12.85), hoursText(6.86), hoursText(1.2), hoursText(0.4), hoursText(null)], ["13 hours", "7 hours", "1 hour", "under an hour", "n/a"]);
  assert.deepEqual([pctText(0.6774), pctText(0), pctText(null)], ["68%", "0%", "n/a"]);
  // A call is named by the day it is made, as the alerts name it: the Nov 2 close's call is the Nov 3 call.
  assert.equal(dayAt(FIX.paid.accuracy.series[0].madeAt), "Nov 3");
  const empty = summary({ ...FIX.paid.accuracy, hit: { right: 0, n: 0, share: null }, baseRate: { up: 0, down: 0, n: 0 } });
  assert.deepEqual([empty.hit.value, empty.base.sub], ["n/a", "No call scored yet"]);
});

test("by source: each source's hit rate next to the base rate of the sides it voted, and its lift over it", () => {
  const s = FIX.paid.accuracy.sources;
  // Down on every scored day while down came first 21 of 31 times: as right as the base rate, so no lift.
  assert.deepEqual([pctText(s.ma200.share), pctText(s.ma200.expected), liftText(s.ma200.lift)], ["68%", "68%", "0 points"]);
  // Up on 14 days, right on 4, against 10 of 31 for up on any day.
  assert.deepEqual([pctText(s.leverage.share), pctText(s.leverage.expected), liftText(s.leverage.lift)], ["29%", "32%", "-4 points"]);
  assert.deepEqual([liftText(0.051), liftText(0.01), liftText(-0.004), liftText(0), liftText(null), liftText(undefined)], ["+5 points", "+1 point", "0 points", "0 points", "n/a", "n/a"]);
  assert.deepEqual(sourceBase(s.leverage), { at: 10 / 31, base: "32%", lift: "-4 points" });
});

test("by source: a data worker deployed before the lift fields leaves the rows without a base rate, not n/a", () => {
  assert.equal(sourceBase({ votes: 14, withOutcome: 4, share: 4 / 14 }), null);
  assert.equal(sourceBase({ votes: 14, withOutcome: 4, share: 4 / 14, up: 14, down: 0, expected: null, lift: null }), null);
});

test("the plan note: Free sees each call 72 hours late, and the plan that opens it live", () => {
  assert.equal(delayed({ delayed_by_minutes: 4320 }), true);
  assert.equal(delayed({ delayed_by_minutes: 0 }), false);
  const plans = publicPlans();
  assert.equal(upgradePlan(plans), "Trader");
  assert.equal(upgradePlan(null), null);
});
