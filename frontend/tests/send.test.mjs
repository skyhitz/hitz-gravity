// What becomes of a signed transaction (app/lib/send.ts). Someone who is told
// "it failed" does it again, so that has to be true, and the wait has to end.

import assert from "node:assert/strict";
import { afterEach, beforeEach, mock, test } from "node:test";
import * as StellarSdk from "@stellar/stellar-sdk";
import { sendAndFollow } from "../app/lib/send.ts";

const PASSPHRASE = StellarSdk.Networks.PUBLIC;
const START = Date.UTC(2026, 11, 30, 12);
const VALID_S = 300;

beforeEach(() => mock.timers.enable({ apis: ["setTimeout", "Date"], now: START }));
afterEach(() => mock.timers.reset());

const seconds = () => (Date.now() - START) / 1000;

/** A payment, valid until `validUntil` (ms); 0 for one that never expires. */
function signedPayment(validUntil = START + VALID_S * 1000) {
  const key = StellarSdk.Keypair.random();
  const timebounds = { minTime: 0, maxTime: validUntil / 1000 };
  const tx = new StellarSdk.TransactionBuilder(new StellarSdk.Account(key.publicKey(), "7"), { fee: "100", networkPassphrase: PASSPHRASE, timebounds })
    .addOperation(StellarSdk.Operation.payment({ destination: key.publicKey(), asset: StellarSdk.Asset.native(), amount: "1" }))
    .build();
  tx.sign(key);
  return tx;
}

/** The same with somebody else paying its fee, as our gateway does for an email account. */
function sponsored(tx) {
  const sponsor = StellarSdk.Keypair.random();
  const bump = StellarSdk.TransactionBuilder.buildFeeBumpTransaction(sponsor, "200", tx, PASSPHRASE);
  bump.sign(sponsor);
  return bump;
}

/**
 * The network's result for a transaction, as the SDK hands it over: `txTooLate`, or `txFailed` with the call's own
 * code; `txFeeBumpInnerFailed/` before it for one in a fee bump.
 */
function networkResult(code, op) {
  const { xdr } = StellarSdk;
  const [bumped, inner] = code.includes("/") ? [true, code.split("/")[1]] : [false, code];
  const body = (Kind) =>
    inner === "txFailed" ? Kind.txFailed([xdr.OperationResult.opInner(xdr.OperationResultTr.invokeHostFunction(xdr.InvokeHostFunctionResult[op]()))]) : Kind[inner]();
  const zero = xdr.Int64.fromString("0");
  const result = bumped
    ? xdr.TransactionResultResult.txFeeBumpInnerFailed(
        new xdr.InnerTransactionResultPair({
          transactionHash: Buffer.alloc(32),
          result: new xdr.InnerTransactionResult({ feeCharged: zero, result: body(xdr.InnerTransactionResultResult), ext: new xdr.InnerTransactionResultExt(0) }),
        })
      )
    : body(xdr.TransactionResultResult);
  return new xdr.TransactionResult({ feeCharged: zero, result, ext: new xdr.TransactionResultExt(0) });
}

const offline = () => {
  throw new Error("Network Error");
};

/**
 * An RPC server on a network that closes a ledger every 5 seconds. `send`
 * answers each send in turn (the last one for good) with a status, a result
 * code, "lost" (it went out, the answer didn't come back) or "offline".
 * What went out is in the first ledger that closes `takes` seconds later.
 * `ledgerAt` and `remembers` are the newest and the oldest ledger the server
 * knows, in seconds from the start.
 */
