/**
 * The numbers behind the on-chain section's cards (OnchainPanels.tsx): each lending pool in dollars, the
 * liquidation ladder of all pools together, and the borrowers' order, totals and words.
 *
 * The data worker names the pools and assets it has read (`pools`, `symbols`, `prices`); an older one sends none of
 * them, so each is optional here and the cards fall back to short contract ids.
 *
 * Pure and erasable TypeScript, run in Node by tests/terminal-onchain.test.mjs. House style: no em-dashes.
 */
import { dayYear, pct, price, short, stamp, units, usd } from "./format.ts";

const HOUR_MS = 3_600_000;
export const XLM_ID = "CAS3J7GYLGXMF6TDJBBYYSE3HQ6BBSMLNUQ34T6TZMYMW2EVH34XOWMA";
/** Named without the worker's help. */
const KNOWN_SYMBOLS: Record<string, string> = {
  [XLM_ID]: "XLM",
  CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75: "USDC",
  CDTKPWPLOURQA2SGTKTUQOWRCBZEORB4BWBOMJ3D3ZTQQSGE5F6JBQLV: "EURC",
};
const symbolOf = (asset: string, symbols?: Record<string, string>): string => symbols?.[asset] ?? KNOWN_SYMBOLS[asset] ?? short(asset);

// ─── Lenders ──────────────────────────────────────────────────────────────────

export type PoolStatus = "active" | "on ice" | "frozen" | "setup";

export interface PoolInfo {
  pool: string;
  name: string;
  status: PoolStatus | null;
  /** Accounts with debt in it, and the share of its debt they add up to. */
  borrowers: number | null;
  covered: number | null;
}

export interface ReserveRow {
  t: number;
  pool: string;
  asset: string;
  symbol: string | null;
  supplied: number;
  borrowed: number;
  utilization: number | null;
  borrow_apr: number | null;
  supply_apr?: number | null;
  price: number | null;
}

export interface LenderAsset {
  asset: string;
  symbol: string;
  supplied: number;
  borrowed: number;
  suppliedUsd: number | null;
  borrowedUsd: number | null;
  used: number | null;
  borrowApr: number | null;
  supplyApr: number | null;
}

export interface Lender {
  pool: string;
  name: string;
  status: PoolStatus | null;
  /** When it was last read. */
  t: number;
  /** Dollars, of the assets that have a price; null when none has. */
  suppliedUsd: number | null;
  borrowedUsd: number | null;
  /** Borrowed over supplied. */
  used: number | null;
  /** The borrow rate of the asset with the most debt in dollars. */
  rate: { symbol: string; apr: number } | null;
  borrowers: number | null;
  covered: number | null;
  /** Largest debt first, then largest supply. */
  assets: LenderAsset[];
}

/** Pools with less than this supplied and borrowed wait behind a button. */
export const SMALL_POOL_USD = 1_000;

/** Larger first, unknown last. */
const down = (a: number | null, b: number | null) => (b ?? -1) - (a ?? -1);
const total = (xs: (number | null)[]): number | null => {
  const known = xs.filter((x) => x !== null);
  return known.length ? known.reduce((s, x) => s + x, 0) : null;
};

/** Each pool at its newest reading, the largest debt first, then the largest supply. */
export function lenders(rows: ReserveRow[], pools: PoolInfo[] | undefined): Lender[] {
  const info = new Map((pools ?? []).map((p) => [p.pool, p]));
  const newest = new Map<string, number>();
  for (const r of rows) newest.set(r.pool, Math.max(newest.get(r.pool) ?? 0, r.t));
  const out = [...newest].map(([pool, t]): Lender => {
    const assets = rows
      .filter((r) => r.pool === pool && r.t === t)
      .map(
        (r): LenderAsset => ({
          asset: r.asset,
          symbol: r.symbol ?? symbolOf(r.asset),
          supplied: r.supplied,
          borrowed: r.borrowed,
          suppliedUsd: r.price === null ? null : r.supplied * r.price,
          borrowedUsd: r.price === null ? null : r.borrowed * r.price,
          used: r.utilization,
          borrowApr: r.borrow_apr,
          supplyApr: r.supply_apr ?? null,
        }),
      )
      .sort((a, b) => down(a.borrowedUsd, b.borrowedUsd) || down(a.suppliedUsd, b.suppliedUsd));
    const suppliedUsd = total(assets.map((a) => a.suppliedUsd));
    const borrowedUsd = total(assets.map((a) => a.borrowedUsd));
    const top = assets[0];
    const p = info.get(pool);
    return {
      pool,
      name: p?.name ?? short(pool),
      status: p?.status ?? null,
      t,
      suppliedUsd,
      borrowedUsd,
      used: suppliedUsd && borrowedUsd !== null ? borrowedUsd / suppliedUsd : null,
      rate: top?.borrowedUsd && top.borrowApr !== null ? { symbol: top.symbol, apr: top.borrowApr } : null,
      borrowers: p?.borrowers ?? null,
      covered: p?.covered ?? null,
      assets,
    };
  });
  return out.sort((a, b) => down(a.borrowedUsd, b.borrowedUsd) || down(a.suppliedUsd, b.suppliedUsd));
}

