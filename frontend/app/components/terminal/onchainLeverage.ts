/**
 * On-chain leverage: the figures at the top of the on-chain section, the series behind the leverage card's charts,
 * and what has to be said beside them (which days are counted another way, which lenders joined when, what could not
 * be read). The data worker measures it all; its answer is `LeverageAnswer`.
 *
 * Pure and erasable TypeScript, run in Node by tests/terminal-leverage.test.mjs. House style: no em-dashes.
 */
import { day, dayYear, listed, pct, stamp, units, usd } from "./format.ts";
import { shareText, totalTile, unmatchedUsd, type LiquidationTotal, type Unmatched } from "./onchainRows.ts";
import { rangeStart } from "./sdfRange.ts";
import { denseDays, paneValue, runs, type Pane } from "./timePanes.ts";

/** Debt by what liquidates it: a fall in XLM (long), a rise (short), or neither (other). In dollars. */
export interface LeverageDay {
  day: string;
  long_usd: number;
  short_usd: number;
  other_usd: number;
  /** The largest wallet's part of long_usd. */
  top_usd: number;
  xlm_collateral: number;
  xlm_borrowed: number;
  borrowers: number;
  /** Of them, those who also owe a token with no price. */
  unpriced: number;
  price: number | null;
  /** The largest loan is counted from its owner's transfers. */
  filled: boolean;
  /** The part of the debt that counts as last read before that day. */
  late_usd: number;
}

/** A lender, or one of its pools, not read for three hours. */
export interface LateRead {
  name: string;
  at: number;
  borrowed_usd: number;
}

export interface LeverageNow {
  at: number | null;
  price: number | null;
  borrowed_usd: number;
  long_usd: number;
  short_usd: number;
  other_usd: number;
  top_usd: number;
  top_label: string | null;
  xlm_collateral: number;
  /** What a 10% fall in its collateral would liquidate, and the part a 10% fall in XLM alone would. */
  near_usd: number;
  near_xlm_usd: number;
  liquidated_7d: { count: number; sold_usd: number; repaid_usd: number };
  late: LateRead[];
  /** In borrowed_usd alone: the rest here is counted loan by loan. */
  unmatched?: Unmatched[];
}

export interface Zenex {
  at: number;
  long_usd: number;
  short_usd: number;
  funding_apr: number | null;
}

export interface RateDay {
  day: string;
  /** Yearly, as shares. */
  usdc_apr: number | null;
  funding_apr: number | null;
}

/** The first day a lender other than Blend counts. */
export interface Since {
  protocol: string;
  name: string;
  from: string;
}

export interface LeverageAnswer {
  rows: LeverageDay[];
  perps: { day: string; oi_usd: number }[];
  rates: RateDay[];
  since: Since[];
  now: LeverageNow;
  zenex: Zenex | null;
}

/** The first day of the record: asking from it asks for all of it, and the server cuts it to the plan. */
export const LEVERAGE_FROM = "2024-05-01";
export const LEVERAGE_RANGES = [
  { key: "90D", days: 90 },
  { key: "1Y", days: 365 },
  { key: "All", days: null },
] as const;
export type LeverageRangeKey = (typeof LEVERAGE_RANGES)[number]["key"];

// ─── The headline figures ─────────────────────────────────────────────────────

export interface Tile {
  label: string;
  value: string;
  sub: string;
}

/** Dollars, with a plain "$0" for none. */
const dollars = (v: number): string => (v ? usd(v) : "$0");
const weekTile = (t: LiquidationTotal): Tile => ({ ...totalTile(t), label: "Liquidated, 7 days" });

/** The section's five figures; none before anything was read. */
export function summaryTiles(now: LeverageNow): Tile[] {
  if (now.at === null) return [];
  const near = now.near_usd ? `; ${now.near_xlm_usd ? usd(now.near_xlm_usd) : "none"} if only XLM does` : "";
  return [
    { label: "Borrowed", value: dollars(now.borrowed_usd), sub: `${dollars(now.long_usd)} of it backed by XLM` },
    { label: "XLM posted", value: `${units(now.xlm_collateral)} XLM`, sub: `as collateral${now.price === null ? "" : `, worth ${dollars(now.xlm_collateral * now.price)}`}` },
    now.long_usd
      ? { label: "Largest wallet", value: shareText(now.top_usd / now.long_usd), sub: `of the debt backed by XLM: ${now.top_label ? `${now.top_label}, ` : ""}${dollars(now.top_usd)}` }
      : { label: "Largest wallet", value: "n/a", sub: "no debt is backed by XLM" },
    { label: "Near liquidation", value: dollars(now.near_usd), sub: `if its collateral falls 10%${near}` },
    weekTile({ days: 7, unpriced: 0, ...now.liquidated_7d }),
  ];
}

interface MapAnswer {
  rows: { day: string; protocol: string; borrowed_usd: number | null }[];
  /** Days on which a protocol was short of one of its pools. */
  incomplete?: { protocol: string; from: string; to: string }[];
}

