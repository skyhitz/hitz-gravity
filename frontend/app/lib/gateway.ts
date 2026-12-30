// Browser-side client for the Worker gateway.
//
// Also re-exports the check of an email address that the Worker makes, so
// the app and the server agree on what counts as one.
//
// Endpoints are all same-origin, so the session cookie rides along
// automatically via `credentials: "include"`. Each helper returns a
// discriminated-union result so call sites can pattern-match instead of
// wrapping every call in try/catch.

import type * as StellarSdk from "@stellar/stellar-sdk";

export { isValidEmail } from "./emailAddress.ts";

export interface GatewayOk<T> {
  ok: true;
  data: T;
}
export interface GatewayErr {
  ok: false;
  error: string;
}
export type GatewayResult<T> = GatewayOk<T> | GatewayErr;

/** How long an answer may take. The slowest is a first swap, which opens an account and a trustline. */
const ANSWER_MS = 90_000;

async function call<T>(
  path: string,
  init?: RequestInit
): Promise<GatewayResult<T>> {
  try {
    const resp = await fetch(path, {
      credentials: "include",
      signal: AbortSignal.timeout(ANSWER_MS),
      ...init,
      headers: {
        "Content-Type": "application/json",
        ...(init?.headers || {}),
      },
    });
    const body = (await resp.json().catch(() => ({}))) as Record<string, unknown>;
    if (!resp.ok) {
      return {
        ok: false,
        error: typeof body.error === "string" ? body.error : "Something went wrong on our side. Please try again.",
      };
    }
    return { ok: true, data: body as T };
  } catch {
    // The browser's own words differ and help nobody: "Failed to fetch", "Load failed", "signal timed out".
    return { ok: false, error: "skyhitz.io can't be reached right now. Check your connection." };
  }
}

// ─── Auth ────────────────────────────────────────────────────────────────

export function login(email: string) {
  return call<{ ok: true }>("/api/auth/login", {
    method: "POST",
    body: JSON.stringify({ email }),
  });
}

/** What became of a legacy-reparation claim at sign-in: the whole of it once paid, before that what is still owed. */
export interface Claim {
  /** "paid" now, "held" until we have checked it, or "later": not this time, the next sign-in tries again. */
  status: "paid" | "held" | "later";
  /** HITZ and XLM, in display units. Some claims are only HITZ. */
  amount?: string;
  xlmAmount?: string;
}

/** The answer to a sign-in link: whose account it is, to be confirmed first, or the session it started. */
export type VerifyAnswer =
  | { confirm: true; email: string }
  | { confirm?: undefined; email: string; publicKey: string; claim: Claim | null };

/**
 * Sign in with the token of an emailed link. In a browser that didn't ask for
 * the link the answer is a question, and nothing has happened yet: once the
 * person agrees to sign in as that address, call again with `confirm`.
 */
export function verify(token: string, confirm = false) {
  return call<VerifyAnswer>("/api/auth/verify", {
    method: "POST",
    body: JSON.stringify({ token, confirm }),
  });
}

/**
 * The email session, if there is one. Asked on every page load, where having
 * none is the normal case: /api/auth/session answers 200 either way, so a
 * visitor who isn't signed in gets no failed request in their console.
 */
export async function me(): Promise<GatewayResult<{ email: string; publicKey: string }>> {
  const res = await call<{ email: string | null; publicKey: string | null }>("/api/auth/session");
  if (!res.ok) return res;
  const { email, publicKey } = res.data;
  if (!email || !publicKey) return { ok: false, error: "no session" };
  return { ok: true, data: { email, publicKey } };
}

export function logout() {
  return call<{ ok: true }>("/api/auth/logout", { method: "POST" });
}

// ─── Gateway ─────────────────────────────────────────────────────────────

/**
 * The Stellar address derived for an email. A lookup only: nothing is
 * created on chain. HITZ can be sent to it straight away, and so can 1 XLM
 * or more (that opens the account); USDC needs the recipient's trustline,
 * which they get the first time they swap into USDC.
 */
export function resolveEmail(email: string) {
  return call<{ publicKey: string }>("/api/gateway/resolve", {
    method: "POST",
    body: JSON.stringify({ email }),
  });
}

/**
 * Has the gateway check and sign a contract call of the email account. The
 * server derives the user's key from the session cookie, signs, and fee-bumps
 * with the sponsor. Nothing is sent yet: that is the page's to do
 * (sendSigned in stellar.ts), so when this answer is lost, nothing happened.
 */
export function sign(
  contractId: string,
  method: string,
  args: StellarSdk.xdr.ScVal[]
) {
  const argsXdr = args.map((a) => a.toXDR("base64"));
  return call<{ xdr: string }>("/api/gateway/sign", {
    method: "POST",
    body: JSON.stringify({ contractId, method, argsXdr }),
  });
}

/**
 * Mail the recipient of a transfer a claim link. The server reads the
 * amount, asset and sender from the transaction `hash` itself.
 */
export function notifyClaim(params: { toEmail: string; hash: string }) {
  return call<{ ok: true }>("/api/gateway/notify", {
    method: "POST",
    body: JSON.stringify(params),
    signal: AbortSignal.timeout(30_000),
  });
}

/** One trustline / balance line as Horizon returns it. */
export interface BalanceLine {
  asset_type:
    | "native"
    | "credit_alphanum4"
    | "credit_alphanum12"
    | "liquidity_pool_shares";
  /** Display balance (up to 7 decimals, e.g. "12.3456789"). */
  balance: string;
  asset_code?: string;
  asset_issuer?: string;
  limit?: string;
}

/**
 * Read classic balances + trustlines for any G-address. Used by the
 * multi-asset Send component to render the asset dropdown from the
 * sender's actual holdings rather than a hard-coded list.
 *
 * Returns `exists: false, balances: []` for accounts that don't exist on
 * chain — call sites should branch on `exists` rather than treating it
 * as an error.
 */
export function getBalances(publicKey: string) {
  return call<{ exists: boolean; balances: BalanceLine[] }>(
    `/api/gateway/balances?publicKey=${encodeURIComponent(publicKey)}`
  );
}
