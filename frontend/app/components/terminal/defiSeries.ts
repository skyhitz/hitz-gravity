/**
 * The Stellar DeFi card: what the protocols hold and have lent out, by day, as bands on each other, on the tab the
 * viewer picks. The map grew as protocols were measured: Blend from its first day in May 2024, the DEXs from Nov 29,
 * 2026, the other lenders from Dec 23. One joining the map must not read as growth, nor one leaving it as a fall, so
 * both are marked; a day on which one could not be read is a gap.
 *
 * Pure and erasable TypeScript, run in Node by tests/terminal-defi.test.mjs. House style: no em-dashes.
 */
import { dayYear, listed } from "./format.ts";
import { joinsAfter } from "./onchainLeverage.ts";
import { cutByPlan, rangeStart } from "./sdfRange.ts";
import { denseDays, lastKnown, stackOf, type Pane } from "./timePanes.ts";

const DAY_MS = 86_400_000;

/** A protocol's day, all its assets in one row. */
export interface DefiDayRow {
  day: string;
  protocol: string;
  name: string;
  /** "lender" or "dex"; null for a protocol the data worker does not list. */
  category: string | null;
  held_usd: number | null;
  borrowed_usd: number | null;
}

export interface DefiAnswer {
  rows: DefiDayRow[];
}

export const DEFI_RANGES = [
  { key: "30D", days: 30 },
  { key: "90D", days: 90 },
  { key: "1Y", days: 365 },
  { key: "All", days: null },
] as const;
export type DefiRangeKey = (typeof DEFI_RANGES)[number]["key"];

/** The tab a viewer starts on: a year, or the month their plan has. */
export const defiDefault = (rows: readonly DefiDayRow[], meta: Parameters<typeof cutByPlan>[2]): DefiRangeKey => (cutByPlan(rows, 365, meta) ? "30D" : "1Y");

/** The bands from the bottom up, a protocol in the first that takes it. */
const BANDS: { name: string; color: string; takes: (r: DefiDayRow) => boolean }[] = [
  { name: "Blend", color: "var(--accent)", takes: (r) => r.protocol.startsWith("blend-pools") },
  { name: "Other lenders", color: "var(--gold)", takes: (r) => r.category === "lender" },
  { name: "DEXs", color: "var(--magenta)", takes: (r) => r.category === "dex" },
  { name: "Others", color: "var(--muted)", takes: () => true },
];

interface Protocol {
  name: string;
  /** Its first day, and the last one it is expected on. */
  from: string;
  to: string;
  days: Map<string, DefiDayRow>;
}

/** Not read for this many days, a protocol is gone rather than late. */
const GONE_DAYS = 7;

function protocolsOf(rows: readonly DefiDayRow[], newest: string): Protocol[] {
  const its = new Map<string, Protocol>();
  for (const r of rows) {
    const p = its.get(r.protocol) ?? { name: r.name, from: r.day, to: r.day, days: new Map() };
    if (r.day < p.from) p.from = r.day;
    if (r.day > p.to) p.to = r.day;
    p.days.set(r.day, r);
    its.set(r.protocol, p);
  }
  return [...its.values()].map((p) => (Date.parse(newest) - Date.parse(p.to) < GONE_DAYS * DAY_MS ? { ...p, to: newest } : p));
}

/** A band's dollars on a day; null before its first protocol, and on a day one of its protocols was not read. */
function sumOn(its: readonly Protocol[], day: string, of: (r: DefiDayRow) => number | null): number | null {
  if (its.every((p) => day < p.from)) return null;
  const due = its.filter((p) => p.from <= day && day <= p.to).map((p) => p.days.get(day));
  return due.some((r) => !r) ? null : due.reduce((s, r) => s + (of(r!) ?? 0), 0);
}

export interface DefiView {
  days: string[];
  panes: Pane[];
  /** The last day everything was read on, and what each protocol held and had lent out then, band by band. */
  day: string | null;
  protocols: { protocol: string; name: string; color: string; held: number; lent: number | null }[];
  /** What was first or last measured inside the days shown. */
  note: string | null;
}

/** The card on its last `count` days; null for all of them. */
export function defiView(rows: readonly DefiDayRow[], count: number | null): DefiView {
  if (!rows.length) return { days: [], panes: [], day: null, protocols: [], note: null };
  const newest = rows.reduce((m, r) => (r.day > m ? r.day : m), "");
  const all = denseDays(rows.reduce((m, r) => (r.day < m ? r.day : m), newest), newest);
  const bands = BANDS.map((b) => ({ ...b, its: protocolsOf(rows.filter((r) => BANDS.find((x) => x.takes(r)) === b), newest) }))
    .filter((b) => b.its.length)
    .map((b) => ({ ...b, from: b.its.reduce((m, p) => (p.from < m ? p.from : m), newest) }));
  const start = rangeStart(newest, count);
  // Not from a day with a gap: a band missing on the first day would read as one not measured yet.
  const isWhole = (d: string) => bands.every((b) => d < b.from || sumOn(b.its, d, (r) => r.held_usd) !== null);
  const days = all.slice(all.findIndex((d) => (start === null || d >= start) && isWhole(d)));

  /** A band joins by its name, and a protocol that joined it later by its own. Blend's second version is Blend's own
   *  history. */
  const joined = (among: typeof bands) =>
    joinsAfter(days[0], among.filter((b) => b !== bands[0]).flatMap((b) => [{ name: b.name, from: b.from }, ...b.its.filter((p) => p.from > b.from)]));
  /** Those gone, by the last day they were read. */
  const left = (among: typeof bands) => joinsAfter(days[0], among.flatMap((b) => b.its.filter((p) => p.to < newest).map((p) => ({ name: p.name, from: p.to }))));
  const marks = (sign: string, on: ReturnType<typeof joinsAfter>) => on.map((j) => ({ at: days.indexOf(j.from), text: `${sign} ${j.names.join(", ")}` }));
  const pane = (stack: string, among: typeof bands, of: (r: DefiDayRow) => number | null): Pane => ({
    stack,
    unit: "usd",
    series: among.map((b) => ({ name: b.name, color: b.color, values: days.map((d) => sumOn(b.its, d, of)) })),
    marks: [...marks("+", joined(among)), ...marks("-", left(among))].sort((a, b) => a.at - b.at),
  });
  const held = pane("Held", bands, (r) => r.held_usd);
  const lenders = bands.filter((b) => b.its.some((p) => [...p.days.values()].some((r) => r.borrowed_usd !== null)));
  const day = days[lastKnown(stackOf(held.series).total)];
  const said = (what: string, on: ReturnType<typeof joinsAfter>) => (on.length ? [`${what}: ${on.map((j) => `${listed(j.names)} on ${dayYear(j.from)}`).join("; ")}.`] : []);
  const isAlone = bands.length > 1 && bands.slice(1).every((b) => b.from > days[0]);
  return {
    days,
    panes: lenders.length ? [held, pane("Lent out", lenders, (r) => r.borrowed_usd)] : [held],
    day,
    protocols: bands.flatMap((b) =>
      b.its
        .flatMap((p) => p.days.get(day) ?? [])
        .map((r) => ({ protocol: r.protocol, name: r.name, color: b.color, held: r.held_usd ?? 0, lent: r.borrowed_usd }))
        .sort((x, y) => y.held - x.held),
    ),
    note: [...said("First measured", joined(bands)), ...(isAlone ? [`${bands[0].name} alone before that.`] : []), ...said("Last measured", left(bands))].join(" ") || null,
  };
}
