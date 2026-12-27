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
// a minute old, and the record may be gone. The record says what is owed, and
// gets each payment as it is made: the operator reads it there, and so does a
// version of the Worker from before the ledger, should one ever run again.
//
// Notification debouncing:
//   Low-balance alerts use `alert:low_balance` in MAGIC_LINKS with 24h
//   TTL — fires at most once per day until the operator tops up.

import { isReleased, paidLegs, payOnce, PayoutPending } from "./claim-ledger.ts";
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
  const paid = await paidLegs(env.DB, await deriveAddress(email, env.MASTER_SECRET));
  if (paid.hitz || paid.xlm) return false;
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

/** Write the record. A claim doesn't fail over it: what was paid is in the ledger. */
async function saveReparation(env: Env, email: string, record: ReparationRecord): Promise<void> {
  await writeReparation(env, email, { ...record, updatedAt: Date.now() }).catch((err) =>
    console.error(`[reparation] a claim's record was not saved: ${forLog(err)}`)
  );
}

/** The record with the payments the ledger knows of, and `redeemed` once none is missing. */
async function withPayments(env: Env, address: string, record: ReparationRecord): Promise<ReparationRecord> {
  const paid = await paidLegs(env.DB, address);
  const txHash = record.txHash ?? paid.hitz;
  const xlmTxHash = record.xlmTxHash ?? paid.xlm;
  const complete = txHash && (xlmTxHash || !record.xlmAmount);
  return { ...record, txHash, xlmTxHash, ...(complete && { status: "redeemed" as const, error: undefined }) };
}

/** HITZ and XLM of a claim, in display units. */
interface Sums {
  amount?: string;
  xlmAmount?: string;
}

/** What is still owed on a claim. */
const unpaid = (record: ReparationRecord): Sums => ({
  ...(!record.txHash && { amount: record.amount }),
  ...(record.xlmAmount && !record.xlmTxHash && { xlmAmount: record.xlmAmount }),
});

/** What became of a claim at sign-in, for /api/auth/verify and its page: the whole sum once paid, before that what is still owed. */
export interface ClaimResult extends Sums {
  /**
   * "paid": the HITZ (and the XLM, if there is any) is in the account.
   * "held": it waits until the operator has checked it.
   * "later": it couldn't be paid this time; the next sign-in tries again.
   */
  status: "paid" | "held" | "later";
  /** Set once paid. */
  txHash?: string;
  xlmTxHash?: string;
}

const paidClaim = ({ amount, xlmAmount, txHash, xlmTxHash }: ReparationRecord): ClaimResult => ({ status: "paid", amount, xlmAmount, txHash, xlmTxHash });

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
  const stored = await readReparation(env, email);
  if (!stored || stored.status === "redeemed") return null;

  /** The claim is paid in full: put that on its record and tell the operator, whose email the user doesn't wait for. */
  const settled = async (record: ReparationRecord): Promise<ClaimResult> => {
    const { amount, xlmAmount, txHash, xlmTxHash } = record;
    await saveReparation(env, email, record);
    ctx.waitUntil(notifyClaimSuccess(env, { email, publicKey: address, amount, xlmAmount, txHash: txHash!, xlmTxHash }));
    ctx.waitUntil(maybeAlertLowBalance(env));
    return paidClaim(record);
  };

  try {
    const record = await withPayments(env, address, stored);
    if (record.status !== "redeemed") {
      if (!paysItself(email) && !(await isReleased(env.DB, address))) {
        const owed = unpaid(record);
        ctx.waitUntil(tellHeld(env, email, address, owed));
        return { status: "held", ...owed };
      }
      // The account, if it doesn't exist yet: sponsored, zero balance.
      // Not counted against the daily limit on new accounts: the operator
      // queued this email. The XLM leg below needs the account to exist.
      const { sponsorKeypair: sponsor } = await getServerKeys(env.MASTER_SECRET);
      const userKp = await deriveKeypair(email, env.MASTER_SECRET);
      await ensureAccount(env, new StellarSdk.rpc.Server(env.RPC_URL), sponsor, userKp, email, { reason: "reparation", capped: false });
    }

    // One leg after the other, so a failure is unambiguous.
    const outcome = (payment: Parameters<typeof paymentOutcome>[1]) => paymentOutcome(env, payment);
    const txHash =
      record.txHash ??
      (await payOnce(env.DB, { address, leg: "hitz", amount: record.amount }, { outcome, send: (signed) => transferHitzFromSponsor(env, address, record.amount, signed) }));
    const xlm = record.xlmAmount;
    let xlmTxHash = record.xlmTxHash;
    if (xlm && !xlmTxHash) {
      if (!stored.txHash) await saveReparation(env, email, { ...record, txHash });
      xlmTxHash = await payOnce(env.DB, { address, leg: "xlm", amount: xlm }, { outcome, send: (signed) => sendXlmFromSponsor(env, address, xlm, signed) });
    }
    return await settled({ ...record, status: "redeemed", txHash, xlmTxHash, error: undefined });
  } catch (err) {
    const error = forLog(err);
    // It may be paid all the same: by another request, or by this one, which didn't hear the ledger's last answer.
    // If the ledger can't say, the record stays as it is.
    const now = await withPayments(env, address, { ...stored, status: "failed", error }).catch(() => null);
    if (now?.status === "redeemed") return await settled(now);
    // While another request pays this claim, or a payment is still on its way, the record is that one's to write.
    if (!(err instanceof PayoutPending)) {
      if (now) await saveReparation(env, email, now);
      console.error(`[reparation] a claim for ${address} was not paid: ${error}`);
    }
    return { status: "later", ...unpaid(now ?? stored) };
  }
}

/** Tell the operator that a claim waits for them, and how to release it. */
async function tellHeld(env: Env, email: string, address: string, { amount, xlmAmount }: Sums): Promise<void> {
  const sum = [amount && `${amount} HITZ`, xlmAmount && `${xlmAmount} XLM`].filter(Boolean).join(" + ");
  await alertOnce(
    env,
    `held-claim:${address}`,
    `[HITZ] A claim waits for your check: ${sum}`,
    `${email} signed in to collect a legacy claim of ${sum}. It wasn't paid: claims pay themselves only at mail providers known to keep a mailbox for its owner, and this domain isn't one of them.\n\n` +
      `Before you release it, make sure the mailbox is private and still its first owner's: not a public or disposable inbox, not the misspelling of a provider's name, not a company domain that lapsed and was registered again, not an address that its provider gave to somebody new (GMX, mail.com, web.de and mailbox.org do that with old ones).\n\n` +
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
