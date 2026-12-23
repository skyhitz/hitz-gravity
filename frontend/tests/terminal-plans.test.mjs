// The HITZ Terminal's plans, prices, billing and plan gate (functions/_lib/terminal/).

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { TERMINAL_ENDPOINTS } from "../app/lib/terminal.ts";
import { cheapestWith, PERIOD_MS, PLANS, priceUsd, publicPlans } from "../functions/_lib/terminal/plans.ts";
import { planAt, planWith } from "../functions/_lib/terminal/billing.ts";
import { DATASETS, gate } from "../functions/_lib/terminal/gate.ts";

const DAY = 86_400_000;
const T0 = Date.UTC(2026, 10, 13, 12, 0, 0);
const buy = (plan, at, periods = 1) => ({ plan, periods, usd: priceUsd(plan, periods), paid_at: at });

test("prices: per 30 days, twelve periods cost ten, only 1 or 12 sold", () => {
  assert.deepEqual([priceUsd("trader", 1), priceUsd("pro", 1), priceUsd("institutional", 1)], [29, 99, 499]);
  assert.equal(priceUsd("pro", 12), 990);
  assert.throws(() => priceUsd("pro", 3));
  assert.equal(cheapestWith("leverage"), "trader");
  assert.equal(cheapestWith("labels"), "institutional");
  assert.equal(cheapestWith("overview"), "free");
  const shown = publicPlans();
  assert.deepEqual(shown.map((p) => p.id), ["free", "trader", "pro", "institutional"]);
  for (const p of shown) for (const f of [p.tagline, ...p.features]) assert.doesNotMatch(f, new RegExp(`[${String.fromCharCode(0x2013, 0x2014)}]`));
});

test("billing: nothing bought is free; a plan runs its periods and then ends", () => {
  assert.equal(planAt([], T0).plan, "free");
  const s = planAt([buy("trader", T0)], T0 + DAY);
  assert.deepEqual([s.plan, s.until], ["trader", T0 + PERIOD_MS]);
  assert.equal(planAt([buy("trader", T0)], T0 + PERIOD_MS).plan, "free");
  assert.equal(planAt([buy("trader", T0 + DAY)], T0).plan, "free", "a purchase counts from when it was paid");
});

test("billing: the same plan again extends it, a year at the year's price", () => {
  const s = planAt([buy("pro", T0), buy("pro", T0 + 10 * DAY)], T0 + 11 * DAY);
  assert.equal(s.until, T0 + 2 * PERIOD_MS);
  assert.equal(planAt([buy("pro", T0, 12)], T0 + 300 * DAY).until, T0 + 12 * PERIOD_MS);
});

test("billing: an upgrade starts now and turns what is left into extra time at the new rate", () => {
  // Trader ($29) paid at T0; Pro ($99) 10 days in: 20 days of Trader are worth $29 x 20/30.
  const s = planAt([buy("trader", T0), buy("pro", T0 + 10 * DAY)], T0 + 11 * DAY);
  const credit = (29 * 20) / 30;
  const extra = Math.floor(credit / (99 / PERIOD_MS));
  assert.equal(s.plan, "pro");
  assert.equal(s.until, T0 + 10 * DAY + PERIOD_MS + extra);
  // An annual Trader is credited at the price paid for it, not the monthly list price.
  const annual = planAt([buy("trader", T0, 12), buy("pro", T0 + 10 * DAY)], T0 + 11 * DAY);
  const left = 12 * PERIOD_MS - 10 * DAY;
  assert.equal(annual.until, T0 + 10 * DAY + PERIOD_MS + Math.floor((left * (290 / (12 * PERIOD_MS))) / (99 / PERIOD_MS)));
});

test("billing: a lower plan bought during a higher one adds time to the higher one", () => {
  const s = planAt([buy("pro", T0), buy("trader", T0 + DAY)], T0 + 2 * DAY);
  assert.equal(s.plan, "pro");
  assert.equal(s.until, T0 + PERIOD_MS + Math.floor(29 / (99 / PERIOD_MS)));
});

test("billing: purchases are folded in payment order, whatever order they come in", () => {
  const a = [buy("trader", T0), buy("pro", T0 + 5 * DAY), buy("pro", T0 + 6 * DAY)];
  assert.deepEqual(planAt([...a].reverse(), T0 + 7 * DAY), planAt(a, T0 + 7 * DAY));
});

