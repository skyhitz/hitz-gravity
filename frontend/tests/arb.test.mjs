// The arbitrage bot (functions/_lib/arb.ts) against a simulated Stellar
// network (helpers/ledger.mjs): the bot's own transactions are decoded and
// applied with the network's checks, so these tests see what would really
// land. Reference sizes and profits were worked out apart from the bot, by
// brute force over the vault math (0.01 XLM steps) for the vault as it stood
// on mainnet on Nov 11, 2026, when 1 XLM was worth 0.15957 USDC in it.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mock, test } from "node:test";
import * as StellarSdk from "@stellar/stellar-sdk";
import { swap } from "../app/lib/vaultMath.ts";
import { aquariusSwap, bookOf, bookPays, pathPaymentReceived, planTrade, returnValueOf, runOnce } from "../functions/_lib/arb.ts";
import { AQUARIUS, BACKUP_RPC, botConfig, HITZ, MAINNET_POOLS, makeLedger, units, USDC_SAC, XLM_SAC } from "./helpers/ledger.mjs";

const POOLS = MAINNET_POOLS.map((p) => ({ ...p, updated: 0n }));
/** The SDEX on Nov 11, 2026: the vault paid 5.9% more for XLM. */
const SDEX = { bid: 0.1503063, ask: 0.150481 };
const vaultPays = (tokenIn, tokenOut, amount) => swap(POOLS, tokenIn, tokenOut, amount, 0n, HITZ).amountOut;
const xlm = (raw) => Number(raw) / 1e7;

const plan = (over = {}) =>
  planTrade({
    pools: POOLS,
    now: 0n,
    hitz: HITZ,
    sac: { XLM: XLM_SAC, USDC: USDC_SAC },
    balances: { xlm: units("5000"), usdc: units("1000") },
    market: SDEX,
    maxTradeXlm: 150,
    ...over,
  });

/** A funded bot account on a fresh simulated network. */
function world({ sdex = SDEX, funds = { xlm: "500", usdc: "50" }, ...options } = {}) {
  const ledger = makeLedger({ ...sdex, ...options });
  const keypair = StellarSdk.Keypair.random();
  if (funds) ledger.fund(keypair.publicKey(), funds);
  const address = keypair.publicKey();
  return { ledger, keypair, address, run: (overrides) => runOnce(botConfig(ledger, keypair, overrides)) };
}
const sent = (ledger) => ledger.submitted.map((e) => e.type);
/** What the account gained, in XLM at the SDEX's ask. */
const gainOf = (before, after) => xlm(after.xlm - before.xlm) + xlm(after.usdc - before.usdc) / SDEX.ask;

// ─── Sizing ──────────────────────────────────────────────────────────────────

test("with the vault paying more for XLM than the SDEX, it sells XLM at the size that earns the most", () => {
  const p = plan();
  assert.equal(p.sell, "XLM");
  assert.equal(p.buy, "USDC");
  assert.equal(p.vaultOut, vaultPays(XLM_SAC, USDC_SAC, p.amountIn));
  // Brute force: 16.02 XLM earns 0.34953 XLM, and no other size earns more.
  assert.ok(Math.abs(xlm(p.amountIn) - 16.02) < 0.05, `sized ${xlm(p.amountIn)} XLM`);
  assert.ok(Math.abs(p.profitXlm - 0.34953) < 0.0002, `planned ${p.profitXlm} XLM`);
});

test("with the vault paying less for XLM than the SDEX, it sells USDC", () => {
  const p = plan({ market: { bid: 0.17, ask: 0.17 } });
  assert.equal(p.sell, "USDC");
  assert.equal(p.buy, "XLM");
  assert.equal(p.vaultOut, vaultPays(USDC_SAC, XLM_SAC, p.amountIn));
  // Brute force: 2.600 USDC earns 0.06398 USDC, which is 0.37636 XLM at 0.17.
  assert.ok(Math.abs(xlm(p.amountIn) - 2.6) < 0.01, `sized ${xlm(p.amountIn)} USDC`);
  assert.ok(Math.abs(p.profitXlm - 0.37636) < 0.0005, `planned ${p.profitXlm} XLM`);
});

test("inside the vault's fee band there is nothing to plan", () => {
  // 1.6% apart: the two 1% hops cost more than the gap.
  assert.equal(plan({ market: { bid: 0.1568, ask: 0.157 } }), null);
  assert.equal(plan({ market: { bid: 0.1621, ask: 0.1623 } }), null);
});

test("just outside the fee band, where even the smallest trade loses, there is no plan", () => {
  // 2.07% apart: 1 XLM pays 0.1562624 USDC in the vault, which buys back 0.99976 XLM at 0.1563.
  assert.equal(plan({ market: { bid: 0.1561, ask: 0.1563 } }), null);
});

test("the buy-back never spends more than the vault will pay back", () => {
  const p = plan();
  assert.ok(p.hedgeIn <= p.vaultOut);
  assert.ok(p.hedgeIn >= (p.vaultOut * 999n) / 1000n, "and no more than 0.1% under it");
});

test("the buy-back spends no more than the vault will still pay if its leg lands late", () => {
  // Someone bought XLM from the vault: its XLM price sits 1% under its 2-hour average. As that
  // fades, a sale the other way that overshoots it pays a little less with every ledger.
  const pools = POOLS.map((p) => (p.asset === XLM_SAC ? { ...p, deviation: -10_000_000_000_000_000n } : p));
  const p = plan({ pools, market: { bid: 0.1298, ask: 0.13 } });
  assert.equal(p.sell, "XLM");
  const paysIn = (seconds) => swap(pools, XLM_SAC, USDC_SAC, p.amountIn, BigInt(seconds), HITZ).amountOut;
  assert.equal(p.vaultOut, paysIn(0));
  // The vault leg is valid for a minute: by then the same 57 XLM pays 4.5 basis points less.
  assert.ok(paysIn(60) < (paysIn(0) * 9_996n) / 10_000n, "a minute's wait costs over 4 basis points here");
  assert.ok(p.hedgeIn <= paysIn(60), `would spend ${p.hedgeIn}, the vault pays ${paysIn(60)} a minute on`);
});

test("a trade is sized to what the account holds on both legs", () => {
  // The SDEX leg spends USDC before the vault pays any: 1 USDC buys back at most 6.43 XLM of vault trade.
  const short = plan({ balances: { xlm: units("500"), usdc: units("1") } });
  assert.ok(short.hedgeIn <= units("1"), `would spend ${xlm(short.hedgeIn)} USDC`);
  assert.ok(xlm(short.amountIn) > 6 && xlm(short.amountIn) <= 6.4318, `sized ${xlm(short.amountIn)} XLM`);
  // And the vault leg sells XLM the account must already hold.
  const thin = plan({ balances: { xlm: units("4"), usdc: units("50") } });
  assert.ok(thin.amountIn <= units("4"));
  // The mirror image: selling USDC into the vault, the SDEX leg spends XLM first.
  const mirror = plan({ market: { bid: 0.17, ask: 0.17 }, balances: { xlm: units("3"), usdc: units("100") } });
  assert.ok(mirror.hedgeIn <= units("3"), `would spend ${xlm(mirror.hedgeIn)} XLM`);
  assert.ok(mirror.amountIn > 0n);
});

test("with too little to fund the smallest trade, there is no plan", () => {
  assert.equal(plan({ balances: { xlm: units("500"), usdc: units("0.05") } }), null);
  assert.equal(plan({ balances: { xlm: units("0.5"), usdc: units("50") } }), null);
});

test("a trade never exceeds the cap", () => {
  // The SDEX a third lower: the uncapped best trade is 668 XLM.
  const p = plan({ market: { bid: 0.0999, ask: 0.1 }, maxTradeXlm: 20 });
  assert.ok(xlm(p.amountIn) > 19.9 && p.amountIn <= units("20"), `sized ${xlm(p.amountIn)} XLM`);
});

