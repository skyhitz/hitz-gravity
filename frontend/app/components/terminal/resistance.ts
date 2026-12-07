/**
 * The line of least resistance card's numbers and words (ResistanceCard.tsx): where the meter's needle points, what
 * each source carries, the ledger's cells and the accuracy figures. The data worker computes the call, its record
 * and its accuracy (stellar-arbitrage src/services/terminalResistance.ts); this module only lays them out.
 *
 * Pure and erasable TypeScript, tested by tests/terminal-resistance.test.mjs. House style: no em-dashes.
 */

// format.ts's day, stamp and price, repeated here: a tested module of the page imports nothing, since Node needs the
// ".ts" extension and the page's build refuses it (catalystRows.ts does the same).
const md = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const mdhm = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: "UTC" });
/** `Nov 2` for the close of 2026-11-02. */
export const dayOf = (iso: string): string => md.format(new Date(`${iso}T00:00:00Z`));
/** `Nov 3` for a time: the day a call is made, which is how alerts name a call ("the Nov 3 call"). */
export const dayAt = (ms: number): string => md.format(new Date(ms));
/** `Dec 9, 12:25 UTC`. */
export const stamp = (ms: number): string => `${mdhm.format(new Date(ms))} UTC`;
/** `$0.1176`. */
export const money = (v: number): string => `$${v.toFixed(v >= 1 ? 3 : 4)}`;
/** `+3.7%` or `-3.6%` from a fraction. */
export const signedPct = (f: number): string => `${f >= 0 ? "+" : "-"}${Math.abs(f * 100).toFixed(1)}%`;
/** `+2`, `-3`, `0`. */
export const signed = (n: number): string => `${n > 0 ? "+" : ""}${n}`;

// ─── The data worker's answer (GET /api/terminal/data/resistance) ─────────────

export type Side = "up" | "down";
export type Vote = "up" | "down" | "neutral" | "none";
export type Direction = "up" | "down" | "neutral";
export type Touch = "up" | "down" | "neither" | "gap";
export type CallResult = "hit" | "miss" | "neither" | "gap" | "neutral" | "pending";
export type Lean = "up" | "down" | "neutral" | "none";

export interface SourceInfo {
  key: string;
  name: string;
  weight: number;
  /** The sides it can vote: the stretch only leans down, the squeeze only up. */
  votes: Side[];
  what: string;
  /** How it held up in the research's tests, in one plain line. */
  tested: string;
}

export interface ModelInfo {
  id: string;
  name: string;
  version: number;
  test: string;
  status: string;
  statusNote: string;
  since: string;
  testEnds: string;
  scoredAfter: string;
  horizonHours: number;
  callMargin: number;
  strong: number;
  range: { up: number; down: number };
  rule: string;
  sources: SourceInfo[];
}

export interface RecordedCall {
  /** The close the call was made at; it is made the next day (UTC). */
  day: string;
  madeAt: number;
  endsAt: number;
  price: number;
  direction: Direction;
  score: number;
  trend: Side;
  distance: number;
  upLevel: number;
  downLevel: number;
  votes: { key: string; weight: number; vote: Vote }[];
  outcome: Touch | null;
  touchedAt: number | null;
  scoredAt: number | null;
  result: CallResult;
  trendResult: Exclude<CallResult, "neutral">;
  sampleDay: boolean;
}

export interface Rate {
  right: number;
  n: number;
  share: number | null;
}

/** A source's up and down votes on scored days, and how many matched the level that came first. */
export interface SourceRecord {
  votes: number;
  withOutcome: number;
  share: number | null;
  up: number;
  down: number;
  /** The share the base rate alone gives the sides it voted: a vote that only follows a trending market scores this. */
  expected: number | null;
  /** share minus expected: what it adds over the base rate (0.05 is 5 points). */
  lift: number | null;
}