/** Pools with a line of their own, and the small or unpriced ones that wait behind a button. */
export function splitLenders(list: Lender[]): { main: Lender[]; small: Lender[] } {
  const big = (l: Lender) => Math.max(l.suppliedUsd ?? 0, l.borrowedUsd ?? 0) >= SMALL_POOL_USD;
  return { main: list.filter(big), small: list.filter((l) => !big(l)) };
}

/** All pools together. */
export function lenderTotals(list: Lender[]): { suppliedUsd: number; borrowedUsd: number; used: number | null } {
  const suppliedUsd = total(list.map((l) => l.suppliedUsd)) ?? 0;
  const borrowedUsd = total(list.map((l) => l.borrowedUsd)) ?? 0;
  return { suppliedUsd, borrowedUsd, used: suppliedUsd ? borrowedUsd / suppliedUsd : null };
}

/** Under this share, a pool's borrowers do not add up to its debt yet. */
const COVERED = 0.95;
/** A pool read this much earlier than the newest one says when. */
const POOL_STALE_MS = 3 * HOUR_MS;

/** What a reader should know before trusting a pool's line. `newest` is the newest reading of any pool. */
export function lenderNotes(l: Lender, newest: number): string[] {
  const notes: string[] = [];
  if (l.covered !== null && l.covered < COVERED) notes.push(`${l.covered < 0.01 ? "under 1%" : pct(Math.floor(l.covered * 100), 0, false)} of its debt matched to borrowers so far`);
  if (newest - l.t > POOL_STALE_MS) notes.push(`last read ${stamp(l.t)}`);
  return notes;
}

// ─── The liquidation ladder ───────────────────────────────────────────────────

export interface LadderRow {
  t: number;
  pool: string;
  side: string;
  /** The fall in XLM, in percent, at which the debt has been liquidated: everything past the band before it. */
  band: number;
  debt_usd: number;
  collateral_xlm: number;
  accounts: number;
  price: number;
}

export interface Rung {
  band: number;
  debtUsd: number;
  collateralXlm: number;
  accounts: number;
}

const BANDS = [0, 2, 5, 10, 15, 20, 30, 50, 100] as const;
export const BAND_TEXT: Record<number, string> = { 0: "now", 2: "0 to 2%", 5: "2 to 5%", 10: "5 to 10%", 15: "10 to 15%", 20: "15 to 20%", 30: "20 to 30%", 50: "30 to 50%", 100: "over 50%" };
/** A pool not read for this long is left out of the ladder. */
const LADDER_STALE_MS = 3 * HOUR_MS;

/** What a fall in XLM would liquidate (side "short": what a rise would), all pools together: each pool's newest
 *  ladder, every band there. */
export function rungs(rows: LadderRow[], side: "long" | "short" = "long"): Rung[] {
  const last = rows.reduce((m, r) => Math.max(m, r.t), 0);
  const newest = new Map<string, number>();
  for (const r of rows) newest.set(r.pool, Math.max(newest.get(r.pool) ?? 0, r.t));
  const now = rows.filter((r) => r.side === side && r.t === newest.get(r.pool) && last - r.t <= LADDER_STALE_MS);
  return BANDS.map((band) => ({
    band,
    ...sumRungs(now.filter((r) => r.band === band).map((r) => ({ debtUsd: r.debt_usd, collateralXlm: r.collateral_xlm, accounts: r.accounts }))),
  }));
}