// ─── The SDEX's order book ───────────────────────────────────────────────────

test("walking a real order book gives what the network says the direct route pays, at every size", () => {
  // Horizon's book and its path finder's answers for the same ledger, Dec 22, 2026: 1 to 60,000 XLM and
  // 0.15 to 7,000 USDC, through as many as 13 offers and one of 0.0007 USDC.
  const { book, direct } = JSON.parse(readFileSync(new URL("./fixtures/arb-order-book.json", import.meta.url), "utf8"));
  const parsed = bookOf(book);
  assert.equal(direct.length, 12);
  for (const { sell, amount, received } of direct) {
    const [sold, got] = [units(amount), units(received)];
    // To the stroop at the sizes the bot trades; past that, the network's rounding between offers comes
    // to a stroop or two of what is sold.
    if (sold <= units(sell === "XLM" ? "160" : "40")) assert.equal(bookPays(parsed, sell, sold), got, `${amount} ${sell}`);
    assert.ok(bookPays(parsed, sell, sold - 2n) <= got && got <= bookPays(parsed, sell, sold + 2n), `${amount} ${sell}: ${bookPays(parsed, sell, sold)}, the network says ${got}`);
  }
  // More than the offers listed: no price, rather than a wrong one.
  assert.equal(bookPays(parsed, "XLM", units("9000000")), null);
  assert.equal(bookPays(parsed, "USDC", units("900000")), null);
});

test("the market leg goes straight from one asset to the other, at what the order book pays for its size", async () => {
  // Nov 16 to Dec 22, 2026: 11 of the 47 legs that took a detour through a third asset failed, 3 of the
  // 261 direct ones did. The path finder's better detours were mostly gone, or never there.
  const { ledger, run } = world({ sdex: { ...SDEX, asks: [[0.150481, 8], [0.1507, 5], [0.1509, 1e6]] } });
  const report = await run();
  assert.equal(report.action, "trade", report.error ?? report.reason);
  const [hedge] = ledger.submitted;
  assert.deepEqual(hedge.op.path, []);
  assert.ok(units(hedge.op.sendAmount) > units("1.96"), "past the two best offers");
  assert.equal(units(report.plan.hedgeOut), ledger.sdexOut(false, units(hedge.op.sendAmount)));
  assert.equal(hedge.received, units(report.plan.hedgeOut), "nothing moved: the leg gets its quote to the last stroop");
});

test("a trade is sized to the offers worth taking", async () => {
  // Five XLM at the going price, then nothing for 4% more: the first offers are worth a trade, the rest isn't.
  const sdex = { ...SDEX, asks: [[0.150481, 5], [0.1565, 1e6]] };
  const { ledger, run } = world({ sdex });
  const report = await run();
  assert.equal(report.action, "trade", report.error ?? report.reason);
  // Brute force, a hundredth of an XLM at a time, over the vault's math and the offers.
  let best = 0;
  for (let x = 1; x <= 30; x += 0.01) {
    const sold = BigInt(Math.round(x * 1e7));
    const bought = vaultPays(XLM_SAC, USDC_SAC, sold);
    const spent = bought - (bought * 2n + 9_999n) / 10_000n;
    best = Math.max(best, xlm(ledger.sdexOut(false, spent) - sold) + xlm(bought - spent) / SDEX.ask);
  }
  const planned = report.plan.profitXlm + report.plan.feeXlm;
  assert.ok(best > 0.1 && planned > best - 0.0005, `planned ${planned} XLM before fees, the best is ${best}`);
});

// ─── A round trip ────────────────────────────────────────────────────────────

test("a live round trip buys back on the SDEX first, then swaps in the vault", async () => {
  const { ledger, address, run } = world();
  const before = ledger.account(address);
  const report = await run();
  assert.equal(report.action, "trade", report.error ?? report.reason);
  assert.deepEqual(sent(ledger), ["pathPaymentStrictSend", "swap"]);
  assert.deepEqual(ledger.submitted.map((e) => e.status), ["SUCCESS", "SUCCESS"]);
  assert.deepEqual(ledger.submitted.map((e) => e.tx.sequence), ["1001", "1002"]);

  const [hedge, vault] = ledger.submitted;
  assert.equal(hedge.op.sendAsset.getCode(), "USDC");
  assert.equal(hedge.op.destAsset.isNative(), true);
  assert.equal(hedge.op.destination, address);
  assert.equal(vault.call.tokenIn, XLM_SAC);
  assert.equal(vault.call.tokenOut, USDC_SAC);
  assert.equal(vault.call.to, address);

  // The account ends with more XLM and no less USDC.
  const after = ledger.account(address);
  assert.ok(after.usdc >= before.usdc, "USDC is whole");
  assert.ok(after.xlm > before.xlm, "XLM grew");
  // 0.34953 XLM before fees, less the 0.0021752 XLM the two transactions cost here.
  const gained = xlm(after.xlm - before.xlm) + xlm(after.usdc - before.usdc) / SDEX.ask;
  assert.ok(Math.abs(gained - 0.34735) < 0.0005, `gained ${gained} XLM`);
  assert.ok(Math.abs(report.profitXlm - gained) < 1e-6, `reported ${report.profitXlm}, gained ${gained}`);
  assert.equal(report.hedgeLeg.status, "SUCCESS");
  assert.equal(report.vaultLeg.status, "SUCCESS");
  assert.equal(units(report.hedgeLeg.received), hedge.received);
  assert.equal(units(report.vaultLeg.received), vault.received);
});

test("the two legs carry minimums that make a finished round trip a profit", async () => {
  const { ledger, run } = world();
  await run();
  const [hedge, vault] = ledger.submitted;
  // The vault must pay back at least what the SDEX leg spent...
  assert.equal(vault.call.minOut, units(hedge.op.sendAmount));
  // ...and the SDEX leg must return more than the vault leg sells, by the fees at least.
  assert.ok(units(hedge.op.destMin) >= vault.call.amountIn + 21_752n, `dest_min ${hedge.op.destMin} for ${xlm(vault.call.amountIn)} XLM sold`);
});

test("the vault leg is valid for a minute from the sizing of the trade, however long the buy-back takes", async () => {
  // What the buy-back spends is the least the vault pays within that minute.
  const { ledger, run } = world();
  const start = ledger.time;
  ledger.onSubmit = (entry) => {
    if (entry.type === "pathPaymentStrictSend") entry.applyAt += 20;
  };
  const report = await run();
  assert.equal(report.action, "trade", report.error ?? report.reason);
  assert.ok(ledger.time > start + 20);
  assert.equal(Number(ledger.submitted[1].tx.timeBounds.maxTime), start + 60);
});

test("right after someone traded the vault the other way, a round trip still finishes", async () => {
  const { ledger, address, run } = world();
  // Someone just bought XLM from the vault with 1.8 USDC: its XLM price sits half a percent dislocated.
  ledger.swapAsOther(USDC_SAC, XLM_SAC, "1.8");
  const before = ledger.account(address);
  const report = await run();
  assert.equal(report.action, "trade", report.error ?? report.reason);
  const [, vault] = ledger.submitted;
  // The vault leg landed a few ledgers after its simulation and paid a little less than simulated...
  assert.ok(vault.received < units(report.plan.vaultOut), `paid ${vault.received}, simulated ${report.plan.vaultOut}`);
  // ...and still covered what the buy-back spent.
  const after = ledger.account(address);
  assert.ok(after.usdc >= before.usdc, "USDC is whole");
  assert.ok(after.xlm > before.xlm, "XLM grew");
});

test("on a thin margin the market leg's minimum is still the amount sold plus the fees and its own bid", async () => {
  // 2.6% apart: 3.23 XLM earns 0.29%, less than the 0.3% the buy-back may slip under its quote.
  const { ledger, run } = world({ sdex: { bid: 0.1553, ask: 0.1555 } });
  const report = await run({ minProfitXlm: 0.005, minProfitBps: 0 });
  assert.equal(report.action, "trade", report.error ?? report.reason);
  const [hedge, vault] = ledger.submitted;
  // 0.0021752 XLM for the two legs, and the bid in place of the 100 stroops a payment usually pays.
  assert.ok(hedge.bid >= 10_000n);
  assert.equal(units(hedge.op.destMin), vault.call.amountIn + 21_752n - 100n + hedge.bid);
});

