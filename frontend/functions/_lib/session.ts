// Who is signed in by email: the session cookie, and the id of the browser a
// sign-in link was asked from.
//
// A session is a signed token (jwt.ts) in a cookie: nothing is stored for it
// until it is signed out, which puts its id among the spent ones (spent.ts).
// Every request that uses a session checks that, so a copy of the cookie
// stops working the moment its owner signs out.
//
// Both cookies are HttpOnly (no script reads them), Secure, SameSite=Strict
// (no other site's page can send them; the app's own requests always do) and
// carry the __Host- prefix, with which a browser accepts them from this very
// host only: another name under skyhitz.io can neither read nor plant them.

import { getServerKeys } from "./derive";
import { forLog, sha256Hex } from "./guard.ts";
import { signSession, verifySession } from "./jwt";
import { isSpent, spend } from "./spent.ts";
import type { Env, Session } from "./types";

const SESSION_COOKIE = "__Host-hitz_session";
const SESSION_TTL_SECONDS = 60 * 60 * 24 * 30; // 30 days

const BROWSER_COOKIE = "__Host-hitz_browser";
/** As long as a sign-in link lasts (api/auth/login.ts). */
const BROWSER_TTL_SECONDS = 10 * 60;

function readCookie(request: Request, name: string): string | null {
  for (const part of (request.headers.get("Cookie") ?? "").split(";")) {
    const cookie = part.trim();
    if (cookie.startsWith(`${name}=`)) return cookie.slice(name.length + 1);
  }
  return null;
}

const setCookie = (name: string, value: string, maxAgeSeconds: number): string =>
  `${name}=${value}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${maxAgeSeconds}`;

const spentId = (session: Session): string => `session:${session.id}`;

/** The session a request carries, or null if it has none, or one that is invalid, expired or signed out. */
export async function readSession(request: Request, env: Env): Promise<Session | null> {
  const token = readCookie(request, SESSION_COOKIE);
  if (!token) return null;
  const { jwtSecret } = await getServerKeys(env.MASTER_SECRET);
  const session = await verifySession(token, jwtSecret);
  return session && !(await isSpent(env.DB, spentId(session))) ? session : null;
}

/** Start a session for the owner of `email`; returns the cookie to set. */
export async function startSession(env: Env, email: string, publicKey: string): Promise<string> {
  const { jwtSecret } = await getServerKeys(env.MASTER_SECRET);
  const session: Session = { id: crypto.randomUUID(), email, publicKey, exp: Math.floor(Date.now() / 1000) + SESSION_TTL_SECONDS };
  return setCookie(SESSION_COOKIE, await signSession(session, jwtSecret), SESSION_TTL_SECONDS);
}

/** End the session a request carries, for every copy of its cookie; returns the cookie that clears it. */
export async function endSession(request: Request, env: Env): Promise<string> {
  try {
    const session = await readSession(request, env);
    if (session) await spend(env.DB, spentId(session), session.exp);
  } catch (err) {
    // This browser forgets the session whatever happens to the database.
    console.error(`[session] a sign-out was not written down: ${forLog(err)}`);
  }
  return setCookie(SESSION_COOKIE, "", 0);
}

// ─── The browser that asked for a link ───────────────────────────────────────
//
// Opening a sign-in link signs that browser in. If any browser would do, a
// person could be sent somebody else's link and end up, unaware, in that
// person's account, where whatever they deposit is not theirs. So a link
// signs in without a question only the browser that asked for it. Anywhere
// else (a phone, a mail program's own browser, a claim email nobody asked
// for) the page first says whose account it is (api/auth/verify.ts).

const BROWSER_ID = /^[0-9a-f-]{36}$/;

/** The browser asking for a link: `digest` to keep with the token, and the cookie that will prove it. */
export async function askingBrowser(request: Request): Promise<{ digest: string; cookie: string }> {
  // The id it has, while it lasts: every link it asked for in the last minutes stays good.
  const held = readCookie(request, BROWSER_COOKIE);
  const id = held && BROWSER_ID.test(held) ? held : crypto.randomUUID();
  return { digest: await sha256Hex(id), cookie: setCookie(BROWSER_COOKIE, id, BROWSER_TTL_SECONDS) };
}

/** Whether this is the browser that asked for the link. */
export async function isAskingBrowser(request: Request, digest: string | undefined): Promise<boolean> {
  const held = readCookie(request, BROWSER_COOKIE);
  return !!digest && !!held && (await sha256Hex(held)) === digest;
}
