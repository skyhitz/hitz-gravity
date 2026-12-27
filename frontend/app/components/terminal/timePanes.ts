/**
 * The geometry and the numbers of the stacked daily charts (TimePanes.tsx): one row of days, several panes under each
 * other, each with its own scale. A series has one value per day, null where nothing was recorded.
 *
 * Pure and erasable TypeScript, run in Node by tests/terminal-leverage.test.mjs. House style: no em-dashes.
 */
import { niceTicks } from "../chartTime.ts";
import { pct, usd } from "./format.ts";

const DAY_MS = 86_400_000;

export interface PaneSeries {
  name: string;
  /** A CSS color. */
  color: string;
  values: (number | null)[];
  /** Days counted another way: the line into each is dashed. */
  dashed?: boolean[];
}

export interface Pane {
  series: PaneSeries[];
  /** Dollars, or a yearly rate as a share. */
  unit: "usd" | "rate";
  /** Days on which something joined the lines, as indexes, each with its words: a step there is not a change. */
  marks?: { at: number; text: string }[];
  /** The series lie on each other as bands, the first at the bottom, and their sum has this name. */
  stack?: string;
}

/** Every UTC day from `first` to `last`, both ISO days. */
export function denseDays(first: string, last: string): string[] {
  const out: string[] = [];
  for (let t = Date.parse(`${first}T00:00:00Z`); t <= Date.parse(`${last}T00:00:00Z`); t += DAY_MS) out.push(new Date(t).toISOString().slice(0, 10));
  return out;
}

/** A line's unbroken pieces, as the indexes of their first and last day: it breaks at a missing day, and each piece is
 *  all solid or all dashed. A day with no neighbor is a piece of its own. */
export function runs(values: readonly (number | null)[], dashed: readonly boolean[] = []): { from: number; to: number; dashed: boolean }[] {
  const out: { from: number; to: number; dashed: boolean }[] = [];
  values.forEach((v, i) => {
    if (v === null) return;
    const mark = dashed[i] ?? false;
    const last = out[out.length - 1];
    if (!last || last.to !== i - 1) out.push({ from: i, to: i, dashed: mark });
    else if (last.dashed === mark || last.from === last.to) Object.assign(last, { to: i, dashed: mark });
    else out.push({ from: i - 1, to: i, dashed: mark });
  });
  return out;
}

type Values = readonly (number | null)[];
/** Series on each other, the first at the bottom: the edges of each band, and the sum. A series that has not begun
 *  adds nothing. A day it misses later has no edge above it and no sum: how much is missing is not known. */
export function stackOf(series: readonly { values: Values }[]): { edges: { from: Values; to: Values }[]; total: Values } {
  let total: Values = series.length ? series[0].values.map(() => 0) : [];
  const edges = series.map(({ values }) => {
    const from = total;
    const first = values.findIndex((v) => v !== null);
    const to = values.map((v, i) => (v === null || from[i] === null ? null : from[i] + v));
    total = to.map((v, i) => (first < 0 || i < first ? from[i] : v));
    return { from, to };
  });
  return { edges, total };
}

const HEADROOM = 0.08;
/** A pane's scale: from zero, or under it when a value is, with some air past the data. */
export function paneDomain(series: readonly (readonly (number | null)[])[]): [number, number] {
  const known = series.flat().filter((v) => v !== null);
  const lo = known.reduce((m, v) => Math.min(m, v), 0);
  const hi = known.reduce((m, v) => Math.max(m, v), 0);
  if (hi === lo) return [0, 1];
  const air = (hi - lo) * HEADROOM;
  return [lo < 0 ? lo - air : 0, hi > 0 ? hi + air : 0];
}

/** Round labels on a pane's scale, about `count` of them and never one alone, which would say nothing of the scale. */
export function paneTicks([lo, hi]: readonly [number, number], count: number): number[] {
  const ticks = niceTicks(lo, hi, count);
  // Four steps always leave two labels, so the search ends there.
  return ticks.length > 1 || count >= 4 ? ticks.map((v) => v || 0) : paneTicks([lo, hi], count + 1);
}

/** The day at `x` on a plot `width` wide with `n` days, the first at its left edge and the last at its right. */
export const indexAt = (x: number, width: number, n: number): number => (n < 2 ? 0 : Math.min(n - 1, Math.max(0, Math.round((x / width) * (n - 1)))));

/** The last day with a value, or the last day of all: what a chart reads at rest. */
export const lastKnown = (values: readonly (number | null)[]): number => {
  const known = values.findLastIndex((v) => v !== null);
  return Math.max(0, known < 0 ? values.length - 1 : known);
};

/** A value in words. */
export const paneValue = (v: number | null, unit: Pane["unit"]): string => (v === null ? "n/a" : unit === "rate" ? pct(v * 100, 1, false) : v ? usd(v) : "$0");

/** A label on a pane's own axis: a decimal only where the step needs one. */
export const tickText = (v: number, unit: Pane["unit"]): string => (unit === "rate" ? `${Number((v * 100).toFixed(1))}%` : v ? usd(v).replace(/\.0+(?=[kMB]?$)/, "") : "$0");
