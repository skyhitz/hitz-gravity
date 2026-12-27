// Lazy legacy-reparation redemption.
//
// Flow:
//   1. The admin script (scripts/send-legacy-reparation.mjs) POSTs
//      { email, amount, xlmAmount? } to /api/admin/legacy-reparation. The
//      endpoint queues the claim and mails its owner a sign-in link:
//
//        MAGIC_LINKS["reparation:<email>"] = { amount, xlmAmount?,
//                                              status: "pending" }
//
//   2. The user opens the link, or signs in at any later time.
//      /api/auth/verify then calls `redeemPendingReparation`. If a claim is
//      queued for this email:
//        a. Unless its mail provider is one of those where a claim pays
//           itself (claim-providers.ts), it waits until the operator has
//           checked and released it. The operator gets an email about it.
//        b. Create the derived account if it doesn't exist: fully
//           sponsored, zero balance (idempotent).
//        c. transfer(sponsor → derived, amount) on the HITZ contract.
//        d. If `xlmAmount` is set, classic Payment(sponsor → derived,
//           xlmAmount). Soroban + classic ops can't share a tx, so this
//           is a separate submission.
//        e. Mark the record `redeemed` with both tx hashes.
//        f. In the background: tell SUPPORT_EMAIL and check the sponsor's
//           balance.
//
//   3. If a leg fails, the next sign-in tries again.
//
// Each leg is paid once. That is the claim ledger's job (claim-ledger.ts, in
// D1), not this record's: KV can't say "only the first one", its reads can be
// a minute old, and the record may be gone. The record says what is owed.
//
// Notification debouncing:
//   Low-balance alerts use `alert:low_balance` in MAGIC_LINKS with 24h
//   TTL — fires at most once per day until the operator tops up.

import { hasPayout, isReleased, payOnce, PayoutPending } from "./claim-ledger.ts";
import { paysItself } from "./claim-providers.ts";
import {
  alertOnce,
  renderClaimNotifyEmail,
  renderLowBalanceAlertEmail,
  sendMail,
} from "./email";
import { forLog } from "./guard.ts";
import {
  ensureAccount,
  getSponsorAddress,
  getSponsorFunds,
  paymentOutcome,
  sendXlmFromSponsor,
  transferHitzFromSponsor,
} from "./stellar";
import { fromStroops } from "./reserves.ts";
import * as StellarSdk from "@stellar/stellar-sdk";
import { deriveAddress, deriveKeypair, getServerKeys } from "./derive";
import type { Env } from "./types";

export type ReparationStatus = "pending" | "redeemed" | "failed";

export interface ReparationRecord {
  /** HITZ amount (decimal display string, ≤7 fractional digits). */
  amount: string;
  /**
   * Optional native XLM amount paid alongside the HITZ. Introduced in the
   * v6 reparation campaign which splits legacy value across HITZ + XLM.
   * Records written by older campaigns won't have this field, and the
   * redemption flow treats `undefined` as "no XLM leg".
   */
  xlmAmount?: string;
  status: ReparationStatus;
  /** HITZ SAC transfer hash. */
  txHash?: string;
  /** XLM Payment hash, when xlmAmount is set and the leg succeeded. */
  xlmTxHash?: string;
  /** Set on failure for operator triage. */
  error?: string;
  /** ms epoch — set when the record is created. */
  createdAt: number;
  /** ms epoch — set when status flips. */
  updatedAt?: number;
}

const PUBLIC_NETWORK = "Public Global Stellar Network ; September 2015";

function reparationKey(email: string): string {
  return `reparation:${email}`;
}

const LOW_BALANCE_KEY = "alert:low_balance";
const LOW_BALANCE_TTL_SECONDS = 24 * 60 * 60;
// Records outlive tokens by design — a year is plenty for any legitimate
// retry while still letting the namespace eventually self-clean.
const REPARATION_TTL_SECONDS = 365 * 24 * 60 * 60;

/**
 * Queue a claim for `email`: the admin endpoint, as part of the campaign.
 * False, and nothing written, when the claim was paid already, in whole or in
 * part: its record stays as it is and the next sign-in pays what is missing.
 * An unpaid claim is replaced, so if the campaign sends the same email twice
 * with different amounts, the second pair wins.
 *
 * `xlmAmount` is optional — pre-v6 campaigns omit it. When set, the redeem
 * flow performs a separate native Payment after the HITZ SAC transfer.
 */
