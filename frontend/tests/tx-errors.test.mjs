// What the owner of a transaction that didn't work reads (app/lib/tx-errors.ts): why, and whether anything left
// their account. The refusals are mainnet's own answers (see sim-error.test.mjs for what each one was).

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import * as sdk from "@stellar/stellar-sdk";
import { simulationError } from "../app/lib/sim-error.ts";
import { explain, resultOf, unsent } from "../app/lib/tx-errors.ts";

const answers = JSON.parse(readFileSync(new URL("./fixtures/simulation-failures.json", import.meta.url), "utf8"));
/** What the page and the gateway throw for a call the simulation refuses. */
const refusal = (name) =>
  new Error(simulationError(sdk, { error: answers[name].error, events: answers[name].events.map((event) => sdk.xdr.DiagnosticEvent.fromXDR(event, "base64")) }));
/** The account that made those calls. */
const ACCOUNT = "GBER7ROBYH5NFFKXCDGTSMUKTDQ4U3MEUTUCPJRZZY6EYZVEFDBVNJNB";

test("a contract's refusal is explained, and the same number means different things from different contracts", () => {
  const says = {
    slippage: /price moved past the slippage/,
    tooSmall: /too little to trade/,
    reserve: /can't pay that much XLM: Stellar keeps part of it as a reserve/,
    noTrustline: /^Your account has no trustline for USDC/,
    noAccount: /no Stellar account yet\. Send at least 1 XLM/,
    recipientNoTrustline: /^The recipient can't receive USDC yet/,
    moreHitzThanHeld: /HITZ token turned this down: the account has less HITZ than that, or it's vaulted/,
  };
  for (const [name, words] of Object.entries(says)) {
    assert.match(explain(refusal(name), ACCOUNT), words, name);
    assert.doesNotMatch(explain(refusal(name), ACCOUNT), /HostError|Error\(|#\d/, name);
  }
});

test("a refusal nobody wrote words for says what the contract said", () => {
  const log = (code, data) => `HostError: Error(Contract, #${code})\n\nEvent log (newest first):\n   0: [Diagnostic Event] contract:CAS3J7GYLGXMF6TDJBBYYSE3HQ6BBSMLNUQ34T6TZMYMW2EVH34XOWMA, topics:[error, Error(Contract, #${code})], data:${data}`;
  assert.equal(explain(new Error(log(11, '["balance is deauthorized", "G"]'))), "Stellar would turn this down (balance is deauthorized).");
  // Without the events there is no telling which contract it was.
  assert.equal(explain(new Error("HostError: Error(Contract, #10)")), "Stellar would turn this down (Error(Contract, #10)).");
});

test("a line that is down says so, whatever the browser calls it", () => {
  // axios, Chrome, Safari and Firefox.
  for (const message of ["Network Error", "Failed to fetch", "Load failed", "NetworkError when attempting to fetch resource.", "timeout of 15000ms exceeded", "Request failed with status code 502"]) {
    assert.equal(explain(new Error(message)), "The network can't be reached right now. Check your connection.");
  }
});

test("what a wallet says is passed on, and anything that failed before sending says that nothing was sent", () => {
  assert.deepEqual(unsent(new Error("Your wallet sent back something else than it was asked to sign.")), {
    success: false,
    error: "Your wallet sent back something else than it was asked to sign. Nothing was sent.",
  });
  assert.deepEqual(unsent({ code: -1, message: "Locked" }), { success: false, error: "Locked. Nothing was sent." });
  assert.match(unsent(refusal("slippage"), ACCOUNT).error, /^The price moved past the slippage you allow\. Nothing was sent\.$/);
});

test("saying no in the wallet is marked as the owner's own decision, not as something that went wrong", () => {
  for (const message of ["You declined in Varial.", "Cancelled."]) {
    assert.deepEqual(unsent(new Error(message)), { success: false, error: `${message} Nothing was sent.`, declined: true });
  }
});

test("once it was sent, its owner reads whether anything was spent, and only an unknown end sends them to look it up", () => {
  const hash = "ab".repeat(32);
  assert.deepEqual(resultOf({ status: "SUCCESS", hash }, false), { success: true, hash });

  const failed = resultOf({ status: "FAILED", hash, code: "txFailed (invokeHostFunctionTrapped)" }, false);
  assert.match(failed.error, /Only the network fee was spent/);
  assert.equal(failed.hash, hash);
  assert.match(resultOf({ status: "FAILED", hash, code: null }, true).error, /Nothing was spent/);

  const codes = ["txBadSeq", "txBadAuth", "txNoAccount", "txInsufficientBalance", "txInsufficientFee", "txFeeBumpInnerFailed/txBadSeq", "txMalformed", null];
  for (const outcome of [{ status: "EXPIRED", hash }, ...codes.map((code) => ({ status: "REJECTED", hash, code }))]) {
    const result = resultOf(outcome, false);
    assert.match(result.error, /Nothing was spent/, outcome.code);
    assert.ok(!result.unsure && !result.hash);
  }
  const usedUp = (outcome) => !!resultOf({ hash, ...outcome }, false).usedUp;
  for (const outcome of [{ status: "FAILED", code: null }, { status: "EXPIRED" }]) assert.ok(usedUp(outcome), outcome.status);
  // Signed again, by the right account, with more XLM or a minute later, these three can still go through.
  const passing = codes.filter((code) => !usedUp({ status: "REJECTED", code }));
  assert.deepEqual(passing, ["txBadAuth", "txInsufficientBalance", "txInsufficientFee"]);

  const text = (code) => resultOf({ status: "REJECTED", hash, code }, false).error;
  assert.match(text("txMalformed"), /txMalformed/);
  assert.equal(text("txFeeBumpInnerFailed/txBadSeq"), text("txBadSeq"));

  const unknown = resultOf({ status: "UNKNOWN", hash, accepted: true }, false);
  assert.ok(unknown.unsure);
  assert.equal(unknown.hash, hash);
  assert.match(unknown.error, /may have gone through, so look it up/);
});