test("the mirror round trip sells XLM on the SDEX, then USDC into the vault", async () => {
  const { ledger, address, run } = world({ sdex: { bid: 0.17, ask: 0.1702 } });
  const before = ledger.account(address);
  const report = await run();
  assert.equal(report.action, "trade", report.error ?? report.reason);
  const [hedge, vault] = ledger.submitted;
  assert.equal(hedge.op.sendAsset.isNative(), true);
  assert.equal(hedge.op.destAsset.getCode(), "USDC");
  assert.equal(vault.call.tokenIn, USDC_SAC);
  assert.equal(vault.call.minOut, units(hedge.op.sendAmount));
  const after = ledger.account(address);
  assert.ok(after.usdc > before.usdc, "USDC grew");
  // XLM is whole but for the 0.0021752 XLM of fees.
  assert.ok(after.xlm >= before.xlm - 21_752n, `XLM changed by ${xlm(after.xlm - before.xlm)}`);
  assert.equal(report.plan.sell, "USDC");
});

test("a dry run plans and simulates, and sends nothing", async () => {
  const { ledger, address, run } = world();
  const before = ledger.account(address);
  const report = await run({ live: false, keypair: undefined });
  assert.equal(report.action, "would-trade");
  assert.equal(report.mode, "dry-run");
  assert.deepEqual(sent(ledger), []);
  assert.equal(ledger.calls.includes("rpc sendTransaction"), false);
  assert.deepEqual(ledger.account(address), before);
  assert.equal(report.plan.sell, "XLM");
  assert.ok(Math.abs(Number(report.plan.amountIn) - 16.02) < 0.05, `planned ${report.plan.amountIn} XLM`);
  assert.ok(Math.abs(report.plan.profitXlm - 0.34735) < 0.0005, `planned ${report.plan.profitXlm} XLM after fees`);
  // The vault at 0.159571 over the SDEX mid of 0.150394.
  assert.ok(Math.abs(report.gapPct - 6.102) < 0.01, `gap ${report.gapPct}%`);
});

test("when the SDEX moves away before the buy-back lands, the vault is never touched", async () => {
  const { ledger, address, run } = world();
  const before = ledger.account(address);
  const pools = structuredClone(ledger.pools);
  ledger.onSubmit = (entry) => {
    if (entry.type === "pathPaymentStrictSend") ledger.sdex = { bid: 0.1548, ask: 0.155 };
  };
  const report = await run();
  assert.equal(report.action, "missed");
  assert.deepEqual(sent(ledger), ["pathPaymentStrictSend"]);
  assert.equal(ledger.submitted[0].status, "FAILED");
  assert.deepEqual(ledger.pools, pools);
  const after = ledger.account(address);
  assert.equal(after.usdc, before.usdc);
  assert.equal(after.xlm, before.xlm - 100n, "only the failed transaction's fee is gone");
  assert.equal(report.hedgeLeg.status, "FAILED");
  assert.match(report.hedgeLeg.code, /UnderDestmin/);
  assert.equal(report.profitXlm, -0.00001, "which the run counts as its loss");
});

test("when someone else trades the vault first, the round trip stops after the buy-back and says so", async () => {
  const { ledger, address, run } = world();
  const before = ledger.account(address);
  ledger.onApplied = (entry) => {
    if (entry.type === "pathPaymentStrictSend") ledger.swapAsOther(XLM_SAC, USDC_SAC, "30");
  };
  const report = await run();
  assert.equal(report.action, "trade-incomplete");
  assert.deepEqual(ledger.submitted.map((e) => e.status), ["SUCCESS", "FAILED"]);
  assert.equal(report.hedgeLeg.status, "SUCCESS");
  assert.equal(report.vaultLeg.status, "FAILED");
  assert.match(report.reason, /vault/);
  assert.equal(report.profitXlm, -xlm(100n + 21_652n), "both legs' fees");
  // What is left is a plain conversion at the SDEX price: USDC out, XLM in.
  const after = ledger.account(address);
  const [hedge] = ledger.submitted;
  assert.equal(before.usdc - after.usdc, units(hedge.op.sendAmount));
  assert.equal(after.xlm - before.xlm, hedge.received - 100n - 21_652n);
});

test("a buy-back that never lands is followed until it no longer can, and the vault leg is not sent", async () => {
  const { ledger, address, run } = world();
  const before = ledger.account(address);
  const started = ledger.time;
  ledger.drop = (entry) => entry.type === "pathPaymentStrictSend";
  const report = await run();
  assert.equal(report.action, "missed");
  assert.equal(report.hedgeLeg.status, "EXPIRED");
  assert.equal(report.profitXlm, undefined, "nothing was charged");
  assert.deepEqual(sent(ledger), ["pathPaymentStrictSend"]);
  assert.deepEqual(ledger.account(address), before);
  const waited = ledger.time - started;
  assert.ok(waited >= 30 && waited < 120, `followed it for ${waited} s`);
});

test("when the buy-back's outcome can't be learned, the vault leg is not sent and the run is an error", async () => {
  const { ledger, run } = world();
  ledger.rpcDown = (method) => method === "getTransaction";
  const report = await run();
  assert.equal(report.action, "error");
  assert.equal(report.hedgeLeg.status, "UNKNOWN");
  assert.deepEqual(sent(ledger), ["pathPaymentStrictSend"]);
  assert.match(report.error, /buy-back/);
});

test("a vault leg that can't be sent after the buy-back is an incomplete trade, not a plain error", async () => {
  const { ledger, run } = world();
  ledger.rpcDown = (method) => method === "sendTransaction" && ledger.submitted.length === 1;
  const report = await run();
  assert.equal(report.action, "trade-incomplete");
  assert.equal(report.hedgeLeg.status, "SUCCESS");
  assert.deepEqual(sent(ledger), ["pathPaymentStrictSend"]);
});

test("a busy network's 'try again later' is retried", async () => {
  const { ledger, run } = world();
  ledger.tryAgainLater = 2;
  const report = await run();
  assert.equal(report.action, "trade", report.error ?? report.reason);
  assert.deepEqual(ledger.submitted.map((e) => e.status), ["SUCCESS", "SUCCESS"]);
});

test("an RPC node a ledger behind refuses the vault leg's sequence number: it is sent again", async () => {
  const { ledger, run } = world();
  ledger.behind = 2;
  const report = await run();
  assert.equal(report.action, "trade", report.error ?? report.reason);
  assert.deepEqual(ledger.submitted.map((e) => e.status), ["SUCCESS", "SUCCESS"]);
});

test("a sequence number that stays refused ends the round trip as incomplete, after a few tries", async () => {
  const { ledger, run } = world();
  ledger.behind = 1000;
  const report = await run();
  assert.equal(report.action, "trade-incomplete");
  assert.equal(report.vaultLeg.status, "REJECTED");
  assert.equal(report.vaultLeg.code, "txBadSeq");
  const sends = ledger.calls.filter((c) => c === "rpc sendTransaction").length;
  assert.ok(sends >= 3 && sends <= 6, `${sends} sends for two transactions`);
});

test("a vault leg that returns something other than an amount is still a finished trade", async () => {
  const { ledger, address, run } = world();
  const before = ledger.account(address);
  ledger.voidReturn = true;
  const report = await run();
  assert.equal(report.action, "trade", report.error ?? report.reason);
  const after = ledger.account(address);
  const gained = xlm(after.xlm - before.xlm) + xlm(after.usdc - before.usdc) / SDEX.ask;
  assert.ok(Math.abs(report.profitXlm - gained) < 1e-4, `reported ${report.profitXlm}, gained ${gained}`);
});

