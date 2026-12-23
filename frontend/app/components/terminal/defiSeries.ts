/**
 * The Stellar DeFi card's totals line. The map grows as protocols are measured (Blend first, the DEXs from
 * Nov 29, 2026, the other lenders from Dec 23), and a protocol joining it must not read as growth: the line counts
 * only days on which every protocol in the latest day's table was measured, and says from when. One that joined well
 * into the window would leave almost no line, so it stays out of it, by name, until the window has moved on. Days on
 * which the data worker says a protocol was short of one of its pools (Blend V2 while V2.1 was not read, December
 * 2026) are left out too.
 *
 * Pure and erasable TypeScript, run in Node by tests/terminal-defi.test.mjs. House style: no em-dashes.
 */
import { dayYear, listed, usd } from "./format.ts";
import { denseDays, type Pane } from "./timePanes.ts";

const DAY_MS = 86_400_000;

export interface DefiDayRow {
  day: string;
  protocol: string;
  name?: string;
  held_usd: number | null;
}

/** Days, first to last, on which a protocol's figures are short of one of its pools. */
export interface ShortDays {
  protocol: string;
  from: string;
  to: string;
}

export interface DefiAnswer {
  rows: (DefiDayRow & { name: string; borrowed_usd: number | null })[];
  incomplete?: (ShortDays & { name: string })[];
}

/** A protocol the line leaves out, its first day in the window, and what it holds on the latest. */
export interface Joined {
  protocol: string;
  name: string;
  from: string;
  held: number;
}

/** So many days after the first protocols, and a protocol joined late. */
const JOIN_DAYS = 7;

/** The latest day's protocols that joined late, the largest first. */
export function joinedLate(rows: DefiDayRow[]): Joined[] {
  const latest = rows.reduce((m, r) => (r.day > m ? r.day : m), "");
  const its = new Map<string, Joined>();
  for (const r of rows.filter((x) => x.day === latest)) {
    const p = its.get(r.protocol) ?? { protocol: r.protocol, name: r.name ?? r.protocol, from: latest, held: 0 };
    its.set(r.protocol, { ...p, held: p.held + (r.held_usd ?? 0) });
  }
  for (const r of rows) {
    const p = its.get(r.protocol);
    if (p && r.day < p.from) p.from = r.day;
  }
  const first = [...its.values()].reduce((m, p) => (p.from < m ? p.from : m), latest);
  return [...its.values()].filter((p) => Date.parse(p.from) - Date.parse(first) > JOIN_DAYS * DAY_MS).sort((a, b) => b.held - a.held);
}

export function joinedText(late: readonly Joined[]): string | null {
  if (!late.length) return null;
  const from = late.reduce((m, p) => (p.from < m ? p.from : m), late[0].from);
  const held = usd(late.reduce((s, p) => s + p.held, 0));
  return `The line leaves out ${listed(late.map((p) => p.name))} (${held}${late.length > 1 ? " together" : ""}), measured since ${dayYear(from)}${late.some((p) => p.from > from) ? " or later" : ""}.`;
}

/** Daily held dollars of the latest day's protocols, on days all of them were measured in full; `from` is set when
 *  earlier days were left out, `short` when days were left out because a protocol was short of a pool. */
export function comparableTotals(rows: DefiDayRow[], incomplete: ShortDays[] = []): { points: [number, number][]; from: string | null; short: { from: string; to: string } | null } {
  if (!rows.length) return { points: [], from: null, short: null };
  const latest = rows.reduce((m, r) => (r.day > m ? r.day : m), "");
  const listed = new Set(rows.filter((r) => r.day === latest).map((r) => r.protocol));
  const days = new Map<string, { protocols: Set<string>; usd: number }>();
  for (const r of rows) {
    const d = days.get(r.day) ?? { protocols: new Set<string>(), usd: 0 };
    d.protocols.add(r.protocol);
    if (listed.has(r.protocol)) d.usd += r.held_usd ?? 0;
    days.set(r.day, d);
  }
  const all = [...days.keys()].sort();
  const measured = all.filter((day) => [...listed].every((p) => days.get(day)!.protocols.has(p)));
  const isShort = (day: string) => incomplete.some((s) => listed.has(s.protocol) && day >= s.from && day <= s.to);
  const kept = measured.filter((day) => !isShort(day));
  const left = measured.filter(isShort);
  const first = measured[0];
  return {
    short: left.length ? { from: left[0], to: left[left.length - 1] } : null,
    points: kept.map((day): [number, number] => [Date.parse(`${day}T00:00:00Z`) / 1000, days.get(day)!.usd]),
    from: first !== undefined && all.some((day) => day < first) ? first : null,
  };
}

/** The line as a chart (TimePanes.tsx): a day left out is a gap in it. */
export function heldView(points: readonly [number, number][]): { days: string[]; panes: Pane[] } {
  if (!points.length) return { days: [], panes: [] };
  const known = points.map(([t, v]): [string, number] => [new Date(t * 1000).toISOString().slice(0, 10), v]);
  const at = new Map(known);
  const days = denseDays(known[0][0], known[known.length - 1][0]);
  return { days, panes: [{ unit: "usd", series: [{ name: "Held", color: "var(--accent)", values: days.map((d) => at.get(d) ?? null) }] }] };
}
