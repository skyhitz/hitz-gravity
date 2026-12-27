// Shared types for the Worker gateway.
//
// `Env` mirrors the bindings declared in wrangler.toml + any secrets set
// via `wrangler secret put`. Cloudflare injects these as the second arg
// to `fetch(request, env, ctx)`. Keeping one canonical shape here avoids
// drift between handlers — if you add a binding or secret, add it here
// and every handler gets proper types.

import type { RateLimiter } from "./guard";

export interface Env {
  // Static assets binding — the [assets] block in wrangler.toml points at
  // out/. Requests outside /api/* and /mcp go to it, through _lib/markdown.ts
  // for the pages with a markdown version. `Fetcher` is the same shape as
  // `fetch` itself.
  ASSETS: { fetch: typeof fetch };

  // KV binding — see wrangler.toml
  MAGIC_LINKS: KVNamespace;

  // D1 `hitz-data` — on-chain event store, report caches and price
  // history (schema in migrations/). Written by the cron in _lib/ingest.ts.
  DB: D1Database;

  // Edge rate limiters (wrangler.toml [[ratelimits]], _lib/guard.ts): per
  // caller address and per Cloudflare location. RL_ANY counts every request
  // the Worker handles, RL_COSTLY the ones that write, send or sign. Optional
  // so a local build without them still runs.
  RL_ANY?: RateLimiter;
  RL_COSTLY?: RateLimiter;

  // Native Cloudflare `send_email` binding. Configured in wrangler.toml
  // with no destination restrictions (we mail arbitrary user-provided
  // addresses). Requires Email Routing to be enabled on the sender
  // domain (skyhitz.io).
  SEND_EMAIL: SendEmail;

  // Plain vars
  APP_URL: string;
  EMAIL_FROM: string;
  EMAIL_FROM_NAME: string;
  HITZ_CONTRACT_ID: string;
  RPC_URL: string;
  // More Soroban RPC servers, comma-separated. The arbitrage bot asks them when RPC_URL doesn't answer.
  RPC_BACKUP_URLS?: string;
  HORIZON_URL: string;
  NETWORK_PASSPHRASE: string;

  // Gateway guards (numbers as strings; defaults in _lib/stellar.ts).
  // Below this much spendable XLM the sponsor stops sponsoring. Default 5.
  GATEWAY_MIN_SPONSOR_XLM?: string;
  // New email accounts the gateway opens per day, all callers together.
  // Each locks 1 XLM of the sponsor's balance (1.5 with USDC). Default 30.
  GATEWAY_MAX_NEW_ACCOUNTS_PER_DAY?: string;

  // Operator inbox. Receives "user X just claimed Y HITZ" notices and
  // "sponsor balance is low" alerts. Free-text mailbox; anything that
  // can receive mail works.
  SUPPORT_EMAIL: string;

  // Spendable XLM (balance minus locked reserves) below which the sponsor
  // account triggers a low-balance alert email to SUPPORT_EMAIL. Defaults
  // to "50" if unset. Numeric string; floats accepted.
  LOW_BALANCE_THRESHOLD_XLM?: string;

  // Single secret — present only at runtime (never in source, never in
  // wrangler.toml). We domain-separate internally (see _lib/derive.ts) to
  // produce three independent materials:
  //   - user key derivation root
  //   - gas-sponsor Stellar Keypair
  //   - session-JWT HMAC key
  //
  // Hex-encoded, ≥32 bytes of entropy. Rotate only if you're willing to
  // reset every email-derived account + the sponsor account.
  MASTER_SECRET: string;

  // Bearer token used by the legacy reparation campaign endpoint.
  LEGACY_REPARATION_TOKEN: string;

  // Arbitrage bot (_lib/arb-worker.ts). Mode "off" | "dry-run" | "live";
  // the address is public, the secret is set with `wrangler secret put
  // ARB_BOT_SECRET` and only ever read to sign the bot's own trades.
  ARB_BOT_MODE?: string;
  ARB_BOT_ADDRESS?: string;
  ARB_BOT_SECRET?: string;
  /** The bot's markets next to the SDEX, Aquarius and XOXNO's aggregator: each one's route finder and router contract. One is used only with both. */
  AQUARIUS_API?: string;
  AQUARIUS_ROUTER?: string;
  XOXNO_API?: string;
  XOXNO_ROUTER?: string;
  /** Optional overrides of the bot's defaults (numbers as strings). */
  ARB_BOT_MIN_PROFIT_XLM?: string;
  ARB_BOT_MAX_TRADE_XLM?: string;

  // The HITZ Terminal (functions/_lib/terminal/). MARKET is the data worker's read-only MarketData
  // entry point (service binding to stellar-kraken-arbitrage, wrangler.toml): every terminal answer
  // comes from it, and nothing it returns is stored here. Its methods are called by name
  // (functions/_lib/terminal/routes.ts, Market). Optional so a local build without it still runs.
  MARKET?: unknown;
  // Where terminal payments send the HITZ they buy: a registered pool. Unset: the token's admin
  // (the treasury), checked on chain to be a registered pool before any checkout is built.
  TERMINAL_TREASURY?: string;

  // Issuer of the USDC asset. Email accounts get a USDC trustline added
  // during bootstrap (and on every login, idempotent) so users can receive
  // USDC after swapping HITZ. The trustline reserve is sponsored by the
  // sponsor account, not the user's. Mainnet Centre issuer:
  // GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN.
  USDC_ISSUER: string;
}

/** Session payload carried in the httpOnly cookie (JWT). */
export interface Session {
  /** Random, one per sign-in: what signing out ends (_lib/session.ts). */
  id: string;
  /** Lowercased email. */
  email: string;
  /** Derived Stellar public key (G...). */
  publicKey: string;
  /** Unix seconds — matches JWT exp. */
  exp: number;
}
