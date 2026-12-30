// Paying for a plan: the checkout's swap, how a payment is checked on chain, and that one payment buys
// one period once (D1 on SQLite with the real migrations; the chain is a fake).

import assert from "node:assert/strict";
import { test } from "node:test";
import { amountFor, checkPayment, confirmCheckout, reconcileCheckouts, startCheckout } from "../functions/_lib/terminal/checkout.ts";
import { planOf } from "../functions/_lib/terminal/store.ts";
import { PERIOD_MS } from "../functions/_lib/terminal/plans.ts";
import { testDb } from "./helpers/d1.mjs";

const T0 = Date.UTC(2026, 10, 13, 12, 0, 0);
const ACCOUNT = "GBUYER";
const TREASURY = "GTREASURY";
const H = (n) => n.toString(16).padStart(64, "0");

/**
 * A chain where `ledger` holds the transactions that landed, by hash. The n-th swap it builds is "xdr-n", with
 * the hash H(n). `gateway(n)` is the same swap in another transaction, made for an email account: H(100 + n).
 * Its second argument changes the swap, and null leaves none in it.
 */
function fakeChain() {
  const ledger = new Map();
  const built = [];
  const others = new Map();
  const chain = {
    ledger,
    built,
    /** Envelopes that were sent, and what becomes of the next ones. */
    sent: [],
    outcome: { status: "SUCCESS" },
    gateway(n, over = {}) {
      const name = `gateway-${others.size + 1}`;
      others.set(name, { hash: H(100 + n), call: over && { ...swap(built[n - 1]), ...over } });
      return name;
    },
    vaultId: "CVAULT",
    hitzContract: "CHITZ",
    contractOf: (a) => (a === "XLM" ? "CXLM" : "CUSDC"),
    treasury: async () => TREASURY,
    xlmUsd: async () => 0.15,
    async buildSwap(input) {
      const n = built.push(input);
      return { xdr: `xdr-${n}`, hash: H(n), validUntil: T0 + 600_000, expectedHitz: "1000.5", argsXdr: ["a", "b"] };
    },
    open(xdr) {
      const n = Number(xdr.split("-")[1]);
      return others.get(xdr) ?? { hash: H(n), call: swap(built[n - 1]) };
    },
    async submit(xdr) {
      chain.sent.push(xdr);
      return { hash: chain.open(xdr).hash, ...chain.outcome };
    },
    readTx: async (hash) => ledger.get(hash) ?? null,
  };
  const swap = ({ account, sell, amount, to }) => ({
    from: account,
    to,
    tokenIn: chain.contractOf(sell),
    tokenOut: chain.hitzContract,
    amountIn: BigInt(Math.round(Number(amount) * 1e7)),
    minOut: 1n,
  });
  return chain;
}

/** The swap a checkout asked for, as it would land on chain. */
const paidTx = (hash, c, over = {}) => ({
  hash,
  status: "SUCCESS",
  closedAt: T0 + 30_000,
  call: { from: ACCOUNT, to: TREASURY, tokenIn: c.asset === "XLM" ? "CXLM" : "CUSDC", tokenOut: "CHITZ", amountIn: BigInt(c.amount_raw), minOut: 1n },
  bought: 12_345_678_900n,
  ...over,
});

test("amounts: dollars in 7 decimals, XLM rounded up so a payment is never short", () => {
  assert.deepEqual(amountFor("USDC", 99, null), { amount: "99", raw: 990_000_000n });
  const x = amountFor("XLM", 29, 0.1478);
  assert.equal(x.raw, BigInt(Math.ceil((29 / 0.1478) * 1e7)));
  assert.ok(Number(x.amount) * 0.1478 >= 29);
  assert.throws(() => amountFor("XLM", 29, null), (e) => e.code === "no_price");
});