test("grants: a plan given runs to its end (or for good) and never lowers what was bought", () => {
  const grant = (plan, until = null, created_at = T0) => ({ plan, until, created_at });
  // On top of nothing: the grant's plan, with no end.
  assert.deepEqual(planWith([], grant("institutional"), T0 + 400 * DAY), { plan: "institutional", since: T0, until: null, rate: 0 });
  // It ends when it says, and counts from when it was made.
  assert.equal(planWith([], grant("pro", T0 + DAY), T0 + 2 * DAY).plan, "free");
  assert.equal(planWith([], grant("pro"), T0 - 1).plan, "free");
  // A higher grant wins; what was bought keeps running under it and shows again once the grant ends.
  const bought = [buy("trader", T0, 12)];
  assert.equal(planWith(bought, grant("institutional", T0 + 10 * DAY), T0 + DAY).plan, "institutional");
  assert.deepEqual(planWith(bought, grant("institutional", T0 + 10 * DAY), T0 + 11 * DAY), planAt(bought, T0 + 11 * DAY));
  // A lower grant changes nothing; on the same plan, whichever runs longer shows.
  assert.deepEqual(planWith([buy("pro", T0)], grant("trader"), T0 + DAY), planAt([buy("pro", T0)], T0 + DAY));
  assert.equal(planWith([buy("pro", T0)], grant("pro"), T0 + DAY).until, null);
  assert.equal(planWith([buy("pro", T0, 12)], grant("pro", T0 + DAY), T0 + 1).until, T0 + 12 * PERIOD_MS);
  // Free is not a grant; and with no grant, the purchases alone.
  assert.deepEqual(planWith([], grant("free"), T0 + DAY), planAt([], T0 + DAY));
  assert.deepEqual(planWith(bought, null, T0 + DAY), planAt(bought, T0 + DAY));
});

test("gate: a free visitor gets the delayed, hourly, week-long shape, whatever is asked", () => {
  const g = gate(PLANS.free, "spreads", { resolution: "1m", from: "2021-01-01", to: String(T0 + DAY) }, T0);
  assert.equal(g.ok, true);
  assert.equal(g.method, "terminalSpreads");
  assert.deepEqual(g.args, { fromMs: T0 - 7 * DAY, toMs: T0 - 60 * 60_000, resolution: "1h" });
  assert.equal(g.meta.limited.length, 3);
  assert.deepEqual(gate(PLANS.free, "overview", {}, T0).args, { asOfMs: T0 - 3_600_000 });
  const t = gate(PLANS.free, "transfers", { min_xlm: "1000000" }, T0);
  assert.equal(t.args.minXlm, 50_000_000);
  assert.equal(t.args.toMs, T0 - 3_600_000);
  assert.equal(gate(PLANS.free, "alerts", {}, T0).args.toMs, T0 - 3_600_000);
});

test("gate: datasets a plan lacks are refused with the plan that opens them", () => {
  for (const [plan, ds, up] of [["free", "leverage", "trader"], ["free", "liquidation_feed", "trader"], ["free", "books", "trader"], ["free", "sdf", "trader"], ["pro", "labels", "institutional"]]) {
    const g = gate(PLANS[plan], ds, {}, T0);
    assert.deepEqual([g.ok, g.status, g.code, g.upgrade], [false, 403, "plan_required", up], `${plan} ${ds}`);
  }
  assert.equal(gate(PLANS.institutional, "labels", {}, T0).ok, true);
  assert.equal(gate(PLANS.pro, "nope", {}, T0).status, 404);
});

test("gate: paid plans are live, to their own bins and history", () => {
  const trader = gate(PLANS.trader, "liquidations", { resolution: "1m", from: String(T0 - 200 * DAY) }, T0);
  assert.deepEqual(trader.args, { fromMs: T0 - 90 * DAY, toMs: T0, resolution: "5m" });
  const pro = gate(PLANS.pro, "spreads", { resolution: "1m" }, T0);
  assert.deepEqual(pro.args, { fromMs: T0 - 6 * 3_600_000, toMs: T0, resolution: "1m" });
  assert.equal(pro.meta.limited, undefined);
  const inst = gate(PLANS.institutional, "books", { from: "2020-01-01", resolution: "1d" }, T0);
  assert.equal(inst.args.fromMs, Date.UTC(2020, 0, 1));
  assert.equal(gate(PLANS.institutional, "transfers", { min_xlm: "1000000" }, T0).args.minXlm, 1_000_000);
  assert.equal(gate(PLANS.pro, "liquidation_feed", { limit: "100000" }, T0).args.limit, 500);
});