/** Several bands together. */
export const sumRungs = (at: Omit<Rung, "band">[]): Omit<Rung, "band"> => ({
  debtUsd: at.reduce((s, r) => s + r.debtUsd, 0),
  collateralXlm: at.reduce((s, r) => s + r.collateralXlm, 0),
  accounts: at.reduce((s, r) => s + r.accounts, 0),
});

/** XLM's price in the newest ladder. */
export const ladderPrice = (rows: LadderRow[]): number | null => (rows.length ? rows.reduce((a, b) => (b.t > a.t ? b : a)).price : null);

/** XLM's price once it has fallen by all of a band. */
export function bandPrice(now: number | null, band: number): string {
  if (now === null) return "n/a";
  return band === 100 ? `under ${price(now * 0.5)}` : price(now * (1 - band / 100));
}

// ─── Liquidations ─────────────────────────────────────────────────────────────

export interface Liquidation {
  id: string;
  /** When something last happened to it: the list's order. */
  t: number;
  pool: string;
  pool_name: string | null;
  account: string | null;
  opened: number | null;
  filled: number | null;
  status: "open" | "filled" | "cancelled";
  /** From the opening to the last fill. */
  minutes: number | null;
  /** The share of the account's position put up for sale, 1 to 100. */
  percent: number | null;
  collateral: string[];
  debt: string[];
  offered_usd: number | null;
  owed_usd: number | null;
  sold_usd: number | null;
  repaid_usd: number | null;
  /** 1 minus repaid over sold: what the buyer kept. */
  discount: number | null;
  fills: number;
  tx_hash: string | null;
  /** Who bought it (Institutional). */
  fillers?: string[];
}

export interface LiquidationTotal {
  /** 7, 30, or null for all time. */
  days: number | null;
  count: number;
  /** Of `count`, those whose assets had no price: they add nothing to the dollars. */
  unpriced: number;
  sold_usd: number;
  repaid_usd: number;
}

/** What was sold and repaid, or what is on offer while nothing has sold; and how it went. */
export function liquidationLine(l: Liquidation): { collateralUsd: number | null; debtUsd: number | null; sold: boolean; outcome: string } {
  const sold = l.fills > 0;
  return {
    collateralUsd: sold ? l.sold_usd : l.offered_usd,
    debtUsd: sold ? l.repaid_usd : l.owed_usd,
    sold,
    outcome: l.status === "filled" ? minutesText(l.minutes) : `${l.status}${sold ? ", part sold" : ""}`,
  };
}

/** The first asset by name and how many others: "XLM +2". An asset nobody has named shows its short contract id. */
export function assetsText(assets: string[]): string {
  if (!assets.length) return "";
  const first = /^C[A-Z2-7]{55}$/.test(assets[0]) ? symbolOf(assets[0]) : assets[0];
  return `${first}${assets.length > 1 ? ` +${assets.length - 1}` : ""}`;
}

/** A window's liquidations as one figure and the line under it. */
export function totalTile(t: LiquidationTotal): { label: string; value: string; sub: string } {
  const label = `Sold, ${t.days === null ? "all time" : `${t.days} days`}`;
  const count = `${t.count} liquidation${t.count === 1 ? "" : "s"}`;
  if (!t.count) return { label, value: "$0", sub: "no liquidation" };
  if (t.unpriced === t.count) return { label, value: "n/a", sub: `${count}, none with a price` };
  const dollars = (v: number) => usd(v, v >= 1e6 ? 2 : 1);
  return { label, value: dollars(t.sold_usd), sub: `${count}, ${dollars(t.repaid_usd)} repaid${t.unpriced ? `; ${t.unpriced} had no price` : ""}` };
}

/** The months the all-time figure misses while they are being loaded. */
export const gapText = (gap: { from: number; to: number }): string => `All time leaves out ${dayYear(gap.from)} to ${dayYear(gap.to)}: those months are still being loaded.`;

// ─── Borrowers ────────────────────────────────────────────────────────────────

export interface BorrowerRow {
  pool: string;
  account: string;
  label: string | null;
  collateral: Record<string, number>;
  debt: Record<string, number>;
  collateral_usd: number | null;
  debt_usd: number | null;
  health: number | null;
  liq_price: number | null;
  /** long: a fall in XLM liquidates it. short: a rise does. none: XLM's price does not. */
  side: string;
  move: number | null;
  /** An asset of it had no price in its pool: the dollars leave that asset out. */
  unpriced?: boolean;
}

