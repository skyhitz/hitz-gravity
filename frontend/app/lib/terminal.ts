/**
 * Client for the HITZ Terminal's API (/api/terminal/*, functions/_lib/terminal/routes.ts). Same-origin
 * fetches: the session cookie rides along; API keys are for other people's code, not this page.
 *
 * House style: no em-dashes.
 */

import { SITE_URL } from "./site.ts";
import type { Sent } from "./stellar.ts";
import { resultOf, type TxResult } from "./tx-errors.ts";

/** The page's words that a build script reads too (components/terminal/TerminalApp.tsx shows them). */
export const TERMINAL_HEADLINE = "HITZ Terminal: XLM's line of least resistance, with live market, leverage and on-chain flow data";
export const TERMINAL_INTRO =
  "Each day, five sources vote on which way XLM leans for the next 72 hours: the line of least resistance. See the call, what carries it, and how every call has turned out, misses included. Behind it: the Stellar DEX against Kraken and Coinbase, liquidations across every XLM perpetual, order books, labeled whale and exchange flows, SDF supply, and Stellar's own lending. Free an hour behind, and each call once its 72 hours are over. Paid plans are live, with alerts to your webhooks and, from Pro, an API.";

/** The Terminal's data API (functions/_lib/terminal/routes.ts). */
export const TERMINAL_API_URL = `${SITE_URL}/api/terminal`;

/** Routes relative to TERMINAL_API_URL, one per panel. */
export const TERMINAL_ENDPOINTS: [route: string, what: string][] = [
  ["GET /data/resistance", "The line of least resistance: the latest call, what carries it, the vote now (paid plans), and every call with its outcome and accuracy"],
  ["GET /data/overview", "The headline numbers"],
  ["GET /data/spreads?resolution=1m|5m|1h|1d", "Kraken and Coinbase against the Stellar DEX"],
  ["GET /data/liquidations?resolution=5m|1h|1d", "Longs and shorts liquidated, all XLM perpetuals"],
  ["GET /data/liquidation_feed?limit=100", "Each Bybit and OKX liquidation"],
  ["GET /data/leverage?resolution=5m|1h|1d", "Open interest, funding, accounts long"],
  ["GET /data/books?resolution=1m|5m|1h|1d", "Depth within 0.5, 1 and 2%, tilt"],
  ["GET /data/flows?from=2024-01-01", "Whale and exchange flows and reserves by day"],
  ["GET /data/transfers?min_xlm=10000000", "Labeled transfers, newest first"],
  ["GET /data/sdf?from=2024-01-01", "SDF's supply to exchanges and its pace"],
  ["GET /data/alerts", "Deposits, withdrawals, SDF, liquidation bursts, spread spikes, on-chain liquidations and large on-chain moves"],
  ["GET /data/labels", "The labeled wallet book (Institutional)"],
  ["GET /data/defi?from=2026-01-01", "The Stellar DeFi map: what each lender and DEX holds, and has lent out, by day (Blend since May 2024, the DEXs since Nov 29, 2026, the other lenders since Dec 23, 2026)"],
  ["GET /data/onchain_leverage?from=2024-05-01", "On-chain leverage by day since May 2024: debt backed by XLM, XLM borrowed, and the largest wallet's part, with perpetual open interest, what USDC costs and funding beside it, and the totals now"],
  ["GET /data/lending?resolution=1h|1d", "Every pool of Blend, BLNT, Templar and XOXNO, asset by asset: supplied, borrowed, share used and rates, with the pool's name, status and borrowers; pool= for one"],
  ["GET /data/activity?min_usd=10000", "Large deposits, withdrawals, loans and repayments at every lender, net by wallet and day"],
  ["GET /data/ladder?resolution=1h|1d", "On-chain debt by how far XLM must move to liquidate it"],
  ["GET /data/auctions?limit=100", "Each on-chain liquidation: what was sold, what it repaid, the discount and the time it took, with totals (buyers on Institutional)"],
  ["GET /data/borrowers", "Every borrower at every lender: collateral, debt, health and liquidation price; day=2026-01-01 for a past day, at Blend (Institutional)"],
  ["GET /data/catalysts?from=2026-01-01", "The XLM catalyst calendar: what is coming, and each announcement where it was published first"],
  ["GET /data/status", "When each dataset last updated"],
];

