// The ledger of claim payouts: every leg of a legacy claim (its HITZ, its
// XLM) is paid once, whatever happens on the way.
//
// A claim is paid while its owner waits at the sign-in page, and two things
// go wrong there in real life: the same person signs in twice at once, and a
// transaction is sent whose outcome nobody hears. So, in D1 (`claim_payouts`,
// migration 0008):
//
//   1. One payer at a time. Paying a leg starts by taking its row, which one
//      request wins. The row is free again when that request ends, or after
//      LEASE_S if it died.
//   2. The hash before the transaction. A payment is signed, its hash and the
//      moment it expires are written down, and only then is it sent. Whoever
//      takes the leg next looks that transaction up before signing another:
//      if it landed the leg is paid, if it failed or expired it is safe to pay
//      again, and until one of those is certain nobody pays.
//
// A row holds an account and amounts, which are public on chain, and never
// the email.
//
// Erasable TypeScript without Worker bindings, run in Node by the tests.

export type Leg = "hitz" | "xlm";

/** A payment that has been signed: its hash, and the unix second after which no ledger can include it. */
export interface SignedPayment {
  hash: string;
  expiresAt: number;
}

/** "landed": the money moved. "void": it didn't and never will. "open": it still might, or nobody can say. */
export type PaymentOutcome = "landed" | "void" | "open";

/** The leg is being paid, or a payment was sent whose outcome isn't known yet. Try again in a few minutes. */
export class PayoutPending extends Error {
  constructor() {
    super("this claim is being paid");
  }
}

/** How long a request may hold a leg. Paying one takes under a minute: its transaction expires after 60 seconds. */
const LEASE_S = 180;

export interface PayoutNetwork {
  /** What became of a payment that was signed earlier. */
  outcome(payment: SignedPayment): Promise<PaymentOutcome>;
  /**
   * Build, sign and send the payment, and resolve with its hash once it has
   * landed. `signed` must be awaited before anything is sent: it writes the
   * payment down, and throws when this request no longer holds the leg.
   */
  send(signed: (payment: SignedPayment) => Promise<void>): Promise<string>;
}

/** Pay one leg of a claim, unless it was paid already. Resolves with the hash of the payment that did it. */
export async function payOnce(
  db: D1Database,
  { address, leg, amount }: { address: string; leg: Leg; amount: string },
  network: PayoutNetwork
): Promise<string> {
  const lease = crypto.randomUUID();
  const seconds = () => Math.floor(Date.now() / 1000);
  const at = () => new Date(Date.now()).toISOString();

  const taken = await db
    .prepare(
      "INSERT INTO claim_payouts (address, leg, amount, status, lease, lease_until, updated_at) VALUES (?1, ?2, ?3, 'open', ?4, ?5, ?6) " +
        "ON CONFLICT (address, leg) DO UPDATE SET lease = ?4, lease_until = ?5, updated_at = ?6 " +
        "WHERE claim_payouts.status = 'open' AND claim_payouts.lease_until <= ?7 " +
        "RETURNING tx_hash, expires_at"
    )
    .bind(address, leg, amount, lease, seconds() + LEASE_S, at(), seconds())
    .first<{ tx_hash: string | null; expires_at: number | null }>();
  if (!taken) {
    const row = await db
      .prepare("SELECT status, tx_hash FROM claim_payouts WHERE address = ?1 AND leg = ?2")
      .bind(address, leg)
      .first<{ status: string; tx_hash: string }>();
    if (row?.status === "paid") return row.tx_hash;
    throw new PayoutPending();
  }

  // The network has the last word: what landed is recorded whoever holds the leg.
  const paid = async (hash: string): Promise<string> => {
    await db
      .prepare("UPDATE claim_payouts SET status = 'paid', tx_hash = ?3, lease = NULL, lease_until = 0, updated_at = ?4 WHERE address = ?1 AND leg = ?2")
      .bind(address, leg, hash, at())
      .run();
    return hash;
  };

  try {
    if (taken.tx_hash) {
      const outcome = await network.outcome({ hash: taken.tx_hash, expiresAt: Number(taken.expires_at) });
      if (outcome === "landed") return await paid(taken.tx_hash);
      if (outcome === "open") throw new PayoutPending();
    }
    return await paid(
      await network.send(async ({ hash, expiresAt }) => {
        if (!(expiresAt > 0)) throw new Error("a payout must expire");
        const held = await db
          .prepare(
            "UPDATE claim_payouts SET amount = ?3, tx_hash = ?4, expires_at = ?5, updated_at = ?6 " +
              "WHERE address = ?1 AND leg = ?2 AND status = 'open' AND lease = ?7 RETURNING address"
          )
          .bind(address, leg, amount, hash, expiresAt, at(), lease)
          .first();
        if (!held) throw new PayoutPending();
      })
    );
  } finally {
    // Free for the next attempt, which starts by looking up what this one sent.
    await db
      .prepare("UPDATE claim_payouts SET lease = NULL, lease_until = 0 WHERE address = ?1 AND leg = ?2 AND lease = ?3")
      .bind(address, leg, lease)
      .run()
      .catch(() => {});
  }
}

/** The legs of this account's claim that were paid, each with its transaction. */
export async function paidLegs(db: D1Database, address: string): Promise<Partial<Record<Leg, string>>> {
  const { results } = await db
    .prepare("SELECT leg, tx_hash FROM claim_payouts WHERE address = ?1 AND status = 'paid'")
    .bind(address)
    .all<{ leg: Leg; tx_hash: string }>();
  return Object.fromEntries(results.map((row) => [row.leg, row.tx_hash]));
}

/** Whether the operator has checked this account's claim and released it (`claim_releases`). */
export async function isReleased(db: D1Database, address: string): Promise<boolean> {
  return (await db.prepare("SELECT 1 AS x FROM claim_releases WHERE address = ?1").bind(address).first()) !== null;
}