export interface Accuracy {
  recorded: number;
  scored: number;
  pending: number;
  first: string | null;
  last: string | null;
  hit: Rate;
  trend: Rate;
  baseRate: { up: number; down: number; n: number };
  sample: {
    through: string;
    days: string[];
    n: number;
    right: number;
    share: number | null;
    p: number | null;
    trendRight: number;
    trendShare: number | null;
    rule1: boolean;
    rule2: boolean;
    outcome: string;
  };
  byDirection: { up: Rate; down: Rate };
  neutral: { calls: number; upFirst: number; downFirst: number };
  outcomes: { up: number; down: number; neither: number; gap: number };
  sources: Record<string, SourceRecord>;
  byScore: { score: number; right: number; n: number; share: number | null }[];
  series: { day: string; madeAt: number; right: number; n: number; share: number; trendRight: number; trendShare: number }[];
  hoursToTouch: { hit: number | null; miss: number | null };
}

export interface LiveReading {
  at: number;
  price: number | null;
  priceAt: number | null;
  priceSource: string;
  direction: Direction | null;
  score: number;
  up: number;
  down: number;
  votes: { key: string; weight: number; vote: Vote; reading: string }[];
  leverage: { key: string; name: string; lean: Lean; reading: string }[];
  upLevel: number | null;
  downLevel: number | null;
  distance: number;
  sigma: number | null;
  odds: { up: number; down: number; n: number } | null;
}

export interface ResistanceView {
  model: ModelInfo;
  models: { id: string; name: string; version: number; status: string; since: string }[];
  asOf: number;
  callsUntil: number;
  call: RecordedCall | null;
  record: RecordedCall[];
  accuracy: Accuracy;
  live: LiveReading | null;
}

// ─── The meter ────────────────────────────────────────────────────────────────

/**
 * Five equal zones, as in Alejo's reference: red, orange, amber, olive, green. The meter lights only the call's zone
 * on a gray arc; the weights reuse the down and up colors. Checked with the dataviz palette validator on the card's
 * surface (#141416): neighbors differ by 16.9 or more in full color and 8.2 or more under each color blindness.
 * Color is never alone: each zone is named, the needle's position and the call's word say the same.
 */
export const ZONES = [
  { key: "strong_down", label: "Strong down", color: "#e5382e" },
  { key: "down", label: "Down", color: "#ff8a00" },
  { key: "neutral", label: "Neutral", color: "#ffd60a" },
  { key: "up", label: "Up", color: "#82c81e" },
  { key: "strong_up", label: "Strong up", color: "#1a9a44" },
] as const;

type Thresholds = Pick<ModelInfo, "callMargin" | "strong" | "range">;

/** Which zone a score falls in: a call needs the margin, a strong call the model's `strong`. */
export function zoneIndex(score: number, m: Thresholds): number {
  if (score <= -m.strong) return 0;
  if (score <= -m.callMargin) return 1;
  if (score < m.callMargin) return 2;
  if (score < m.strong) return 3;
  return 4;
}

/**
 * The needle's angle, -90 (strong down) to 90 (strong up), with the five zones equal on the dial and the needle
 * linear inside each. Scores are whole numbers (v1's weights are), so each zone ends half a point past its last
 * score: -5 to -3.5 is strong down, -3.5 to -1.5 down, -1.5 to 1.5 neutral.
 */
export function needleAngle(score: number, m: Thresholds): number {
  const b = [-m.range.down, -(m.strong - 0.5), -(m.callMargin - 0.5), m.callMargin - 0.5, m.strong - 0.5, m.range.up];
  const s = Math.max(b[0], Math.min(b[5], score));
  let i = 0;
  while (i < 4 && s > b[i + 1]) i++;
  const a = -90 + 36 * (i + (s - b[i]) / (b[i + 1] - b[i]));
  return Math.round(a * 1000) / 1000;
}

/** The call in words: Strong down, Down, Neutral, Up or Strong up. */
export function callWord(c: { direction: Direction; score: number }, m: Pick<ModelInfo, "strong">): string {
  if (c.direction === "neutral") return "Neutral";
  const side = c.direction === "up" ? "up" : "down";
  if (Math.abs(c.score) >= m.strong) return `Strong ${side}`;
  return side === "up" ? "Up" : "Down";
}

export interface Level {
  price: number;
  /** From the call's price: `+3.7%`. */
  pct: string;
}

/** The call's two levels: the one it calls first and the other way (never a target: LEGAL.md, Section VI); a neutral call has neither. */
export function levelsOf(c: RecordedCall): { up: Level; down: Level; first: Level | null; other: Level | null } {
  const at = (p: number): Level => ({ price: p, pct: signedPct(p / c.price - 1) });
  const up = at(c.upLevel);
  const down = at(c.downLevel);
  if (c.direction === "up") return { up, down, first: up, other: down };
  if (c.direction === "down") return { up, down, first: down, other: up };
  return { up, down, first: null, other: null };
}

