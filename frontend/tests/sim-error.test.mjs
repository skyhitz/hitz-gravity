// Why a call would fail, from what the RPC answers now: the code in `error`, the reasons in `events`.
//
// fixtures/simulation-failures.json holds mainnet's own answers (RPC 30.0.1, Dec 30, 2026) to calls that
// can't succeed, read-only simulations from a public account:
//   slippage               a vault swap that asks for more HITZ than its price gives
//   tooSmall               a vault swap of 0.0000001 HITZ
//   reserve                a vault swap of more XLM than the account can spend
//   noTrustline            a vault swap into USDC by an account that can't hold it
//   noAccount              0.1 XLM to an address with no account
//   recipientNoTrustline   USDC to an address that can't hold it
//   moreHitzThanHeld       a transfer of more HITZ than the account has

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import * as sdk from "@stellar/stellar-sdk";
import { simulationError } from "../app/lib/sim-error.ts";

const answers = JSON.parse(readFileSync(new URL("./fixtures/simulation-failures.json", import.meta.url), "utf8"));
const failure = (name) => {
  const { error, events } = answers[name];
  return { error, events: events.map((event) => sdk.xdr.DiagnosticEvent.fromXDR(event, "base64")) };
};
const VAULT = "CDEISYZM526FZJ4PDWNVKD7UHXFO4ATT46K47YTUQAOLWZQV64ANNBWU";
const XLM = "CAS3J7GYLGXMF6TDJBBYYSE3HQ6BBSMLNUQ34T6TZMYMW2EVH34XOWMA";
const USDC = "CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75";
const HITZ = "CBAPZAZNNB4X3VPXV2LYA5RMV7XHXIVREES2GG7R5GUXDZ4R4CKOY4EU";
/** The event it all started with, as the last line of the log. */
const origin = (name) => simulationError(sdk, failure(name)).split("\n").at(-1);

test("the event that caused the failure says which contract and why", () => {
  assert.match(origin("slippage"), new RegExp(`contract:${VAULT}, topics:\\[error, Error\\(Contract, #3\\)\\], data:\\["failing with contract error", 3\\]`));
  assert.match(origin("reserve"), new RegExp(`contract:${XLM}, topics:\\[error, Error\\(Contract, #10\\)\\], data:\\["resulting balance is not within the allowed range", `));
  assert.match(origin("noTrustline"), new RegExp(`contract:${USDC}, .*#13\\)\\], data:\\["trustline entry is missing for account", `));
  assert.match(origin("noAccount"), new RegExp(`contract:${XLM}, .*#14\\)\\], data:\\["transfer amount is below minimum balance for new account", 1000000, 10000000\\]`));
  assert.match(origin("moreHitzThanHeld"), new RegExp(`contract:${HITZ}, .*Error\\(WasmVm, InvalidAction\\)\\], data:\\["VM call trapped: UnreachableCodeReached", "transfer"\\]`));
});

test("the code stays first and only error events are listed, newest first", () => {
  const text = simulationError(sdk, failure("reserve"));
  assert.ok(text.startsWith("HostError: Error(Contract, #10)\n\nEvent log (newest first):\n   0: [Diagnostic Event] "));
  assert.equal(text.match(/\[Diagnostic Event\]/g).length, 3);
  assert.doesNotMatch(text, /fn_call/);
});

test("without events there is only the code, and a log that came with it is left alone", () => {
  assert.equal(simulationError(sdk, { error: "HostError: Error(Contract, #3)" }), "HostError: Error(Contract, #3)");
  assert.equal(simulationError(sdk, { error: "HostError: Error(Contract, #3)", events: [] }), "HostError: Error(Contract, #3)");
  const old = "HostError: Error(Contract, #3)\n\nEvent log (newest first):\n   0: [Diagnostic Event] topics:[error, Error(Contract, #3)]";
  assert.equal(simulationError(sdk, { ...failure("slippage"), error: old }), old);
});
