// Arbitrage between the HITZ Sovereign Vault and the market: the Stellar DEX
// (SDEX), Aquarius or XOXNO's aggregator, whichever pays the most.
//
// The vault prices XLM against USDC through HITZ (XLM → HITZ → USDC in one
// `swap` call) and has no oracle, so its XLM/USDC rate drifts away from the
// market until someone trades it back. Each run:
//
//   1. reads the vault's pools, the bot's balances, the SDEX's XLM/USDC order
//      book and the prices of Aquarius and XOXNO;
//   2. sizes the vault trade that earns the most once it is bought back on one
//      of them, with the exact port of the contract math (vaultMath.ts), and
//      picks the market that returns the most for it after its network fee;
//   3. if that clears the profit floor after the fees the simulations ask
//      for, buys the asset back there FIRST (a leg that must return more than
//      the vault leg will sell), and only then swaps in the vault, with a
//      minimum equal to what the market leg spent.
//
// The order matters. The market's price is the one that can move or turn out
// not to be there; the vault's is fixed by its reserves. A buy-back that fails
// costs its network fee (usually 0.00001 XLM on the SDEX, about 0.005 through a
// router) and nothing reaches the vault, so the vault's fee (2% at least) is
// never paid on a quote that vanished. A round trip that finishes is a profit by
// construction: both minimums are enforced on chain, and the first counts the
// fees (all but what a surge can add to the vault leg's, see VAULT_BID_SHARE).
// If the vault leg then fails (someone else traded first), what is left is a
// plain conversion at the market's price.
//
// When there is nothing to trade and the inventory is lopsided, it converts
// back toward half XLM, half USDC, on the best market too.
//
// The same module runs in the Worker cron (arb-worker.ts), from Node
// (scripts/arb-bot.mjs) and in the replay on past prices
// (scripts/arb-replay.mjs), so it is erasable TypeScript with explicit .ts
// imports, no Worker bindings, and plain `fetch` for Soroban RPC and Horizon.
// Strategy notes and the numbers behind the defaults: frontend/ARB_BOT.md.

import * as StellarSdk from "@stellar/stellar-sdk";
import { poolsFromStates, swap as vaultSwap, VaultMathError, type Pool } from "../../app/lib/vaultMath.ts";

/** What a run needs from the outside world; tests and the replay bring their own. */
export interface Io {
  fetch: (input: string, init?: RequestInit) => Promise<Response>;
  sleep: (ms: number) => Promise<void>;
  /** Milliseconds since the epoch. */
  now: () => number;
}

/** A market made of contracts: its route finder (a public API, no key) and the router contract that runs the routes. */
export interface RouterConfig {
  api: string;
  router: string;
}

export interface ArbConfig {
  rpcUrl: string;
  /** More Soroban RPC servers, asked in this order when the first doesn't answer. */
  backupRpcUrls?: readonly string[];
  horizonUrl: string;
  networkPassphrase: string;
  /** Sovereign Vault contract. */
  vault: string;
  /** HITZ contract (the vault's shared asset). */
  hitz: string;
  usdcIssuer: string;
  /** More markets a buy-back may go to, next to the SDEX: Aquarius, the largest pools on Soroban... */
  aquarius?: RouterConfig;
  /** ...and XOXNO's aggregator, which looks for the best way through the pools of every exchange there it knows. */
  xoxno?: RouterConfig;
  /** The bot's account. */
  address: string;
  /** Signs in live mode; absent for a dry run. */
  keypair?: StellarSdk.Keypair;
  /** Without it, the run plans and simulates but sends nothing. */
  live: boolean;
  /** Smallest profit worth a trade, in XLM, after network fees. */
  minProfitXlm: number;
  /** The profit must also be at least this share of the trade (basis points). */
  minProfitBps: number;
  /** Largest trade, in XLM (a USDC trade is capped at the same value). */
  maxTradeXlm: number;
  /** XLM kept above the account's reserve, for fees. */
  feeBufferXlm: number;
  io?: Partial<Io>;
}

/**
 * The floor is low on purpose: Skyhitz runs the bot to keep the vault's price
 * fair, and what the bot doesn't keep stays in the vault as fees. Replayed on
 * the SDEX's prices of Jun 12 to Nov 11, 2026 at the vault's depth then, 0.02
 * XLM kept the vault 2.1% from the market on average (8.6% with no bot) on
 * about 7 trades a day of 5 XLM, each earning about 0.6% (ARB_BOT.md). The 30
 * basis points cover the market moving while a leg lands: the SDEX moved more
 * than that within a minute 1.8% of the time.
 */
export const DEFAULTS = {
  minProfitXlm: 0.02,
  minProfitBps: 30,
  maxTradeXlm: 150,
  feeBufferXlm: 5,
};

export type Side = "XLM" | "USDC";
/** The markets behind a router contract. */
const ROUTERS = ["aquarius", "xoxno"] as const;
type Router = (typeof ROUTERS)[number];
/** Where the market leg trades. */
export type Venue = "sdex" | Router;
const NAMES: Record<Venue, string> = { sdex: "the SDEX", aquarius: "Aquarius", xoxno: "XOXNO" };

export interface Leg {
  hash: string;
  /** REJECTED: refused before inclusion · EXPIRED: never included, and it no longer can be ·
   *  UNKNOWN: no final answer could be read. */
  status: "SUCCESS" | "FAILED" | "REJECTED" | "EXPIRED" | "UNKNOWN";
  /** Result code when it didn't succeed. */
  code?: string;
  /** XLM charged in fees. */
  feeXlm?: string;
  /** What the leg delivered. */
  received?: string;
}

interface RouterReport {
  bid?: number;
  ask?: number;
  note?: string;
}

export interface ArbReport {
  at: string;
  mode: "live" | "dry-run";
  address: string;
  /** none: nothing worth doing · would-trade: a dry run found a trade · trade: both legs done ·
   *  trade-incomplete: the market leg ran and the vault leg didn't · missed: the market leg didn't go
   *  through, so nothing changed · rebalance · setup: the USDC trustline was added · skip · error */
  action: "none" | "would-trade" | "trade" | "trade-incomplete" | "missed" | "rebalance" | "setup" | "skip" | "error";
  reason?: string;
  ledger?: number;
  balances?: { xlm: string; usdc: string | null };
  /** SDEX: USDC per XLM when selling XLM (bid) and when buying it (ask). */
  market?: { bid: number; ask: number };
  /** The prices behind each router at the same sizes, and why it was left out when it was. Absent when the bot isn't set to use it. */
  aquarius?: RouterReport;
  xoxno?: RouterReport;
  /** The vault's own XLM price in USDC. */
  vaultRate?: number;
  /** vaultRate against the SDEX mid, in percent. */
  gapPct?: number;
  plan?: {
    /** The asset sold into the vault, and the one it pays. */
    sell: Side;
    buy: Side;
    amountIn: string;
    /** What the vault pays for it (simulated). */
    vaultOut: string;
    /** What the market leg spends of the bought asset: also the vault leg's minimum. */
    hedgeIn: string;
    /** What the market leg should return of the sold asset, and the least it may. */
    hedgeOut: string;
    hedgeMin: string;
    /** What the SDEX would have returned for the same, when the leg goes through a router. */
    sdexOut?: string;
    /** hedgeOut less amountIn, in the sold asset. */
    profit: string;
    /** In XLM, after fees, counting what the vault pays over hedgeIn. */
    profitXlm: number;
    /** Network fees expected for both legs. */
    feeXlm: number;
  };
  /** Where the market leg trades, or a rebalance. */
  venue?: Venue;
  /** The market leg (first), or a rebalance. */
  hedgeLeg?: Leg;
  /** The vault leg (second). */
  vaultLeg?: Leg;
  /** The vault leg's first try, when it didn't land and the leg was sent again: vaultLeg is then the second try. */
  vaultFirstTry?: Leg;
  setupLeg?: Leg;
  /** Realized profit of a finished trade, in the sold asset. */
  profit?: string;
  /** Realized, in XLM: a finished trade's profit after fees, or, below zero, what a run that finished none was charged in fees. */
  profitXlm?: number;
  error?: string;
}

// ─── Units ───────────────────────────────────────────────────────────────────

const UNIT = 10_000_000n; // XLM, USDC and HITZ all have 7 decimals

function fmt(raw: bigint): string {
  const neg = raw < 0n;
  const abs = neg ? -raw : raw;
  const frac = abs % UNIT;
  return `${neg ? "-" : ""}${abs / UNIT}${frac ? `.${frac.toString().padStart(7, "0").replace(/0+$/, "")}` : ""}`;
}

/** Horizon's decimal strings (always 7 places or fewer) → raw units. */
function raw(decimal: string): bigint {
  const [w, f = ""] = decimal.split(".");
  return BigInt(w) * UNIT + BigInt((f + "0000000").slice(0, 7));
}