test("a checkout builds the swap to the treasury and records it", async () => {
  const db = testDb();
  const chain = fakeChain();
  const c = await startCheckout(db, chain, { account: ACCOUNT, plan: "pro", periods: 1, asset: "USDC" }, T0);
  assert.equal(c.usd, 99);
  assert.deepEqual(c.pay, { asset: "USDC", amount: "99" });
  assert.equal(c.treasury, TREASURY);
  assert.deepEqual(chain.built[0], { account: ACCOUNT, sell: "USDC", amount: "99", to: TREASURY });
  assert.deepEqual(c.gateway_call, { contractId: "CVAULT", method: "swap", argsXdr: ["a", "b"] });
  const row = db.raw.prepare("SELECT * FROM terminal_checkouts").get();
  assert.equal(row.status, "pending");
  assert.equal(row.tx_hash, H(1));
  for (const bad of [{ plan: "free" }, { plan: "pro", periods: 3 }, { plan: "pro", asset: "BTC" }]) {
    await assert.rejects(startCheckout(db, chain, { account: ACCOUNT, periods: 1, asset: "USDC", ...bad }, T0));
  }
});

test("a payment counts only if it is this checkout's swap: account, treasury, asset, amount, time", () => {
  const c = { account: ACCOUNT, treasury: TREASURY, asset: "USDC", amount: "99", amount_raw: "990000000", created_at: T0, expires_at: T0 + 600_000 };
  const chain = { contractOf: (a) => (a === "XLM" ? "CXLM" : "CUSDC"), hitzContract: "CHITZ" };
  const ok = paidTx(H(1), c);
  assert.deepEqual(checkPayment(ok, c, chain), { ok: true });
  const code = (tx) => checkPayment(tx, c, chain).code;
  assert.equal(code({ ...ok, status: "FAILED" }), "payment_failed");
  assert.equal(code({ ...ok, call: null }), "not_a_payment");
  assert.equal(code({ ...ok, call: { ...ok.call, from: "GOTHER" } }), "wrong_account");
  assert.equal(code({ ...ok, call: { ...ok.call, to: ACCOUNT } }), "wrong_recipient");
  assert.equal(code({ ...ok, call: { ...ok.call, tokenIn: "CXLM" } }), "wrong_asset");
  assert.equal(code({ ...ok, call: { ...ok.call, tokenOut: "CUSDC" } }), "wrong_asset");
  assert.equal(code({ ...ok, call: { ...ok.call, amountIn: 989_999_999n } }), "short_payment");
  assert.equal(code({ ...ok, closedAt: T0 - 3_600_000 }), "outside_window");
  assert.equal(code({ ...ok, closedAt: T0 + 3_600_000 }), "outside_window");
});

test("confirming: pending until it lands, then one period, however many times it is confirmed", async () => {
  const db = testDb();
  const chain = fakeChain();
  const c = await startCheckout(db, chain, { account: ACCOUNT, plan: "pro", periods: 1, asset: "USDC" }, T0);
  const row = db.raw.prepare("SELECT * FROM terminal_checkouts").get();
  assert.equal((await confirmCheckout(db, chain, ACCOUNT, { id: c.checkout_id }, T0 + 5_000)).status, "pending");
  chain.ledger.set(H(1), paidTx(H(1), row));
  const done = await confirmCheckout(db, chain, ACCOUNT, { id: c.checkout_id, xdr: "xdr-1" }, T0 + 40_000);
  assert.equal(done.status, "paid");
  assert.equal(done.hitz_to_treasury, "1234.56789");
  assert.equal(done.subscription.plan, "pro");
  assert.equal((await confirmCheckout(db, chain, ACCOUNT, { id: c.checkout_id }, T0 + 50_000)).status, "paid");
  assert.equal(db.raw.prepare("SELECT COUNT(*) AS n FROM terminal_purchases").get().n, 1);
  const s = await planOf(db, ACCOUNT, T0 + DAY());
  assert.equal(s.until, T0 + 30_000 + PERIOD_MS);
  // Someone else cannot confirm it, and a signed transaction that is not this checkout's is refused.
  await assert.rejects(confirmCheckout(db, chain, "GOTHER", { id: c.checkout_id }, T0), (e) => e.code === "unknown_checkout");
  const c2 = await startCheckout(db, chain, { account: ACCOUNT, plan: "trader", periods: 1, asset: "USDC" }, T0 + 60_000);
  await assert.rejects(confirmCheckout(db, chain, ACCOUNT, { id: c2.checkout_id, xdr: "xdr-1" }, T0 + 61_000), (e) => e.code === "not_this_checkout");
});

