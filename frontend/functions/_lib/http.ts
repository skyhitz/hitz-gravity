// Small JSON response helpers. Every endpoint returns the same shape on
// error — {error: string} — so the client has one parsing path to worry
// about. Success shapes are endpoint-specific.

import { forLog, isJson, readText } from "./guard.ts";
import { callerBucket } from "./rate-limit.ts";

export function json<T>(data: T, init?: ResponseInit): Response {
  return new Response(JSON.stringify(data), {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(init?.headers || {}),
    },
  });
}

export function badRequest(msg: string): Response {
  return json({ error: msg }, { status: 400 });
}

export function unauthorized(msg = "unauthorized"): Response {
  return json({ error: msg }, { status: 401 });
}

/**
 * 500 for something that broke on our side. The cause goes to the Worker's
 * log, without email addresses; the caller is told `say` and nothing of the
 * internals.
 */
export function serverError(where: string, cause: unknown, say = "Something went wrong on our side. Try again shortly."): Response {
  console.error(`[${where}]`, forLog(cause));
  return json({ error: say }, { status: 500 });
}

/**
 * Safely parse a JSON body; returns null on bad JSON, the wrong content-type
 * or a body over the size cap (guard.ts).
 */
export async function readJson<T = unknown>(req: Request): Promise<T | null> {
  if (!isJson(req)) return null;
  try {
    return JSON.parse(await readText(req)) as T;
  } catch {
    return null;
  }
}

/**
 * Who the request counts as for per-address rate limits: the address
 * Cloudflare saw (an IPv6 /64 as one caller), or "unknown" outside
 * Cloudflare (local dev).
 */
export function clientIp(req: Request): string {
  return callerBucket(req.headers.get("CF-Connecting-IP") ?? "");
}

/** 429 for a rate limit that was hit, with when to come back. */
export function tooManyRequests(retryAfter: number | undefined): Response {
  const seconds = Math.max(1, Math.ceil(retryAfter ?? 60));
  const wait = seconds >= 3600 ? `${Math.ceil(seconds / 3600)} hours` : `${Math.ceil(seconds / 60)} minutes`;
  return json(
    { error: `Too many requests. Try again in ${wait}.` },
    { status: 429, headers: { "Retry-After": String(seconds) } }
  );
}