test("gate: daily series by plan, and unreadable times are refused", () => {
  assert.deepEqual(gate(PLANS.free, "flows", { from: "2021-01-01" }, T0).args, { fromDay: new Date(T0 - 30 * DAY).toISOString().slice(0, 10) });
  assert.deepEqual(gate(PLANS.pro, "sdf", { from: "2021-01-01", to: "2026-01-31" }, T0).args, { fromDay: "2021-01-01", toDay: "2026-01-31" });
  assert.equal(gate(PLANS.pro, "spreads", { from: "yesterday" }, T0).code, "invalid_time");
  assert.equal(gate(PLANS.pro, "spreads", { resolution: "2m" }, T0).code, "invalid_resolution");
});

// ─── On-chain lending and the Stellar DeFi map ───────────────────────────────

test("lending datasets: Free sees the DeFi map by day and the auctions an hour behind, a week back", () => {
  const defi = gate(PLANS.free, "defi", { from: "2021-01-01" }, T0);
  assert.equal(defi.ok, true);
  assert.equal(defi.method, "terminalDefi");
  assert.deepEqual(defi.args, { fromDay: new Date(T0 - 30 * DAY).toISOString().slice(0, 10) });
  const auctions = gate(PLANS.free, "auctions", { from: String(T0 - 10 * DAY) }, T0);
  assert.equal(auctions.method, "terminalAuctions");
  assert.equal(auctions.args.toMs, T0 - 3_600_000);
  assert.equal(auctions.args.fromMs, T0 - 7 * DAY);
  assert.equal(auctions.args.fillers, false);
});

test("lending datasets: lending and the ladder from Trader, the borrower map on Institutional only", () => {
  for (const [plan, ds, up] of [["free", "lending", "trader"], ["free", "ladder", "trader"], ["free", "borrowers", "institutional"], ["trader", "borrowers", "institutional"], ["pro", "borrowers", "institutional"]]) {
    const g = gate(PLANS[plan], ds, {}, T0);
    assert.deepEqual([g.ok, g.status, g.code, g.upgrade], [false, 403, "plan_required", up], `${plan} ${ds}`);
  }
  assert.equal(cheapestWith("borrowers"), "institutional");
  assert.equal(cheapestWith("lending"), "trader");
  const lending = gate(PLANS.trader, "lending", { resolution: "1h" }, T0);
  assert.deepEqual([lending.ok, lending.method, lending.args.resolution], [true, "terminalLending", "1h"]);
  assert.equal(gate(PLANS.pro, "ladder", {}, T0).method, "terminalLadder");
});

test("lending datasets: the borrower map takes a closed day and at most 5,000 rows", () => {
  const g = gate(PLANS.institutional, "borrowers", { day: "2025-01-01", limit: "99999" }, T0);
  assert.equal(g.method, "terminalBorrowers");
  assert.deepEqual(g.args, { day: "2025-01-01", limit: 5000 });
  assert.deepEqual(gate(PLANS.institutional, "borrowers", {}, T0).args, { limit: 1000 });
  assert.deepEqual(gate(PLANS.institutional, "borrowers", { min_debt_usd: "25000" }, T0).args, { limit: 1000, minDebtUsd: 25000 });
  const bad = gate(PLANS.institutional, "borrowers", { day: "yesterday" }, T0);
  assert.deepEqual([bad.ok, bad.status, bad.code], [false, 400, "invalid_day"]);
});

test("lending datasets: who filled an auction shows on Institutional only", () => {
  assert.equal(gate(PLANS.pro, "auctions", {}, T0).args.fillers, false);
  assert.equal(gate(PLANS.institutional, "auctions", {}, T0).args.fillers, true);
});

test("lending datasets: the DeFi map takes the smallest asset to list on its own, and otherwise leaves it to the worker", () => {
  assert.equal(gate(PLANS.trader, "defi", { min_usd: "0" }, T0).args.minUsd, 0);
  assert.equal(gate(PLANS.free, "defi", { min_usd: "250000" }, T0).args.minUsd, 250_000);
  for (const min_usd of [undefined, "", "abc", "-5"]) assert.ok(!("minUsd" in gate(PLANS.trader, "defi", { min_usd }, T0).args), String(min_usd));
});

test("lending datasets: liquidation totals reach a week on Free, and since 2024 on paid plans", () => {
  assert.deepEqual(["free", "trader", "pro", "institutional"].map((p) => gate(PLANS[p], "auctions", {}, T0).args.totals), ["week", "all", "all", "all"]);
});