test("a vault leg whose return value can't be read is still a finished trade", async () => {
  const { ledger, address, run } = world();
  const before = ledger.account(address);
  ledger.omitMeta = true;
  const report = await run();
  assert.equal(report.action, "trade");
  const after = ledger.account(address);
  const gained = xlm(after.xlm - before.xlm) + xlm(after.usdc - before.usdc) / SDEX.ask;
  // Reported from the simulated output: within a hair of what really happened.
  assert.ok(Math.abs(report.profitXlm - gained) < 1e-4, `reported ${report.profitXlm}, gained ${gained}`);
});

// ─── Aquarius ────────────────────────────────────────────────────────────────

/** A world where Aquarius can be traded too, at `aqua`'s prices. */
function withAquarius(aqua, options) {
  const w = world(options);
  w.ledger.aqua = aqua;
  return { ...w, run: (overrides) => w.run({ aquarius: AQUARIUS, ...overrides }) };
}

test("when Aquarius sells XLM for less, the buy-back goes through its router, and the profit counts its fee", async () => {
  // 0.4% under the SDEX's ask.
  const { ledger, address, run } = withAquarius({ bid: 0.1497, ask: 0.14988 });
  const before = ledger.account(address);
  const report = await run();
  assert.equal(report.action, "trade", report.error ?? report.reason);
  assert.deepEqual(ledger.submitted.map((e) => [e.type, e.tx.sequence, e.status]), [["swap_chained", "1001", "SUCCESS"], ["swap", "1002", "SUCCESS"]]);
  assert.equal(report.venue, "aquarius");
  assert.equal(units(report.plan.sdexOut), ledger.sdexOut(false, units(report.plan.hedgeIn)));
  const [hedge, vault] = ledger.submitted;
  assert.equal(hedge.call.tokenIn, USDC_SAC);
  assert.equal(hedge.call.amountIn, vault.call.minOut, "the vault must pay back what the router took");
  assert.ok(hedge.call.minOut > vault.call.amountIn, "and the router more than the vault leg sells");
  assert.equal(units(report.hedgeLeg.received), hedge.received);
  assert.equal(units(report.hedgeLeg.feeXlm), 28_678n);
  // What the account really gained, against the SDEX alone for the same vault.
  const after = ledger.account(address);
  const gained = gainOf(before, after);
  assert.ok(after.usdc >= before.usdc, "USDC is whole");
  assert.ok(Math.abs(report.profitXlm - gained) < 1e-6, `reported ${report.profitXlm}, gained ${gained}`);
  assert.ok(gained > 0.34735 + 0.05, `gained ${gained} XLM; the SDEX alone earns 0.34735`);
});

test("the mirror: when Aquarius pays more for XLM, the XLM is sold there", async () => {
  const { ledger, address, run } = withAquarius({ bid: 0.1707, ask: 0.171 }, { sdex: { bid: 0.17, ask: 0.1702 } });
  const before = ledger.account(address);
  const report = await run();
  assert.equal(report.action, "trade", report.error ?? report.reason);
  assert.deepEqual(ledger.submitted.map((e) => [e.type, e.status]), [["swap_chained", "SUCCESS"], ["swap", "SUCCESS"]]);
  assert.equal(ledger.submitted[0].call.tokenIn, XLM_SAC);
  const after = ledger.account(address);
  assert.ok(after.usdc > before.usdc, "USDC grew");
  assert.ok(after.xlm >= before.xlm - 28_678n - 21_652n, "XLM is whole but for the fees");
});

test("a better price that doesn't cover Aquarius's higher fee stays on the SDEX", async () => {
  // 0.014% better on 16 XLM is 0.0024 XLM; its call costs 0.0029 more than a payment.
  const barely = { bid: 0.1503, ask: 0.15046 };
  const { ledger, run } = withAquarius(barely);
  const report = await run();
  assert.equal(report.action, "trade", report.error ?? report.reason);
  assert.equal(report.venue, "sdex");
  assert.deepEqual(sent(ledger), ["pathPaymentStrictSend", "swap"]);
  assert.deepEqual(report.aquarius, barely);
  assert.equal(ledger.calls.filter((c) => c.startsWith("aquarius")).length, 2, "its prices settle it: no route is asked for");
  // The same when only the simulation shows it, after the route finder promised more.
  const promised = withAquarius({ ...barely, says: { bid: 0.1497, ask: 0.1499 } });
  assert.equal((await promised.run()).venue, "sdex");
  assert.deepEqual(sent(promised.ledger), ["pathPaymentStrictSend", "swap"]);
});

test("a gap that only Aquarius's price opens is traded", async () => {
  // The SDEX is in line with the vault; Aquarius sells XLM 6% lower.
  const { ledger, run } = withAquarius({ bid: 0.1503, ask: 0.1505 }, { sdex: { bid: 0.1595, ask: 0.1597 } });
  const report = await run();
  assert.equal(report.action, "trade", report.error ?? report.reason);
  assert.deepEqual(ledger.submitted.map((e) => [e.type, e.status]), [["swap_chained", "SUCCESS"], ["swap", "SUCCESS"]]);
});

test("a trade that only Aquarius's promise made worth it is dropped when its route doesn't hold to it", async () => {
  const { ledger, run } = withAquarius({ bid: 0.1595, ask: 0.1597, says: { bid: 0.1503, ask: 0.1505 } }, { sdex: { bid: 0.1595, ask: 0.1597 } });
  const report = await run();
  assert.equal(report.action, "none");
  assert.match(report.reason, /Aquarius/);
  assert.deepEqual(sent(ledger), []);
});

test("a rebalance goes where it pays more, too", async () => {
  const sdex = { bid: 0.1595, ask: 0.1597 };
  // It can wait for a quieter ledger, so it bids no more than the usual.
  for (const [aqua, type, bid] of [[{ bid: 0.1599, ask: 0.1601 }, "swap_chained", 100_000n], [{ bid: 0.1593, ask: 0.1599 }, "pathPaymentStrictSend", 10_000n]]) {
    const { ledger, address, run } = withAquarius(aqua, { sdex, funds: { xlm: "1000", usdc: "1" } });
    const report = await run();
    assert.equal(report.action, "rebalance", report.error ?? report.reason);
    assert.deepEqual(ledger.submitted.map((e) => [e.type, e.status, e.bid]), [[type, "SUCCESS", bid]]);
    assert.equal(report.venue, type === "swap_chained" ? "aquarius" : "sdex");
    assert.equal(units(report.hedgeLeg.received), ledger.submitted[0].received);
    assert.ok(usdcShare(ledger.account(address), sdex) > 0.45);
  }
});

test("the simulation of the route decides, not what the route finder promised", async () => {
  const promises = { bid: 0.1535, ask: 0.1465 };
  const { ledger, address, run } = withAquarius({ bid: 0.149, ask: 0.1512, says: promises });
  const before = ledger.account(address);
  const report = await run();
  assert.equal(report.action, "trade", report.error ?? report.reason);
  assert.equal(report.venue, "sdex");
  assert.deepEqual(sent(ledger), ["pathPaymentStrictSend", "swap"]);
  // And the trade is the one the SDEX alone calls for.
  assert.ok(Math.abs(gainOf(before, ledger.account(address)) - 0.34735) < 0.0005);
});