export async function putPendingReparation(
  env: Env,
  email: string,
  amount: string,
  xlmAmount?: string
): Promise<boolean> {
  const existing = await readReparation(env, email);
  if (existing?.status === "redeemed" || existing?.txHash || existing?.xlmTxHash) return false;
  if (await hasPayout(env.DB, await deriveAddress(email, env.MASTER_SECRET))) return false;
  const record: ReparationRecord = {
    amount,
    status: "pending",
    createdAt: Date.now(),
  };
  if (xlmAmount) record.xlmAmount = xlmAmount;
  await writeReparation(env, email, record);
  return true;
}

async function readReparation(
  env: Env,
  email: string
): Promise<ReparationRecord | null> {
  const raw = await env.MAGIC_LINKS.get(reparationKey(email));
  if (!raw) return null;
  try {
    return JSON.parse(raw) as ReparationRecord;
  } catch {
    return null;
  }
}

async function writeReparation(
  env: Env,
  email: string,
  record: ReparationRecord
): Promise<void> {
  await env.MAGIC_LINKS.put(reparationKey(email), JSON.stringify(record), {
    expirationTtl: REPARATION_TTL_SECONDS,
  });
}

/** What became of a claim at sign-in, for /api/auth/verify and its page. Amounts are display units. */
export interface ClaimResult {
  /**
   * "paid": the HITZ (and the XLM, if there is any) is in the account.
   * "held": it waits until the operator has checked it.
   * "later": it couldn't be paid this time; the next sign-in tries again.
   */
  status: "paid" | "held" | "later";
  amount: string;
  /** Set only when the campaign included an XLM leg. */
  xlmAmount?: string;
  /** Set once paid. */
  txHash?: string;
  xlmTxHash?: string;
}

/**
 * Pay the claim queued for `email`, whose owner has just signed in. Safe to
 * call on every sign-in: null when there is nothing left to pay.
 *
 * Never throws for a payment that failed: the sign-in itself succeeded. The
 * record is marked `failed` with the reason, for the operator, and the next
 * sign-in tries again.
 */
export async function redeemPendingReparation(
  env: Env,
  ctx: ExecutionContext,
  email: string,
  address: string
): Promise<ClaimResult | null> {
  const record = await readReparation(env, email);
  if (!record || record.status === "redeemed") return null;
  const owed = { amount: record.amount, ...(record.xlmAmount && { xlmAmount: record.xlmAmount }) };

  if (!paysItself(email) && !(await isReleased(env.DB, address))) {
    ctx.waitUntil(tellHeld(env, email, address, owed));
    return { status: "held", ...owed };
  }

  try {
    const server = new StellarSdk.rpc.Server(env.RPC_URL);
    const { sponsorKeypair: sponsor } = await getServerKeys(env.MASTER_SECRET);
    const userKp = await deriveKeypair(email, env.MASTER_SECRET);

    // The account, if it doesn't exist yet: sponsored, zero balance.
    // Not counted against the daily limit on new accounts: the operator
    // queued this email. The XLM leg below needs the account to exist.
    await ensureAccount(env, server, sponsor, userKp, email, { reason: "reparation", capped: false });

    // One leg after the other, so a failure is unambiguous. A hash in the
    // record is a leg that was paid before the ledger existed.
    const outcome = (payment: Parameters<typeof paymentOutcome>[1]) => paymentOutcome(env, payment);
    const txHash =
      record.txHash ??
      (await payOnce(env.DB, { address, leg: "hitz", amount: record.amount }, { outcome, send: (signed) => transferHitzFromSponsor(env, address, record.amount, signed) }));
    const xlm = record.xlmAmount;
    const xlmTxHash = xlm
      ? (record.xlmTxHash ?? (await payOnce(env.DB, { address, leg: "xlm", amount: xlm }, { outcome, send: (signed) => sendXlmFromSponsor(env, address, xlm, signed) })))
      : undefined;

    await writeReparation(env, email, { ...record, status: "redeemed", txHash, xlmTxHash, error: undefined, updatedAt: Date.now() });

    // In the background: the user doesn't wait for the operator's email.
    ctx.waitUntil(notifyClaimSuccess(env, { email, publicKey: address, ...owed, txHash, xlmTxHash }));
    ctx.waitUntil(maybeAlertLowBalance(env));

    return { status: "paid", ...owed, txHash, xlmTxHash };
  } catch (err) {
    // Another request is paying this claim, or a payment is still on its way: the record is that one's to write.
    if (!(err instanceof PayoutPending)) {
      const error = forLog(err);
      console.error(`[reparation] a claim for ${address} was not paid: ${error}`);
      await writeReparation(env, email, { ...record, status: "failed", error, updatedAt: Date.now() }).catch(() => {});
    }
    return { status: "later", ...owed };
  }
}