/** What became of a call, in a sentence; `asOf` decides whether a pending call's window is still running. */
export function outcomeLine(c: RecordedCall, asOf: number): string {
  const hours = Math.round((c.endsAt - c.madeAt) / 3_600_000);
  if (c.outcome === null) return c.endsAt > asOf ? `Its ${hours} hours end ${stamp(c.endsAt)}.` : `Its ${hours} hours are over; the outcome is being scored.`;
  if (c.outcome === "neither") return `Neither level was touched in ${hours} hours${c.direction === "neutral" ? "" : ": not counted as a hit or a miss"}.`;
  if (c.outcome === "gap") return `Too few prices were recorded in its ${hours} hours to score it.`;
  const level = c.outcome === "up" ? c.upLevel : c.downLevel;
  const first = `the ${c.outcome} level, ${money(level)}, came first${c.touchedAt ? ` on ${stamp(c.touchedAt)}` : ""}.`;
  if (c.direction === "neutral") return `Not scored (neutral): ${first}`;
  return c.outcome === c.direction ? `Hit: ${first}` : `Missed: ${first}`;
}

/** The vote now, marked on the meter when it differs from the recorded call (paid plans only get a vote now). */
export function nowMark(v: Pick<ResistanceView, "live" | "call" | "model">): { score: number; angle: number; word: string } | null {
  const live = v.live;
  if (!live || !v.call || live.direction === null || live.score === v.call.score) return null;
  return { score: live.score, angle: needleAngle(live.score, v.model), word: callWord({ direction: live.direction, score: live.score }, v.model) };
}

// ─── What carries the weight ──────────────────────────────────────────────────

export interface WeightRow {
  key: string;
  name: string;
  weight: number;
  vote: Vote;
  /** The side its weight went to; null when it did not vote up or down. */
  side: Side | null;
  /** Its share of the weight on the call's side: what part of the call it carries. */
  carries: number | null;
  /** It voted the other way. */
  against: boolean;
  /** The reading behind its vote now (paid plans). */
  reading: string | null;
  /** Its vote now (paid plans). */
  now: Vote | null;
  /** How often its up or down votes matched the level that came first, over the record. */
  record: SourceRecord | null;
  sides: Side[];
  what: string;
  tested: string;
}

export function weightRows(c: RecordedCall, m: ModelInfo, live: LiveReading | null, acc: Accuracy | null): WeightRow[] {
  const votes = new Map(c.votes.map((v) => [v.key, v]));
  const total = (side: Side) => c.votes.filter((v) => v.vote === side).reduce((t, v) => t + v.weight, 0);
  const totals = { up: total("up"), down: total("down") };
  const callSide: Side | null = c.direction === "up" || c.direction === "down" ? c.direction : null;
  return m.sources.map((s) => {
    const v = votes.get(s.key);
    const vote: Vote = v?.vote ?? "none";
    const weight = v?.weight ?? s.weight;
    const side: Side | null = vote === "up" || vote === "down" ? vote : null;
    const now = live?.votes.find((x) => x.key === s.key) ?? null;
    return {
      key: s.key,
      name: s.name,
      weight,
      vote,
      side,
      carries: side !== null && side === callSide && totals[side] > 0 ? weight / totals[side] : null,
      against: side !== null && callSide !== null && side !== callSide,
      reading: now?.reading ?? null,
      now: now?.vote ?? null,
      record: acc?.sources[s.key] ?? null,
      sides: s.votes,
      what: s.what,
      tested: s.tested,
    };
  });
}

// ─── The ledger ───────────────────────────────────────────────────────────────

/** Each result's glyph: the ledger's cells carry it as well as a color, so a result never rests on color alone. */
export const GLYPH: Record<CallResult, string> = { hit: "✓", miss: "✗", neither: "○", gap: "?", neutral: "·", pending: "…" };
export const RESULT_NAME: Record<CallResult, string> = {
  hit: "Hit",
  miss: "Missed",
  neither: "Neither level",
  gap: "Too few prices",
  neutral: "Neutral, not scored",
  pending: "Window running",
};