function network({ send = ["PENDING"], takes = 4, end = "SUCCESS", look = () => {}, ledgerAt = seconds, remembers = -86_400 } = {}) {
  const net = { sent: 0, looks: 0, outAt: null };
  const landed = () => net.outAt !== null && Math.ceil((net.outAt + takes) / 5) * 5 <= seconds();
  return Object.assign(net, {
    async sendTransaction() {
      const answer = send[Math.min(net.sent, send.length - 1)];
      net.sent += 1;
      if (answer === "offline") offline();
      if (answer === "lost") {
        net.outAt ??= seconds();
        offline();
      }
      if (["PENDING", "DUPLICATE"].includes(answer)) net.outAt ??= seconds();
      if (["PENDING", "DUPLICATE", "TRY_AGAIN_LATER"].includes(answer)) return { status: answer };
      return { status: "ERROR", errorResult: networkResult(answer) };
    },
    async getTransaction() {
      net.looks += 1;
      look(net);
      const known = {
        latestLedgerCloseTime: START / 1000 + Math.floor(ledgerAt() / 5) * 5,
        oldestLedgerCloseTime: START / 1000 + remembers,
      };
      if (end === "never" || !landed()) return { status: "NOT_FOUND", ...known };
      return end === "SUCCESS" ? { status: "SUCCESS", ...known } : { status: "FAILED", ...known, resultXdr: networkResult("txFailed", end) };
    },
  });
}

/** Runs it to its end, the clock moving half a second at a time, and says how long it took. */
async function follow(net, tx = signedPayment(), waitS) {
  const from = seconds();
  let outcome;
  sendAndFollow(net, tx, waitS).then((o) => (outcome = o));
  while (!outcome) {
    await new Promise(setImmediate);
    assert.ok(seconds() < 1000, "still waiting after 1000 seconds");
    if (!outcome) mock.timers.tick(500);
  }
  assert.equal(outcome.hash, tx.hash().toString("hex"));
  return { ...outcome, after: seconds() - from };
}

test("a transaction that lands is a success as soon as its ledger closes", async () => {
  const net = network();
  const { status, after } = await follow(net);
  assert.equal(status, "SUCCESS");
  assert.equal(net.sent, 1);
  assert.ok(after <= 7, `took ${after} s`);
});

test("one the network has already is followed the same way", async () => {
  const net = network({ send: ["DUPLICATE"] });
  assert.equal((await follow(net)).status, "SUCCESS");
  assert.equal(net.sent, 1);
});

test("a network that is busy is asked again until it takes it", async () => {
  const net = network({ send: ["TRY_AGAIN_LATER", "TRY_AGAIN_LATER", "PENDING"] });
  assert.equal((await follow(net)).status, "SUCCESS");
  assert.equal(net.sent, 3);
});

test("without a connection it is sent again once there is one", async () => {
  const net = network({ send: ["offline", "offline", "PENDING"], look: ({ sent }) => sent < 3 && offline() });
  assert.equal((await follow(net)).status, "SUCCESS");
});

test("one that went out although the answer was lost is found, not reported as failed", async () => {
  // Sent again, the network knows it still; and once it is in a ledger, its sequence number is used up.
  for (const again of ["DUPLICATE", "txBadSeq"]) {
    assert.equal((await follow(network({ send: ["lost", again] }))).status, "SUCCESS", again);
  }
});

test("a refusal is final, says why, and means nothing happened", async () => {
  for (const code of ["txInsufficientBalance", "txBadAuth", "txNoAccount", "txInsufficientFee"]) {
    const net = network({ send: [code] });
    const { status, code: why, after } = await follow(net);
    assert.deepEqual([status, why], ["REJECTED", code]);
    assert.equal(net.sent, 1);
    assert.ok(after < 2, `took ${after} s`);
  }
});

test("a sequence number refused by a server that is a ledger behind is tried again before giving up", async () => {
  assert.equal((await follow(network({ send: ["txBadSeq", "txBadSeq", "PENDING"] }))).status, "SUCCESS");
  const { status, code, after } = await follow(network({ send: ["txBadSeq"] }));
  assert.deepEqual([status, code], ["REJECTED", "txBadSeq"]);
  assert.ok(after < 15, `took ${after} s`);
});

test("one that ran and failed is told apart from one that never ran, with the reason", async () => {
  const { status, code } = await follow(network({ end: "invokeHostFunctionTrapped" }));
  assert.deepEqual([status, code], ["FAILED", "txFailed (invokeHostFunctionTrapped)"]);
});

test("one that no ledger takes ends as expired, once no ledger can take it anymore", async () => {
  const { status, after } = await follow(network({ end: "never" }));
  assert.equal(status, "EXPIRED");
  assert.ok(after > VALID_S && after < VALID_S + 30, `took ${after} s`);
});