/** The free plan's figures: what the DeFi map's last day has lent out, and the week's liquidations. */
export function freeTiles(map: MapAnswer | null, week: LiquidationTotal | undefined): Tile[] {
  const tiles: Tile[] = [];
  if (map?.rows.length) {
    const last = map.rows.reduce((m, r) => (r.day > m ? r.day : m), "");
    const lent = map.rows.filter((r) => r.day === last).reduce((s, r) => s + (r.borrowed_usd ?? 0), 0);
    const isShort = (map.incomplete ?? []).some((s) => last >= s.from && last <= s.to);
    tiles.push({ label: "Borrowed", value: dollars(lent), sub: `on ${day(last)}, ${isShort ? "without Blend's largest pool" : "at every lender measured"}` });
  }
  if (week) tiles.push(weekTile(week));
  return tiles;
}

const LATE_NAMED = 3;
/** What was not read lately, the largest debts by name: it still counts, as it was. */
export function lateLines(late: readonly LateRead[]): string[] {
  const lines = late.slice(0, LATE_NAMED).map((l) => `${l.name} was last read ${stamp(l.at)}: its ${dollars(l.borrowed_usd)} counts as it was then.`);
  const rest = late.length - lines.length;
  if (rest > 0) lines.push(`${rest} more ${rest === 1 ? "pool was" : "pools were"} last read over 3 hours ago.`);
  return lines;
}

/** What the lines leave out: the debt by what would liquidate it. */
export function sidesText(now: LeverageNow): string {
  const unmatched = unmatchedUsd(now.unmatched);
  const other = now.other_usd ? ` XLM does not decide ${unmatched ? "another" : "the other"} ${dollars(now.other_usd)}: it is borrowed against assets such as BTC and tokenized funds.` : "";
  return `A fall in XLM would liquidate ${dollars(now.long_usd)} of the debt, a rise ${dollars(now.short_usd)}.${other}${unmatched ? ` No borrower is found yet for ${usd(unmatched)}.` : ""}`;
}

export const zenexText = (z: Zenex | null): string | null =>
  z && `Zenex, a perpetual on Stellar itself: ${dollars(z.long_usd)} long and ${dollars(z.short_usd)} short${z.funding_apr === null ? "" : `, funding ${pct(z.funding_apr * 100, 1, false)} a year`}.`;

// ─── The series ───────────────────────────────────────────────────────────────

/** Each day's mean of the values in the `n` days ending with it. */
export function trailingMean(values: readonly (number | null)[], n = 7): (number | null)[] {
  return values.map((_, i) => {
    const known = values.slice(Math.max(0, i - n + 1), i + 1).filter((v) => v !== null);
    return known.length ? known.reduce((s, v) => s + v, 0) / known.length : null;
  });
}

const ON_CHAIN = "var(--accent)";
const BORROWED_XLM = "var(--gold)";
/** What the perpetuals do is there to compare with. */
const PERPS = "var(--muted)";

/** The lenders that joined after `first`, by the day each began to count. */
function joinsAfter(first: string, since: readonly Since[]): { from: string; names: string[] }[] {
  const byDay = new Map<string, string[]>();
  for (const s of since) if (s.from > first) byDay.set(s.from, [...(byDay.get(s.from) ?? []), s.name]);
  return [...byDay].sort(([a], [b]) => (a < b ? -1 : 1)).map(([from, names]) => ({ from, names }));
}

/** The charts of the last `count` days (null: all), under each other on the same days. */
export function leverageView(a: Pick<LeverageAnswer, "rows" | "perps" | "rates" | "since">, count: number | null): { days: string[]; panes: Pane[] } {
  if (!a.rows.length) return { days: [], panes: [] };
  const last = [...a.rows, ...a.perps].reduce((m, r) => (r.day > m ? r.day : m), "");
  const all = denseDays(a.rows[0].day, last);
  const start = rangeStart(last, count);
  const skip = start === null ? 0 : Math.max(0, all.indexOf(start));
  const byDay = <R extends { day: string }>(rows: R[], value: (r: R) => number | null) => {
    const at = new Map(rows.map((r) => [r.day, r]));
    return all.map((d) => (at.has(d) ? value(at.get(d)!) : null));
  };
  const filled = new Set(a.rows.filter((r) => r.filled).map((r) => r.day));
  const series = (name: string, color: string, values: (number | null)[]) => ({ name, color, values: values.slice(skip) });
  const days = all.slice(skip);
  const marks = joinsAfter(days[0], a.since).map((j) => ({ at: days.indexOf(j.from), text: `+ ${j.names.join(", ")}` }));
  return {
    days,
    panes: [
      { unit: "usd", marks, series: [{ ...series("Debt backed by XLM", ON_CHAIN, byDay(a.rows, (r) => r.long_usd)), dashed: days.map((d) => filled.has(d)) }] },
      { unit: "usd", marks, series: [series("Without the largest wallet", ON_CHAIN, byDay(a.rows, (r) => r.long_usd - r.top_usd)), series("XLM borrowed", BORROWED_XLM, byDay(a.rows, (r) => r.short_usd))] },
      { unit: "usd", series: [series("Perpetual open interest", PERPS, byDay(a.perps, (r) => r.oi_usd))] },
      { unit: "rate", series: [series("Cost of borrowing USDC", ON_CHAIN, trailingMean(byDay(a.rates, (r) => r.usdc_apr))), series("Perpetual funding", PERPS, trailingMean(byDay(a.rates, (r) => r.funding_apr)))] },
    ],
  };
}

