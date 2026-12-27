// POST /api/auth/verify  { token: string, confirm?: boolean }
//
// Second leg of the magic-link flow, called by the /auth/verify/ page that
// the link in the email opens. The token works once (_lib/magic-token.ts).
//
// It is a POST that only this site's own page can make (_lib/guard.ts
// crossSite, applied in worker.ts), so opening a link does nothing by itself:
// a mail scanner or a preview that fetches the page can't use the token up.
//
// In the browser that asked for the link, the first call signs in. In any
// other one it answers {confirm: true, email} and uses nothing up; the page
// then asks "Sign in as ...?" and calls again with `confirm` once the person
// says yes. Otherwise anybody could be signed in, unaware, to an account that
// isn't theirs, by opening a link somebody else asked for (_lib/session.ts).
//
// On success:
//   - Derive the user's Stellar keypair from email + MASTER_SEED.
//   - Start a 30-day session (HttpOnly cookie).
//   - If a legacy-reparation claim is queued for this email, pay it now, or
//     say why not (_lib/reparation.ts). That never fails the sign-in.
//   - Return {email, publicKey, claim} so the page can say what happened.
//
// Signing in does nothing else on chain. Anyone can sign in with any number
// of emails, so nothing the sponsor pays for may depend on it alone. An
// account is created the first time its owner does something that needs one
// (_lib/stellar.ts).
//
// The page redirects home by itself. We don't redirect server-side: keeping
// the client in control of navigation lets it show an error state cleanly.

import { deriveAddress } from "../../_lib/derive";
import { forLog } from "../../_lib/guard";
import { json, readJson, unauthorized } from "../../_lib/http";
import { readToken, useToken } from "../../_lib/magic-token";
import { redeemPendingReparation, type ClaimResult } from "../../_lib/reparation";
import { isAskingBrowser, startSession } from "../../_lib/session";
import type { Env } from "../../_lib/types";

interface Body {
  token?: string;
  confirm?: boolean;
}

const DEAD_LINK = "This link has expired or was already used. Ask for a new one.";

export async function POST(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const body = await readJson<Body>(request);
  const token = body?.token;
  const record = await readToken(env.MAGIC_LINKS, token);
  if (!token || !record) return unauthorized(DEAD_LINK);

  if (body.confirm !== true && !(await isAskingBrowser(request, record.browser))) {
    return json({ confirm: true, email: record.email });
  }
  if (!(await useToken(env.MAGIC_LINKS, env.DB, token, record))) return unauthorized(DEAD_LINK);

  const publicKey = await deriveAddress(record.email, env.MASTER_SECRET);
  const cookie = await startSession(env, record.email, publicKey);

  let claim: ClaimResult | null = null;
  try {
    const paying = redeemPendingReparation(env, ctx, record.email, publicKey);
    // Carries on for a while if the person closes the page meanwhile.
    ctx.waitUntil(paying.catch(() => {}));
    claim = await paying;
  } catch (err) {
    // The sign-in stands whatever happens to the claim: the next one tries again.
    console.error(`[verify] the claim could not be looked at: ${forLog(err)}`);
  }

  return json({ email: record.email, publicKey, claim }, { headers: { "Set-Cookie": cookie } });
}