const DAY = () => 86_400_000;
const PRO = { account: ACCOUNT, plan: "pro", periods: 1, asset: "USDC" };
const rowOf = (db, id) => db.raw.prepare("SELECT * FROM terminal_checkouts WHERE id = ?").get(id);

test("the gateway's own transaction is on record before it goes out, so a page that is gone costs nobody their plan", async () => {
  const db = testDb();
  const chain = fakeChain();
  const c = await startCheckout(db, chain, PRO, T0);
  chain.submit = async () => {
    assert.equal(rowOf(db, c.checkout_id).tx_hash, H(101));
    throw new Error("the request was cut short");
  };
  await assert.rejects(confirmCheckout(db, chain, ACCOUNT, { id: c.checkout_id, xdr: chain.gateway(1) }, T0 + 5_000));
  chain.ledger.set(H(101), paidTx(H(101), rowOf(db, c.checkout_id)));
  assert.deepEqual(await reconcileCheckouts(db, chain, T0 + 60_000), { checked: 1, paid: 1, expired: 0 });
  assert.equal((await planOf(db, ACCOUNT, T0 + DAY())).plan, "pro");
});

test("a transaction that isn't exactly this checkout's swap is never sent", async () => {
  const db = testDb();
  const chain = fakeChain();
  const c = await startCheckout(db, chain, PRO, T0);
  const others = [null, { from: "GOTHER" }, { to: ACCOUNT }, { tokenIn: "CXLM" }, { tokenOut: "CUSDC" }, { amountIn: 989_999_999n }, { amountIn: 990_000_001n }];
  for (const over of others) {
    const confirming = confirmCheckout(db, chain, ACCOUNT, { id: c.checkout_id, xdr: chain.gateway(1, over) }, T0 + 5_000);
    await assert.rejects(confirming, (e) => e.code === "not_this_checkout" && e.status === 400, String(over && Object.keys(over)));
  }
  assert.deepEqual(chain.sent, []);
  assert.equal(rowOf(db, c.checkout_id).tx_hash, H(1));
});

test("nothing is sent once a payment would come too late to count", async () => {
  const db = testDb();
  const chain = fakeChain();
  const c = await startCheckout(db, chain, PRO, T0);
  const answer = await confirmCheckout(db, chain, ACCOUNT, { id: c.checkout_id, xdr: chain.gateway(1) }, T0 + 600_001);
  assert.equal(answer.status, "expired");
  // Nor on a checkout that ended before.
  assert.equal((await confirmCheckout(db, chain, ACCOUNT, { id: c.checkout_id, xdr: chain.gateway(1) }, T0 + 1_000)).status, "expired");
  assert.deepEqual(chain.sent, []);
});

test("only a definite end is told as one", async () => {
  const confirmed = async (outcome, landed) => {
    const db = testDb();
    const chain = fakeChain();
    const c = await startCheckout(db, chain, PRO, T0);
    chain.outcome = outcome;
    if (landed) chain.ledger.set(H(1), paidTx(H(1), rowOf(db, c.checkout_id), landed));
    const answer = await confirmCheckout(db, chain, ACCOUNT, { id: c.checkout_id, xdr: "xdr-1" }, T0 + 5_000).catch((e) => e);
    return [answer.code ?? answer.status, rowOf(db, c.checkout_id).status, answer.message];
  };
  assert.deepEqual((await confirmed({ status: "SUCCESS" }, {})).slice(0, 2), ["paid", "paid"]);
  // The network may still take it, or has it and doesn't say yet.
  for (const accepted of [true, false]) assert.deepEqual((await confirmed({ status: "UNKNOWN", accepted })).slice(0, 2), ["pending", "pending"]);
  assert.deepEqual((await confirmed({ status: "EXPIRED" })).slice(0, 2), ["expired", "expired"]);
  assert.deepEqual((await confirmed({ status: "FAILED", code: "txFailed" }, { status: "FAILED" })).slice(0, 2), ["payment_failed", "expired"]);
  const [code, , message] = await confirmed({ status: "REJECTED", code: "txInsufficientBalance" });
  assert.equal(code, "rejected");
  assert.match(message, /Nothing was spent\.$/);
});