/** A side left at zero dollars because nothing in it had a price is unknown, not zero. */
export const pricedRows = <R extends BorrowerRow>(rows: R[]): R[] => rows.map((r) => (r.unpriced ? { ...r, collateral_usd: r.collateral_usd || null, debt_usd: r.debt_usd || null } : r));

export type BorrowerKey = "debt" | "health" | "price" | "distance";
const VALUE: Record<BorrowerKey, (r: BorrowerRow) => number | null> = {
  debt: (r) => r.debt_usd,
  health: (r) => r.health,
  price: (r) => r.liq_price,
  distance: (r) => (r.move === null ? null : Math.abs(r.move)),
};

/** A sorted copy; rows without the value go last either way. */
export function sortBorrowers<R extends BorrowerRow>(rows: R[], key: BorrowerKey, desc: boolean): R[] {
  return [...rows].sort((a, b) => {
    const [x, y] = [VALUE[key](a), VALUE[key](b)];
    if (x === null || y === null) return x === y ? 0 : x === null ? 1 : -1;
    return desc ? y - x : x - y;
  });
}

/** A move in XLM of this much or less liquidates an account that is "near". */
export const NEAR = 0.1;
export const isNear = (r: BorrowerRow): boolean => r.move !== null && Math.abs(r.move) <= NEAR;

/** All the rows in one line: accounts, what they owe, the largest account's share of it, and what is near. */
export function borrowerTotals(rows: BorrowerRow[]): { accounts: number; debtUsd: number; largestShare: number | null; near: { accounts: number; debtUsd: number } } {
  const byAccount = new Map<string, number>();
  for (const r of rows) byAccount.set(r.account, (byAccount.get(r.account) ?? 0) + (r.debt_usd ?? 0));
  const debtUsd = [...byAccount.values()].reduce((s, x) => s + x, 0);
  const near = rows.filter(isNear);
  return {
    accounts: byAccount.size,
    debtUsd,
    largestShare: debtUsd > 0 ? Math.max(...byAccount.values()) / debtUsd : null,
    near: { accounts: new Set(near.map((r) => r.account)).size, debtUsd: near.reduce((s, r) => s + (r.debt_usd ?? 0), 0) },
  };
}

/** One side of a position by its main asset, "698.5M XLM", and how many others it holds, "12.3M USDC +1". The main
 *  one is the largest in dollars; without prices, in units. */
export function holding(book: Record<string, number>, symbols?: Record<string, string>, prices?: Record<string, number>): string {
  const held = Object.entries(book).filter(([, n]) => n > 0);
  if (!held.length) return "none";
  const usd = ([asset, n]: [string, number]) => (prices?.[asset] ?? 0) * n;
  const [asset, n] = held.reduce((a, b) => (usd(b) > usd(a) || (usd(b) === usd(a) && b[1] > a[1]) ? b : a));
  return `${units(n)} ${symbolOf(asset, symbols)}${held.length > 1 ? ` +${held.length - 1}` : ""}`;
}

// ─── Words ────────────────────────────────────────────────────────────────────

/** How long a liquidation took: "16 min", "2 h 5 min". */
export function minutesText(m: number | null | undefined): string {
  if (m === null || m === undefined || !Number.isFinite(m)) return "n/a";
  if (m < 1) return "under 1 min";
  const all = Math.round(m);
  if (all >= 2 * 1440) return `${Math.round(all / 1440)} days`;
  const [h, min] = [Math.floor(all / 60), all % 60];
  return h ? `${h} h${min ? ` ${min} min` : ""}` : `${min} min`;
}

/** A share of a whole: "13%", "0.4%" while it is small, never a rounded-away "0%". */
export function shareText(v: number | null): string {
  if (v === null) return "n/a";
  if (v > 0 && v < 0.001) return "<0.1%";
  return pct(v * 100, v > 0 && v < 0.01 ? 1 : 0, false);
}

/** How far XLM must move to liquidate an account: "-78.5%". */
export const movesText = (move: number | null): string => (move === null ? "n/a" : move === 0 ? "now" : pct(move * 100, 1));
