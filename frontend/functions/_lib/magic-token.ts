// Sign-in tokens: what /api/auth/login, /api/gateway/notify and the legacy
// reparation campaign put in the links they mail, and the only thing
// /api/auth/verify accepts.
//
// A token is 32 random bytes in lowercase hex. It exists only in the link:
// KV holds its record under the token's SHA-256, so nobody can sign in with
// what they read there.
//
//   MAGIC_LINKS["signin:<sha256>"] = { email, createdAt, expiresAt, browser? }
//
// A token works once. KV can't promise that (spent.ts), so using one is a
// write to D1 that only the first request wins; the KV record is then removed
// to tidy up.
//
// The same namespace holds other records: pending reparations, the arbitrage
// bot's state, alert markers, the terminal's used challenges. The value a
// caller sends is checked to be a token and then hashed, so it can never name
// one of those.
//
// Erasable TypeScript, run in Node by tests/magic-token.test.mjs.

import { sha256Hex } from "./guard.ts";
import { spend } from "./spent.ts";

/** The part of a KV namespace that tokens need. */
export interface TokenStore {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, options: { expirationTtl: number }): Promise<void>;
  delete(key: string): Promise<void>;
}

export interface TokenRecord {
  email: string;
  /** ms epoch. */
  createdAt: number;
  /** ms epoch. */
  expiresAt: number;
  /**
   * SHA-256 of the id that the browser which asked for the link holds in a
   * cookie (session.ts). Absent when no browser asked: a claim email.
   */
  browser?: string;
}

const TOKEN_RE = /^[0-9a-f]{64}$/;

export function isMagicToken(value: unknown): value is string {
  return typeof value === "string" && TOKEN_RE.test(value);
}

const idOf = async (token: string): Promise<string> => `signin:${await sha256Hex(token)}`;

/** A new sign-in token for `email`, good for `ttlSeconds`. The link it goes into is the only place it exists. */
export async function issueToken(
  store: TokenStore,
  { email, browser }: { email: string; browser?: string },
  ttlSeconds: number,
  nowMs: number = Date.now()
): Promise<string> {
  const token = Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) => b.toString(16).padStart(2, "0")).join("");
  const record: TokenRecord = { email, createdAt: nowMs, expiresAt: nowMs + ttlSeconds * 1000, ...(browser && { browser }) };
  await store.put(await idOf(token), JSON.stringify(record), { expirationTtl: ttlSeconds });
  return token;
}

/**
 * What a token stands for, or null when `token` isn't one, was never issued
 * or has expired. Reading doesn't use it up, and doesn't say whether it was
 * used: `useToken` does.
 */
export async function readToken(store: TokenStore, token: unknown, nowMs: number = Date.now()): Promise<TokenRecord | null> {
  if (!isMagicToken(token)) return null;
  const raw = await store.get(await idOf(token));
  if (!raw) return null;
  const record = JSON.parse(raw) as TokenRecord;
  // KV may still answer with a record a minute after it expired.
  return record.expiresAt > nowMs ? record : null;
}

/** Use a token up. True for the one request that may act on it, false when it was used already. */
export async function useToken(store: TokenStore, db: D1Database, token: string, record: TokenRecord): Promise<boolean> {
  const id = await idOf(token);
  if (!(await spend(db, id, record.expiresAt / 1000))) return false;
  await store.delete(id).catch(() => {});
  return true;
}

/** Withdraw a token whose email couldn't be sent. */
export async function dropToken(store: TokenStore, token: string): Promise<void> {
  await store.delete(await idOf(token));
}
