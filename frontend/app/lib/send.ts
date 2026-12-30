/**
 * send.ts: sends a signed transaction and follows it to a definite answer.
 *
 * Someone who is told that a swap failed does it again. So "failed" is only
 * said when it is certain, and a line that drops says nothing: phones lose
 * theirs all the time, right when their owner comes back from the wallet's
 * app. The same signed transaction can be sent any number of times and lands
 * once at most, so sending it again is always safe.
 *
 * The page sends every transaction with this (sendSigned in stellar.ts), and
 * the Worker the ones its API relays (submitTransaction in
 * functions/_lib/vault-api.ts). The arbitrage bot follows its own by the same
 * rules (submit() in functions/_lib/arb.ts).
 */

import type * as StellarSdk from "@stellar/stellar-sdk";

type Server = Pick<StellarSdk.rpc.Server, "sendTransaction" | "getTransaction">;

export type Outcome = { hash: string } & (
  | { status: "SUCCESS"; seen: StellarSdk.rpc.Api.GetSuccessfulTransactionResponse }
  /** It ran and failed. The network fee was spent and nothing else moved. */
  | { status: "FAILED"; code: string | null; seen: StellarSdk.rpc.Api.GetFailedTransactionResponse }
  /** The network turned it down before it ran. Nothing moved. */
  | { status: "REJECTED"; code: string | null }
  /** No ledger took it while it was valid, and none can anymore. Nothing moved. */
  | { status: "EXPIRED" }
  /** Not known yet when the wait was over. It may have gone through, or still do; `accepted` if the network took it. */
  | { status: "UNKNOWN"; accepted: boolean }
);

/** How long one request may take before it counts as unanswered. */
const ANSWER_MS = 15_000;
/** Servers can be a ledger or two apart: a ledger this far past a transaction's validity settles that it isn't coming. */
const GRACE_S = 10;
/** How long after its validity to stop asking: the network is silent, or this server's ledger stands still. */
const GIVE_UP_S = 90;
/** A silent network is asked this many times in a row first: a phone that slept has a clock that moved on without it. */
const GIVE_UP_AFTER = 5;
/** The longest validity to wait out. Ours are 5 minutes at most. */
const LONGEST_S = 300;
/** How often a refused sequence number is tried: the server may not know the account's last transaction yet. */
const SEQUENCE_TRIES = 4;

/** `waitS` is for callers that have to answer themselves: after that many seconds it is UNKNOWN. */
export async function sendAndFollow(
  server: Server,
  tx: StellarSdk.Transaction | StellarSdk.FeeBumpTransaction,
  waitS = Infinity
): Promise<Outcome> {
  const hash = tx.hash().toString("hex");
  const { timeBounds } = "innerTransaction" in tx ? tx.innerTransaction : tx;
  const validUntil = Number(timeBounds?.maxTime ?? 0) || Infinity;
  const start = Date.now() / 1000;
  // From now, not from its validity alone: the phone's clock and the one that set it can be minutes apart.
  const giveUpAt = start + Math.min(Math.max(validUntil - start, 0), LONGEST_S) + GIVE_UP_S;
  let accepted = false;
  let refusals = 0;
  let silence = 0;

  for (let looks = 1; ; looks++) {
    let refused: string | null | undefined;
    if (!accepted) {
      const sent = await answer(server.sendTransaction(tx));
      if (sent?.status === "ERROR") refused = resultCode(sent.errorResult);
      else accepted = sent !== null && sent.status !== "TRY_AGAIN_LATER";
    }

    // Before believing a refusal too: one whose answer was lost may have landed,
    // and sent again its sequence number is then used up.
    const seen = await answer(server.getTransaction(hash));
    silence = seen ? 0 : silence + 1;
    if (seen?.status === "SUCCESS") return { status: "SUCCESS", hash, seen };
    if (seen?.status === "FAILED") return { status: "FAILED", hash, seen, code: resultCode(seen.resultXdr) };
    if (seen && seen.latestLedgerCloseTime > validUntil + GRACE_S) {
      // Longer ago than the server remembers, there is no telling.
      return seen.oldestLedgerCloseTime > validUntil ? { status: "UNKNOWN", hash, accepted } : { status: "EXPIRED", hash };
    }
    if (seen && refused !== undefined && reason(refused) !== "txTooLate") {
      refusals += 1;
      if (reason(refused) !== "txBadSeq" || refusals === SEQUENCE_TRIES) return { status: "REJECTED", hash, code: refused };
    }

    const now = Date.now() / 1000;
    if (now >= start + waitS || (now > giveUpAt && (seen || silence >= GIVE_UP_AFTER))) return { status: "UNKNOWN", hash, accepted };
    const pause = !accepted ? 2000 : looks < 20 ? 1000 : 3000;
    await new Promise((resolve) => setTimeout(resolve, pause));
  }
}

/** What a request came back with, or null when it failed or took too long. */
function answer<T>(request: Promise<T>): Promise<T | null> {
  return new Promise((resolve) => {
    const late = setTimeout(() => resolve(null), ANSWER_MS);
    request
      .catch(() => null)
      .then((value) => {
        clearTimeout(late);
        resolve(value);
      });
  });
}

/**
 * Stellar's code for a transaction it refused or that failed, such as
 * `txBadSeq` or `txFailed (invokeHostFunctionTrapped)`, after
 * `txFeeBumpInnerFailed/` when it was in a fee bump. Null when unreadable.
 */
export function resultCode(result: StellarSdk.xdr.TransactionResult | undefined): string | null {
  if (!result) return null;
  try {
    const outer = result.result();
    const bumped = outer.switch().name === "txFeeBumpInnerFailed";
    const inner = bumped ? outer.innerResultPair().result().result() : outer;
    const code = `${bumped ? "txFeeBumpInnerFailed/" : ""}${inner.switch().name}`;
    const op = inner.switch().name === "txFailed" ? inner.results()[0] : undefined;
    const opCode = op?.switch().name === "opInner" ? op.tr().value().switch().name : op?.switch().name;
    return opCode ? `${code} (${opCode})` : code;
  } catch {
    return null;
  }
}

/** The part of a code that says what was wrong: `txBadSeq`, in a fee bump or not. */
export function reason(code: string | null): string {
  return (code ?? "").replace(/^txFeeBumpInnerFailed\//, "").split(" ")[0];
}