test("without an answer worth using from Aquarius, the SDEX carries the trade, and the report says why", async () => {
  const good = { bid: 0.1497, ask: 0.1499 };
  const cases = [
    ["no route", (l) => (l.aqua = null)],
    ["HTTP 500", (l) => (l.fail = (call) => (call.startsWith("aquarius") ? 500 : undefined))],
    ["HTTP 429", (l) => (l.rateLimit = (call) => call.startsWith("aquarius"))],
    ["a route that ends in another token", (l) => (l.aqua = { ...good, endsIn: HITZ })],
    ["a router that refuses", (l) => (l.aqua = { ...good, fails: true })],
    // Its testnet pools run another contract's code by reference, which SDK 15 can't read.
    ["a pool in a format newer than the SDK", (l) => (l.aqua = { ...good, transactionData: "bmV3ZXI=" })],
  ];
  for (const [what, breakIt] of cases) {
    const { ledger, run } = withAquarius(good);
    breakIt(ledger);
    const report = await run();
    assert.equal(report.action, "trade", `${what}: ${report.error ?? report.reason}`);
    assert.deepEqual(sent(ledger), ["pathPaymentStrictSend", "swap"], what);
    assert.ok(report.aquarius.note, `${what}: no word on why Aquarius was left out`);
    assert.ok(ledger.calls.filter((c) => c.startsWith("aquarius")).length <= 3, `${what}: asked again and again`);
  }
});

test("an Aquarius that doesn't answer holds the run up for three seconds, no more", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const { ledger, run } = withAquarius({ bid: 0.1497, ask: 0.1499 });
    ledger.hang = (call) => {
      if (!call.startsWith("aquarius")) return false;
      setImmediate(() => mock.timers.tick(3_000));
      return true;
    };
    const report = await run();
    assert.equal(report.action, "trade", report.error ?? report.reason);
    assert.equal(report.venue, "sdex");
  } finally {
    mock.timers.reset();
  }
});

test("when Aquarius's price moves before the buy-back lands, the vault is never touched", async () => {
  const { ledger, address, run } = withAquarius({ bid: 0.1497, ask: 0.1499 });
  const before = ledger.account(address);
  const pools = structuredClone(ledger.pools);
  ledger.onSubmit = () => {
    ledger.aqua = { bid: 0.1547, ask: 0.155 };
  };
  const report = await run();
  assert.equal(report.action, "missed");
  assert.deepEqual(ledger.submitted.map((e) => [e.type, e.status]), [["swap_chained", "FAILED"]]);
  assert.deepEqual(ledger.pools, pools);
  const after = ledger.account(address);
  assert.equal(after.usdc, before.usdc);
  assert.equal(after.xlm, before.xlm - 28_678n, "only the failed call's fee is gone");
});

test("a buy-back on Aquarius whose return value can't be read counts for its minimum", async () => {
  const { ledger, run } = withAquarius({ bid: 0.1497, ask: 0.1499 });
  ledger.omitMeta = true;
  const report = await run();
  assert.equal(report.action, "trade", report.error ?? report.reason);
  assert.equal(units(report.hedgeLeg.received), ledger.submitted[0].call.minOut);
  assert.ok(units(report.hedgeLeg.received) <= ledger.submitted[0].received);
});

test("what the bot authorizes for a real Aquarius route is what mainnet's own simulation asks for, and no more", () => {
  // Two routes from its find-path API on Dec 22, 2026 (one pool, and three), as the RPC recorded them.
  const real = JSON.parse(readFileSync(new URL("./fixtures/arb-aquarius.json", import.meta.url), "utf8"));
  for (const { amountIn, answer, authXdr } of [real.usdcToXlm, real.xlmToUsdc]) {
    const recorded = StellarSdk.xdr.SorobanAuthorizationEntry.fromXDR(authXdr, "base64");
    const args = recorded.rootInvocation().function().contractFn().args();
    const [user, , tokenIn] = args.map((a) => StellarSdk.scValToNative(a));
    const op = aquariusSwap({ router: AQUARIUS.router, user, chain: StellarSdk.xdr.ScVal.fromXDR(answer.swap_chain_xdr, "base64"), tokenIn, amountIn: BigInt(amountIn), minOut: 1n });
    const [entry, ...more] = op.body().invokeHostFunctionOp().auth();
    assert.equal(more.length, 0);
    assert.equal(entry.toXDR("base64"), authXdr);
  }
});

// ─── Fee surges ──────────────────────────────────────────────────────────────

test("in a fee surge the market leg pays its way in, up to a quarter of what the trade earns", async () => {
  // Nov 16 to Dec 22, 2026: six market legs expired on a bid of 0.001 XLM while the network was mostly
  // charging 0.0023 to 0.12.
  const { ledger, address, run } = world();
  const before = ledger.account(address);
  ledger.surge = (entry) => (entry.type === "pathPaymentStrictSend" ? 800_000n : 0n);
  const report = await run();
  assert.equal(report.action, "trade", report.error ?? report.reason);
  const [hedge] = ledger.submitted;
  assert.ok(Math.abs(xlm(hedge.bid) - 0.34735 / 4) < 0.001, `bid ${xlm(hedge.bid)} XLM`);
  assert.equal(report.hedgeLeg.feeXlm, "0.08", "charged the going rate, not the bid");
  const gained = gainOf(before, ledger.account(address));
  assert.ok(Math.abs(report.profitXlm - gained) < 1e-6, `reported ${report.profitXlm}, gained ${gained}`);
  assert.ok(gained > 0.26);
});

test("...and the vault leg, up to half of what is left", async () => {
  const { ledger, address, run } = world();
  const before = ledger.account(address);
  ledger.surge = (entry) => (entry.type === "swap" ? 1_700_000n : 0n);
  const report = await run();
  assert.equal(report.action, "trade", report.error ?? report.reason);
  assert.deepEqual(ledger.submitted.map((e) => e.status), ["SUCCESS", "SUCCESS"], "on the first try");
  assert.ok(gainOf(before, ledger.account(address)) > 0.17);
  // With less left, because the first leg paid its way in too, it bids less.
  const both = world();
  both.ledger.surge = () => 800_000n;
  const second = await both.run();
  assert.equal(second.action, "trade", second.error ?? second.reason);
  const [, dear] = both.ledger.submitted;
  const [, usual] = ledger.submitted;
  assert.ok(Math.abs(xlm(usual.bid - dear.bid) - 0.08 / 2) < 0.0005, `bid ${xlm(usual.bid)}, then ${xlm(dear.bid)} after paying 0.08 XLM`);
});

test("an Aquarius leg pays its way in too", async () => {
  const { ledger, run } = withAquarius({ bid: 0.1497, ask: 0.14988 });
  ledger.surge = () => 800_000n;
  const report = await run();
  assert.equal(report.action, "trade", report.error ?? report.reason);
  assert.deepEqual(ledger.submitted.map((e) => [e.type, e.status]), [["swap_chained", "SUCCESS"], ["swap", "SUCCESS"]]);
  assert.equal(units(report.hedgeLeg.feeXlm), 28_478n + 800_000n);
});

test("a surge dearer than the trade is worth is left alone, at no cost", async () => {
  const { ledger, address, run } = world();
  const before = ledger.account(address);
  ledger.surge = () => 1_000_000n;
  const report = await run();
  assert.equal(report.action, "missed");
  assert.equal(report.hedgeLeg.status, "EXPIRED");
  assert.deepEqual(ledger.account(address), before);
});

test("the bids follow the size of the profit, between the least a contract call needs and half an XLM", async () => {
  // About the smallest trade the floor lets through: 5.1 XLM of it, earning 0.0235.
  const small = world({ sdex: { bid: 0.1547, ask: 0.1549 } });
  const report = await small.run();
  assert.equal(report.action, "trade", report.error ?? report.reason);
  const bids = small.ledger.submitted.map((e) => Number(e.bid));
  assert.ok(Math.abs(bids[0] - 0.25 * report.plan.profitXlm * 1e7) <= 1, `the market leg bid ${bids[0]}`);
  assert.ok(Math.abs(bids[1] - 0.5 * report.profitXlm * 1e7) < 200, `the vault leg bid ${bids[1]}`);
  // The market leg cost most of its bid: half of what is left is under what the vault leg always bids.
  const dear = world({ sdex: { bid: 0.1547, ask: 0.1549 } });
  dear.ledger.surge = (entry) => (entry.type === "pathPaymentStrictSend" ? 58_000n : 0n);
  assert.equal((await dear.run()).action, "trade");
  assert.equal(dear.ledger.submitted[1].bid, 100_000n);
  // The SDEX a third lower: the trade earns tens of XLM.
  const large = world({ sdex: { bid: 0.0999, ask: 0.1 } });
  const earned = await large.run();
  assert.equal(earned.action, "trade", earned.error ?? earned.reason);
  assert.ok(earned.profitXlm > 20, `earned ${earned.profitXlm} XLM`);
  assert.deepEqual(large.ledger.submitted.map((e) => e.bid), [5_000_000n, 5_000_000n]);
});

