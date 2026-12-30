// How a signed transaction gets to the network and what the Worker says became of it: the gateway that signs for
// email accounts, the public endpoint that relays a signed swap, and the Terminal's payments. The whole Worker
// against the simulated network of helpers/worker.mjs.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import * as StellarSdk from "@stellar/stellar-sdk";
import { deploy, now, PAID_OUT, wait } from "./helpers/worker.mjs";

const { liveChain } = await import("../functions/_lib/terminal/chain.ts");
const { explainFailure, VAULT_ID } = await import("../functions/_lib/vault-api.ts");
const { simulationError } = await import("../app/lib/sim-error.ts");

const PASSPHRASE = StellarSdk.Networks.PUBLIC;
const XLM = StellarSdk.Asset.native().contractId(PASSPHRASE);
const EMAIL = "ana@example.com";
const TREASURY = StellarSdk.Keypair.random().publicKey();

const address = (id) => StellarSdk.Address.fromString(id).toScVal();
const i128 = (value) => StellarSdk.nativeToScVal(value, { type: "i128" });
/** Sells 5 XLM for HITZ, which go to `to`. */
const swapArgs = (hitz, from, to = from) => [address(from), address(to), address(XLM), address(hitz), i128(50_000_000n), i128(1n)];

/** A vault swap signed by an account that was opened for it, valid for a minute. */
function walletSwap(w, { to, operations = 1, key = StellarSdk.Keypair.random(), sequence = "100" } = {}) {
  if (!w.net.has(key.publicKey())) w.net.open(key.publicKey(), "100");
  const builder = new StellarSdk.TransactionBuilder(new StellarSdk.Account(key.publicKey(), sequence), {
    fee: "1000",
    networkPassphrase: PASSPHRASE,
    timebounds: { minTime: 0, maxTime: Math.floor(now() / 1000) + 60 },
  });
  const call = new StellarSdk.Contract(VAULT_ID).call("swap", ...swapArgs(w.env.HITZ_CONTRACT_ID, key.publicKey(), to));
  for (let i = 0; i < operations; i++) builder.addOperation(call);
  const tx = builder.build();
  tx.sign(key);
  return tx;
}

/** The same with somebody else paying its fee. */
function sponsored(w, tx) {
  const payer = StellarSdk.Keypair.random();
  w.net.open(payer.publicKey(), "100");
  const bump = StellarSdk.TransactionBuilder.buildFeeBumpTransaction(payer, "2000", tx, PASSPHRASE);
  bump.sign(payer);
  return bump;
}

const nameOf = (tx) => tx.hash().toString("hex");

// ─── The gateway ─────────────────────────────────────────────────────────────

/** A browser signed in by email. */
async function signedIn(w) {
  const browser = w.browser();
  await browser.post("/api/auth/login", { email: EMAIL });
  await browser.post("/api/auth/verify", { token: w.linkFor(EMAIL) });
  return { browser, account: await w.addressOf(EMAIL) };
}

const swapCall = (w, account) => ({
  contractId: VAULT_ID,
  method: "swap",
  argsXdr: swapArgs(w.env.HITZ_CONTRACT_ID, account).map((arg) => arg.toXDR("base64")),
});

test("the gateway hands the signed transaction over and sends nothing: an answer that got lost never cost anybody anything", async () => {
  const w = await deploy();
  const { browser, account } = await signedIn(w);
  w.net.open(account, "10");
  const { status, body } = await browser.post("/api/gateway/sign", swapCall(w, account));
  assert.equal(status, 200, JSON.stringify(body));
  assert.deepEqual(w.net.sent, []);

  const envelope = StellarSdk.TransactionBuilder.fromXDR(body.xdr, PASSPHRASE);
  const inner = envelope.innerTransaction;
  assert.equal(envelope.feeSource, w.sponsor);
  assert.equal(inner.source, account);
  assert.equal(inner.sequence, "101");
  const goodFor = Number(inner.timeBounds.maxTime) - now() / 1000;
  assert.ok(goodFor > 50 && goodFor <= 60, `valid for ${goodFor} s`);

  // What the page does with it.
  const chain = liveChain(w.env, null);
  assert.equal((await chain.submit(body.xdr)).status, "SUCCESS");
  assert.deepEqual(w.net.swapped.map((s) => [s.from, s.amountIn]), [[account, 50_000_000n]]);
});