const fromXlm = (xlm: number) => BigInt(Math.floor(xlm * 1e7));
const toNum = (v: bigint) => Number(v) / 1e7;
const minBig = (...values: bigint[]) => values.reduce((a, b) => (a < b ? a : b));
const maxBig = (a: bigint, b: bigint) => (a > b ? a : b);
const messageOf = (err: unknown) => (err instanceof Error ? err.message : String(err));
const other = (side: Side): Side => (side === "XLM" ? "USDC" : "XLM");

/** Smallest trades considered: dust isn't worth a transaction. */
const MIN_IN: Record<Side, bigint> = { XLM: 10_000_000n, USDC: 1_500_000n };
/** Offers read on each side of the order book: at 50, some 100,000 USDC and 800,000 XLM on Dec 22, 2026. */
const BOOK_DEPTH = 50;
/** Reference sizes for the SDEX price. */
const REF_IN: Record<Side, bigint> = { XLM: 100_000_000n, USDC: 15_000_000n };
/** What is left of a trade after two hops at the vault's 1% fee floor: no trade keeps more. */
const FLOOR_KEEP = 0.99 * 0.99;
/**
 * The market leg spends this much less (basis points) than the least the vault
 * will pay while its leg is valid, so the vault leg always makes it whole.
 * The difference stays in the account as the bought asset.
 */
const VAULT_TOLERANCE_BPS = 2n;
/** The market leg may land this far under its quote, never under break-even. */
const HEDGE_SLIPPAGE_BPS = 30n;
/** Network fees assumed before the simulation gives the real ones, in XLM (a vault swap costs about 0.002). */
const FEE_ESTIMATE_XLM = 0.0025;
/** Inclusion fees the network usually charges, in stroops: for a contract call, and for a payment. */
const USUAL_SOROBAN = 200n;
const USUAL_CLASSIC = 100n;
/** What a router's swap costs in fees, in XLM, until its simulation gives the real figure: the least, for one pool. */
const ROUTER_FEE_XLM: Record<Router, number> = { aquarius: 0.003, xoxno: 0.004 };
/** The routers are extra markets: a route finder gets this long to answer, once, in milliseconds. */
const ROUTER_WITHIN_MS = 3_000;
/** Instructions asked for on top of what a router's swap counts in its simulation (6 to 80 million): 0.00007 XLM of room for prices to move. */
const ROUTER_LEEWAY = 3_000_000;
/** Paths XOXNO may split a swap between: one. At the bot's sizes a split pays no more after its dearer call (ARB_BOT.md). */
const XOXNO_SPLITS = 1;
/** Amounts a route may hold for XOXNO's router, the bot's own minimum among them. */
const XOXNO_AMOUNTS = 126;
/**
 * What a leg bids to get into a ledger, in stroops: at least this much. The network charges everyone
 * the going rate, usually 100 or 200 stroops, whatever they bid; in a surge, a lower bid waits outside.
 */
const SOROBAN_BID = 100_000n;
const CLASSIC_BID = 10_000n;
/**
 * A leg of a trade bids more when the trade is worth more: the market leg up to a quarter of what the
 * trade should earn, the vault leg up to half of what is left once the market leg has landed, and
 * never over half an XLM. From Nov 16 to Dec 22, 2026 six market legs bid 0.001 XLM in a surge and
 * never landed. A quarter of the two worth most (0.14 and 0.68 XLM) beats the going rate of every
 * ledger they were valid for; two others met rates of up to 0.12 XLM, more than they were worth, and
 * two were no trade at all at the SDEX's real price. Four vault legs met contract calls paying 0.05
 * XLM and more, over half of what those trades earned: there the second try is the remedy, and it
 * landed three times. The vault leg's least bid is the one cost a round trip isn't sure to earn back:
 * at worst, one that landed at its bare minimum in a surge ends 0.01 XLM down.
 */
const MARKET_BID_SHARE = 0.25;
const VAULT_BID_SHARE = 0.5;
const MOST_BID = 5_000_000n;
/** How long each leg stays valid, in seconds. The vault leg is built before the market leg is sent. */
const HEDGE_VALID_S = 30;
const VAULT_VALID_S = 60;
/** The ledger's clock may run this far from ours, in seconds. */
const CLOCK_SLACK_S = 10;
/** Following a transaction: time between looks, the ledger time past its validity that settles
 *  "it never landed", and how long past its validity to keep asking an RPC that doesn't answer. */
const POLL_MS = 2000;
const EXPIRY_GRACE_S = 10;
const GIVE_UP_AFTER_S = 60;
const SEND_ATTEMPTS = 4;
/**
 * Instructions asked for on top of what the vault leg's simulation counts. The RPC adds 4% by
 * default; on Nov 12, 2026 a vault leg ran a ledger after its simulation, needed 4.01% more and
 * failed after its SDEX leg had landed. 500,000 is about 19% of a swap's count, nearly five times
 * the largest drift in the bot's first 69 swaps, and adds about 0.000015 XLM to the leg's fee.
 */
const INSTRUCTION_LEEWAY = 500_000;
/** A server that hasn't answered in this long is taken as down, in milliseconds. */
const ANSWER_WITHIN_MS = 10_000;
/** Waits before the second and third rounds of asking, in milliseconds; a Retry-After of up to 5 seconds is honoured. */
const RETRY_WAITS_MS = [1000, 2000];
const RETRY_AFTER_MAX_MS = 5000;
/** JSON-RPC errors that blame the request (unreadable, invalid, no such method, wrong parameters): any server would say the same. */
const RPC_REQUEST_ERRORS = new Set([-32700, -32600, -32601, -32602]);
/** Rebalance when one side holds less than this share of the inventory's value. */
const REBALANCE_BELOW = 0.2;
/** ...and only at a price within this share of the going one. */
const REBALANCE_MAX_COST = 0.01;
const BASE_RESERVE = 5_000_000n;

// ─── Sizing ──────────────────────────────────────────────────────────────────

/** Arg-max of f over [lo, hi]: a log-spaced scan, then a golden-section search around the best point. */
export function maximize(f: (x: bigint) => bigint, lo: bigint, hi: bigint): { x: bigint; value: bigint } {
  const n = 28;
  const grid: bigint[] = [];
  const ratio = Math.pow(Number(hi) / Number(lo), 1 / (n - 1));
  for (let i = 0; i < n; i++) {
    const x = i === n - 1 ? hi : BigInt(Math.round(Number(lo) * ratio ** i));
    if (!grid.length || x > grid[grid.length - 1]) grid.push(x);
  }
  const values = grid.map(f);
  let k = 0;
  for (let i = 1; i < grid.length; i++) if (values[i] > values[k]) k = i;
  let best = { x: grid[k], value: values[k] };
  let a = grid[Math.max(0, k - 1)];
  let b = grid[Math.min(grid.length - 1, k + 1)];
  const phi = (Math.sqrt(5) - 1) / 2;
  const inner = (from: bigint, span: bigint, share: number) => from + BigInt(Math.round(Number(span) * share));
  let c = inner(a, b - a, 1 - phi);
  let d = inner(a, b - a, phi);
  let fc = f(c);
  let fd = f(d);
  for (let i = 0; i < 80 && b - a > 2n; i++) {
    if (fc >= fd) {
      b = d;
      d = c;
      fd = fc;
      c = inner(a, b - a, 1 - phi);
      fc = f(c);
    } else {
      a = c;
      c = d;
      fc = fd;
      d = inner(a, b - a, phi);
      fd = f(d);
    }
    if (fc > best.value) best = { x: c, value: fc };
    if (fd > best.value) best = { x: d, value: fd };
  }
  return best;
}

/** Where XLM trades against USDC. */
export interface Market {
  /** USDC per XLM: what selling XLM gets (bid) and what buying it costs (ask). */
  bid: number;
  ask: number;
  /** What it pays for `amount` of `sell`, where more than the two prices is known; null for more than it holds. */
  pays?: (sell: Side, amount: bigint) => bigint | null;
}

/** An offer on the order book as its taker sees it: it pays `num / den` for each unit, up to what it holds. */
interface Offer {
  num: bigint;
  den: bigint;
  holds: bigint;
}

/** The SDEX's XLM/USDC order book, by the asset sold into it; the best offers come first. */
export type OrderBook = Record<Side, Offer[]>;

/** One side of Horizon's `/order_book` answer for XLM priced in USDC: bids hold USDC, asks hold XLM. */
type OfferAnswer = { price_r: { n: number | string; d: number | string }; amount: string }[];