test("somebody who already paid and lost the answer isn't sold the same plan again", async () => {
  const db = testDb();
  const chain = fakeChain();
  const c = await startCheckout(db, chain, PRO, T0);
  chain.ledger.set(H(1), paidTx(H(1), rowOf(db, c.checkout_id)));
  await assert.rejects(startCheckout(db, chain, PRO, T0 + 60_000), (e) => {
    assert.deepEqual([e.status, e.code], [409, "already_paid"]);
    assert.equal(e.message, "Your last payment went through: you have Pro until 2026-12-13. Start another checkout only to add more time.");
    return true;
  });
  assert.equal(chain.built.length, 1);
  assert.equal(rowOf(db, c.checkout_id).status, "paid");
  // They read that. Asking again is a decision to add time.
  const more = await startCheckout(db, chain, PRO, T0 + 120_000);
  assert.deepEqual([more.current_plan, chain.built.length], ["pro", 2]);
});

test("a payment that landed for one plan doesn't stop the sale of another, and counts", async () => {
  const db = testDb();
  const chain = fakeChain();
  const trader = await startCheckout(db, chain, { ...PRO, plan: "trader" }, T0);
  chain.ledger.set(H(1), paidTx(H(1), rowOf(db, trader.checkout_id)));
  assert.equal((await startCheckout(db, chain, PRO, T0 + 60_000)).current_plan, "trader");
  assert.equal((await startCheckout(db, chain, { ...PRO, account: "GOTHER" }, T0 + 60_000)).current_plan, "free");
});

test("one payment under two names pays one checkout", async () => {
  const db = testDb();
  const chain = fakeChain();
  const [a, b] = [await startCheckout(db, chain, PRO, T0), await startCheckout(db, chain, PRO, T0)];
  // A fee-bumped transaction is found by its own hash and by the one of the transaction in it.
  const payment = paidTx(H(51), rowOf(db, a.checkout_id));
  chain.ledger.set(H(51), payment).set(H(52), payment);
  assert.equal((await confirmCheckout(db, chain, ACCOUNT, { id: a.checkout_id, tx_hash: H(52) }, T0 + 40_000)).tx_hash, H(51));
  await assert.rejects(confirmCheckout(db, chain, ACCOUNT, { id: b.checkout_id, tx_hash: H(51) }, T0 + 41_000), (e) => e.code === "tx_used");
  assert.equal(db.raw.prepare("SELECT COUNT(*) AS n FROM terminal_purchases").get().n, 1);
});

test("one payment cannot pay two checkouts", async () => {
  const db = testDb();
  const chain = fakeChain();
  const a = await startCheckout(db, chain, { account: ACCOUNT, plan: "trader", periods: 1, asset: "USDC" }, T0);
  const b = await startCheckout(db, chain, { account: ACCOUNT, plan: "trader", periods: 1, asset: "USDC" }, T0);
  const rows = db.raw.prepare("SELECT * FROM terminal_checkouts ORDER BY tx_hash").all();
  chain.ledger.set(H(1), paidTx(H(1), rows[0]));
  await confirmCheckout(db, chain, ACCOUNT, { id: a.checkout_id }, T0 + 40_000);
  await assert.rejects(confirmCheckout(db, chain, ACCOUNT, { id: b.checkout_id, tx_hash: H(1) }, T0 + 41_000), (e) => e.code === "tx_used");
  assert.equal(db.raw.prepare("SELECT COUNT(*) AS n FROM terminal_purchases").get().n, 1);
});

