// The page's side of a transaction once it is signed (app/lib/transactions.ts and what it builds on): a card finds
// what became of it whatever happened to the page meanwhile, and nobody is told to try again before that is safe.
// Stellar is the simulated network of helpers/worker.mjs, and so is the site's Worker.

import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import * as StellarSdk from "@stellar/stellar-sdk";
import { deploy, now, PAID_OUT, wait } from "./helpers/worker.mjs";

const { checkSigned, sendSigned } = await import("../app/lib/stellar.ts");
const { payCheckout } = await import("../app/lib/terminal.ts");
const { resultOf } = await import("../app/lib/tx-errors.ts");

const PASSPHRASE = StellarSdk.Networks.PUBLIC;
const VAULT = "CDEISYZM526FZJ4PDWNVKD7UHXFO4ATT46K47YTUQAOLWZQV64ANNBWU";
const NOTE = { sold: "5 XLM" };

let w;
let page;
let kept;
let loads = 0;
/** The site is opened, or reloaded: only what the browser stores is left of the page before. */
const load = () => import(`../app/lib/transactions.ts?load=${++loads}`);

beforeEach(async () => {
  w = await deploy();
  kept = new Map();
  globalThis.sessionStorage = { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => void kept.set(k, String(v)), removeItem: (k) => void kept.delete(k) };
  const network = globalThis.fetch;
  /** What the page asks of the site goes to the Worker, or to `answer` when a test sets one. */
  page = { asked: [], answer: null };
  globalThis.fetch = async (input, init) => {
    if (typeof input !== "string" || !input.startsWith("/api/")) return network(input, init);
    const body = init.body ? JSON.parse(init.body) : undefined;
    page.asked.push([input, body]);
    const answer = page.answer ? page.answer(page.asked.length) : await w.browser().post(input, body);
    if (answer instanceof Error) throw answer;
    return new Response(typeof answer.body === "string" ? answer.body : JSON.stringify(answer.body), { status: answer.status });
  };
});

/** A swap signed by an account's wallet, valid for five minutes. */
function signedSwap() {
  const key = StellarSdk.Keypair.random();
  w.net.open(key.publicKey(), "100");
  const [from, xlm, amount] = [
    StellarSdk.Address.fromString(key.publicKey()).toScVal(),
    StellarSdk.Address.fromString(StellarSdk.Asset.native().contractId(PASSPHRASE)).toScVal(),
    StellarSdk.nativeToScVal(50_000_000n, { type: "i128" }),
  ];
  const tx = new StellarSdk.TransactionBuilder(new StellarSdk.Account(key.publicKey(), "100"), { fee: "1000", networkPassphrase: PASSPHRASE, timebounds: { minTime: 0, maxTime: Math.floor(now() / 1000) + 300 } })
    .addOperation(new StellarSdk.Contract(VAULT).call("swap", from, from, xlm, xlm, amount, amount))
    .build();
  tx.sign(key);
  return { account: key.publicKey(), xdr: tx.toXDR(), hash: tx.hash().toString("hex"), validUntil: Number(tx.timeBounds.maxTime), tx };
}

/** Until `done` says so, while the simulated clock runs. */
async function until(done) {
  for (let i = 0; i < 2000 && !done(); i++) await new Promise((resolve) => setImmediate(resolve));
  assert.ok(done(), "it never came to that");
}

test("a card reads how far its transaction has come, and what it paid out", async () => {
  const store = await load();
  const { account, xdr, hash } = signedSwap();
  const stages = [];
  const stop = store.watchTransactions(() => stages.push(store.transactionOf(store.transactions(), "swap", account).stage.at));
  const result = await store.run("swap", { account, note: NOTE }, (report) => sendSigned(xdr, report));
  stop();
  assert.deepEqual(result, { success: true, hash, returned: String(PAID_OUT) });
  assert.deepEqual(stages, ["signing", "sent", "done"]);
  const tx = store.transactionOf(store.transactions(), "swap", account);
  assert.deepEqual([tx.note, tx.stage.result], [NOTE, result]);
  assert.equal(kept.size, 0, "a finished one isn't brought back by a reload");
});