export function bookOf(answer: { bids: OfferAnswer; asks: OfferAnswer }): OrderBook {
  return {
    XLM: answer.bids.map(({ price_r: { n, d }, amount }) => ({ num: BigInt(n), den: BigInt(d), holds: raw(amount) })),
    USDC: answer.asks.map(({ price_r: { n, d }, amount }) => ({ num: BigInt(d), den: BigInt(n), holds: raw(amount) })),
  };
}

/** What the order book pays for `amount` of `sell`, taking offers from the best down; null for more than it holds. */
export function bookPays(book: OrderBook, sell: Side, amount: bigint): bigint | null {
  let left = amount;
  let out = 0n;
  for (const { num, den, holds } of book[sell]) {
    const takesAll = (holds * den + num - 1n) / num;
    if (left <= takesAll) return out + minBig(holds, (left * num) / den);
    out += holds;
    left -= takesAll;
  }
  return null;
}

/** The order book as a market: its prices at the reference sizes, and its offers. Null without offers on both sides. */
function marketOf(book: OrderBook): Market | null {
  const forXlm = bookPays(book, "XLM", REF_IN.XLM);
  const forUsdc = bookPays(book, "USDC", REF_IN.USDC);
  if (!forXlm || !forUsdc) return null;
  return { bid: Number(forXlm) / Number(REF_IN.XLM), ask: Number(REF_IN.USDC) / Number(forUsdc), pays: (sell, amount) => bookPays(book, sell, amount) };
}

export interface TradePlan {
  /** The asset sold into the vault, and the one the vault pays. */
  sell: Side;
  buy: Side;
  amountIn: bigint;
  /** What the vault pays for amountIn, by the contract's math. */
  vaultOut: bigint;
  /** What the market leg spends of the bought asset: vaultOut less the tolerance. */
  hedgeIn: bigint;
  /** What the market pays for that, in the sold asset. */
  hedgeOut: bigint;
  /** hedgeOut less amountIn, in the sold asset. */
  profit: bigint;
  /** In XLM, before network fees, counting the bought asset left over. */
  profitXlm: number;
  notionalXlm: number;
}

export interface PlanInput {
  /** The vault's pools, quotable at `now` (poolsFromStates of the `pools()` view, or a replay's own). */
  pools: readonly Pool[];
  now: bigint;
  hitz: string;
  /** Contract addresses of the two assets. */
  sac: Record<Side, string>;
  /** What the account can spend of each. */
  balances: { xlm: bigint; usdc: bigint };
  market: Market;
  maxTradeXlm: number;
}

/**
 * The round trip that earns the most: sell one asset into the vault and buy
 * it back on the market, in whichever direction pays, sized with the contract's
 * own math. Null when nothing pays or the account can't fund the smallest
 * trade. Whether the profit is worth a trade is the caller's call.
 */
export function planTrade(input: PlanInput): TradePlan | null {
  const { pools, now, hitz, sac, balances, market } = input;
  const xlmPool = pools.find((p) => p.asset === sac.XLM);
  const usdcPool = pools.find((p) => p.asset === sac.USDC);
  if (!xlmPool || !usdcPool || xlmPool.hitz <= 0n || xlmPool.reserve <= 0n || usdcPool.hitz <= 0n || usdcPool.reserve <= 0n) return null;
  if (!(market.bid > 0) || !(market.ask > 0)) return null;
  // USDC per XLM in the vault, before fees.
  const vaultRate = Number(usdcPool.reserve) / Number(usdcPool.hitz) / (Number(xlmPool.reserve) / Number(xlmPool.hitz));
  const cap = fromXlm(input.maxTradeXlm);
  let best: TradePlan | null = null;
  for (const sell of ["XLM", "USDC"] as const) {
    const buy = other(sell);
    // Units of the sold asset that one unit of the bought asset buys back on the market.
    const backRate = sell === "XLM" ? 1 / market.ask : market.bid;
    const xlmPerSold = sell === "XLM" ? 1 : 1 / market.ask;
    const xlmPerBought = sell === "XLM" ? 1 / market.ask : 1;
    // The vault's price of the sold asset in the bought one. Every trade gets less.
    const spot = sell === "XLM" ? vaultRate : 1 / vaultRate;
    if (spot * FLOOR_KEEP * backRate <= 1) continue;
    const held = sell === "XLM" ? balances.xlm : balances.usdc;
    const heldBought = sell === "XLM" ? balances.usdc : balances.xlm;
    // The market leg spends the bought asset before the vault pays any back.
    const fundable = BigInt(Math.floor(Number(heldBought) / spot));
    const maxIn = minBig(held, fundable, sell === "XLM" ? cap : BigInt(Math.floor(Number(cap) * market.bid)));
    if (maxIn < MIN_IN[sell]) continue;
    const pays = (a: bigint, at = now): bigint => {
      try {
        return vaultSwap(pools, sac[sell], sac[buy], a, at, hitz).amountOut;
      } catch (err) {
        if (err instanceof VaultMathError) return 0n;
        throw err;
      }
    };
    const back = (bought: bigint): bigint => (market.pays ? market.pays(buy, bought) ?? 0n : BigInt(Math.floor(Number(bought) * backRate)));
    const { x, value } = maximize((a) => back(pays(a)) - a, MIN_IN[sell], maxIn);
    if (value <= 0n) continue;
    const vaultOut = pays(x);
    // The least the vault pays while its leg can land. A dislocation left by a trade the other way
    // fades between ledgers, and a sale that overshoots it then pays a little less; the output moves
    // one way or rises then falls over the wait, so the lower end is the least.
    const sure = minBig(vaultOut, pays(x, now + BigInt(VAULT_VALID_S + CLOCK_SLACK_S)));
    const hedgeIn = sure - (sure * VAULT_TOLERANCE_BPS + 9_999n) / 10_000n;
    if (hedgeIn <= 0n) continue;
    const hedgeOut = back(hedgeIn);
    const plan: TradePlan = {
      sell,
      buy,
      amountIn: x,
      vaultOut,
      hedgeIn,
      hedgeOut,
      profit: hedgeOut - x,
      profitXlm: toNum(hedgeOut - x) * xlmPerSold + toNum(vaultOut - hedgeIn) * xlmPerBought,
      notionalXlm: toNum(x) * xlmPerSold,
    };
    if (!best || plan.profitXlm > best.profitXlm) best = plan;
  }
  return best;
}

/** The least a round trip must earn after network fees, in XLM: the fixed floor, or the share of the trade if that is more. */
export function floorXlm(plan: Pick<TradePlan, "notionalXlm">, cfg: Pick<ArbConfig, "minProfitXlm" | "minProfitBps">): number {
  return Math.max(cfg.minProfitXlm, (cfg.minProfitBps / 10_000) * plan.notionalXlm);
}

/** With one side under a fifth of the inventory's value: the conversion back toward half and half. */
function planRebalance(balances: { xlm: bigint; usdc: bigint }, market: Market): { sell: Side; buy: Side; amount: bigint } | null {
  const xlmValue = toNum(balances.xlm);
  const usdcValue = toNum(balances.usdc) / market.ask;
  const total = xlmValue + usdcValue;
  if (total <= 0 || Math.min(xlmValue, usdcValue) >= total * REBALANCE_BELOW) return null;
  const sell: Side = xlmValue > usdcValue ? "XLM" : "USDC";
  const excessXlm = (Math.max(xlmValue, usdcValue) - total / 2) * 0.98;
  const amount = sell === "XLM" ? fromXlm(excessXlm) : fromXlm(excessXlm * market.bid);
  return amount < MIN_IN[sell] ? null : { sell, buy: other(sell), amount };
}

// ─── Soroban RPC and Horizon over fetch ──────────────────────────────────────

interface Net {
  cfg: ArbConfig;
  io: Io;
  /** Soroban RPC servers, the one that answered last first. */
  rpcs: string[];
  asset: Record<Side, StellarSdk.Asset>;
  sac: Record<Side, string>;
}

const defaultIo: Io = {
  fetch: (input, init) => fetch(input, init),
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  now: () => Date.now(),
};

function netOf(cfg: ArbConfig): Net {
  const xlm = StellarSdk.Asset.native();
  const usdc = new StellarSdk.Asset("USDC", cfg.usdcIssuer);
  return {
    cfg,
    io: { ...defaultIo, ...cfg.io },
    rpcs: [cfg.rpcUrl, ...(cfg.backupRpcUrls ?? [])],
    asset: { XLM: xlm, USDC: usdc },
    sac: { XLM: xlm.contractId(cfg.networkPassphrase), USDC: usdc.contractId(cfg.networkPassphrase) },
  };
}

/** What a server said: its HTTP status, and its JSON when that was a 200. */
interface Answer<T> {
  status: number;
  body: T | null;
}