test("the first transaction of an email opens its account first, and only once", async () => {
  const w = await deploy();
  const { browser, account } = await signedIn(w);
  const first = await browser.post("/api/gateway/sign", swapCall(w, account));
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.ok(w.net.has(account));
  assert.equal(w.net.sent.length, 1);
  // The page lost the answer, and its visitor tries again.
  const again = await browser.post("/api/gateway/sign", swapCall(w, account));
  assert.equal(again.status, 200);
  assert.equal(w.net.sent.length, 1);
});

test("a page from before the gateway's change is told to reload, and nothing is signed for it", async () => {
  const w = await deploy();
  const { browser, account } = await signedIn(w);
  const { status, body } = await browser.post("/api/gateway/execute", swapCall(w, account));
  assert.deepEqual([status, body], [410, { error: "This page is from before an update. Reload it, then try again." }]);
});

test("a session that ended is told so in words", async () => {
  const w = await deploy();
  const { status, body } = await w.browser().post("/api/gateway/sign", {});
  assert.deepEqual([status, body], [401, { error: "You've been signed out. Sign in with your email again." }]);
});

test("the recipient of a transfer is told even when this server's RPC hears of it a few seconds late", async () => {
  const w = await deploy();
  const { browser } = await signedIn(w);
  const recipient = "bea@example.com";
  const hash = w.net.transfer(StellarSdk.Keypair.random(), await w.addressOf(recipient), "2");
  wait(-4); // to 4 seconds before its ledger
  const { status, body } = await browser.post("/api/gateway/notify", { toEmail: recipient, hash });
  assert.equal(status, 200, JSON.stringify(body));
  assert.equal(w.mails.filter((m) => m.to === recipient).length, 1);
});

// ─── The public endpoint ─────────────────────────────────────────────────────

/** An agent sends its signed swap to the API. */
const submit = (w, tx) => w.browser().post("/api/v1/submit", { xdr: typeof tx === "string" ? tx : tx.toXDR() });

test("a swap that lands is reported with its hash", async () => {
  const w = await deploy();
  const tx = walletSwap(w);
  const { status, body } = await submit(w, tx);
  assert.deepEqual([status, body.status, body.hash], [200, "SUCCESS", nameOf(tx)]);
  // Sent again, by an agent that didn't get to read that.
  const again = await submit(w, tx);
  assert.deepEqual([again.status, again.body.status], [200, "SUCCESS"]);
  assert.equal(w.net.swapped.length, 1);
});

test("a swap whose answer got lost on the way is still reported as what it is", async () => {
  const w = await deploy();
  let sends = 0;
  w.net.answerLost = (method) => method === "sendTransaction" && ++sends === 1;
  const { status, body } = await submit(w, walletSwap(w));
  assert.deepEqual([status, body.status], [200, "SUCCESS"]);
  assert.deepEqual([sends, w.net.swapped.length], [2, 1], "sent twice, swapped once");
});

test("one the network took and says nothing about yet is pending, not failed", async () => {
  const w = await deploy();
  w.net.unreported = () => true;
  const tx = walletSwap(w);
  const { status, body } = await submit(w, tx);
  assert.deepEqual([status, body.status, body.hash], [202, "PENDING", nameOf(tx)]);
});

test("only one the network never took is to be sent again", async () => {
  const w = await deploy();
  w.net.rpcDown = (method) => method === "sendTransaction";
  const { status, body } = await submit(w, walletSwap(w));
  assert.deepEqual([status, body.code], [503, "try_again_later"], JSON.stringify(body));
  assert.deepEqual(w.net.swapped, []);
});

