// POST /api/auth/login  { email: string }
//
// First leg of the magic-link flow. We do NOT confirm the email belongs to
// a real person (there's no account table — accounts are derived from
// email, so "login" and "signup" are the same operation). We just:
//   1. Validate the email shape.
//   2. Rate-limit: per caller address, per mailbox, and overall. Each call
//      sends an email from our domain to whatever address was typed.
//   3. Issue a sign-in token (_lib/magic-token.ts), good for 10 minutes and
//      tied to the browser that asks: a cookie set here lets that browser,
//      and no other, sign in with the link without a question.
//   4. Email the user a link to /auth/verify?token=...
//
// Returns {ok:true} either way on valid-looking emails so attackers can't
// enumerate valid accounts (and because there's nothing to enumerate —
// every email is "valid" in the sense that it derives an address).

import { isValidEmail } from "../../../app/lib/emailAddress";
import { renderMagicLinkEmail, sendMail } from "../../_lib/email";
import { badRequest, clientIp, json, readJson, serverError, tooManyRequests } from "../../_lib/http";
import { emailDigest, normalizeEmail } from "../../_lib/derive";
import { loginLimits, mailboxOf } from "../../_lib/limits";
import { dropToken, issueToken } from "../../_lib/magic-token";
import { hit } from "../../_lib/rate-limit";
import { askingBrowser } from "../../_lib/session";
import type { Env } from "../../_lib/types";

// 10 minutes — short enough that a stolen link has tiny window, long enough
// that users can fish the email out of a second device.
const TOKEN_TTL_SECONDS = 10 * 60;

interface Body {
  email?: string;
}

export async function POST(request: Request, env: Env): Promise<Response> {
  const body = await readJson<Body>(request);
  if (!body?.email || typeof body.email !== "string") {
    return badRequest("email required");
  }
  const email = normalizeEmail(body.email);
  if (!isValidEmail(email)) return badRequest("invalid email");

  const verdict = await hit(env.DB, loginLimits(clientIp(request), await emailDigest(mailboxOf(email))));
  if (!verdict.ok) return tooManyRequests(verdict.retryAfter);

  const browser = await askingBrowser(request);
  const token = await issueToken(env.MAGIC_LINKS, { email, browser: browser.digest }, TOKEN_TTL_SECONDS);

  const link = `${env.APP_URL}/auth/verify/?token=${token}`;
  try {
    const tmpl = renderMagicLinkEmail(link);
    await sendMail(env, {
      to: { email },
      subject: tmpl.subject,
      text: tmpl.text,
      html: tmpl.html,
    });
  } catch (err) {
    // Withdraw the token if we couldn't deliver it. The user will retry.
    await dropToken(env.MAGIC_LINKS, token);
    return serverError("login", err, "The email could not be sent. Try again in a few minutes.");
  }

  return json({ ok: true }, { headers: { "Set-Cookie": browser.cookie } });
}