test("a finished trade is a profit even if the market slips and the network charges every stroop bid", async () => {
  const { ledger, address, run } = world();
  const before = ledger.account(address);
  ledger.surge = (entry) => entry.bid;
  ledger.onSubmit = (entry) => {
    // 0.29% against the leg, just inside the 0.3% it accepts.
    if (entry.type === "pathPaymentStrictSend") ledger.sdex = { bid: SDEX.bid * 1.0029, ask: SDEX.ask * 1.0029 };
  };
  const report = await run();
  assert.equal(report.action, "trade", report.error ?? report.reason);
  const gained = gainOf(before, ledger.account(address));
  assert.ok(gained > 0.1, `gained ${gained} XLM`);
  assert.ok(Math.abs(report.profitXlm - gained) < 1e-4, `reported ${report.profitXlm}, gained ${gained}`);
});

// ─── A busy network, and a vault leg that doesn't land ───────────────────────

test("a vault leg that needs 4% more instructions than its simulation counted still lands", async () => {
  // Nov 12, 2026 on mainnet: a vault leg used 2,549,045 instructions against the 2,548,826 its
  // simulation declared (its count plus the RPC's 4% margin), and failed after the SDEX leg landed.
  for (const extra of [103_400, 310_000]) {
    // 4.01% more, as on Nov 12; then three times that.
    const { ledger, address, run } = world();
    ledger.extraInstructions = () => extra;
    const before = ledger.account(address);
    const report = await run();
    assert.equal(report.action, "trade", `${extra} more: ${report.error ?? report.reason}`);
    assert.deepEqual(ledger.submitted.map((e) => e.status), ["SUCCESS", "SUCCESS"], `${extra} more`);
    assert.ok(gainOf(before, ledger.account(address)) > 0.3);
  }
});

test("rate-limited RPC and Horizon calls are asked again, and the round trip finishes", async () => {
  const { ledger, run } = world();
  // The first call of every kind is refused with HTTP 429.
  const refused = new Set();
  ledger.rateLimit = (call) => !refused.has(call) && Boolean(refused.add(call));
  const report = await run();
  assert.equal(report.action, "trade", report.error ?? report.reason);
  assert.deepEqual(ledger.submitted.map((e) => e.status), ["SUCCESS", "SUCCESS"]);
  for (const call of ["rpc simulateTransaction", "rpc sendTransaction", "rpc getTransaction", "horizon /accounts", "horizon /order_book"]) {
    assert.ok(refused.has(call), `${call} was never refused`);
  }
});

test("a send refused twice for the rate is sent a third time, and each transaction lands once", async () => {
  // Nov 13 and 14, 2026: two SDEX legs were never sent because the RPC answered HTTP 429.
  const { ledger, run } = world();
  let refusals = 0;
  ledger.rateLimit = (call) => call === "rpc sendTransaction" && refusals++ < 2;
  const report = await run();
  assert.equal(report.action, "trade", report.error ?? report.reason);
  assert.deepEqual(ledger.submitted.map((e) => [e.tx.sequence, e.status]), [["1001", "SUCCESS"], ["1002", "SUCCESS"]]);
});

test("an RPC that stays rate-limited ends the run as an error after a few tries, with nothing sent", async () => {
  const { ledger, run } = world();
  ledger.rateLimit = (call) => call.startsWith("rpc ");
  const report = await run();
  assert.equal(report.action, "error");
  assert.match(report.error, /429/);
  assert.deepEqual(ledger.submitted, []);
  const tries = ledger.calls.filter((c) => c === "rpc simulateTransaction").length;
  assert.ok(tries >= 2 && tries <= 4, `${tries} tries`);
});

test("with its first RPC server down, the next one carries the whole round trip, and the dead one is asked once", async () => {
  // Dec 2, 2026: six runs in a day ended on HTTP 522 from the one server the bot had.
  const { ledger, run } = world();
  ledger.fail = (call) => (call.startsWith("rpc ") ? 522 : undefined);
  const report = await run({ backupRpcUrls: [BACKUP_RPC] });
  assert.equal(report.action, "trade", report.error ?? report.reason);
  assert.deepEqual(ledger.submitted.map((e) => e.status), ["SUCCESS", "SUCCESS"]);
  assert.equal(ledger.calls.filter((c) => c.startsWith("rpc ")).length, 1);
});

test("an RPC server that goes down between the two legs doesn't strand the trade", async () => {
  const { ledger, run } = world();
  ledger.fail = (call) => (call.startsWith("rpc ") && ledger.submitted.length ? 522 : undefined);
  const report = await run({ backupRpcUrls: [BACKUP_RPC] });
  assert.equal(report.action, "trade", report.error ?? report.reason);
  assert.deepEqual(ledger.submitted.map((e) => [e.tx.sequence, e.status]), [["1001", "SUCCESS"], ["1002", "SUCCESS"]]);
});

test("a server that is up but says its queue is full is a busy one, however it says so", async () => {
  // Nov 18 and Dec 1, 2026: "preflight queue full", once as a simulation's result and once as an RPC error.
  for (const how of ["result", "error"]) {
    const elsewhere = world();
    elsewhere.ledger.queueFull = (call) => (call === "rpc simulateTransaction" ? how : undefined);
    const report = await elsewhere.run({ backupRpcUrls: [BACKUP_RPC] });
    assert.equal(report.action, "trade", `${how}: ${report.error ?? report.reason}`);
    // With nowhere else to go, the same server is asked again.
    const again = world();
    let full = 2;
    again.ledger.queueFull = (call) => (call === "rpc simulateTransaction" && full-- > 0 ? how : undefined);
    const second = await again.run();
    assert.equal(second.action, "trade", `${how}: ${second.error ?? second.reason}`);
  }
});

test("Cloudflare's own errors in front of Horizon are asked again", async () => {
  // Nov 29 and Dec 8, 2026: two runs ended on HTTP 525 and 522 from Horizon.
  for (const status of [520, 522, 525]) {
    const { ledger, run } = world();
    let failures = 2;
    ledger.fail = (call) => (call.startsWith("horizon ") && failures-- > 0 ? status : undefined);
    const report = await run();
    assert.equal(report.action, "trade", `${status}: ${report.error ?? report.reason}`);
  }
});

test("a simulation is used even when it lists ledger changes the SDK can't read", async () => {
  // Aquarius's testnet pools run another contract's code by reference, a format newer than the SDK. The
  // RPC lists such a pool among what a swap would change; the bot has no use for that list.
  const { ledger, run } = withAquarius({ bid: 0.1547, ask: 0.1499 });
  ledger.stateChanges = [{ type: "updated", key: "bmV3ZXI=", before: "bmV3ZXI=", after: "bmV3ZXI=" }];
  const report = await run();
  assert.equal(report.action, "trade", report.error ?? report.reason);
  assert.equal(report.venue, "aquarius", report.aquarius.note);
});

test("a server that never answers is given up after ten seconds, and the next one is asked", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const { ledger, run } = world();
    ledger.hang = (call) => {
      if (!call.startsWith("rpc ")) return false;
      setImmediate(() => mock.timers.tick(10_000));
      return true;
    };
    const report = await run({ backupRpcUrls: [BACKUP_RPC] });
    assert.equal(report.action, "trade", report.error ?? report.reason);
  } finally {
    mock.timers.reset();
  }
});