/** One request to one server, given up after `withinMs`. */
async function askOne<T>(net: Net, url: string, init: RequestInit, withinMs = ANSWER_WITHIN_MS): Promise<Answer<T> & { retryAfterMs: number }> {
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(new Error(`no answer from ${new URL(url).host} in ${withinMs / 1000} seconds`)), withinMs);
  try {
    const res = await net.io.fetch(url, { ...init, signal: stop.signal });
    const retryAfter = Number(res.headers.get("retry-after") ?? "") * 1000;
    return { status: res.status, body: res.ok ? ((await res.json()) as T) : null, retryAfterMs: Number.isFinite(retryAfter) ? retryAfter : 0 };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Ask until a server answers: each one in turn, at once, then after a wait the whole list again if any
 * of them was only busy or out of reach (HTTP 429 or 5xx, Cloudflare's 52x among them; a dropped
 * connection; no answer in time; `isBusy` of what it said). The server that answers moves to the front
 * of `servers`, so the rest of the run asks it first. Safe for every request the bot makes: reads and
 * simulations change nothing, and a signed transaction sent twice is applied once (the network knows it
 * by its hash).
 */
async function request<T>(net: Net, servers: string[], path: string, init: RequestInit, isBusy: (body: T) => boolean = () => false): Promise<Answer<T>> {
  for (let round = 0; ; round++) {
    let last: Answer<T> | undefined;
    let failure: unknown;
    let askAgain = false;
    let wait = RETRY_WAITS_MS[round];
    for (const server of [...servers]) {
      try {
        const answer = await askOne<T>(net, server + path, init);
        last = answer;
        const busy = answer.body ? isBusy(answer.body) : answer.status === 429 || answer.status >= 500;
        if (answer.body && !busy) {
          servers.splice(servers.indexOf(server), 1);
          servers.unshift(server);
          return answer;
        }
        if (busy) {
          askAgain = true;
          wait = Math.max(wait, Math.min(RETRY_AFTER_MAX_MS, answer.retryAfterMs));
        }
      } catch (err) {
        failure = err;
        askAgain = true;
      }
    }
    if (!askAgain || round >= RETRY_WAITS_MS.length) {
      if (last) return last;
      throw failure;
    }
    await net.io.sleep(wait);
  }
}

interface RpcAnswer<T> {
  result?: T;
  error?: { code?: number; message?: string };
}

/** An RPC server that is up but couldn't serve us: an error of its own, or "preflight queue full" in place of a simulation. */
function rpcIsBusy({ result, error }: RpcAnswer<unknown>): boolean {
  if (error) return !RPC_REQUEST_ERRORS.has(error.code ?? 0);
  const said = (result as { error?: unknown } | null | undefined)?.error;
  return typeof said === "string" && /queue full/i.test(said);
}

async function rpcCall<T>(net: Net, method: string, params: unknown): Promise<T> {
  const init = { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) };
  const { status, body } = await request<RpcAnswer<T>>(net, net.rpcs, "", init, rpcIsBusy);
  if (!body) throw new Error(`rpc ${method}: HTTP ${status}`);
  if (body.error) throw new Error(`rpc ${method}: ${body.error.message ?? JSON.stringify(body.error)}`);
  return body.result as T;
}

const horizonGet = <T>(net: Net, path: string) => request<T>(net, [net.cfg.horizonUrl], path, { headers: { Accept: "application/json" } });

/**
 * Simulate a transaction; `instructionLeeway` asks for that many instructions on top of the count (the RPC's
 * default is 4%). Its events come back undecoded, and the ledger changes it lists are dropped: one in a format
 * newer than the SDK would make the rest unreadable (Aquarius's testnet pools, which run another contract's
 * code by reference, are one).
 */
async function simulate(net: Net, tx: StellarSdk.Transaction, instructionLeeway = 0): Promise<{ sim: StellarSdk.rpc.Api.SimulateTransactionResponse; events: string[] }> {
  const params = instructionLeeway ? { transaction: tx.toXDR(), resourceConfig: { instructionLeeway } } : { transaction: tx.toXDR() };
  const response = await rpcCall<StellarSdk.rpc.Api.RawSimulateTransactionResponse>(net, "simulateTransaction", params);
  return { sim: StellarSdk.rpc.parseRawSimulation({ ...response, events: [], stateChanges: undefined }), events: response.events ?? [] };
}

/** How a simulation lists an event (those of calls that were undone too, marked as such), and how a transaction does. */
const simulatedEvent = (b64: string) => {
  const listed = StellarSdk.xdr.DiagnosticEvent.fromXDR(b64, "base64");
  return listed.inSuccessfulContractCall() ? listed.event() : null;
};
const recordedEvent = (b64: string) => StellarSdk.xdr.ContractEvent.fromXDR(b64, "base64");

/**
 * What `account` received of `token` in a contract call, by the asset contract's own transfer events: the
 * network writes those, while a router's return value is only its word.
 */
function receivedIn(events: string[], read: (b64: string) => StellarSdk.xdr.ContractEvent | null, token: string, account: string): bigint {
  let sum = 0n;
  for (const b64 of events) {
    try {
      const event = read(b64);
      const by = event?.contractId();
      if (!event || !by || StellarSdk.Address.fromScAddress(StellarSdk.xdr.ScAddress.scAddressTypeContract(by)).toString() !== token) continue;
      const said = event.body().v0();
      const [what, , to] = said.topics().map((topic) => StellarSdk.scValToNative(topic) as unknown);
      if (what === "transfer" && to === account) sum += BigInt(StellarSdk.scValToNative(said.data()) as bigint);
    } catch {
      // Another contract's, in a format newer than the SDK: the asset contracts' haven't changed.
    }
  }
  return sum;
}

/** A Soroban call's return value, from its transaction meta. */
export function returnValueOf(metaXdr: string | undefined): StellarSdk.xdr.ScVal | undefined {
  if (!metaXdr) return undefined;
  try {
    const meta = StellarSdk.xdr.TransactionMeta.fromXDR(metaXdr, "base64");
    const soroban = meta.switch() === 4 ? meta.v4().sorobanMeta() : meta.switch() === 3 ? meta.v3().sorobanMeta() : null;
    return soroban?.returnValue() ?? undefined;
  } catch {
    return undefined;
  }
}

/**
 * Our own transaction's result, and what we were charged for it. Anyone may wrap a signed transaction in
 * one of theirs that pays its fee (it happened once in the bot's first 748): the result is then that
 * one's, with ours inside, and we are charged nothing.
 */
function ownResult(result: StellarSdk.xdr.TransactionResult) {
  const outer = result.result();
  if (/^txFeeBumpInner/.test(outer.switch().name)) return { own: outer.innerResultPair().result().result(), fee: 0n };
  return { own: outer, fee: BigInt(result.feeCharged().toString()) };
}

/** What a successful path payment delivered, from its result. */
export function pathPaymentReceived(result: StellarSdk.xdr.TransactionResult | undefined): bigint | null {
  try {
    const op = ownResult(result!).own.results()[0].tr();
    return BigInt(op.pathPaymentStrictSendResult().success().last().amount().toString());
  } catch {
    return null;
  }
}

interface VaultView {
  ledger: number;
  pools: Pool[];
}

const txOptions = (net: Net, bid: bigint, validFor: number) => ({
  fee: bid.toString(),
  networkPassphrase: net.cfg.networkPassphrase,
  timebounds: { minTime: 0, maxTime: Math.floor(net.io.now() / 1000) + validFor },
});

async function readVault(net: Net): Promise<VaultView> {
  const tx = new StellarSdk.TransactionBuilder(new StellarSdk.Account(net.cfg.address, "0"), txOptions(net, USUAL_CLASSIC, 30))
    .addOperation(new StellarSdk.Contract(net.cfg.vault).call("pools"))
    .build();
  const { sim } = await simulate(net, tx);
  if (!StellarSdk.rpc.Api.isSimulationSuccess(sim) || !sim.result) {
    throw new Error(`reading pools failed: ${"error" in sim ? sim.error.split("\n")[0] : "no result"}`);
  }
  const states = (StellarSdk.scValToNative(sim.result.retval) as Record<string, unknown>[]).map((p) => ({
    asset: String(p.asset),
    hitz: BigInt(p.hitz as bigint),
    reserve: BigInt(p.reserve as bigint),
    deviation: BigInt(p.deviation as bigint),
    dislocation: BigInt(p.dislocation as bigint),
    fee: BigInt(p.fee as bigint),
  }));
  // The view's deviations are already brought to this ledger: quote at the same instant.
  return { ledger: sim.latestLedger, pools: poolsFromStates(states, 0n) };
}

interface AccountView {
  /** XLM the bot can spend: balance minus reserve, liabilities and the fee buffer. */
  xlm: bigint;
  /** null without a USDC trustline. */
  usdc: bigint | null;
  sequence: bigint;
}