/** The charts as a table, the newest day first. */
export function leverageTable(v: { days: string[]; panes: Pane[] }): { head: string[]; rows: { day: string; cells: string[] }[] } {
  const columns = v.panes.flatMap((p) => p.series.map((s) => ({ ...s, unit: p.unit })));
  return { head: columns.map((c) => c.name), rows: v.days.map((d, i) => ({ day: dayYear(d), cells: columns.map((c) => paneValue(c.values[i], c.unit)) })).reverse() };
}

// ─── What is said beside them ─────────────────────────────────────────────────

/** "Nov 13 to Dec 22, 2026", or both years when they differ. */
const span = (a: string, b: string): string => `${a.slice(0, 4) === b.slice(0, 4) ? day(a) : dayYear(a)} to ${dayYear(b)}`;

/** From when each lender counts, for those that joined after the first day shown. */
function joinedText(first: string, since: readonly Since[]): string | null {
  const parts = joinsAfter(first, since).map((j) => ({ ...j, count: j.names.length === 1 ? "counts" : "count" }));
  if (!parts.length) return null;
  // With none of them there yet, Blend is alone up to the first.
  if (since.every((s) => s.from > first)) {
    const [head, ...rest] = parts;
    return `Blend alone before ${dayYear(head.from)}; ${listed(head.names)} ${head.count} from then${rest.map((p) => `, ${listed(p.names)} from ${dayYear(p.from)}`).join("")}.`;
  }
  return `${parts.map((p, i) => `${listed(p.names)} ${i ? "" : `${p.count} `}from ${dayYear(p.from)}`).join(", ")}.`;
}

/** Debt read earlier than its day is worth a word from this share of the day's debt. */
const LATE_SHARE = 0.01;

/** A few nights the data worker missed are a gap in the lines; more is history it has not loaded yet. */
const MISSED_DAYS = 3;

/** The longest stretch of the days shown with no record yet. */
export function loadingText(days: readonly string[], rows: readonly LeverageDay[]): string | null {
  const recorded = new Set(rows.map((r) => r.day));
  const [gap] = runs(days.map((d) => (recorded.has(d) ? null : 1))).sort((a, b) => b.to - b.from - (a.to - a.from));
  if (!gap || gap.to - gap.from < MISSED_DAYS) return null;
  return `Not recorded yet: ${span(days[gap.from], days[gap.to])}. The history fills in from its oldest day.`;
}

/** What to know about the days shown: `marked` changes how a line reads, `more` is how it is counted. */
export function leverageNotes(rows: readonly LeverageDay[], since: readonly Since[], rates: readonly RateDay[]): { marked: string[]; more: string[] } {
  if (!rows.length) return { marked: [], more: [] };
  const first = rows[0].day;
  const marked: string[] = [];
  const filled = rows.filter((r) => r.filled);
  if (filled.length) marked.push(`Dashed, ${span(filled[0].day, filled[filled.length - 1].day)}: the largest wallet's newest loan is counted from its own public transfers, because its pool was not read yet. The others who borrowed there are not counted.`);
  const joined = joinedText(first, since);
  if (joined) marked.push(joined);
  const late = rows.filter((r) => r.late_usd > (r.long_usd + r.short_usd + r.other_usd) * LATE_SHARE);
  if (late.length) {
    const most = dollars(Math.max(...late.map((r) => r.late_usd)));
    const [from, to] = [late[0].day, late[late.length - 1].day];
    marked.push(`On ${late.length === 1 ? `${dayYear(from)}, ` : `${late.length} days from ${span(from, to)}, up to `}${most} of the debt could not be read and counts as last read before.`);
  }

  const more: string[] = [];
  const unpriced = Math.max(...rows.map((r) => r.unpriced));
  if (unpriced) more.push(`Up to ${unpriced} borrower${unpriced === 1 ? "" : "s"} a day also owe a token with no price: that part is left out.`);
  const funded = rates.find((r) => r.funding_apr !== null)?.day;
  more.push(`The cost of USDC and the funding are 7-day averages${funded && funded > first ? `; funding is recorded since ${dayYear(funded)}` : ""}.`);
  return { marked, more };
}