test("one that ran and failed, and one the network turned down, say which", async () => {
  const w = await deploy();
  w.net.fails = () => true;
  const failed = await submit(w, walletSwap(w));
  assert.deepEqual([failed.status, failed.body.code, failed.body.result_code], [422, "failed", "txFailed"], JSON.stringify(failed.body));

  const refused = await submit(w, walletSwap(w, { sequence: "7" }));
  assert.deepEqual([refused.status, refused.body.code, refused.body.result_code], [422, "rejected", "txBadSeq"], JSON.stringify(refused.body));

  const late = walletSwap(w);
  wait(300);
  const expired = await submit(w, late);
  assert.deepEqual([expired.status, expired.body.code, expired.body.result_code], [422, "rejected", "txTooLate"], JSON.stringify(expired.body));
});

test("an agent is told why its swap would fail, from what the RPC answers now", () => {
  // Mainnet's own answers: tests/sim-error.test.mjs says what each one was.
  const answers = JSON.parse(readFileSync(new URL("./fixtures/simulation-failures.json", import.meta.url), "utf8"));
  const code = (name) => {
    const { error, events } = answers[name];
    return explainFailure(simulationError(StellarSdk, { error, events: events.map((event) => StellarSdk.xdr.DiagnosticEvent.fromXDR(event, "base64")) })).code;
  };
  assert.deepEqual(["slippage", "tooSmall", "reserve", "noTrustline"].map(code), ["slippage", "trade_too_small", "insufficient_balance", "no_trustline"]);
});

// ─── The Terminal's payments ─────────────────────────────────────────────────

test("a payment reads the same by either of a fee bump's names, and carries the ledger's own", async () => {
  const w = await deploy();
  const chain = liveChain(w.env, null);
  const inner = walletSwap(w, { to: TREASURY });
  const outer = sponsored(w, inner);
  assert.notEqual(nameOf(inner), nameOf(outer));

  // Before it's sent: which swap it is, named the way a checkout knows it.
  const opened = chain.open(outer.toXDR());
  assert.equal(opened.hash, nameOf(inner));
  assert.deepEqual(opened.call, { from: inner.source, to: TREASURY, tokenIn: XLM, tokenOut: w.env.HITZ_CONTRACT_ID, amountIn: 50_000_000n, minOut: 1n });
  assert.equal(await chain.readTx(nameOf(inner)), null);

  assert.equal((await chain.submit(outer.toXDR())).status, "SUCCESS");
  const [byInner, byOuter] = [await chain.readTx(nameOf(inner)), await chain.readTx(nameOf(outer))];
  assert.deepEqual(byInner, byOuter);
  assert.deepEqual([byInner.hash, byInner.status, byInner.call, byInner.bought], [nameOf(outer), "SUCCESS", opened.call, PAID_OUT]);
});

test("a payment nobody sponsored has one name, and a failed one bought nothing", async () => {
  const w = await deploy();
  const chain = liveChain(w.env, null);
  const tx = walletSwap(w, { to: TREASURY });
  assert.equal(chain.open(tx.toXDR()).hash, nameOf(tx));
  w.net.fails = () => true;
  assert.equal((await chain.submit(tx.toXDR())).status, "FAILED");
  const read = await chain.readTx(nameOf(tx));
  assert.deepEqual([read.hash, read.status, read.bought], [nameOf(tx), "FAILED", null]);
});

test("anything but a single vault swap is no payment, and garbage is no transaction", async () => {
  const w = await deploy();
  const chain = liveChain(w.env, null);
  assert.equal(chain.open(walletSwap(w, { operations: 2 }).toXDR()).call, null);
  assert.throws(() => chain.open("not a transaction"), (e) => e.code === "invalid_xdr" && e.status === 400);
});