async function readAccount(net: Net): Promise<AccountView> {
  const { cfg } = net;
  const { status, body: acct } = await horizonGet<{
    sequence: string;
    subentry_count: number;
    num_sponsoring?: number;
    num_sponsored?: number;
    balances: { asset_type: string; asset_code?: string; asset_issuer?: string; balance: string; selling_liabilities?: string }[];
  }>(net, `/accounts/${cfg.address}`);
  if (status === 404) throw new Error(`account ${cfg.address} doesn't exist`);
  if (!acct) throw new Error(`horizon ${status} reading the account`);
  const native = acct.balances.find((b) => b.asset_type === "native");
  const entries = 2n + BigInt(acct.subentry_count) + BigInt(acct.num_sponsoring ?? 0) - BigInt(acct.num_sponsored ?? 0);
  const xlm = native ? raw(native.balance) - entries * BASE_RESERVE - raw(native.selling_liabilities ?? "0") - fromXlm(cfg.feeBufferXlm) : 0n;
  const usdcLine = acct.balances.find((b) => b.asset_code === "USDC" && b.asset_issuer === cfg.usdcIssuer);
  return {
    xlm: xlm > 0n ? xlm : 0n,
    usdc: usdcLine ? raw(usdcLine.balance) - raw(usdcLine.selling_liabilities ?? "0") : null,
    sequence: BigInt(acct.sequence),
  };
}

const horizonAsset = (prefix: string, a: StellarSdk.Asset) =>
  a.isNative()
    ? `${prefix}_asset_type=native`
    : `${prefix}_asset_type=credit_alphanum4&${prefix}_asset_code=${a.getCode()}&${prefix}_asset_issuer=${a.getIssuer()}`;

/**
 * The SDEX's own XLM/USDC offers. Horizon's path finder is left out on purpose: the better prices it
 * finds through a third asset mostly weren't there when the leg landed (11 of 47 such legs failed,
 * against 3 of 261 direct ones, and the rest got no better price), and it lists five routes at most, so
 * they can crowd the direct one out.
 */
async function readBook(net: Net): Promise<OrderBook> {
  const { status, body } = await horizonGet<{ bids: OfferAnswer; asks: OfferAnswer }>(
    net,
    `/order_book?${horizonAsset("selling", net.asset.XLM)}&${horizonAsset("buying", net.asset.USDC)}&limit=${BOOK_DEPTH}`
  );
  if (!body) throw new Error(`horizon ${status} reading the SDEX's order book`);
  return bookOf(body);
}

// ─── Transactions ────────────────────────────────────────────────────────────

/** The account as it will stand `ahead` transactions from now: each of a run's transactions takes its own number. */
const accountAt = (net: Net, account: AccountView, ahead: bigint) => new StellarSdk.Account(net.cfg.address, (account.sequence + ahead).toString());

function resultCode(result: StellarSdk.xdr.TransactionResult | undefined): string {
  if (!result) return "unknown";
  try {
    const { own } = ownResult(result);
    const code: string = own.switch().name;
    if (code !== "txFailed") return code;
    const op = own.results()[0];
    return `${code} (${op.switch().name === "opInner" ? op.tr().value().switch().name : op.switch().name})`;
  } catch {
    return "unknown";
  }
}

interface Sent extends Leg {
  returnValue?: StellarSdk.xdr.ScVal;
  result?: StellarSdk.xdr.TransactionResult;
  /** The events of the contracts it ran, undecoded; absent when the RPC didn't list them. */
  events?: string[];
}