export const TERMINAL_CURL = `curl -H "Authorization: Bearer htz_YOUR_KEY" \\
  "${TERMINAL_API_URL}/data/spreads?resolution=1m&from=2026-11-13T00:00:00Z"`;

export type PlanId = "free" | "trader" | "pro" | "institutional";

export interface PublicPlan {
  id: PlanId;
  name: string;
  usd_per_30_days: number;
  usd_per_year: number;
  tagline: string;
  features: string[];
  delay_minutes: number;
  /** The line of least resistance: how many hours behind this plan sees each call (Free 72, paid 0). */
  call_delay_hours?: number;
  intraday_days: number | null;
  daily_days: number | null;
  finest_resolution: string;
  datasets: string[];
  api_keys: number;
  webhooks: number;
}

export interface Me {
  account: string | null;
  via: "key" | "wallet" | "email" | "none";
  plan: PlanId;
  plan_name: string;
  until: string | null;
  limits?: { api_keys: number; webhooks: number; requests_per_minute: number; requests_per_day: number };
  keys?: { prefix: string; label: string | null; created_at: string | null; last_used_at: string | null; revoked: boolean }[];
  webhooks?: { id: string; url: string; format: string; kinds: string[] | null; secret: string; failures: number; last_status: number | null; disabled: boolean }[];
  checkouts?: { id: string; plan: PlanId; periods: number; usd: number; asset: string; amount: string; status: string; created_at: string | null; tx_hash: string | null }[];
}

/** What the server says of a visitor who isn't signed in. */
export const NOBODY: Me = { account: null, via: "none", plan: "free", plan_name: "Free", until: null };

export interface Meta {
  plan: PlanId;
  dataset: string;
  delayed_by_minutes: number;
  from?: string;
  to?: string;
  resolution?: string;
  limited?: string[];
  as_of: string;
  license: string;
}

export type Result<T> = { ok: true; data: T; meta: Meta } | { ok: false; status: number; code: string; error: string; upgrade?: PlanId };

/** What the page says when the API is down: no answer at all, or one that isn't the API's JSON. */
export const UNREACHABLE = "The Terminal's server can't be reached right now. Try again in a minute.";

async function call<T>(path: string, init?: RequestInit): Promise<{ status: number; body: T & { error?: string; code?: string; upgrade?: PlanId } }> {
  let res: Response;
  try {
    res = await fetch(`/api/terminal${path}`, { credentials: "same-origin", ...init });
  } catch {
    throw new TerminalError(0, "unreachable", UNREACHABLE);
  }
  let body: unknown = {};
  try {
    body = await res.json();
  } catch {
    body = { error: UNREACHABLE, code: "bad_response" };
  }
  return { status: res.status, body: body as T & { error?: string; code?: string; upgrade?: PlanId } };
}

export class TerminalError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

async function post<T>(path: string, body: unknown, answerMs = 60_000): Promise<T> {
  const r = await call<T>(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(answerMs),
  });
  if (r.status >= 400) throw new TerminalError(r.status, r.body.code ?? "error", r.body.error ?? `HTTP ${r.status}`);
  return r.body;
}

export async function data<T>(dataset: string, params: Record<string, string | number | undefined> = {}): Promise<Result<T>> {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined) q.set(k, String(v));
  const r = await call<{ data: T; meta: Meta }>(`/data/${dataset}${q.size ? `?${q}` : ""}`);
  if (r.status >= 400) return { ok: false, status: r.status, code: r.body.code ?? "error", error: r.body.error ?? `HTTP ${r.status}`, upgrade: r.body.upgrade };
  // A success without the API's meta block came from something else (an error page, a proxy): treat it as down.
  if (!r.body.meta) return { ok: false, status: 502, code: "bad_response", error: UNREACHABLE };
  return { ok: true, data: r.body.data, meta: r.body.meta };
}

