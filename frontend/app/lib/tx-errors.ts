/**
 * tx-errors.ts: what the owner of a transaction that didn't work reads.
 *
 * They need to know why, and whether anything left their account: told only
 * that it failed, people do it again. The page and the Worker's gateway for
 * email accounts use the same words.
 */

import { errorMessage } from "./errors.ts";
import { reason, type Outcome } from "./send.ts";
import { HITZ_CONTRACT, USDC_SAC, VAULT_CONTRACT, XLM_SAC } from "./site.ts";

export interface TxResult {
  success: boolean;
  /** Its transaction, when there is one on the network to look at. */
  hash?: string;
  /** The amount the contract answered with, in the asset's smallest unit: for a swap, what it paid out. */
  returned?: string;
  /** Why it didn't succeed and what that means for their money, for its owner to read. */
  error?: string;
  /** It may have gone through all the same: its owner has to look before trying again. */
  unsure?: boolean;
  /** Its owner's own decision, not something that went wrong. */
  declined?: boolean;
  /** This very transaction can't go through anymore. Only /sign cares: everywhere else trying again makes a new one. */
  usedUp?: boolean;
}

/** The outcome of a transaction that was sent. `sponsored`: somebody else pays its network fee. */
export function resultOf(outcome: Outcome, sponsored: boolean): TxResult {
  const { hash, status } = outcome;
  switch (status) {
    case "SUCCESS":
      return { success: true, hash };
    case "FAILED":
      return {
        success: false,
        hash,
        usedUp: true,
        error: `Stellar ran this and it failed: something changed on the way, such as the price or your balance. ${sponsored ? "Nothing was spent." : "Only the network fee was spent."}`,
      };
    case "REJECTED": {
      const code = reason(outcome.code);
      const why = REFUSED[code] ?? `Stellar turned this down${outcome.code ? ` (${outcome.code})` : ""}.`;
      return { success: false, usedUp: !FOR_NOW.has(code), error: `${why} Nothing was spent.` };
    }
    case "EXPIRED":
      return { success: false, usedUp: true, error: "This took too long and expired before Stellar included it. Nothing was spent, so it's safe to try again." };
    case "UNKNOWN":
      return { success: false, hash, unsure: true, error: "Stellar can't be reached to check on this. It may have gone through, so look it up before you try again." };
  }
}

/** Why the network turned a transaction down, by Stellar's code for it. */
const REFUSED: Record<string, string> = {
  txBadSeq: "Another transaction from your account went first, so Stellar turned this one down.",
  txBadAuth: "The signature isn't from the account you connected. Choose that account in your wallet.",
  txNoAccount: "Your account isn't open on Stellar yet: it needs some XLM first.",
  txInsufficientBalance: "Your account needs a little more XLM for the network fee.",
  txInsufficientFee: "Stellar is very busy and turned this down. Please try again in a minute.",
};

/** Refusals that pass: signed by the right account, with more XLM or once Stellar is less busy, the same transaction still goes through. */
const FOR_NOW = new Set(["txBadAuth", "txInsufficientBalance", "txInsufficientFee"]);

/** What went wrong before there was anything to send. `account` is the one that would have sent it. */
export function unsent(err: unknown, account?: string): TxResult {
  const why = explain(err, account);
  // In the words of lib/wallet-request.ts.
  return { success: false, error: `${why} Nothing was sent.`, ...(/^(Cancelled\.|You declined)/.test(why) && { declined: true }) };
}

/** Why a call failed, whatever was thrown: a refusal by a contract, a line that is down, a wallet's own words. */
export function explain(err: unknown, account?: string): string {
  const message = errorMessage(err).trim();
  if (message.startsWith("HostError")) return explainRefusal(message, account);
  if (/network ?error|failed to fetch|load failed|timeout|timed out|(status code|HTTP) 5\d\d/i.test(message)) {
    return "The network can't be reached right now. Check your connection.";
  }
  return /[.!?]$/.test(message) ? message : `${message}.`;
}

/** The event a failure started with: the last line of the log that simulationError (sim-error.ts) writes. */
const ORIGIN = /contract:(C\w{55}), topics:\[error, Error\((\w+), #?(\w+)\)\], data:(.*)$/;

/**
 * Why a contract would refuse a call. The contract that raised the error
 * decides what its number means: #10 is a balance error from an asset's
 * contract and a trade that is too small from the vault. `account` is the one
 * that makes the call.
 */
function explainRefusal(error: string, account?: string): string {
  const [, contract, kind, code, data = ""] = ORIGIN.exec(error) ?? [];
  if (contract === HITZ_CONTRACT && kind === "WasmVm") {
    return "The HITZ token turned this down: the account has less HITZ than that, or it's vaulted and can only send HITZ to a registered pool, such as the vault.";
  }
  const known = kind === "Contract" && (contract === VAULT_CONTRACT ? VAULT[code] : asset(contract, code, data, account));
  if (known) return known;
  const words = /"([^"]+)"/.exec(data)?.[1] ?? /Error\([^)]*\)/.exec(error)?.[0] ?? "no reason given";
  return `Stellar would turn this down (${words}).`;
}

/** The vault's own errors (contracts/sovereign-vault/INTEGRATION.md). */
const VAULT: Record<string, string> = {
  1: "The vault can't trade that amount.",
  2: "The vault doesn't trade that pair.",
  3: "The price moved past the slippage you allow.",
  4: "That asset's pool has no liquidity yet.",
  6: "The pool's price moved out of the range you accept.",
  7: "The vault can't be the sender or the recipient.",
  9: "The vault has no pool for that asset.",
  10: "That's too little to trade: the payout rounds to zero after the fee.",
  11: "That's more than the vault can trade.",
};

/** The errors of the asset contracts: XLM, USDC and every other classic asset share them. */
function asset(contract: string, code: string, data: string, account?: string): string | undefined {
  const symbol = contract === XLM_SAC ? "XLM" : contract === USDC_SAC ? "USDC" : "this asset";
  switch (code) {
    case "6":
      return REFUSED.txNoAccount;
    case "10":
      return contract === XLM_SAC
        ? "Your account can't pay that much XLM: Stellar keeps part of it as a reserve. Try a smaller amount."
        : `Your account doesn't have enough ${contract === USDC_SAC ? "USDC" : "of this asset"}.`;
    case "13":
      return account && !data.includes(account)
        ? `The recipient can't receive ${symbol} yet: their account has no trustline for it. HITZ can be sent to anyone.`
        : `Your account has no trustline for ${symbol}. Add it in your wallet first.`;
    // XLM opens the account it is sent to, when there is enough of it.
    case "14":
      return "The recipient has no Stellar account yet. Send at least 1 XLM to open it, or send HITZ, which needs no account.";
  }
}