test("a server that refuses the bot is not asked again; the next one is, at once", async () => {
  // A free server that starts to want a key: waiting won't change its mind.
  const { ledger, run } = world();
  ledger.fail = (call) => (call.startsWith("rpc ") ? 403 : undefined);
  const report = await run({ backupRpcUrls: [BACKUP_RPC] });
  assert.equal(report.action, "trade", report.error ?? report.reason);
  assert.equal(ledger.calls.filter((c) => c.startsWith("rpc ")).length, 1);

  const alone = world();
  alone.ledger.fail = ledger.fail;
  const second = await alone.run();
  assert.equal(second.action, "error");
  assert.match(second.error, /403/);
  assert.equal(alone.ledger.calls.filter((c) => c.startsWith("rpc ")).length, 1);
});

test("a leg that landed although its answer was lost counts as landed, not as refused", async () => {
  // Sent again two ledgers later it gets txBadSeq; sent again after its validity, txTooLate.
  for (const seconds of [10, 70]) {
    const { ledger, run } = world();
    const lost = new Set();
    ledger.loseAnswer = (call) => {
      if (!call.endsWith("sendTransaction") || lost.has(ledger.submitted.length)) return false;
      lost.add(ledger.submitted.length);
      ledger.time += seconds;
      return true;
    };
    const report = await run();
    assert.equal(report.action, "trade", `${seconds} s: ${report.error ?? report.reason}`);
    assert.equal(lost.size, 2);
    assert.deepEqual(ledger.submitted.map((e) => e.status), ["SUCCESS", "SUCCESS"]);
  }
});

test("a vault leg that is accepted but never lands is sent again, and the round trip finishes", async () => {
  // Nov 14, 2026 on mainnet: the vault leg was accepted and never included.
  const { ledger, address, run } = world();
  let swaps = 0;
  ledger.drop = (entry) => entry.type === "swap" && swaps++ === 0;
  const before = ledger.account(address);
  const report = await run();
  assert.equal(report.action, "trade", report.error ?? report.reason);
  // The same sequence number: the first try never used it.
  assert.deepEqual(ledger.submitted.map((e) => [e.type, e.tx.sequence, e.status]), [
    ["pathPaymentStrictSend", "1001", "SUCCESS"],
    ["swap", "1002", "DROPPED"],
    ["swap", "1002", "SUCCESS"],
  ]);
  assert.equal(report.vaultFirstTry.status, "EXPIRED");
  assert.equal(report.vaultFirstTry.hash, ledger.submitted[1].hash);
  assert.equal(report.vaultLeg.status, "SUCCESS");
  assert.equal(report.vaultLeg.hash, ledger.submitted[2].hash);
  const after = ledger.account(address);
  assert.ok(after.usdc >= before.usdc, "USDC is whole");
  assert.ok(Math.abs(report.profitXlm - gainOf(before, after)) < 1e-6, `reported ${report.profitXlm}, gained ${gainOf(before, after)}`);
});

test("a vault leg that fails on chain is sent again with the next sequence number, its fee counted", async () => {
  const { ledger, address, run } = world();
  let swaps = 0;
  // The first try runs out of instructions by far more than any margin.
  ledger.extraInstructions = () => (swaps++ === 0 ? 5_000_000 : 0);
  const before = ledger.account(address);
  const report = await run();
  assert.equal(report.action, "trade", report.error ?? report.reason);
  assert.deepEqual(ledger.submitted.map((e) => [e.type, e.tx.sequence, e.status]), [
    ["pathPaymentStrictSend", "1001", "SUCCESS"],
    ["swap", "1002", "FAILED"],
    ["swap", "1003", "SUCCESS"],
  ]);
  assert.equal(report.vaultFirstTry.status, "FAILED");
  assert.match(report.vaultFirstTry.code, /ResourceLimitExceeded/);
  const after = ledger.account(address);
  // The failed try was charged 0.0021652 XLM: the reported profit counts it, and so did the second try's bid.
  assert.ok(Math.abs(report.profitXlm - gainOf(before, after)) < 1e-6, `reported ${report.profitXlm}, gained ${gainOf(before, after)}`);
  assert.ok(Math.abs(Number(ledger.submitted[2].bid) - 0.5 * report.profitXlm * 1e7) < 200, `bid ${ledger.submitted[2].bid}`);
});

test("a vault leg is sent again at most once", async () => {
  const { ledger, run } = world();
  ledger.drop = (entry) => entry.type === "swap";
  const report = await run();
  assert.equal(report.action, "trade-incomplete");
  assert.deepEqual(ledger.submitted.map((e) => e.type), ["pathPaymentStrictSend", "swap", "swap"]);
  assert.equal(report.vaultFirstTry.status, "EXPIRED");
  assert.equal(report.vaultLeg.status, "EXPIRED");
});

test("a vault leg that fails twice costs the fees of all three transactions", async () => {
  const { ledger, address, run } = world();
  const before = ledger.account(address);
  ledger.extraInstructions = (entry) => (entry.type === "swap" ? 5_000_000 : 0);
  const report = await run();
  assert.equal(report.action, "trade-incomplete");
  assert.deepEqual(ledger.submitted.map((e) => e.status), ["SUCCESS", "FAILED", "FAILED"]);
  assert.equal(report.profitXlm, -xlm(100n + 2n * 21_652n));
  assert.equal(ledger.account(address).xlm - before.xlm, ledger.submitted[0].received - 100n - 2n * 21_652n);
});

test("a vault leg whose outcome is unknown is never sent again", async () => {
  // It may have landed unseen, and a second one would sell the asset twice. This one didn't land, so
  // a second try would go through: only the rule stops it, as the bot can't tell.
  const { ledger, run } = world();
  ledger.drop = (entry) => entry.type === "swap";
  ledger.rpcDown = (method) => method === "getTransaction" && ledger.submitted.length >= 2;
  const report = await run();
  assert.equal(report.action, "trade-incomplete");
  assert.equal(report.vaultLeg.status, "UNKNOWN");
  assert.equal(report.vaultFirstTry, undefined);
  assert.deepEqual(ledger.submitted.map((e) => e.type), ["pathPaymentStrictSend", "swap"]);
});

// ─── When not to trade ───────────────────────────────────────────────────────

test("with the vault in line with the SDEX, nothing is sent", async () => {
  const { ledger, run } = world({ sdex: { bid: 0.1568, ask: 0.157 } });
  const report = await run();
  assert.equal(report.action, "none");
  assert.match(report.reason, /in line/);
  assert.deepEqual(sent(ledger), []);
  assert.equal(ledger.calls.includes("rpc sendTransaction"), false);
});

test("a round trip that would earn less than the floor is left alone", async () => {
  // 2.6% apart: the best trade (3.23 XLM) earns 0.0094 XLM before fees.
  const { ledger, run } = world({ sdex: { bid: 0.1553, ask: 0.1555 } });
  const report = await run();
  assert.equal(report.action, "none");
  assert.match(report.reason, /floor/);
  assert.deepEqual(sent(ledger), []);
  // With a floor under what it earns after fees (0.0072 XLM), the same trade goes ahead.
  const again = world({ sdex: { bid: 0.1553, ask: 0.1555 } });
  assert.equal((await again.run({ minProfitXlm: 0.005, minProfitBps: 0 })).action, "trade");
});

test("the floor is judged on the fee the simulation asks for", async () => {
  // The same 5.9% gap earns 0.3495 XLM before fees: a 0.34 XLM fee leaves it under the 0.02 floor.
  const costly = world({ resourceFee: 3_400_000n });
  const report = await costly.run();
  assert.equal(report.action, "none");
  assert.match(report.reason, /floor/);
  assert.deepEqual(sent(costly.ledger), []);
});

test("the profit must also be a share of the trade", async () => {
  // 0.3495 XLM on 16 XLM is 2.2%: a 300 bps floor refuses it, the 30 bps one takes it.
  const { ledger, run } = world();
  const report = await run({ live: false, keypair: undefined, minProfitBps: 300 });
  assert.equal(report.action, "none");
  assert.match(report.reason, /floor/);
  assert.deepEqual(sent(ledger), []);
});