export const plans = async () => (await call<{ plans: PublicPlan[] }>("/plans")).body.plans ?? [];
/** Throws unless the answer is a real caller, so an outage reads as signed out instead of breaking the page. */
export const me = async (): Promise<Me> => {
  const r = await call<Me>("/me");
  if (r.status >= 400 || typeof r.body.plan_name !== "string") {
    throw new TerminalError(r.status, r.body.code ?? "bad_response", r.body.error ?? UNREACHABLE);
  }
  return r.body;
};
export const challenge = (account: string) => post<{ xdr: string; expires_at: number; network_passphrase: string }>("/auth/challenge", { account });
export const verify = (account: string, xdr: string) => post<{ account: string; plan: PlanId }>("/auth/verify", { account, xdr });
export const logout = () => post<{ ok: true }>("/auth/logout", {});

export interface Checkout {
  checkout_id: string;
  plan: PlanId;
  plan_name: string;
  periods: number;
  usd: number;
  pay: { asset: "USDC" | "XLM"; amount: string };
  treasury: string;
  expected_hitz_to_treasury: string | null;
  xdr: string;
  tx_hash: string;
  valid_until: string;
  gateway_call: { contractId: string; method: string; argsXdr: string[] };
}

export interface Confirmed {
  checkout_id: string;
  status: "pending" | "paid" | "expired";
  message?: string;
  tx_hash?: string;
  hitz_to_treasury?: string | null;
  subscription: { plan: PlanId; until: string | null };
}

export const startCheckout = (plan: PlanId, periods: number, asset: "USDC" | "XLM") => post<Checkout>("/checkout", { plan, periods, asset });

/** The server waits up to 25 seconds for a payment before it answers. */
const CONFIRM_MS = 45_000;
/** Without an answer for this long, and at least this many times in a row, nobody can say what became of it. */
const SILENCE_S = 90;
const SILENT_TIMES = 3;
/** The longest a checkout can be paid. */
const LONGEST_S = 600;
/** The server's noes to a payment. Anything else leaves it open: a server in trouble, a sign-in that ended, too many requests. */
const ABOUT_THE_PAYMENT = [400, 402, 404, 409, 422];

/**
 * Hands the server a checkout's signed payment, and asks until Stellar has decided. The server sends it: it
 * knows about the payment from then on, so the plan starts even when this page is gone by the time it lands.
 * Asking again with the same payment is safe: it goes through once.
 */
export async function payCheckout({ checkout, xdr, hash, validUntil }: Sent): Promise<TxResult> {
  const start = Date.now() / 1000;
  // From now, not from its validity alone: this clock and the network's can be minutes apart.
  const giveUpAt = start + Math.min(Math.max(validUntil - start, 0), LONGEST_S) + SILENCE_S;
  let heardAt = start;
  let silence = 0;
  for (let looks = 1; ; looks++) {
    try {
      const r = await post<Confirmed>("/checkout/confirm", { id: checkout, xdr }, CONFIRM_MS);
      if (r.status === "paid") return { success: true, hash };
      if (r.status === "expired") return resultOf({ status: "EXPIRED", hash }, false);
      silence = 0;
    } catch (err) {
      const { status, code, message } = err as TerminalError;
      if (ABOUT_THE_PAYMENT.includes(status) && code !== "bad_response") return { success: false, error: message };
      silence += 1;
    }
    const now = Date.now() / 1000;
    if (!silence) heardAt = now;
    if (silence ? silence >= SILENT_TIMES && now > heardAt + SILENCE_S : now > giveUpAt) {
      return {
        success: false,
        hash,
        unsure: true,
        error: "Nobody can say yet whether your payment went through. Don't pay again before you know: if it did, your plan starts by itself within minutes.",
      };
    }
    await new Promise((resolve) => setTimeout(resolve, looks < 10 ? 3000 : 12_000));
  }
}

export const createKey = (label: string) => post<{ key: string; prefix: string; label: string | null }>("/keys", { label });
export const revokeKey = (prefix: string) => post<{ revoked: string }>("/keys/revoke", { prefix });
export const createWebhook = (url: string, format: string) => post<{ id: string; secret: string }>("/webhooks", { url, format });
export const deleteWebhook = (id: string) => post<{ deleted: string }>("/webhooks/delete", { id });
export const testWebhook = (id: string) => post<{ status: number; ok: boolean }>("/webhooks/test", { id });

export const PLAN_LABEL: Record<PlanId, string> = { free: "Free", trader: "Trader", pro: "Pro", institutional: "Institutional" };