/** Tell the operator that a claim waits for them, and how to release it. */
async function tellHeld(env: Env, email: string, address: string, owed: { amount: string; xlmAmount?: string }): Promise<void> {
  const sum = `${owed.amount} HITZ${owed.xlmAmount ? ` + ${owed.xlmAmount} XLM` : ""}`;
  await alertOnce(
    env,
    `held-claim:${address}`,
    `[HITZ] A claim waits for your check: ${sum}`,
    `${email} signed in to collect a legacy claim of ${sum}. It wasn't paid: claims pay themselves only at mail providers where a mailbox surely belongs to one person, and this domain isn't one of them.\n\n` +
      `Before you release it, make sure the mailbox is private and still its first owner's: not a public or disposable inbox, not the misspelling of a provider's name, not a company domain that lapsed and was registered again.\n\n` +
      `To release it, run this in frontend/. It is then paid the next time they sign in:\n\n` +
      `npx wrangler d1 execute hitz-data --remote --command "INSERT INTO claim_releases (address, note) VALUES ('${address}', 'how it was checked')"`
  );
}

interface ClaimNotifyArgs {
  email: string;
  publicKey: string;
  amount: string;
  txHash: string;
  /** Set only when the v6+ XLM leg was part of this claim. */
  xlmAmount?: string;
  xlmTxHash?: string;
}

async function notifyClaimSuccess(
  env: Env,
  args: ClaimNotifyArgs
): Promise<void> {
  if (!env.SUPPORT_EMAIL) return;
  const network: "mainnet" | "testnet" =
    env.NETWORK_PASSPHRASE === PUBLIC_NETWORK ? "mainnet" : "testnet";
  try {
    const tmpl = renderClaimNotifyEmail({ ...args, network });
    await sendMail(env, {
      to: { email: env.SUPPORT_EMAIL },
      subject: tmpl.subject,
      text: tmpl.text,
      html: tmpl.html,
    });
  } catch (err) {
    console.error(
      `[reparation] support notify email failed: ${forLog(err)}`
    );
  }
}

/**
 * Check what the sponsor can spend and fire a single alert email if it's
 * below the configured threshold. Debounced via a 24h KV key so the
 * operator inbox doesn't get spammed once we cross the line. Called after
 * every claim and by the cron (sponsor-ops.ts).
 *
 * It goes by the spendable balance. The total includes everything locked
 * in sponsored reserves, which the sponsor can't pay with.
 *
 * Failures here are swallowed — we don't want a missing Horizon to
 * propagate into a failed claim.
 */
export async function maybeAlertLowBalance(env: Env): Promise<void> {
  if (!env.SUPPORT_EMAIL) return;
  const thresholdStr = env.LOW_BALANCE_THRESHOLD_XLM ?? "50";
  const threshold = Number.parseFloat(thresholdStr);
  if (!Number.isFinite(threshold) || threshold <= 0) return;

  let funds;
  try {
    funds = await getSponsorFunds(env);
  } catch (err) {
    console.error(
      `[reparation] sponsor balance check failed: ${err instanceof Error ? err.message : String(err)}`
    );
    return;
  }
  if (Number(funds.spendable) / 1e7 >= threshold) return;

  // Debounce — only fire once per 24h window.
  const already = await env.MAGIC_LINKS.get(LOW_BALANCE_KEY);
  if (already) return;
  await env.MAGIC_LINKS.put(LOW_BALANCE_KEY, String(Date.now()), {
    expirationTtl: LOW_BALANCE_TTL_SECONDS,
  });

  try {
    const network: "mainnet" | "testnet" =
      env.NETWORK_PASSPHRASE === PUBLIC_NETWORK ? "mainnet" : "testnet";
    const sponsorAddress = await getSponsorAddress(env);
    const tmpl = renderLowBalanceAlertEmail({
      sponsorAddress,
      spendableXlm: fromStroops(funds.spendable),
      lockedXlm: fromStroops(funds.locked),
      thresholdXlm: thresholdStr,
      network,
    });
    await sendMail(env, {
      to: { email: env.SUPPORT_EMAIL },
      subject: tmpl.subject,
      text: tmpl.text,
      html: tmpl.html,
    });
  } catch (err) {
    console.error(
      `[reparation] low-balance alert email failed: ${forLog(err)}`
    );
    // If the email send blows up, drop the debounce key so the next
    // claim can try again (we'd rather over-notify than silently
    // suppress the alert).
    await env.MAGIC_LINKS.delete(LOW_BALANCE_KEY).catch(() => {});
  }
}
