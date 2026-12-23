/**
 * The numbers and words behind the on-chain section's cards (OnchainPanels.tsx, OnchainActivity.tsx): each lending
 * pool in dollars and by day, the liquidation ladder of all pools together, the liquidations, the borrowers' order,
 * totals and names, and what the wallets did. On-chain leverage has its own (onchainLeverage.ts).
 *
 * The data worker names the pools and assets it has read (`pools`, `symbols`, `prices`); an older one sends none of
 * them, so each is optional here and the cards fall back to short contract ids.
 *
 * Pure and erasable TypeScript, run in Node by tests/terminal-onchain.test.mjs. House style: no em-dashes.
 */
import { dayYear, listed, pct, price, short, stamp, units, usd } from "./format.ts";
import { denseDays, type Pane } from "./timePanes.ts";

const HOUR_MS = 3_600_000;
export const XLM_ID = "CAS3J7GYLGXMF6TDJBBYYSE3HQ6BBSMLNUQ34T6TZMYMW2EVH34XOWMA";
/** Named without the worker's help. */
const KNOWN_SYMBOLS: Record<string, string> = {
  [XLM_ID]: "XLM",
  CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75: "USDC",
  CDTKPWPLOURQA2SGTKTUQOWRCBZEORB4BWBOMJ3D3ZTQQSGE5F6JBQLV: "EURC",
};
const symbolOf = (asset: string, symbols?: Record<string, string>): string => symbols?.[asset] ?? KNOWN_SYMBOLS[asset] ?? short(asset);

// ─── Accounts and links ───────────────────────────────────────────────────────

const STELLAR_ID = /^[GC][A-Z2-7]{55}$/;
/** Templar opens an account of its own on NEAR for a borrower who comes with a wallet from another chain. */
const TEMPLAR_USER = /^([0-9a-f]{12})\.user\d+\.tmplr\.near$/;
const NAME_CHARS = 24;

/** An account without a label: the name it has on NEAR, or the ends of its id. */
export function accountText(id: string): string {
  if (STELLAR_ID.test(id)) return short(id);
  const name = TEMPLAR_USER.exec(id)?.[1] ?? id;
  return name.length <= NAME_CHARS ? name : short(name);
}

const STELLAR_EXPLORER = "https://stellar.expert/explorer/public";
const NEAR_EXPLORER = "https://nearblocks.io";

/** An account, contract or transaction on its own chain's explorer: Templar's lending runs on NEAR. */
export function explorerUrl(id: string, tx = false): string {
  if (tx) return /^[0-9a-f]{64}$/.test(id) ? `${STELLAR_EXPLORER}/tx/${id}` : `${NEAR_EXPLORER}/txns/${id}`;
  return STELLAR_ID.test(id) ? `${STELLAR_EXPLORER}/${id.startsWith("C") ? "contract" : "account"}/${id}` : `${NEAR_EXPLORER}/address/${id}`;
}

// ─── Lenders ──────────────────────────────────────────────────────────────────

export type PoolStatus = "active" | "on ice" | "frozen" | "setup";

export interface PoolInfo {
  pool: string;
  /** Its lender's name first: "Blend Fixed v2.1", "Templar BTC/USDC", "XOXNO". */
  name: string;
  status: PoolStatus | null;
  /** Accounts with debt in it, and the share of its debt they add up to. */
  borrowers: number | null;
  covered: number | null;
  /** When it was last read, and what it held and had lent then. */
  read?: number;
  supplied_usd?: number | null;
  borrowed_usd?: number | null;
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
  /** Whose pool it is; null until the pool has a name. */
  lender: string | null;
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
  /** Largest debt first, then largest supply; none when the pool could not be read lately. */
  assets: LenderAsset[];
}

/** A pool has a line of its own once it has lent this much, or holds this much to lend. */
const LENT_USD = 1_000;
const TO_LEND_USD = 250_000;

