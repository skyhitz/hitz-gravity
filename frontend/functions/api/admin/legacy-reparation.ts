// POST /api/admin/legacy-reparation
//
//   Authorization: Bearer <LEGACY_REPARATION_TOKEN>
//   body: { email, amount, xlmAmount? }
//
// Two writes per call:
//   1. Pending reparation record → MAGIC_LINKS["reparation:<email>"]
//      with the `amount` (HITZ) and optional `xlmAmount` (native XLM) to
//      be transferred when the user actually claims. A claim that was paid
//      already is left alone and answered with 409, so running the campaign
//      again pays nobody twice (_lib/claim-ledger.ts).
//   2. A sign-in token for the link (30-day TTL, _lib/magic-token.ts).
//
// The v6 reparation campaign splits legacy value across HITZ + XLM, so
// rows can carry a non-zero `xlmAmount`. Pre-v6 callers omit it and the
// redeem flow falls back to a single HITZ transfer.
//
// Then send the campaign email. If email send fails we roll back the
// sign-in token but leave the reparation record: it says what is owed, and
// the same email can be sent again, with the same or a different amount.
//
// The actual HITZ transfer happens lazily inside /api/auth/verify, NOT
// here. Users who never click the email cost us nothing.

import { isValidEmail } from "../../../app/lib/emailAddress";
import { renderLegacyReparationEmail, sendMail } from "../../_lib/email";
import { badRequest, json, readJson, serverError } from "../../_lib/http";
import { normalizeEmail } from "../../_lib/derive";
import { secretsEqual } from "../../_lib/guard";
import { dropToken, issueToken } from "../../_lib/magic-token";
import { putPendingReparation } from "../../_lib/reparation";
import type { Env } from "../../_lib/types";

interface Body {
  email?: string;
  amount?: string | number;
  xlmAmount?: string | number;
}

// 30 days is long enough for an inbox campaign while still expiring old links.
const LEGACY_CLAIM_TOKEN_TTL_SECONDS = 30 * 24 * 60 * 60;

/** Open only to the campaign's bearer token, and to nobody while that secret isn't set. */
async function isAuthorized(request: Request, env: Env): Promise<boolean> {
  const authHeader = request.headers.get("Authorization");
  if (!authHeader?.startsWith("Bearer ")) return false;
  const token = authHeader.slice("Bearer ".length).trim();
  const expected = env.LEGACY_REPARATION_TOKEN;
  if (!token || typeof expected !== "string" || !expected) return false;
  return secretsEqual(token, expected);
}

// Decimal string with up to 7 fractional digits (HITZ uses 7 decimals,
// matching Stellar's classic precision). Rejects scientific notation,
// signs, whitespace — anything that would surprise toStroopsI128.
const AMOUNT_RE = /^\d+(\.\d{1,7})?$/;

function normalizeAmount(raw: string | number | undefined): string | null {
  if (raw === undefined) return null;
  const s = typeof raw === "number" ? raw.toString() : raw.trim();
  if (!AMOUNT_RE.test(s)) return null;
  // Reject zero — there's no point creating a pending record for nothing.
  if (Number.parseFloat(s) <= 0) return null;
  return s;
}

export async function POST(request: Request, env: Env): Promise<Response> {
  if (!(await isAuthorized(request, env))) {
    return new Response(JSON.stringify({ error: "unauthorized" }), {
      status: 401,
      headers: { "Content-Type": "application/json" },
    });
  }

  const body = await readJson<Body>(request);
  if (!body?.email || typeof body.email !== "string") {
    return badRequest("email required");
  }
  const email = normalizeEmail(body.email);
  if (!isValidEmail(email)) return badRequest("invalid email");

  const amount = normalizeAmount(body.amount);
  if (!amount) {
    return badRequest("amount required (decimal string, ≤7 fractional digits, > 0)");
  }

  // Optional XLM leg. If the caller sends the field at all it must parse
  // cleanly — undefined is fine (skip the leg), but a malformed string is
  // an error so a typo'd column never silently degrades to HITZ-only.
  let xlmAmount: string | undefined;
  if (body.xlmAmount !== undefined && body.xlmAmount !== null && body.xlmAmount !== "") {
    const normalized = normalizeAmount(body.xlmAmount);
    if (!normalized) {
      return badRequest("xlmAmount must be a decimal string, ≤7 fractional digits, > 0");
    }
    xlmAmount = normalized;
  }

  // Pending reparation record. Outlives the token (1 year) so a failed
  // first-click redemption can be retried on the user's next login.
  if (!(await putPendingReparation(env, email, amount, xlmAmount))) {
    return json({ error: "this claim was paid already", code: "already_paid" }, { status: 409 });
  }
  const token = await issueToken(env.MAGIC_LINKS, { email }, LEGACY_CLAIM_TOKEN_TTL_SECONDS);

  const claimLink = `${env.APP_URL}/auth/verify/?token=${token}`;
  try {
    const tmpl = renderLegacyReparationEmail(claimLink);
    await sendMail(env, {
      to: { email },
      subject: tmpl.subject,
      text: tmpl.text,
      html: tmpl.html,
    });
    return json({ ok: true, email, amount, xlmAmount });
  } catch (err) {
    // Roll back the sign-in token (it was tied to this email send).
    // Leave the reparation record alone — the operator can retry the
    // send later and the same pending record will still be valid.
    await dropToken(env.MAGIC_LINKS, token);
    return serverError("legacy-reparation", err, "The email could not be sent. The claim is queued; send it again later.");
  }
}
