// The HITZ Terminal's catalyst calendar: the plan gate for the catalysts dataset, its alerts on webhooks, and the
// panel's rows (app/components/terminal/catalystRows.ts).

import assert from "node:assert/strict";
import { test } from "node:test";
import { cheapestWith, PLANS, publicPlans } from "../functions/_lib/terminal/plans.ts";
import { gate } from "../functions/_lib/terminal/gate.ts";
import { ALERT_KINDS } from "../functions/_lib/terminal/webhooks.ts";
import { catalystRows } from "../app/components/terminal/catalystRows.ts";

const DAY = 86_400_000;
const T0 = Date.UTC(2026, 11, 1, 16, 0, 0);

test("catalysts: Free sees the calendar an hour behind, 30 days back", () => {
  const g = gate(PLANS.free, "catalysts", { from: "2019-01-01" }, T0);
  assert.equal(g.ok, true);
  assert.equal(g.method, "terminalCatalysts");
  assert.equal(g.args.toMs, T0 - 3_600_000);
  assert.equal(g.args.fromMs, T0 - 30 * DAY);
  assert.ok(g.meta.limited.some((l) => /30 days/.test(l)));
});

test("catalysts: Trader reaches a year back; Pro and Institutional to 2019, live, at most 500 rows", () => {
  assert.equal(gate(PLANS.trader, "catalysts", { from: "2019-01-01" }, T0).args.fromMs, T0 - 365 * DAY);
  assert.deepEqual(gate(PLANS.pro, "catalysts", { from: "2019-01-01", limit: "9999" }, T0).args, { fromMs: Date.UTC(2019, 0, 1), toMs: T0, limit: 500 });
  assert.equal(gate(PLANS.institutional, "catalysts", {}, T0).args.fromMs, T0 - 30 * DAY);
  assert.equal(gate(PLANS.pro, "catalysts", { from: "soon" }, T0).code, "invalid_time");
});

test("catalysts: every plan has the calendar, and its alerts can go to webhooks", () => {
  assert.equal(cheapestWith("catalysts"), "free");
  for (const p of Object.values(PLANS)) assert.ok(p.datasets.includes("catalysts"), p.id);
  assert.ok(ALERT_KINDS.includes("catalyst"));
  assert.ok(publicPlans().find((p) => p.id === "free").features.some((f) => /catalyst calendar/i.test(f)));
});

const src = (source, url, at) => ({ source, url, published_at: at });

test("catalyst rows: what is ahead by date, then the latest newest first at each story's first publication", () => {
  const view = {
    upcoming: [
      { id: "meridian:2027", kind: "meridian", title: "Meridian 2027", url: "https://meridian.stellar.org/", source: "meridian.stellar.org", published_at: T0 - DAY, precision: "minute",
        scheduled: true, event_at: Date.UTC(2027, 9, 20), event_precision: "day", event_note: null, sources: [] },
      { id: "upgrade:31", kind: "upgrade", title: "Protocol 31 on mainnet", url: "https://developers.stellar.org/docs/networks/software-versions", source: "developers.stellar.org",
        published_at: T0 - 3 * DAY, precision: "minute", scheduled: true, event_at: Date.UTC(2027, 0, 20), event_precision: "day", event_note: null, sources: [], version: 31 },
    ],
    rows: [
      { id: "press:a", kind: "sdf_press", title: "A release", url: "https://stellar.org/press/a", source: "stellar.org", published_at: Date.UTC(2026, 10, 20), precision: "day",
        scheduled: false, event_at: null, event_precision: null, event_note: null, sources: [src("stellar.org", "https://stellar.org/press/a", Date.UTC(2026, 10, 20))] },
      { id: "dtcc:a", kind: "partner", title: "DTC's Tokenization Service to Connect with Stellar Public Blockchain", url: "https://www.dtcc.com/a", source: "dtcc.com",
        published_at: Date.UTC(2026, 10, 29, 13, 0), precision: "minute", scheduled: false, event_at: null, event_precision: null, event_note: null,
        sources: [src("dtcc.com", "https://www.dtcc.com/a", Date.UTC(2026, 10, 29, 13, 0)), src("prnewswire.com", "https://www.prnewswire.com/a.html", Date.UTC(2026, 10, 29, 13, 0))] },
      { id: "upgrade:30", kind: "upgrade", title: "Protocol 30 on mainnet", url: "https://developers.stellar.org/docs/networks/software-versions", source: "stellar ledger",
        published_at: null, precision: null, scheduled: true, event_at: Date.UTC(2026, 10, 23, 17, 0, 6), event_precision: "minute", event_note: null, sources: [], version: 30, ledger: 65633432 },
    ],
  };
  const r = catalystRows(view);
  assert.deepEqual(r.ahead.map((x) => [x.when, x.title]), [["Jan 20, 2027", "Protocol 31 on mainnet"], ["Oct 20, 2027", "Meridian 2027"]]);
  assert.deepEqual(r.latest.map((x) => x.key), ["dtcc:a", "upgrade:30", "press:a"]);
  assert.deepEqual(r.latest[0], { key: "dtcc:a", when: "Nov 29, 13:00 UTC", label: "DTCC", title: "DTC's Tokenization Service to Connect with Stellar Public Blockchain",
    source: "dtcc.com", also: ["prnewswire.com"], url: "https://www.dtcc.com/a" });
  assert.equal(r.latest[1].title, "Protocol 30 went live on mainnet");
  assert.equal(r.latest[2].when, "Nov 20");
  assert.deepEqual(catalystRows({ upcoming: [], rows: [] }), { ahead: [], latest: [] });
});

test("catalyst rows: only https links reach the page", () => {
  const odd = { id: "prn:9", kind: "wire", title: "Odd", url: "javascript:alert(1)", source: "prnewswire.com", published_at: T0 - DAY, precision: "minute",
    scheduled: false, event_at: null, event_precision: null, event_note: null, sources: [] };
  assert.equal(catalystRows({ upcoming: [], rows: [odd] }).latest[0].url, "");
  assert.equal(catalystRows({ upcoming: [{ ...odd, scheduled: true, event_at: T0 + DAY, url: "http://example.com/x" }], rows: [] }).ahead[0].url, "");
});