/** Larger first, unknown last. */
const down = (a: number | null, b: number | null) => (b ?? -1) - (a ?? -1);
const total = (xs: (number | null)[]): number | null => {
  const known = xs.filter((x) => x !== null);
  return known.length ? known.reduce((s, x) => s + x, 0) : null;
};

/** Each pool at its newest reading, the largest debt first, then the largest supply. A pool among `pools` without rows
 *  could not be read lately: it keeps what it held when it was. */
export function lenders(rows: ReserveRow[], pools: PoolInfo[] | undefined): Lender[] {
  const info = new Map((pools ?? []).map((p) => [p.pool, p]));
  const byPool = new Map<string, ReserveRow[]>();
  for (const r of rows) byPool.set(r.pool, [...(byPool.get(r.pool) ?? []), r]);
  for (const p of pools ?? []) if (p.read !== undefined && !byPool.has(p.pool)) byPool.set(p.pool, []);
  const out = [...byPool].map(([pool, its]): Lender => {
    const p = info.get(pool);
    const t = its.length ? its.reduce((m, r) => Math.max(m, r.t), 0) : p!.read!;
    const assets = its
      .filter((r) => r.t === t)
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
    const suppliedUsd = its.length ? total(assets.map((a) => a.suppliedUsd)) : (p?.supplied_usd ?? null);
    const borrowedUsd = its.length ? total(assets.map((a) => a.borrowedUsd)) : (p?.borrowed_usd ?? null);
    const top = assets[0];
    return {
      pool,
      name: p?.name ?? short(pool),
      lender: p?.name.split(" ")[0] ?? null,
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

/** Pools with a line of their own, and the small, idle or unpriced ones that wait behind a button. */
export function splitLenders(list: Lender[]): { main: Lender[]; small: Lender[] } {
  const big = (l: Lender) => (l.borrowedUsd ?? 0) >= LENT_USD || (l.suppliedUsd ?? 0) >= TO_LEND_USD;
  return { main: list.filter(big), small: list.filter((l) => !big(l)) };
}

export interface LenderGroup {
  name: string;
  borrowedUsd: number;
  pools: number;
}

/** The lenders behind the pools, the one with the most lent first. */
export function lenderGroups(list: Lender[]): LenderGroup[] {
  const groups = new Map<string, LenderGroup>();
  for (const l of list) {
    if (l.lender === null) continue;
    const g = groups.get(l.lender) ?? { name: l.lender, borrowedUsd: 0, pools: 0 };
    g.borrowedUsd += l.borrowedUsd ?? 0;
    g.pools += 1;
    groups.set(l.lender, g);
  }
  return [...groups.values()].sort((a, b) => b.borrowedUsd - a.borrowedUsd);
}

/** An opened pool's assets that somebody uses, and how many others it lists: nothing borrowed, and no price or under a
 *  dollar supplied. */
export function splitAssets(assets: LenderAsset[]): { main: LenderAsset[]; idle: number } {
  const main = assets.filter((a) => a.borrowed > 0 || (a.suppliedUsd ?? 0) >= 1);
  return main.length ? { main, idle: assets.length - main.length } : { main: assets, idle: 0 };
}

/** What most of a pool's supply or debt is in, and how many other assets it has: "698.6M XLM +2". */
export function poolHolds(l: Lender, side: "supplied" | "borrowed"): string {
  const dollars = side === "supplied" ? "suppliedUsd" : "borrowedUsd";
  const held = l.assets.filter((a) => a[side] > 0).sort((a, b) => down(a[dollars], b[dollars]));
  return held.length ? `${units(held[0][side])} ${held[0].symbol}${held.length > 1 ? ` +${held.length - 1}` : ""}` : "";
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

const isoDay = (t: number): string => new Date(t).toISOString().slice(0, 10);

/** One pool by day, in dollars: supplied and borrowed, and under them the borrow rate of the asset most of its debt
 *  is in. */
export function poolHistory(rows: ReserveRow[], pool: string): { days: string[]; panes: Pane[] } {
  const its = rows.filter((r) => r.pool === pool);
  if (!its.length) return { days: [], panes: [] };
  const byDay = new Map<string, ReserveRow[]>();
  for (const r of its) byDay.set(isoDay(r.t), [...(byDay.get(isoDay(r.t)) ?? []), r]);
  const read = [...byDay.keys()].sort();
  const last = read[read.length - 1];
  const days = denseDays(read[0], last);
  const dollars = (amount: (r: ReserveRow) => number) => days.map((d) => total((byDay.get(d) ?? []).map((r) => (r.price === null ? null : amount(r) * r.price))));
  const owed = (r: ReserveRow) => r.borrowed * (r.price ?? 0);
  const main = byDay.get(last)!.reduce((a, b) => (owed(b) > owed(a) ? b : a));
  const panes: Pane[] = [
    {
      unit: "usd",
      series: [
        { name: "Supplied", color: "var(--muted)", values: dollars((r) => r.supplied) },
        { name: "Borrowed", color: "var(--accent)", values: dollars((r) => r.borrowed) },
      ],
    },
  ];
  if (owed(main)) {
    const rates = days.map((d) => byDay.get(d)?.find((r) => r.asset === main.asset)?.borrow_apr ?? null);
    panes.push({ unit: "rate", series: [{ name: `${main.symbol ?? symbolOf(main.asset)} borrow rate`, color: "var(--accent)", values: rates }] });
  }
  return { days, panes };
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

const NAMED = 3;
/** "A, B, C and 2 others". */
function someNamed(of: readonly { name: string }[]): string {
  const rest = of.length - NAMED;
  const names = of.slice(0, NAMED).map((x) => x.name);
  return listed(rest > 0 ? [...names, `${rest} other${rest === 1 ? "" : "s"}`] : names);
}

/** What a sum over the lenders leaves out, because it was not read for three hours. */
export const unreadText = (late: readonly { name: string }[]): string | null => (late.length ? `Without ${someNamed(late)}, not read for over 3 hours.` : null);

/** Debt in one pool whose borrower is not found yet: what is counted loan by loan leaves it out. */
export interface Unmatched {
  name: string;
  usd: number;
}

export const unmatchedUsd = (list: readonly Unmatched[] | undefined): number => (list ?? []).reduce((s, u) => s + u.usd, 0);

/** Where that debt is. Undefined: a data worker that does not say it yet. */
export const unmatchedText = (list: readonly Unmatched[] | undefined): string | null => (list?.length ? `No borrower found yet for ${usd(unmatchedUsd(list))} of the debt, in ${someNamed(list)}.` : null);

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
  protocol?: string;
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

/** A data worker from before the list existed sends only raw auction events. */
export interface LiquidationsAnswer {
  liquidations?: Liquidation[];
  totals?: LiquidationTotal[];
  /** The months still being loaded. */
  loading?: { from: number; to: number } | null;
}

/** Lenders without an auction: whoever repays the loan takes its collateral in the same transaction. */
const AT_ONCE: ReadonlySet<string | undefined> = new Set(["templar-lending", "xoxno-lending"]);

/** What was sold and repaid, or what is on offer while nothing has sold; and how it went. */
export function liquidationLine(l: Liquidation): { collateralUsd: number | null; debtUsd: number | null; sold: boolean; outcome: string } {
  const sold = l.fills > 0;
  const took = AT_ONCE.has(l.protocol) ? "at once" : minutesText(l.minutes);
  return {
    collateralUsd: sold ? l.sold_usd : l.offered_usd,
    debtUsd: sold ? l.repaid_usd : l.owed_usd,
    sold,
    outcome: l.status === "filled" ? took : `${l.status}${sold ? ", part sold" : ""}`,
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
  /** Which of the account's positions, on a lender that gives it several (XOXNO). */
  position?: string | null;
  label: string | null;
  collateral: Record<string, number>;
  debt: Record<string, number>;
  collateral_usd: number | null;
  debt_usd: number | null;
  health: number | null;
  liq_price: number | null;
  /** long: a fall in XLM liquidates it. short: a rise does. none: XLM's price does not. */
  side: string;
  /** From XLM's price to the one that liquidates it, as a signed share. */
  move: number | null;
  /** An asset of it had no price in its pool: the dollars leave that asset out. */
  unpriced?: boolean;
}

/** A side left at zero dollars because nothing in it had a price is unknown, not zero. */
export const pricedRows = <R extends BorrowerRow>(rows: R[]): R[] => rows.map((r) => (r.unpriced ? { ...r, collateral_usd: r.collateral_usd || null, debt_usd: r.debt_usd || null } : r));

/** What must move to liquidate a loan, and how far as a signed share: XLM's price, or, where XLM does not decide it, its
 *  whole collateral's. 0 when it is past that point already and nobody has done it yet; null without a price or
 *  collateral. */
export function toLiquidation(r: BorrowerRow): { move: number; of: "XLM" | "collateral" } | null {
  if (r.move !== null) return { move: (r.side === "short" ? r.move <= 0 : r.move >= 0) ? 0 : r.move, of: "XLM" };
  if (!r.health || !Object.values(r.collateral ?? {}).some((n) => n > 0)) return null;
  return { move: Math.min(0, 1 / r.health - 1), of: "collateral" };
}
const distance = (r: BorrowerRow): number | null => {
  const at = toLiquidation(r);
  return at && Math.abs(at.move);
};

export type BorrowerKey = "debt" | "health" | "distance";
const VALUE: Record<BorrowerKey, (r: BorrowerRow) => number | null> = {
  debt: (r) => r.debt_usd,
  health: (r) => r.health,
  distance,
};

/** A loan under a dollar says nothing, and sorted by distance such loans would come first. */
const DUST_USD = 1;
export function splitDust<R extends BorrowerRow>(rows: R[]): { main: R[]; dust: number } {
  const main = rows.filter((r) => r.debt_usd === null || r.debt_usd >= DUST_USD);
  return { main, dust: rows.length - main.length };
}

/** A sorted copy; rows without the value go last either way. */
export function sortBorrowers<R extends BorrowerRow>(rows: R[], key: BorrowerKey, desc: boolean): R[] {
  return [...rows].sort((a, b) => {
    const [x, y] = [VALUE[key](a), VALUE[key](b)];
    if (x === null || y === null) return x === y ? 0 : x === null ? 1 : -1;
    return desc ? y - x : x - y;
  });
}

/** A loan is "near" when a move of this much or less liquidates it. */
const NEAR = 0.1;
export const isNear = (r: BorrowerRow): boolean => (distance(r) ?? Infinity) <= NEAR;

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

// ─── Activity ─────────────────────────────────────────────────────────────────

/** What a wallet did with one asset in one pool in a UTC day, net. */
export interface ActivityRow {
  day: string;
  /** Its last move that day. */
  t: number;
  protocol: string;
  pool: string;
  pool_name: string | null;
  account: string;
  label: string | null;
  asset: string;
  symbol: string | null;
  action: "deposit" | "withdraw" | "borrow" | "repay";
  net: number;
  net_usd: number | null;
  moves: number;
  tx_hash: string | null;
}

const DID: Record<ActivityRow["action"], string> = { deposit: "Deposited", withdraw: "Withdrew", borrow: "Borrowed", repay: "Repaid" };
/** The rows by day, in the order they came. */
export function byDay<R extends { day: string }>(rows: readonly R[]): { day: string; rows: R[] }[] {
  const out: { day: string; rows: R[] }[] = [];
  for (const r of rows) {
    const last = out[out.length - 1];
    if (last?.day === r.day) last.rows.push(r);
    else out.push({ day: r.day, rows: [r] });
  }
  return out;
}

export const activityWords = (r: ActivityRow): [did: string, what: string] => [DID[r.action], `${units(r.net)} ${r.symbol ?? symbolOf(r.asset)}`];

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

/** How far the price must move to liquidate a loan: "-78.5%". */
export const movesText = (move: number | null): string => (move === null ? "n/a" : move === 0 ? "now" : pct(move * 100, 1));