test("an account makes one transaction at a time, on any card, and nobody waits for another account's", async () => {
  const store = await load();
  let finish;
  const first = store.run("swap", { account: "GA", note: NOTE }, () => new Promise((resolve) => (finish = resolve)));
  const second = await store.run("send", { account: "GA", note: {} }, () => assert.fail("it must not start"));
  assert.deepEqual(second, { success: false, error: "Your last transaction isn't finished yet. Nothing was sent." });
  assert.equal(store.transactionOf(store.transactions(), "send", "GA"), undefined);
  assert.equal((await store.run("swap", { account: "GB", note: {} }, async () => ({ success: true }))).success, true);
  finish({ success: true, hash: "ab" });
  await first;
  assert.equal((await store.run("send", { account: "GA", note: {} }, async () => ({ success: true }))).success, true);
});

test("a page that is reloaded goes on following what it had sent", async () => {
  const { account, xdr, hash, validUntil } = signedSwap();
  const before = await load();
  void before.run("swap", { account, note: NOTE }, (report) => {
    report({ at: "sent", xdr, hash, validUntil });
    return new Promise(() => {}); // the reload cuts it short here
  });
  const store = await load();
  assert.equal(store.transactionOf(store.transactions(), "swap", account), undefined);
  store.resumeTransactions();
  const own = () => store.transactionOf(store.transactions(), "swap", account);
  assert.deepEqual([own().stage.at, own().note], ["sent", NOTE]);
  await until(() => own().stage.at === "done");
  assert.deepEqual(own().stage.result, { success: true, hash, returned: String(PAID_OUT) });
  assert.equal(w.net.swapped.length, 1);
});

test("a page that is reloaded before the signature came says that nothing was sent", async () => {
  void (await load()).run("swap", { account: "GA", note: NOTE }, () => new Promise(() => {}));
  const store = await load();
  store.resumeTransactions();
  const { stage } = store.transactionOf(store.transactions(), "swap", "GA");
  assert.deepEqual(stage.result, { success: false, error: "This page reloaded before it got the signature. Nothing was sent." });
  assert.deepEqual(w.net.sent, []);
});

test("one nobody could say anything about stays, a reload included, and can be asked about again", async () => {
  const { account, xdr } = signedSwap();
  const store = await load();
  w.net.rpcDown = () => true;
  const result = await store.run("swap", { account, note: NOTE }, (report) => sendSigned(xdr, report));
  assert.deepEqual([result.success, result.unsure], [false, true]);
  assert.match(result.error, /may have gone through, so look it up/);

  const reloaded = await load();
  reloaded.resumeTransactions();
  const own = () => reloaded.transactionOf(reloaded.transactions(), "swap", account).stage;
  await until(() => own().at === "done");
  assert.ok(own().result.unsure);

  w.net.rpcDown = null;
  reloaded.checkAgain("swap", account);
  assert.equal(own().at, "sent");
  await until(() => own().at === "done");
  // It is past its five minutes by now, and the network never had it.
  assert.deepEqual(own().result, resultOf({ status: "EXPIRED" }, false));
});

test("whoever is sent something by email hears of it once it went through, and not before", async () => {
  const store = await load();
  const own = () => store.transactionOf(store.transactions(), "send", "GA");
  await store.run("send", { account: "GA", note: {}, mailTo: "bea@example.com" }, async () => ({ success: false, error: "No." }));
  assert.deepEqual([own().mail, page.asked], [undefined, []]);

  page.answer = (n) => (n === 1 ? { status: 500, body: {} } : { status: 200, body: { ok: true } });
  const sent = store.run("send", { account: "GA", note: {}, mailTo: "bea@example.com" }, async () => ({ success: true, hash: "ab" }));
  assert.equal((await sent).success, true);
  // The transfer is over, but its account waits for the email: another transfer would take it off the card.
  assert.ok(store.isUnderWay(own()));
  await until(() => own().mail === "failed");
  assert.equal(store.isUnderWay(own()), false);

  store.mailAgain("send", "GA");
  await until(() => own().mail === "sent");
  assert.deepEqual(page.asked, Array(2).fill(["/api/gateway/notify", { toEmail: "bea@example.com", hash: "ab" }]));
});

test("an email that didn't go out is tried again after a reload", async () => {
  page.answer = () => ({ status: 500, body: {} });
  const before = await load();
  await before.run("send", { account: "GA", note: {}, mailTo: "bea@example.com" }, async () => ({ success: true, hash: "ab" }));
  await until(() => before.transactionOf(before.transactions(), "send", "GA").mail === "failed");
  page.answer = () => ({ status: 200, body: { ok: true } });
  const store = await load();
  store.resumeTransactions();
  await until(() => store.transactionOf(store.transactions(), "send", "GA").mail === "sent");
  assert.equal(kept.size, 0);
});