test("lending datasets: on-chain leverage and activity open with Trader", () => {
  for (const ds of ["onchain_leverage", "activity"]) {
    const g = gate(PLANS.free, ds, {}, T0);
    assert.deepEqual([g.ok, g.status, g.code, g.upgrade], [false, 403, "plan_required", "trader"], ds);
    assert.deepEqual(["trader", "pro", "institutional"].map((p) => PLANS[p].datasets.includes(ds)), [true, true, true], ds);
  }
  // By day, as far back as each plan's daily history.
  const ask = (plan) => gate(PLANS[plan], "onchain_leverage", { from: "2024-05-01" }, T0);
  assert.equal(ask("trader").method, "terminalOnchainLeverage");
  assert.deepEqual(ask("trader").args, { fromDay: new Date(T0 - 365 * DAY).toISOString().slice(0, 10) });
  assert.equal(ask("trader").meta.limited.length, 1);
  assert.deepEqual(ask("pro").args, { fromDay: "2024-05-01" });
});

test("lending datasets: activity is a week unless asked, by the plan's reach, from $10,000", () => {
  const g = gate(PLANS.trader, "activity", {}, T0);
  assert.equal(g.method, "terminalActivity");
  assert.deepEqual(g.args, { fromMs: T0 - 7 * DAY, toMs: T0, limit: 100, minUsd: 10_000 });
  assert.equal(g.meta.limited, undefined);
  const far = gate(PLANS.trader, "activity", { from: "2026-01-01", min_usd: "250000", limit: "900" }, T0);
  assert.deepEqual(far.args, { fromMs: T0 - 90 * DAY, toMs: T0, limit: 500, minUsd: 250_000 });
  // Smaller moves are kept, not listed: the answer says so.
  const small = gate(PLANS.institutional, "activity", { min_usd: "500" }, T0);
  assert.equal(small.args.minUsd, 10_000);
  assert.match(small.meta.limited.join(), /\$10,000/);
  assert.equal(gate(PLANS.pro, "activity", { min_usd: "abc" }, T0).args.minUsd, 10_000);
});

test("lending datasets: lending takes one pool, on Stellar or on NEAR", () => {
  const v21 = "CBAKAZUEJBAFA2DCGBRS2WKJT3FNIMJBHTFL76AY7XMAVEINQNNIQWAO";
  for (const pool of [v21, "xlm-usdc-1.v1.templar.near"]) assert.equal(gate(PLANS.trader, "lending", { pool }, T0).args.pool, pool);
  assert.ok(!("pool" in gate(PLANS.trader, "lending", { pool: "" }, T0).args));
  for (const pool of ["Fixed", "GCTSFIICPYZW2R6HWA25IWDHQYSFBJJUAXVYHGUQ7K64G54ZQ6OOJUF6", "a.near' OR 1=1", "x", ".near", "a..near", "a".repeat(65)]) {
    const g = gate(PLANS.trader, "lending", { pool }, T0);
    assert.deepEqual([g.ok, g.status, g.code], [false, 400, "invalid_pool"], pool);
  }
});

test("every dataset is in the page's API list, in auth.md and in the README", () => {
  const listed = TERMINAL_ENDPOINTS.map(([route]) => route.match(/^GET \/data\/(\w+)/)[1]);
  assert.deepEqual([...listed].sort(), [...DATASETS].sort());
  for (const file of ["../public/auth.md", "../README.md"]) {
    const text = readFileSync(new URL(file, import.meta.url), "utf8");
    assert.deepEqual(DATASETS.filter((ds) => !text.includes(`\`${ds}\``)), [], file);
  }
});

test("lending datasets: the plans say what they add", () => {
  const shown = Object.fromEntries(publicPlans().map((p) => [p.id, p]));
  assert.ok(shown.free.datasets.includes("defi") && shown.free.datasets.includes("auctions"));
  assert.ok(shown.trader.datasets.includes("lending") && shown.trader.datasets.includes("ladder"));
  assert.ok(!shown.pro.datasets.includes("borrowers"));
  assert.ok(shown.institutional.datasets.includes("borrowers"));
  assert.ok(shown.institutional.features.some((f) => /borrower/i.test(f)));
});

test("lending datasets: the copy names the lenders it measures, and claims no others", () => {
  const lines = publicPlans().flatMap((p) => p.features);
  const measured = /Blend, BLNT, Templar and XOXNO/;
  for (const what of [/borrower/i, /^On-chain lending/, /DeFi map/]) {
    const own = lines.filter((f) => what.test(f));
    assert.ok(own.length > 0 && own.every((f) => measured.test(f)), `${what}: ${own.join(" | ")}`);
  }
  assert.ok(!lines.some((f) => /every on-chain borrower|every lender on Stellar/i.test(f)));
  const trader = publicPlans().find((p) => p.id === "trader").features.join("\n");
  assert.match(trader, /On-chain leverage by day/);
  assert.match(trader, /deposits, withdrawals, loans and repayments/);
});