function txResult(b64: string | undefined): StellarSdk.xdr.TransactionResult | undefined {
  try {
    return b64 ? StellarSdk.xdr.TransactionResult.fromXDR(b64, "base64") : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Send a signed transaction and follow it to a final answer: it succeeded, it
 * failed, it was refused, or its validity ran out with the ledger past it, so
 * it can never be included. A send that errors is followed too (it may have
 * gone through). UNKNOWN only when the RPC never answers.
 *
 * "Try again later" and a refused sequence number are sent again a few times:
 * the RPC is several nodes, and one that is a ledger behind doesn't know yet
 * that the run's previous transaction has landed. A sequence number still
 * refused after that, or a validity that has run out, can also mean that this
 * transaction landed on an earlier send whose answer was lost: look first.
 */
async function submit(net: Net, tx: StellarSdk.Transaction): Promise<Sent> {
  const hash = tx.hash().toString("hex");
  const validUntil = Number(tx.timeBounds?.maxTime ?? 0);
  let sendError: string | undefined;
  let refused = "tryAgainLater";
  let accepted = false;
  const landed = async () => {
    const seen = await rpcCall<{ status: string }>(net, "getTransaction", { hash }).catch(() => null);
    return seen !== null && seen.status !== "NOT_FOUND";
  };
  for (let attempt = 0; attempt < SEND_ATTEMPTS && !accepted && !sendError; attempt++) {
    if (attempt > 0) await net.io.sleep(POLL_MS);
    try {
      const sent = await rpcCall<{ status: string; errorResultXdr?: string }>(net, "sendTransaction", { transaction: tx.toXDR() });
      if (sent.status === "ERROR") {
        refused = resultCode(txResult(sent.errorResultXdr));
        if (refused === "txTooLate") break;
        if (refused !== "txBadSeq") return { hash, status: "REJECTED", code: refused };
      } else if (sent.status === "TRY_AGAIN_LATER") {
        refused = "tryAgainLater";
      } else {
        accepted = true;
      }
    } catch (err) {
      sendError = messageOf(err);
    }
  }
  if (!accepted && !sendError && !(await landed())) return { hash, status: "REJECTED", code: refused };
  for (;;) {
    await net.io.sleep(POLL_MS);
    let res: { status: string; resultXdr?: string; resultMetaXdr?: string; events?: { contractEventsXdr?: string[][] }; latestLedgerCloseTime?: string | number } | null = null;
    try {
      res = await rpcCall(net, "getTransaction", { hash });
    } catch {
      res = null;
    }
    if (res && res.status !== "NOT_FOUND") {
      const result = txResult(res.resultXdr);
      const feeXlm = result ? fmt(ownResult(result).fee) : undefined;
      if (res.status === "SUCCESS") return { hash, status: "SUCCESS", feeXlm, returnValue: returnValueOf(res.resultMetaXdr), result, events: res.events?.contractEventsXdr?.flat() };
      return { hash, status: "FAILED", code: resultCode(result), feeXlm };
    }
    if (res && Number(res.latestLedgerCloseTime) > validUntil + EXPIRY_GRACE_S) return { hash, status: "EXPIRED", code: sendError };
    if (net.io.now() / 1000 > validUntil + GIVE_UP_AFTER_S) return { hash, status: "UNKNOWN", code: sendError ?? "the RPC gave no answer" };
  }
}

/** The inclusion bid of a leg: `share` of what the trade earns, within the least and the most. */
const bidFor = (earnsXlm: number, share: number, least: bigint) => minBig(MOST_BID, maxBig(least, BigInt(Math.floor(earnsXlm * share * 1e7))));

/** What a run has been charged in fees so far, failed transactions' among them. */
const feesPaid = ({ setupLeg, hedgeLeg, vaultFirstTry, vaultLeg }: ArbReport) =>
  [setupLeg, hedgeLeg, vaultFirstTry, vaultLeg].reduce((sum, leg) => sum + (leg?.feeXlm ? raw(leg.feeXlm) : 0n), 0n);

const legOf = ({ returnValue: _r, result: _x, events: _e, ...leg }: Sent): Leg => leg;
const outcome = (leg: Leg) => `${leg.status.toLowerCase()}${leg.code ? `: ${leg.code}` : ""}`;

/** An SDEX conversion back to ourselves, straight from one asset to the other: path payment strict send. */
function sdexTx(net: Net, source: StellarSdk.Account, sell: Side, amount: bigint, minOut: bigint, bid: bigint): StellarSdk.Transaction {
  return new StellarSdk.TransactionBuilder(source, txOptions(net, bid, HEDGE_VALID_S))
    .addOperation(
      StellarSdk.Operation.pathPaymentStrictSend({
        sendAsset: net.asset[sell],
        sendAmount: fmt(amount),
        destination: net.cfg.address,
        destAsset: net.asset[other(sell)],
        destMin: fmt(minOut),
        path: [],
      })
    )
    .build();
}

/** The market leg for one size, ready to be given its minimum and signed. */
interface MarketLeg {
  venue: Venue;
  /** What it should return: the order book's figure on the SDEX, the simulation's through a router. */
  out: bigint;
  /** What it costs in network fees when the network isn't busy, in stroops. */
  fee: bigint;
  /** The least it bids to get into a ledger, in stroops. */
  leastBid: bigint;
  /** The transaction: it returns at least `minOut`, or fails. */
  tx: (minOut: bigint, bid: bigint) => StellarSdk.Transaction;
  /** What it delivered, once it went through. Null when that can't be read. */
  delivered: (sent: Sent) => bigint | null;
}

/** The market leg on the SDEX. Null when its offers hold less than that. */
function sdexLeg(net: Net, account: AccountView, sdex: Market, sell: Side, amount: bigint): MarketLeg | null {
  const out = sdex.pays?.(sell, amount) ?? 0n;
  if (out <= 0n) return null;
  return {
    venue: "sdex",
    out,
    fee: USUAL_CLASSIC,
    leastBid: CLASSIC_BID,
    tx: (minOut, bid) => sdexTx(net, accountAt(net, account, 0n), sell, amount, minOut, bid),
    delivered: (sent) => pathPaymentReceived(sent.result),
  };
}

/** A swap of `amountIn` of `tokenIn` through a router, for at least `minOut`. */
interface RouterSwap {
  router: string;
  user: string;
  tokenIn: string;
  amountIn: bigint;
  minOut: bigint;
}

const address = (id: string) => StellarSdk.Address.fromString(id).toScVal();
const i128 = (v: bigint) => StellarSdk.nativeToScVal(v, { type: "i128" });
const u128 = (v: bigint) => StellarSdk.nativeToScVal(v, { type: "u128" });

/**
 * The call of a swap to its router. Its authorization is written here, not taken from a simulation: this one
 * call, and in it one transfer, of the amount sold, to the router. The network refuses the call if it tries
 * to move anything else.
 */
function routerCall({ router, user, tokenIn, amountIn }: RouterSwap, functionName: string, args: StellarSdk.xdr.ScVal[]): StellarSdk.xdr.Operation {
  const { xdr } = StellarSdk;
  const call = (contract: string, name: string, params: StellarSdk.xdr.ScVal[]) =>
    new xdr.InvokeContractArgs({ contractAddress: StellarSdk.Address.fromString(contract).toScAddress(), functionName: name, args: params });
  const allow = (contractFn: StellarSdk.xdr.InvokeContractArgs, subInvocations: StellarSdk.xdr.SorobanAuthorizedInvocation[]) =>
    new xdr.SorobanAuthorizedInvocation({ function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(contractFn), subInvocations });
  const swap = call(router, functionName, args);
  const transfer = call(tokenIn, "transfer", [address(user), address(router), i128(amountIn)]);
  const auth = new xdr.SorobanAuthorizationEntry({
    credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(),
    rootInvocation: allow(swap, [allow(transfer, [])]),
  });
  return StellarSdk.Operation.invokeHostFunction({ func: xdr.HostFunction.hostFunctionTypeInvokeContract(swap), auth: [auth] });
}

/** A swap through Aquarius's router: swap_chained(user, route, token_in, amount_in, min_out). */
export function aquariusSwap(swap: RouterSwap & { chain: StellarSdk.xdr.ScVal }): StellarSdk.xdr.Operation {
  return routerCall(swap, "swap_chained", [address(swap.user), swap.chain, address(swap.tokenIn), u128(swap.amountIn), u128(swap.minOut)]);
}

/**
 * A swap through XOXNO's router: execute_strategy(user, amount_in, route). The route is a small program: the
 * amounts and the tokens it uses, and its steps, headed by its version, the tokens it sells and pays and which
 * of the amounts is the least it may pay. That one becomes the bot's own, added at the end.
 */
export function xoxnoSwap(swap: RouterSwap & { route: string; tokenOut: string }): StellarSdk.xdr.Operation {
  const { xdr } = StellarSdk;
  const route = xdr.ScVal.fromXDR(swap.route, "base64");
  const { amounts, assets, ops } = Object.fromEntries((route.map() ?? []).map((entry) => [entry.key().sym().toString(), entry.val()]));
  const [numbers, header] = [amounts.vec() ?? [], ops.bytes()];
  if (header[0] !== 1 || numbers.length >= XOXNO_AMOUNTS) throw new Error("its route is in a form the bot doesn't know");
  if (StellarSdk.scValToNative((assets.vec() ?? [])[header[2]]) !== swap.tokenOut) throw new Error("its route ends in another token");
  header[3] = numbers.push(i128(swap.minOut)) - 1;
  return routerCall(swap, "execute_strategy", [address(swap.user), i128(swap.amountIn), xdr.ScVal.scvBytes(route.toXDR())]);
}

/** A way through a router's pools for one size: what its finder says it pays, and the swap, given the least it may pay. */
interface Route {
  out: bigint;
  swap: (minOut: bigint) => StellarSdk.xdr.Operation;
}

/** Each router's own best route for `amount` of `sell`, as its finder gives it. They throw without one. */
const findRoute: Record<Router, (net: Net, config: RouterConfig, sell: Side, amount: bigint) => Promise<Route>> = {
  async aquarius(net, { api, router }, sell, amount) {
    const [tokenIn, tokenOut] = [net.sac[sell], net.sac[other(sell)]];
    const { status, body } = await askOne<{ success: boolean; swap_chain_xdr: string; amount: number }>(
      net,
      `${api}/find-path/`,
      { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token_in_address: tokenIn, token_out_address: tokenOut, amount: amount.toString() }) },
      ROUTER_WITHIN_MS
    );
    if (!body) throw new Error(`HTTP ${status}`);
    if (!body.success) throw new Error(`no route for ${fmt(amount)} ${sell}`);
    const chain = StellarSdk.xdr.ScVal.fromXDR(body.swap_chain_xdr, "base64");
    // Each hop is [the pool's tokens, the pool, the token it pays]; the minimum counts units of the last one.
    const hops = StellarSdk.scValToNative(chain) as [string[], unknown, string][];
    if (hops[hops.length - 1]?.[2] !== tokenOut) throw new Error("its route ends in another token");
    return { out: BigInt(body.amount), swap: (minOut) => aquariusSwap({ router, user: net.cfg.address, chain, tokenIn, amountIn: amount, minOut }) };
  },

  async xoxno(net, { api, router }, sell, amount) {
    const [tokenIn, tokenOut] = [net.sac[sell], net.sac[other(sell)]];
    // Soroban's exchanges only. Without a slippage it answers with a price and no route.
    const query = new URLSearchParams({ from: tokenIn, to: tokenOut, amount_in: amount.toString(), platform: "aggregator", slippage: (Number(HEDGE_SLIPPAGE_BPS) / 10_000).toString(), max_splits: XOXNO_SPLITS.toString() });
    const { status, body } = await askOne<{ amountOut: string; routeXdr: string }>(net, `${api}/quote?${query}`, { headers: { Accept: "application/json" } }, ROUTER_WITHIN_MS);
    if (!body) throw new Error(`HTTP ${status}`);
    return { out: BigInt(body.amountOut), swap: (minOut) => xoxnoSwap({ router, user: net.cfg.address, route: body.routeXdr, tokenIn, tokenOut, amountIn: amount, minOut }) };
  },
};

/**
 * The pools behind a router as a market, for sizing a trade: their prices at the reference sizes, less what a
 * swap there costs in fees. Null, with a note in the report, when it gives none: the run goes on with the others.
 */
async function readRouter(net: Net, venue: Router, report: ArbReport): Promise<Market | null> {
  const config = net.cfg[venue];
  if (!config) return null;
  try {
    const [forXlm, forUsdc] = await Promise.all([findRoute[venue](net, config, "XLM", REF_IN.XLM), findRoute[venue](net, config, "USDC", REF_IN.USDC)]);
    const bid = Number(forXlm.out) / Number(REF_IN.XLM);
    const ask = Number(REF_IN.USDC) / Number(forUsdc.out);
    report[venue] = { bid: Number(bid.toPrecision(7)), ask: Number(ask.toPrecision(7)) };
    const fee = Number(fromXlm(ROUTER_FEE_XLM[venue]));
    return { bid, ask, pays: (sell, amount) => BigInt(Math.floor(sell === "XLM" ? (Number(amount) - fee) * bid : Number(amount) / ask - fee)) };
  } catch (err) {
    report[venue] = { note: messageOf(err) };
    return null;
  }
}

/** The market leg through a router: the route it finds for that size, simulated. Throws when it can't be done. */
async function routerLeg(net: Net, account: AccountView, venue: Router, sell: Side, amount: bigint): Promise<MarketLeg> {
  const [token, me] = [net.sac[other(sell)], net.cfg.address];
  const { swap } = await findRoute[venue](net, net.cfg[venue]!, sell, amount);
  const build = (minOut: bigint, bid: bigint) => new StellarSdk.TransactionBuilder(accountAt(net, account, 0n), txOptions(net, bid, HEDGE_VALID_S)).addOperation(swap(minOut)).build();
  const { sim, events } = await simulate(net, build(1n, SOROBAN_BID), ROUTER_LEEWAY);
  if (StellarSdk.rpc.Api.isSimulationError(sim)) throw new Error(`its swap fails: ${sim.error.split("\n")[0]}`);
  if (StellarSdk.rpc.Api.isSimulationRestore(sim) || !StellarSdk.rpc.Api.isSimulationSuccess(sim)) throw new Error("its swap can't be simulated");
  return {
    venue,
    out: receivedIn(events, simulatedEvent, token, me),
    fee: BigInt(sim.minResourceFee) + USUAL_SOROBAN,
    leastBid: SOROBAN_BID,
    tx: (minOut, bid) => StellarSdk.rpc.assembleTransaction(build(minOut, bid), sim).build(),
    delivered: (sent) => (sent.events ? receivedIn(sent.events, recordedEvent, token, me) : null),
  };
}