test("only a finished one can be taken off its card, and a browser that stores nothing changes nothing else", async () => {
  globalThis.sessionStorage = { getItem: () => assert.fail(), setItem: () => { throw new Error("blocked"); }, removeItem: () => { throw new Error("blocked"); } };
  const store = await load();
  const own = () => store.transactionOf(store.transactions(), "swap", "GA");
  let finish;
  const running = store.run("swap", { account: "GA", note: {} }, () => new Promise((resolve) => (finish = resolve)));
  store.clear("swap", "GA");
  assert.equal(own().stage.at, "signing");
  finish({ success: true });
  await running;
  store.clear("swap", "GA");
  assert.equal(own(), undefined);
});

// ─── What a wallet hands back ────────────────────────────────────────────────

test("only the transaction the wallet was asked to sign is sent, whoever pays its fee", async () => {
  const [asked, other] = [signedSwap(), signedSwap()];
  await checkSigned(asked.xdr, asked.xdr);
  const payer = StellarSdk.Keypair.random();
  const bump = StellarSdk.TransactionBuilder.buildFeeBumpTransaction(payer, "2000", asked.tx, PASSPHRASE);
  bump.sign(payer);
  await checkSigned(asked.xdr, bump.toXDR());
  for (const answer of [other.xdr, "", "nonsense", undefined]) {
    await assert.rejects(checkSigned(asked.xdr, answer), { message: "Your wallet sent back something else than it was asked to sign." });
  }
  assert.deepEqual(await sendSigned("nonsense"), { success: false, error: "The answer wasn't a signed transaction. Nothing was sent." });
  assert.deepEqual(w.net.sent, []);
});

// ─── Paying for a plan ───────────────────────────────────────────────────────

const payment = () => ({ checkout: "c1", xdr: "AAAA", hash: "ab".repeat(32), validUntil: Math.floor(now() / 1000) + 600 });
const answers = (...list) => (page.answer = (n) => list[Math.min(n, list.length) - 1]);
const pending = { status: 200, body: { status: "pending" } };

test("a plan's payment is asked about until it went through, whatever goes wrong meanwhile", async () => {
  answers(
    pending,
    new TypeError("Failed to fetch"),
    { status: 500, body: { error: "Something went wrong on our side.", code: "error" } },
    { status: 502, body: "<html>Bad gateway</html>" },
    { status: 404, body: "<html>Not here</html>" },
    { status: 429, body: { error: "Too many requests.", code: "rate_limited" } },
    { status: 401, body: { error: "Sign in first.", code: "unauthorized" } },
    { status: 200, body: { status: "paid" } }
  );
  const sent = payment();
  assert.deepEqual(await payCheckout(sent), { success: true, hash: sent.hash });
  // The same payment every time, so it can only go through once.
  assert.deepEqual(page.asked, Array(8).fill(["/api/terminal/checkout/confirm", { id: "c1", xdr: "AAAA" }]));
});

test("the server's no to a payment is passed on at once, in its words", async () => {
  for (const [status, code] of [[402, "payment_failed"], [409, "tx_used"], [422, "rejected"], [400, "not_this_checkout"], [404, "unknown_checkout"]]) {
    page.asked = [];
    answers({ status, body: { error: `No, ${code}.`, code } });
    assert.deepEqual(await payCheckout(payment()), { success: false, error: `No, ${code}.` });
    assert.equal(page.asked.length, 1);
  }
  answers({ status: 200, body: { status: "expired" } });
  assert.match((await payCheckout(payment())).error, /expired before Stellar included it\. Nothing was spent/);
});

test("a payment nobody can say anything about is never called failed", async () => {
  const warning = /Don't pay again before you know/;
  answers(new TypeError("Failed to fetch"));
  let start = now();
  const silent = await payCheckout(payment());
  assert.ok(silent.unsure && silent.hash);
  assert.match(silent.error, warning);
  assert.ok(now() - start >= 90_000, "a line that is down for a minute is no reason to give up");

  // Or the server answers and never hears of it: it gives up well after the payment has expired.
  page.asked = [];
  answers(pending);
  start = now();
  const open = await payCheckout(payment());
  assert.ok(open.unsure);
  assert.ok(now() - start >= 690_000 && now() - start < 720_000, `gave up after ${(now() - start) / 1000} s`);
});

test("a phone that slept asks again before it gives up on a payment", async () => {
  page.answer = (n) => {
    if (n === 1) wait(3600); // the phone sleeps with the request open
    return n < 3 ? new TypeError("Load failed") : { status: 200, body: { status: "paid" } };
  };
  assert.equal((await payCheckout(payment())).success, true);
});