export interface LedgerCell {
  key: string;
  result: CallResult;
  glyph: string;
  sample: boolean;
  /** The cell's tooltip and accessible name. */
  label: string;
}

export function ledgerCells(record: RecordedCall[], m: ModelInfo, asOf: number): LedgerCell[] {
  return record.map((c) => ({
    key: c.day,
    result: c.result,
    glyph: GLYPH[c.result],
    sample: c.sampleDay,
    label:
      `${dayOf(c.day)} close, called ${stamp(c.madeAt)}: ${callWord(c, m)} at ${money(c.price)}, score ${signed(c.score)}. ` +
      `${outcomeLine(c, asOf)}${c.sampleDay ? " A registered-sample day." : ""}`,
  }));
}

/** Decided up and down calls that went the trend rule's way: when it is all of them, nothing yet tells the two apart. */
export function agreement(record: RecordedCall[]): { same: number; n: number } {
  const decided = record.filter((c) => c.result === "hit" || c.result === "miss");
  return { same: decided.filter((c) => c.direction === c.trend).length, n: decided.length };
}

// ─── The accuracy figures ─────────────────────────────────────────────────────

export const pctText = (share: number | null | undefined): string => (share === null || share === undefined ? "n/a" : `${Math.round(share * 100)}%`);

/** A source's lift over the base rate, in whole points: `+5 points`, `+1 point`, `-4 points`, `0 points`; n/a without one. */
export function liftText(lift: number | null | undefined): string {
  if (lift === null || lift === undefined) return "n/a";
  const p = Math.round(lift * 100) || 0; // never "-0"
  return `${p > 0 ? "+" : ""}${p} ${Math.abs(p) === 1 ? "point" : "points"}`;
}

/** Where a source's bar is marked (its base rate) and its lift; null from a data worker without them yet (deployed out of order). */
export function sourceBase(r: Partial<SourceRecord>): { at: number; base: string; lift: string } | null {
  if (typeof r.expected !== "number") return null;
  return { at: r.expected, base: pctText(r.expected), lift: liftText(r.lift) };
}

export function hoursText(h: number | null): string {
  if (h === null) return "n/a";
  if (h < 1) return "under an hour";
  const r = Math.round(h);
  return r === 1 ? "1 hour" : `${r} hours`;
}

export interface Figure {
  value: string;
  sub: string;
}

export function summary(a: Accuracy): { hit: Figure; trend: Figure; base: Figure; sample: Figure; sampleOutcome: string } {
  const none = "No call scored yet";
  const rate = (r: Rate): Figure => ({ value: pctText(r.share), sub: r.n ? `${r.right} of ${r.n} hit` : none });
  const b = a.baseRate;
  const side = b.down >= b.up ? "down" : "up";
  const s = a.sample;
  const sampleOutcome = !s.n
    ? "No registered-sample day scored yet"
    : (s.share ?? 0) <= 0.5
      ? "No better than a coin flip so far"
      : !s.rule1
        ? "Not significant yet (it needs p at or below 0.05)"
        : !s.rule2
          ? "Significant so far, but no better than the trend rule alone"
          : "Significant so far, and ahead of the trend rule alone";
  return {
    hit: rate(a.hit),
    trend: rate(a.trend),
    base: { value: b.n ? pctText(b[side] / b.n) : "n/a", sub: b.n ? `${side === "down" ? "Down" : "Up"} came first on ${b[side]} of ${b.n}` : none },
    sample: { value: pctText(s.share), sub: s.n ? `${s.right} of ${s.n}, p ${(s.p ?? 1).toFixed(2)}` : "No sample day scored yet" },
    sampleOutcome,
  };
}

// ─── Plans ────────────────────────────────────────────────────────────────────

/** The answer came with the call held back (Free sees each call once its 72 hours are over). */
export const delayed = (meta: { delayed_by_minutes: number }): boolean => meta.delayed_by_minutes > 0;

/** The cheapest plan that sees each call as it is made, from the plan table. */
export function upgradePlan(plans: readonly { name: string; call_delay_hours?: number }[] | null): string | null {
  return plans?.find((p) => p.call_delay_hours === 0)?.name ?? null;
}