/** The markets a run can trade in. */
type Markets = { sdex: Market } & Record<Router, Market | null>;

/**
 * The market leg that brings back the most for `amount` of `sell`, after its network fee. A router is asked
 * for a route only when its prices say it would beat the SDEX, and what it pays is what the simulation of that
 * route pays. Null when the SDEX holds less than that and no router can do it either.
 */
async function bestLeg(net: Net, account: AccountView, markets: Markets, sell: Side, amount: bigint, report: ArbReport): Promise<MarketLeg | null> {
  let best = sdexLeg(net, account, markets.sdex, sell, amount);
  const toBeat = best?.out ?? 0n;
  const note = (venue: Router, text: string) => {
    report[venue] = { ...report[venue], note: text };
  };
  const legs = await Promise.all(
    ROUTERS.filter((venue) => (markets[venue]?.pays?.(sell, amount) ?? 0n) > toBeat).map((venue) =>
      routerLeg(net, account, venue, sell, amount).catch((err) => {
        note(venue, messageOf(err));
        return null;
      })
    )
  );
  // Fees are paid in XLM: counted in the asset the leg pays.
  const afterFee = ({ out, fee }: MarketLeg) => out - (sell === "XLM" ? BigInt(Math.ceil(Number(fee) * markets.sdex.bid)) : fee);
  for (const leg of legs) if (leg && (!best || afterFee(leg) > afterFee(best))) best = leg;
  for (const leg of legs) {
    if (leg && best && leg !== best) note(leg.venue as Router, `its route pays ${fmt(leg.out)} ${other(sell)}, less after its fee than ${NAMES[best.venue]}'s ${fmt(best.out)}`);
  }
  return best;
}

function amountOf(value: StellarSdk.xdr.ScVal | undefined): bigint | null {
  try {
    return value ? BigInt(StellarSdk.scValToNative(value) as bigint) : null;
  } catch {
    return null;
  }
}

/** The vault leg, simulated and ready to be given its bid. */
interface VaultLeg {
  simulatedOut: bigint;
  resourceFee: bigint;
  tx: (bid: bigint) => StellarSdk.Transaction;
}