test("an email account's gateway transaction pays it too: a different hash, the same swap", async () => {
  const db = testDb();
  const chain = fakeChain();
  const c = await startCheckout(db, chain, { account: ACCOUNT, plan: "institutional", periods: 12, asset: "XLM" }, T0);
  const row = db.raw.prepare("SELECT * FROM terminal_checkouts").get();
  assert.equal(c.usd, 4990);
  chain.ledger.set(H(99), paidTx(H(99), row));
  const done = await confirmCheckout(db, chain, ACCOUNT, { id: c.checkout_id, tx_hash: H(99).toUpperCase() }, T0 + 60_000);
  assert.equal(done.status, "paid");
  assert.equal((await planOf(db, ACCOUNT, T0 + 300 * 86_400_000)).plan, "institutional");
  // A failed or short gateway swap pays nothing.
  const d = await startCheckout(db, chain, { account: ACCOUNT, plan: "trader", periods: 1, asset: "USDC" }, T0);
  const drow = db.raw.prepare("SELECT * FROM terminal_checkouts WHERE id = ?").get(d.checkout_id);
  chain.ledger.set(H(98), paidTx(H(98), drow, { call: { ...paidTx(H(98), drow).call, amountIn: 1n } }));
  await assert.rejects(confirmCheckout(db, chain, ACCOUNT, { id: d.checkout_id, tx_hash: H(98) }, T0 + 60_000), (e) => e.code === "short_payment" && e.status === 402);
});

test("the cron confirms payments whose page was closed, and expires the ones never paid", async () => {
  const db = testDb();
  const chain = fakeChain();
  await startCheckout(db, chain, { account: ACCOUNT, plan: "pro", periods: 1, asset: "USDC" }, T0);
  await startCheckout(db, chain, { account: "GSECOND", plan: "pro", periods: 1, asset: "USDC" }, T0);
  const first = db.raw.prepare("SELECT * FROM terminal_checkouts WHERE account = ?").get(ACCOUNT);
  chain.ledger.set(first.tx_hash, paidTx(first.tx_hash, first));
  assert.deepEqual(await reconcileCheckouts(db, chain, T0 + 60_000), { checked: 2, paid: 1, expired: 0 });
  assert.deepEqual(await reconcileCheckouts(db, chain, T0 + 3_600_000), { checked: 1, paid: 0, expired: 1 });
  assert.deepEqual(
    db.raw.prepare("SELECT account, status FROM terminal_checkouts ORDER BY account").all().map((r) => ({ ...r })),
    [{ account: ACCOUNT, status: "paid" }, { account: "GSECOND", status: "expired" }],
  );
});

test("the cron doesn't keep looking at a checkout whose transaction can't pay it anymore", async () => {
  const db = testDb();
  const chain = fakeChain();
  const [failed, paid, used] = [await startCheckout(db, chain, PRO, T0), await startCheckout(db, chain, PRO, T0), await startCheckout(db, chain, PRO, T0)].map((c) => rowOf(db, c.checkout_id));
  chain.ledger.set(failed.tx_hash, paidTx(failed.tx_hash, failed, { status: "FAILED" }));
  // The same payment, claimed for two checkouts.
  chain.ledger.set(paid.tx_hash, paidTx(H(51), paid)).set(used.tx_hash, paidTx(H(51), used));
  assert.deepEqual(await reconcileCheckouts(db, chain, T0 + 60_000), { checked: 3, paid: 1, expired: 2 });
  assert.deepEqual([failed, paid, used].map((c) => rowOf(db, c.id).status), ["expired", "paid", "expired"]);
  assert.deepEqual(await reconcileCheckouts(db, chain, T0 + 120_000), { checked: 0, paid: 0, expired: 0 });
});