test("live mode refuses a key that isn't the account's own, before reading anything", async () => {
  const { ledger, run } = world();
  const report = await run({ keypair: StellarSdk.Keypair.random() });
  assert.equal(report.action, "error");
  assert.match(report.error, /own key/);
  assert.deepEqual(ledger.calls, []);
});

test("an account that doesn't exist is an error that names it", async () => {
  const { address, run } = world({ funds: null });
  const report = await run({ live: false, keypair: undefined });
  assert.equal(report.action, "error");
  assert.ok(report.error.includes(address));
});

test("with no offers on one side of the SDEX, nothing is sent", async () => {
  for (const sdex of [null, { ...SDEX, bids: [] }, { ...SDEX, asks: [] }]) {
    const { ledger, run } = world();
    ledger.sdex = sdex;
    const report = await run();
    assert.equal(report.action, "error");
    assert.match(report.error, /no XLM\/USDC offers/);
    assert.deepEqual(sent(ledger), []);
  }
});

// ─── The USDC trustline ──────────────────────────────────────────────────────

test("without a USDC trustline, a dry run says so and a live run adds it", async () => {
  const dry = world({ funds: { xlm: "500" } });
  const waiting = await dry.run({ live: false, keypair: undefined });
  assert.equal(waiting.action, "skip");
  assert.match(waiting.reason, /trustline/);
  assert.deepEqual(sent(dry.ledger), []);

  const live = world({ funds: { xlm: "500" } });
  const report = await live.run();
  assert.equal(report.action, "setup");
  assert.deepEqual(sent(live.ledger), ["changeTrust"]);
  assert.equal(live.ledger.account(live.address).usdc, 0n);
});

// ─── Rebalancing ─────────────────────────────────────────────────────────────

/** The share of the account's value held in USDC, at the SDEX mid. */
function usdcShare(account, sdex) {
  const mid = (sdex.bid + sdex.ask) / 2;
  const inUsdc = xlm(account.usdc);
  return inUsdc / (inUsdc + xlm(account.xlm) * mid);
}

test("with nothing to trade and almost no USDC, it converts back toward half and half", async () => {
  const sdex = { bid: 0.1595, ask: 0.1597 };
  const { ledger, address, run } = world({ sdex, funds: { xlm: "1000", usdc: "1" } });
  const report = await run();
  assert.equal(report.action, "rebalance", report.error ?? report.reason);
  assert.deepEqual(sent(ledger), ["pathPaymentStrictSend"]);
  assert.equal(ledger.submitted[0].op.sendAsset.isNative(), true);
  const share = usdcShare(ledger.account(address), sdex);
  assert.ok(share > 0.45 && share < 0.55, `USDC is ${(share * 100).toFixed(1)}% of the account`);
});

test("with nothing to trade and almost no XLM to spend, it converts USDC back", async () => {
  const sdex = { bid: 0.1595, ask: 0.1597 };
  // 12 XLM: 1.5 locked in reserves and 5 kept for fees leave 5.5 to spend.
  const { ledger, address, run } = world({ sdex, funds: { xlm: "12", usdc: "100" } });
  const report = await run();
  assert.equal(report.action, "rebalance", report.error ?? report.reason);
  assert.equal(ledger.submitted[0].op.sendAsset.getCode(), "USDC");
  const share = usdcShare(ledger.account(address), sdex);
  assert.ok(share > 0.45 && share < 0.55, `USDC is ${(share * 100).toFixed(1)}% of the account`);
});

test("a balanced account is left alone", async () => {
  const { ledger, run } = world({ sdex: { bid: 0.1595, ask: 0.1597 }, funds: { xlm: "500", usdc: "50" } });
  const report = await run();
  assert.equal(report.action, "none");
  assert.deepEqual(sent(ledger), []);
});

test("a rebalance at a price more than 1% under the going one is refused", async () => {
  // A thin book: past the first 100 XLM it sells 3% lower.
  const sdex = { bids: [[0.1595, 100], [0.1547, 1e6]], ask: 0.1597 };
  const { ledger, address, run } = world({ sdex, funds: { xlm: "1000", usdc: "1" } });
  const before = ledger.account(address);
  const report = await run();
  assert.equal(report.action, "none");
  assert.match(report.reason, /rebalanc/);
  assert.deepEqual(sent(ledger), []);
  assert.deepEqual(ledger.account(address), before);
});

test("a dry run reports the rebalance it would make and sends nothing", async () => {
  const { ledger, run } = world({ sdex: { bid: 0.1595, ask: 0.1597 }, funds: { xlm: "1000", usdc: "1" } });
  const report = await run({ live: false, keypair: undefined });
  assert.equal(report.action, "none");
  assert.match(report.reason, /rebalanc/);
  assert.deepEqual(sent(ledger), []);
});

// ─── Reading real results ────────────────────────────────────────────────────

const MAINNET = JSON.parse(readFileSync(new URL("./fixtures/arb-mainnet.json", import.meta.url), "utf8"));
const result = (b64) => StellarSdk.xdr.TransactionResult.fromXDR(b64, "base64");

test("a real vault swap's return value is read from its transaction meta", () => {
  const value = returnValueOf(MAINNET.vaultSwap.resultMetaXdr);
  assert.equal(StellarSdk.scValToNative(value), 19_790_716n); // 1.9790716 XLM, Nov 9, 2026
  assert.equal(returnValueOf(undefined), undefined);
  assert.equal(returnValueOf("not xdr"), undefined);
});

test("real SDEX path payments report what they delivered, both ways", () => {
  // The amounts are Horizon's own for the same two transactions.
  assert.equal(MAINNET.xlmToUsdc.received, "0.0285863");
  assert.equal(pathPaymentReceived(result(MAINNET.xlmToUsdc.resultXdr)), 285_863n);
  assert.equal(MAINNET.usdcToXlm.received, "0.0563571");
  assert.equal(pathPaymentReceived(result(MAINNET.usdcToXlm.resultXdr)), 563_571n);
  assert.equal(pathPaymentReceived(result(MAINNET.vaultSwap.resultXdr)), null);
  assert.equal(pathPaymentReceived(undefined), null);
});

test("a leg that someone else wrapped in a transaction of their own still reads as ours, and costs us nothing", async () => {
  // Anyone may pay for a signed transaction to go in. It happened to this leg on Dec 14, 2026; the bot
  // couldn't read the result and counted its minimum, 0.022 XLM less than what it had received.
  assert.equal(MAINNET.feeBumped.received, "7.4173622");
  assert.equal(pathPaymentReceived(result(MAINNET.feeBumped.resultXdr)), 74_173_622n);

  const { ledger, address, run } = world();
  const before = ledger.account(address);
  ledger.wrapped = () => true;
  const report = await run();
  assert.equal(report.action, "trade", report.error ?? report.reason);
  assert.equal(units(report.hedgeLeg.received), ledger.submitted[0].received);
  assert.deepEqual([report.hedgeLeg.feeXlm, report.vaultLeg.feeXlm], ["0", "0"]);
  const gained = gainOf(before, ledger.account(address));
  assert.ok(Math.abs(report.profitXlm - gained) < 1e-6, `reported ${report.profitXlm}, gained ${gained}`);
});

test("...and says why when it fails", async () => {
  const { ledger, address, run } = world();
  const before = ledger.account(address);
  ledger.wrapped = () => true;
  ledger.onSubmit = () => (ledger.sdex = { bid: 0.1548, ask: 0.155 });
  const report = await run();
  assert.equal(report.action, "missed");
  assert.equal(report.hedgeLeg.code, "txFailed (pathPaymentStrictSendUnderDestmin)");
  assert.equal(report.profitXlm, undefined, "nothing was charged");
  assert.deepEqual({ ...ledger.account(address), sequence: null }, { ...before, sequence: null });
});