/** The vault leg, `ahead` transactions from now: swap(bot, bot, in, out, amount, minOut). Null when the vault has moved under the minimum. */
async function vaultLegFor(net: Net, account: AccountView, ahead: bigint, sell: Side, amountIn: bigint, minOut: bigint): Promise<VaultLeg | null> {
  const me = address(net.cfg.address);
  const swap = new StellarSdk.Contract(net.cfg.vault).call("swap", me, me, address(net.sac[sell]), address(net.sac[other(sell)]), i128(amountIn), i128(minOut));
  // Valid from now on, whenever the bid is set.
  const options = txOptions(net, SOROBAN_BID, VAULT_VALID_S);
  const build = (bid: bigint) => new StellarSdk.TransactionBuilder(accountAt(net, account, ahead), { ...options, fee: bid.toString() }).addOperation(swap).build();
  const { sim } = await simulate(net, build(SOROBAN_BID), INSTRUCTION_LEEWAY);
  if (StellarSdk.rpc.Api.isSimulationError(sim)) {
    const first = sim.error.split("\n")[0];
    // Error::Slippage: someone traded between reading the pools and simulating.
    if (/Error\(Contract, #3\)/.test(first)) return null;
    throw new Error(`vault swap simulation failed: ${first}`);
  }
  if (StellarSdk.rpc.Api.isSimulationRestore(sim)) throw new Error("the vault's contract data is archived; restore it first");
  if (!StellarSdk.rpc.Api.isSimulationSuccess(sim) || !sim.result) throw new Error("vault swap simulation returned nothing");
  return {
    tx: (bid) => StellarSdk.rpc.assembleTransaction(build(bid), sim).build(),
    simulatedOut: BigInt(StellarSdk.scValToNative(sim.result.retval) as bigint),
    resourceFee: BigInt(sim.minResourceFee),
  };
}

// ─── One run ─────────────────────────────────────────────────────────────────

export async function runOnce(cfg: ArbConfig): Promise<ArbReport> {
  const net = netOf(cfg);
  const report: ArbReport = { at: new Date(net.io.now()).toISOString(), mode: cfg.live ? "live" : "dry-run", address: cfg.address, action: "none" };
  try {
    if (cfg.live && (!cfg.keypair || cfg.keypair.publicKey() !== cfg.address)) {
      throw new Error("live mode needs the bot account's own key");
    }
    const [vault, account, book, aquarius, xoxno] = await Promise.all([readVault(net), readAccount(net), readBook(net), readRouter(net, "aquarius", report), readRouter(net, "xoxno", report)]);
    const market = marketOf(book);
    if (!market) throw new Error("the SDEX has no XLM/USDC offers on one side");
    const markets: Markets = { sdex: market, aquarius, xoxno };
    const xlmPool = vault.pools.find((p) => p.asset === net.sac.XLM);
    const usdcPool = vault.pools.find((p) => p.asset === net.sac.USDC);
    if (!xlmPool || !usdcPool) throw new Error("the vault doesn't list both XLM and USDC");
    const vaultRate = Number(usdcPool.reserve) / Number(usdcPool.hitz) / (Number(xlmPool.reserve) / Number(xlmPool.hitz));
    Object.assign(report, {
      ledger: vault.ledger,
      balances: { xlm: fmt(account.xlm), usdc: account.usdc === null ? null : fmt(account.usdc) },
      market: { bid: Number(market.bid.toPrecision(7)), ask: Number(market.ask.toPrecision(7)) },
      vaultRate: Number(vaultRate.toPrecision(7)),
      gapPct: Number(((vaultRate / ((market.bid + market.ask) / 2) - 1) * 100).toFixed(3)),
    });

    if (account.usdc === null) {
      if (!cfg.live) {
        report.action = "skip";
        report.reason = "the bot account has no USDC trustline (a live run adds it)";
        return report;
      }
      const tx = new StellarSdk.TransactionBuilder(accountAt(net, account, 0n), txOptions(net, CLASSIC_BID, HEDGE_VALID_S))
        .addOperation(StellarSdk.Operation.changeTrust({ asset: net.asset.USDC }))
        .build();
      tx.sign(cfg.keypair!);
      report.setupLeg = legOf(await submit(net, tx));
      if (report.setupLeg.status === "SUCCESS") {
        report.action = "setup";
        report.reason = "added the USDC trustline";
      } else {
        report.action = "error";
        report.error = `adding the USDC trustline ${outcome(report.setupLeg)}`;
      }
      return report;
    }

    // The trade each market calls for, sized in both directions; the one that should earn the most.
    const balances = { xlm: account.xlm, usdc: account.usdc };
    const best = (at: Market | null, funds = balances) =>
      at && planTrade({ pools: vault.pools, now: 0n, hitz: cfg.hitz, sac: net.sac, market: at, maxTradeXlm: cfg.maxTradeXlm, balances: funds });
    const onSdex = best(market);
    let plan = onSdex;
    let sizedFor: Venue = "sdex";
    for (const venue of ROUTERS) {
      const its = best(markets[venue]);
      if (its && its.profitXlm > (plan?.profitXlm ?? 0)) [plan, sizedFor] = [its, venue];
    }
    const floorOf = (p: TradePlan) => floorXlm(p, cfg);
    const underFloor = (profitXlm: number, p: TradePlan) => `the best round trip would earn ${profitXlm.toFixed(4)} XLM after fees, under the floor of ${floorOf(p).toFixed(4)}`;
    if (!plan) {
      const ample = { xlm: 1n << 62n, usdc: 1n << 62n };
      report.reason = [market, aquarius, xoxno].some((at) => best(at, ample)) ? "the account can't fund a round trip at this gap" : "the vault is in line with the market";
      return await maybeRebalance(net, account, markets, report);
    }
    if (plan.profitXlm - FEE_ESTIMATE_XLM < floorOf(plan)) {
      report.reason = underFloor(plan.profitXlm - FEE_ESTIMATE_XLM, plan);
      return await maybeRebalance(net, account, markets, report);
    }

    // Where the asset is bought back. If no router holds to its price, the trade is the SDEX's own.
    let leg = await bestLeg(net, account, markets, plan.buy, plan.hedgeIn, report);
    if ((!leg || leg.venue === "sdex") && sizedFor !== "sdex") {
      plan = onSdex;
      leg = plan && sdexLeg(net, account, market, plan.buy, plan.hedgeIn);
    }
    if (!plan || !leg) {
      report.reason = `a trade was worth it only at ${NAMES[sizedFor]}'s price, and no route held to it`;
      return report;
    }

    // The vault leg is simulated before anything is sent.
    let vaultLeg = await vaultLegFor(net, account, 1n, plan.sell, plan.amountIn, plan.hedgeIn);
    if (!vaultLeg) {
      report.reason = "the vault moved while the trade was being planned";
      return report;
    }
    const xlmPerSold = plan.sell === "XLM" ? 1 : 1 / market.ask;
    const xlmPerBought = plan.sell === "XLM" ? 1 / market.ask : 1;
    const { amountIn, hedgeIn } = plan;
    /** What the two legs bring in when they return this much, in XLM, before fees. */
    const earned = (boughtBack: bigint, paid: bigint) => toNum(boughtBack - amountIn) * xlmPerSold + toNum(paid - hedgeIn) * xlmPerBought;
    const feeStroops = vaultLeg.resourceFee + USUAL_SOROBAN + leg.fee;
    const feeXlm = toNum(feeStroops);
    const profitXlm = earned(leg.out, vaultLeg.simulatedOut) - feeXlm;
    if (profitXlm < floorOf(plan)) {
      report.reason = underFloor(profitXlm, plan);
      return report;
    }
    // The market leg must return what the vault leg sells plus the fees, its whole bid among them,
    // whatever the market does meanwhile.
    const bid = bidFor(profitXlm, MARKET_BID_SHARE, leg.leastBid);
    const atMost = feeStroops - (leg.venue === "sdex" ? USUAL_CLASSIC : USUAL_SOROBAN) + bid;
    const feeInSold = plan.sell === "XLM" ? atMost : BigInt(Math.ceil(Number(atMost) * market.bid));
    const hedgeMin = maxBig((leg.out * (10_000n - HEDGE_SLIPPAGE_BPS)) / 10_000n, plan.amountIn + feeInSold);
    const hedge = leg.tx(hedgeMin, bid);
    report.venue = leg.venue;
    report.plan = {
      sell: plan.sell,
      buy: plan.buy,
      amountIn: fmt(plan.amountIn),
      vaultOut: fmt(vaultLeg.simulatedOut),
      hedgeIn: fmt(plan.hedgeIn),
      hedgeOut: fmt(leg.out),
      hedgeMin: fmt(hedgeMin),
      ...(leg.venue !== "sdex" && { sdexOut: fmt(market.pays?.(plan.buy, plan.hedgeIn) ?? 0n) }),
      profit: fmt(leg.out - plan.amountIn),
      profitXlm: Number(profitXlm.toFixed(7)),
      feeXlm,
    };
    if (!cfg.live) {
      report.action = "would-trade";
      return report;
    }
    hedge.sign(cfg.keypair!);

    // Leg 1: buy the asset back on the market. If this doesn't go through, nothing has happened.
    const leg1 = await submit(net, hedge);
    report.hedgeLeg = legOf(leg1);
    if (leg1.status === "UNKNOWN") {
      report.action = "error";
      report.error = `the buy-back's outcome is unknown (${leg1.code}); the vault leg was not sent`;
      return report;
    }
    if (leg1.status !== "SUCCESS") {
      report.action = "missed";
      report.reason = `the buy-back on ${NAMES[leg.venue]} ${outcome(leg1)}; nothing reached the vault`;
      return report;
    }
    // At least hedgeMin, by the network's own check or the router's, if the result can't be read.
    const boughtBack = leg.delivered(leg1) ?? hedgeMin;
    report.hedgeLeg.received = fmt(boughtBack);

    // Leg 2: the vault, which must pay back at least what leg 1 spent. Its bid is a share of what is
    // left to earn, now that leg 1's price and fee are known.
    const sendVaultLeg = async ({ tx, simulatedOut, resourceFee }: VaultLeg) => {
      const signed = tx(bidFor(earned(boughtBack, simulatedOut) - toNum(feesPaid(report) + resourceFee), VAULT_BID_SHARE, SOROBAN_BID));
      signed.sign(cfg.keypair!);
      const sent = await submit(net, signed);
      report.vaultLeg = legOf(sent);
      return sent;
    };
    let leg2 = await sendVaultLeg(vaultLeg);
    // A vault leg that can't have landed (it expired, was refused as too late, or failed on chain) is
    // simulated again and sent once more, with the same minimum: the market leg's asset is already in
    // the account. Never after an unknown outcome: the first may still land, and a second try would
    // sell the asset twice. Nor when the vault now pays under the minimum: the simulation says so.
    if (leg2.status === "EXPIRED" || leg2.status === "FAILED" || (leg2.status === "REJECTED" && leg2.code === "txTooLate")) {
      // A failed try used its sequence number; one that never landed didn't.
      const again = await vaultLegFor(net, account, leg2.status === "FAILED" ? 2n : 1n, plan.sell, amountIn, hedgeIn);
      if (again) {
        [report.vaultFirstTry, report.vaultLeg] = [report.vaultLeg, undefined];
        vaultLeg = again;
        leg2 = await sendVaultLeg(again);
      }
    }
    const firstTry = report.vaultFirstTry ? `the vault leg's first try ${outcome(report.vaultFirstTry)}` : "";
    if (leg2.status !== "SUCCESS") {
      report.action = "trade-incomplete";
      report.reason = `${firstTry ? `${firstTry}, its second ${outcome(leg2)}` : `the vault leg ${outcome(leg2)}`}; the buy-back stands as a plain conversion and the inventory rebalances later`;
      return report;
    }
    if (firstTry) report.reason = `${firstTry}; it went through on the second`;
    // The swap returns what it paid. If that can't be read, the simulation's figure stands: the leg
    // succeeded, so it paid at least hedgeIn either way.
    const paid = amountOf(leg2.returnValue) ?? vaultLeg.simulatedOut;
    report.vaultLeg = { ...legOf(leg2), received: fmt(paid) };
    report.action = "trade";
    report.profit = fmt(boughtBack - amountIn);
    report.profitXlm = Number((earned(boughtBack, paid) - toNum(feesPaid(report))).toFixed(7));
    return report;
  } catch (err) {
    // Anything unexpected after the buy-back landed still leaves the account one leg in.
    const oneLegIn = report.plan !== undefined && report.hedgeLeg?.status === "SUCCESS" && report.vaultLeg?.status !== "SUCCESS";
    report.action = oneLegIn ? "trade-incomplete" : "error";
    report.error = messageOf(err);
    return report;
  } finally {
    // A run that finished no trade cost what its transactions were charged.
    const fees = feesPaid(report);
    if (report.profitXlm === undefined && fees > 0n) report.profitXlm = -toNum(fees);
  }
}

/** With nothing to trade: if one side holds under a fifth of the inventory, convert back toward half and half. */
async function maybeRebalance(net: Net, account: AccountView, markets: Markets, report: ArbReport): Promise<ArbReport> {
  const market = markets.sdex;
  const move = planRebalance({ xlm: account.xlm, usdc: account.usdc ?? 0n }, market);
  if (!move) return report;
  const note = (text: string) => {
    report.reason = report.reason ? `${report.reason}; ${text}` : text;
  };
  const leg = await bestLeg(net, account, markets, move.sell, move.amount, report);
  // The SDEX's price for this direction, at the small reference size.
  const going = move.sell === "XLM" ? market.bid : 1 / market.ask;
  if (!leg || Number(leg.out) < Number(move.amount) * going * (1 - REBALANCE_MAX_COST)) {
    note(`not rebalancing ${fmt(move.amount)} ${move.sell}: the market ${leg ? "pays more than 1% under the going price at that size" : "holds less than that"}`);
    return report;
  }
  note(`rebalancing ${fmt(move.amount)} ${move.sell} to ${move.buy}`);
  report.venue = leg.venue;
  if (!net.cfg.live) return report;
  const least = (leg.out * 995n) / 1000n;
  const tx = leg.tx(least, leg.leastBid);
  tx.sign(net.cfg.keypair!);
  const sent = await submit(net, tx);
  report.hedgeLeg = legOf(sent);
  if (sent.status === "SUCCESS") {
    report.action = "rebalance";
    report.hedgeLeg.received = fmt(leg.delivered(sent) ?? least);
  } else {
    report.action = "error";
    report.error = `rebalance ${outcome(sent)}`;
  }
  return report;
}