test("one signed too late is expired at once", async () => {
  const tx = signedPayment();
  mock.timers.tick((VALID_S + 20) * 1000);
  const { status, after } = await follow(network({ send: ["txTooLate"] }), tx);
  assert.equal(status, "EXPIRED");
  assert.ok(after < 2, `took ${after} s`);
});

test("a line that drops while waiting is no failure", async () => {
  assert.equal((await follow(network({ look: ({ looks }) => looks % 3 && offline() }))).status, "SUCCESS");
});

test("without a word from the network it ends as unknown, and only after its validity has run out", async () => {
  const { status, after } = await follow(network({ look: offline }));
  assert.equal(status, "UNKNOWN");
  assert.ok(after > VALID_S && after < VALID_S + 120, `took ${after} s`);
});

test("a phone that slept through it asks again before it says it can't tell", async () => {
  // The first look goes out before it sleeps, and the next few find the line still down.
  const net = network({
    look: ({ looks }) => {
      if (looks === 1) mock.timers.tick(1_200_000);
      if (looks < 5) offline();
    },
  });
  let outcome;
  sendAndFollow(net, signedPayment()).then((o) => (outcome = o));
  while (!outcome) {
    await new Promise(setImmediate);
    if (!outcome) mock.timers.tick(500);
  }
  assert.equal(outcome.status, "SUCCESS");
});

test("a phone whose clock is minutes off still hears how it ended", async () => {
  for (const off of [-240, 240]) {
    // One minute of validity by the network's clock, which is `off` seconds from the phone's.
    const tx = signedPayment(START + (off + 60) * 1000);
    const ledgerAt = () => seconds() + off;
    assert.equal((await follow(network({ takes: 20, ledgerAt }), tx)).status, "SUCCESS", `${off} s`);
    mock.timers.setTime(START);
    assert.equal((await follow(network({ end: "never", ledgerAt }), tx)).status, "EXPIRED", `${off} s`);
    mock.timers.setTime(START);
  }
});

test("a server whose ledger stands still is not waited for without end", async () => {
  const { status, after } = await follow(network({ end: "never", ledgerAt: () => 0 }));
  assert.equal(status, "UNKNOWN");
  assert.ok(after < VALID_S + 120, `took ${after} s`);
});

test("one from longer ago than the server remembers is unknown, not expired", async () => {
  const tx = signedPayment(START - 9 * 86_400_000);
  assert.equal((await follow(network({ send: ["txBadSeq"], remembers: -7 * 86_400 }), tx)).status, "UNKNOWN");
});

test("one that never expires isn't called expired", async () => {
  assert.equal((await follow(network({ takes: 30 }), signedPayment(0))).status, "SUCCESS");
});

test("a caller that has to answer in time hears whether the network took it", async () => {
  const waiting = await follow(network({ end: "never" }), undefined, 25);
  assert.deepEqual([waiting.status, waiting.accepted], ["UNKNOWN", true]);
  assert.ok(waiting.after >= 25 && waiting.after < 30, `took ${waiting.after} s`);
  const busy = await follow(network({ send: ["TRY_AGAIN_LATER"] }), undefined, 25);
  assert.deepEqual([busy.status, busy.accepted], ["UNKNOWN", false]);
});

test("one whose fee somebody else pays is judged by what is inside", async () => {
  const lost = network({ send: ["lost", "txFeeBumpInnerFailed/txBadSeq"] });
  assert.equal((await follow(lost, sponsored(signedPayment()))).status, "SUCCESS");
  const refused = await follow(network({ send: ["txFeeBumpInnerFailed/txNoAccount"] }), sponsored(signedPayment()));
  assert.deepEqual([refused.status, refused.code], ["REJECTED", "txFeeBumpInnerFailed/txNoAccount"]);
  assert.equal((await follow(network({ end: "never" }), sponsored(signedPayment()))).status, "EXPIRED");
});

test("a request that never comes back doesn't hold it up", async () => {
  const net = network();
  const look = net.getTransaction;
  net.getTransaction = () => (net.looks === 0 ? ((net.looks += 1), new Promise(() => {})) : look());
  const { status, after } = await follow(net);
  assert.equal(status, "SUCCESS");
  assert.ok(after < 40, `took ${after} s`);
});
