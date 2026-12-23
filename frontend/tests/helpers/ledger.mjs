// A simulated Stellar network for the arbitrage bot's tests: Horizon, Soroban
// RPC and the route finders of Aquarius and XOXNO behind `fetch`, backed by the
// vault's exact math (app/lib/vaultMath.ts), an SDEX order book, both routers
// and account balances.
//
// It applies the transactions the bot really builds, decoded from their XDR,
// with the checks the network makes: the source's signature, the sequence
// number, time bounds, one pending transaction per account, balances and
// reserves, a path payment's dest_min, the contracts' min_out and what each
// call authorizes. Answers have
// the shape of the real ones (Horizon's JSON, RPC's base64 XDR), so the
// bot's own parsing runs too. Time only moves when the bot sleeps: ledgers
// close every 5 seconds of that clock.

import * as StellarSdk from "@stellar/stellar-sdk";
import { poolState, swap, VaultMathError } from "../../app/lib/vaultMath.ts";

const { xdr } = StellarSdk;

export const PASSPHRASE = StellarSdk.Networks.PUBLIC;
export const VAULT = "CDEISYZM526FZJ4PDWNVKD7UHXFO4ATT46K47YTUQAOLWZQV64ANNBWU";
export const HITZ = "CBAPZAZNNB4X3VPXV2LYA5RMV7XHXIVREES2GG7R5GUXDZ4R4CKOY4EU";
export const USDC_ISSUER = "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN";
export const USDC = new StellarSdk.Asset("USDC", USDC_ISSUER);
export const XLM_SAC = StellarSdk.Asset.native().contractId(PASSPHRASE);
export const USDC_SAC = USDC.contractId(PASSPHRASE);
export const AQUARIUS = { api: "https://aqua.test/v1", router: "CBQDHNBFBZYE4MKPWBSJOPIYLW4SFSXAXUTSXJN76GNKYVYPCKWC6QUK" };
export const XOXNO = { api: "https://xoxno.test/api/v1", router: "CCVENFSVCBYDHVOACFZXMNNYVOZ3LKXPZYU5LUI4N7KTXOKRVYD7F3TR" };

/** The vault as it stood on mainnet on Nov 11, 2026: 1 XLM = 0.15957 USDC, nothing dislocated. */
export const MAINNET_POOLS = [
  { asset: XLM_SAC, hitz: 509_693_908_169_577n, reserve: 108_600_829_318n, deviation: 0n },
  { asset: USDC_SAC, hitz: 374_510_844_986_055n, reserve: 12_733_312_125n, deviation: 0n },
];

const UNIT = 10_000_000n;
const BASE_RESERVE = 5_000_000n;
const CLASSIC_FEE = 100n;
const SOROBAN_FEE = 200n;
/** What a swap's simulation counts in instructions on mainnet, before the RPC's margin: the vault's (Nov 16,
 *  2026), and one through a single pool by Aquarius's router (Dec 22) and by XOXNO's (Dec 23)... */
const INSTRUCTIONS = { swap: 2_576_718n, swap_chained: 5_995_574n, execute_strategy: 7_036_908n };
/** ...and what the routers' ask for in fees. */
export const ROUTER_FEES = { swap_chained: 28_478n, execute_strategy: 39_999n };
const LEDGER_SECONDS = 5;

export const units = (decimal) => {
  const [w, f = ""] = String(decimal).split(".");
  return BigInt(w) * UNIT + BigInt((f + "0000000").slice(0, 7));
};
export const decimal = (raw) => {
  const neg = raw < 0n;
  const abs = neg ? -raw : raw;
  return `${neg ? "-" : ""}${abs / UNIT}.${(abs % UNIT).toString().padStart(7, "0")}`;
};

const i128 = (v) => StellarSdk.nativeToScVal(v, { type: "i128" });
const u128 = (v) => StellarSdk.nativeToScVal(v, { type: "u128" });
const address = (id) => StellarSdk.Address.fromString(id).toScVal();
const mapEntry = (key, val) => new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol(key), val });
/** A transfer as the contract `emitter` records it: for the asset contracts, the network's own word. */
const transferEvent = (emitter, from, to, amount) =>
  new xdr.ContractEvent({
    ext: new xdr.ExtensionPoint(0),
    contractId: StellarSdk.StrKey.decodeContract(emitter),
    type: xdr.ContractEventType.contract(),
    body: new xdr.ContractEventBody(0, new xdr.ContractEventV0({ topics: [xdr.ScVal.scvSymbol("transfer"), address(from), address(to), xdr.ScVal.scvString(emitter === XLM_SAC ? "native" : `USDC:${USDC_ISSUER}`)], data: i128(amount) })),
  });
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

function txResult(feeCharged, body) {
  return new xdr.TransactionResult({ feeCharged: new xdr.Int64(feeCharged.toString()), result: body, ext: new xdr.TransactionResultExt(0) }).toXDR("base64");
}

/** The result of a transaction someone else wrapped in theirs: theirs, with ours inside. */
function wrappedResult(feeCharged, innerHash, status, opResults) {
  const [outer, inner] = status === "SUCCESS" ? ["txFeeBumpInnerSuccess", "txSuccess"] : ["txFeeBumpInnerFailed", "txFailed"];
  const result = new xdr.InnerTransactionResult({ feeCharged: new xdr.Int64(0), result: xdr.InnerTransactionResultResult[inner](opResults), ext: new xdr.InnerTransactionResultExt(0) });
  return txResult(feeCharged, xdr.TransactionResultResult[outer](new xdr.InnerTransactionResultPair({ transactionHash: Buffer.from(innerHash, "hex"), result })));
}

function sorobanMeta(returnValue) {
  return new xdr.TransactionMeta(
    4,
    new xdr.TransactionMetaV4({
      ext: new xdr.ExtensionPoint(0),
      txChangesBefore: [],
      operations: [],
      txChangesAfter: [],
      sorobanMeta: new xdr.SorobanTransactionMetaV2({ ext: new xdr.SorobanTransactionMetaExt(0), returnValue }),
      events: [],
      diagnosticEvents: [],
    })
  ).toXDR("base64");
}

/**
 * @param {{ bid?: number, ask?: number, bids?: [number, number][], asks?: [number, number][], pools?: typeof MAINNET_POOLS, time?: number, resourceFee?: bigint }} options
 *   `bid` / `ask`: USDC per XLM on the SDEX when selling / buying XLM; or `bids` / `asks`, its offers (see `sdex`).
 *   `resourceFee`: what a vault swap's simulation asks for, in stroops (0.0021452 XLM, as on mainnet).
 */
export function makeLedger({ bid, ask, bids, asks, pools = MAINNET_POOLS, time = 1_794_420_000, resourceFee: RESOURCE_FEE = 21_452n }) {
  const accounts = new Map();
  const transactions = new Map();
  let pending = [];
  let ledgerSeq = 65_427_000;

  const ledger = {
    time,
    /** The SDEX's order book: one price each way without end (`bid` / `ask`), or its offers, best
     *  first, as [price, XLM] (`bids` / `asks`). null: no offers at all. */
    sdex: bids || asks ? { bid, ask, ...(bids && { bids }), ...(asks && { asks }) } : { bid, ask },
    /** The markets behind a router: what their pools pay, as `{ bid, ask }`; `says: { bid, ask }` when the route
     *  finder promises something else, `endsIn` when the route it names ends in another token, `version` and
     *  `route` for a route in another form and for other bytes in its place (XOXNO's), `fails` when the router
     *  refuses every swap, `keeps` for the share of the payout it keeps while it says it paid it all,
     *  `transactionData` for what the simulation of a swap says it touches. null: no route. */
    aquarius: null,
    xoxno: null,
    pools: pools.map((p) => ({ ...p, updated: BigInt(Math.floor(time)) })),
    /** Every HTTP request the bot made: "horizon /accounts", "rpc sendTransaction" ("rpc2 ..." to the backup),
     *  "aquarius /find-path/", "xoxno /quote", ... */
    calls: [],
    /** Every transaction accepted for inclusion, in order, with what became of it. */
    submitted: [],
    /** Test hooks. */
    onSubmit: null, // (entry) => void, right after a transaction is accepted
    onApplied: null, // (entry) => void, right after a transaction is applied
    drop: null, // (entry) => boolean: accepted, then never included
    wrapped: null, // (entry) => boolean: someone wraps it in a transaction of their own, which pays its fee
    surge: null, // (entry) => bigint: the going inclusion fee in stroops; a lower bid is never included, and whoever is pays it
    rpcDown: null, // (method) => boolean: answer that RPC call with HTTP 503
    horizonDown: null, // (path) => boolean
    rateLimit: null, // (call) => boolean: answer with HTTP 429; call as in `calls`, e.g. "rpc sendTransaction"
    fail: null, // (call) => number | undefined: answer with that HTTP status
    hang: null, // (call) => boolean: never answer; only the request's own signal ends it
    loseAnswer: null, // (call) => boolean: do what was asked, then answer HTTP 502 in place of the answer
    queueFull: null, // (call) => "error" | "result" | undefined: the RPC is up but its queue is full, said either way it says so
    extraInstructions: null, // (entry) => number: instructions a swap needs beyond what its simulation counted
    tryAgainLater: 0, // answer this many sendTransaction calls with TRY_AGAIN_LATER
    behind: 0, // answer this many sends of a vault transaction with txBadSeq, as an RPC node a ledger behind would
    omitMeta: false, // getTransaction without resultMetaXdr
    omitEvents: false, // getTransaction without the events of the contracts it ran
    stateChanges: null, // the ledger changes a simulation lists, as the RPC words them
    otherEvents: [], // events of other contracts that a router's swap lists too, as the RPC words them
    voidReturn: false, // a vault swap whose return value is void instead of the amount

    fund(address, { xlm = "0", usdc = null, sequence = 1000n } = {}) {
      accounts.set(address, { xlm: units(xlm), usdc: usdc === null ? null : units(usdc), sequence: BigInt(sequence), subentries: usdc === null ? 0 : 1 });
      return ledger;
    },
    account(address) {
      const a = accounts.get(address);
      return a ? { ...a } : null;
    },
    now() {
      return BigInt(Math.floor(ledger.time));
    },
    /** The vault's XLM price in USDC, before fees. */
    vaultRate() {
      const [x, u] = ledger.pools;
      return Number(u.reserve) / Number(u.hitz) / (Number(x.reserve) / Number(x.hitz));
    },
    /** Someone else's swap, applied at once. */
    swapAsOther(tokenIn, tokenOut, amount) {
      const r = swap(ledger.pools, tokenIn, tokenOut, units(amount), ledger.now(), HITZ);
      ledger.pools = r.pools;
      return r.amountOut;
    },
    /** What the order book pays for `amount`, offer by offer; null for more than it holds. */
    sdexOut(sellNative, amount) {
      let [left, out] = [amount, 0n];
      for (const { n, xlm, usdc } of offers(sellNative)) {
        const [holds, asksFor] = sellNative ? [usdc, xlm] : [xlm, usdc];
        if (left <= asksFor) return out + (sellNative ? (left * n) / UNIT : (left * UNIT) / n);
        out += holds;
        left -= asksFor;
      }
      return null;
    },
    io: {
      fetch: (input, init) => handle(String(input), init),
      sleep: async (ms) => {
        ledger.time += ms / 1000;
      },
      now: () => Math.floor(ledger.time * 1000),
    },
  };

  /** What a router's pools pay at `prices`. */
  function poolsOut(sellNative, amount, { bid: b, ask: a }) {
    return sellNative ? BigInt(Math.floor(Number(amount) * b)) : BigInt(Math.floor(Number(amount) / a));
  }

  /** One side of the order book: price `n` (USDC per XLM, 7 decimals) and what each offer comes to in both assets. */
  function offers(sellNative) {
    if (!ledger.sdex) return [];
    const { bids = [[ledger.sdex.bid, 1e6]], asks = [[ledger.sdex.ask, 1e6]] } = ledger.sdex;
    return (sellNative ? bids : asks).map(([price, amount]) => {
      const n = BigInt(Math.round(price * 1e7));
      const xlm = BigInt(Math.round(amount * 1e7));
      return { n, xlm, usdc: (xlm * n) / UNIT };
    });
  }

  const head = () => ({ latestLedger: ledgerSeq, latestLedgerCloseTime: String(Math.floor(ledger.time)), oldestLedger: ledgerSeq - 120_960, oldestLedgerCloseTime: String(Math.floor(ledger.time) - 604_800) });

  function minBalance(a) {
    return (2n + BigInt(a.subentries)) * BASE_RESERVE;
  }

  /** Close the ledgers the clock has passed, applying what is due. */
  function tick() {
    const due = pending.filter((e) => e.applyAt <= ledger.time);
    pending = pending.filter((e) => e.applyAt > ledger.time);
    for (const entry of due) {
      ledgerSeq++;
      const usual = entry.op.type === "invokeHostFunction" ? SOROBAN_FEE : CLASSIC_FEE;
      const going = ledger.surge?.(entry) ?? usual;
      entry.inclusionFee = going > usual ? going : usual;
      if (ledger.drop?.(entry) || entry.bid < entry.inclusionFee || Number(entry.tx.timeBounds.maxTime) < entry.applyAt) {
        entry.status = "DROPPED";
        continue;
      }
      apply(entry);
      ledger.onApplied?.(entry);
    }
  }

  function apply(entry) {
    const { tx, op } = entry;
    const source = accounts.get(tx.source);
    source.sequence += 1n;
    const wrapped = ledger.wrapped?.(entry) ?? false;
    const done = (status, fee, opResults, extra = {}) => {
      const feeCharged = wrapped ? 0n : fee;
      source.xlm -= feeCharged;
      entry.status = status;
      entry.feeCharged = feeCharged;
      const resultXdr = wrapped ? wrappedResult(fee, entry.hash, status, opResults) : txResult(fee, xdr.TransactionResultResult[status === "SUCCESS" ? "txSuccess" : "txFailed"](opResults));
      transactions.set(entry.hash, { status, resultXdr, envelopeXdr: tx.toXDR(), ledger: ledgerSeq, createdAt: Math.floor(entry.applyAt), applicationOrder: 1, feeBump: wrapped, ...extra });
    };
    const failed = (fee, opResult) => done("FAILED", fee, [xdr.OperationResult.opInner(opResult)]);
    const paid = entry.inclusionFee;
    const succeeded = (fee, opResult, extra) => done("SUCCESS", fee, [xdr.OperationResult.opInner(opResult)], extra);

    if (op.type === "pathPaymentStrictSend") {
      const tr = (r) => xdr.OperationResultTr.pathPaymentStrictSend(r);
      const sellNative = op.sendAsset.isNative();
      const amount = units(op.sendAmount);
      const out = ledger.sdexOut(sellNative, amount);
      const spendable = sellNative ? source.xlm - minBalance(source) - paid : source.usdc ?? 0n;
      if (!sellNative && source.usdc === null) return failed(paid, tr(xdr.PathPaymentStrictSendResult.pathPaymentStrictSendSrcNoTrust()));
      if (amount > spendable) return failed(paid, tr(xdr.PathPaymentStrictSendResult.pathPaymentStrictSendUnderfunded()));
      if (out === null) return failed(paid, tr(xdr.PathPaymentStrictSendResult.pathPaymentStrictSendTooFewOffers()));
      if (out < units(op.destMin)) return failed(paid, tr(xdr.PathPaymentStrictSendResult.pathPaymentStrictSendUnderDestmin()));
      const dest = accounts.get(op.destination);
      if (sellNative) {
        source.xlm -= amount;
        dest.usdc += out;
      } else {
        source.usdc -= amount;
        dest.xlm += out;
      }
      entry.received = out;
      const last = new xdr.SimplePaymentResult({
        destination: StellarSdk.Keypair.fromPublicKey(op.destination).xdrAccountId(),
        asset: op.destAsset.toXDRObject(),
        amount: new xdr.Int64(out.toString()),
      });
      return succeeded(paid, tr(xdr.PathPaymentStrictSendResult.pathPaymentStrictSendSuccess(new xdr.PathPaymentStrictSendResultSuccess({ offers: [], last }))));
    }

    if (op.type === "changeTrust") {
      if (source.usdc === null) {
        source.usdc = 0n;
        source.subentries += 1;
      }
      return succeeded(paid, xdr.OperationResultTr.changeTrust(xdr.ChangeTrustResult.changeTrustSuccess()));
    }

    // A contract: the vault's swap, or a swap through one of the routers.
    const call = contractCall(tx);
    const fee = (ROUTER_FEES[call?.name] ?? RESOURCE_FEE) + paid;
    const tr = (r) => xdr.OperationResultTr.invokeHostFunction(r);
    const result = run(call);
    if (result.error) {
      entry.error = result.error;
      return failed(fee, tr(xdr.InvokeHostFunctionResult.invokeHostFunctionTrapped()));
    }
    const declared = BigInt(tx.toEnvelope().v1().tx().ext().sorobanData().resources().instructions());
    if (INSTRUCTIONS[call.name] + BigInt(ledger.extraInstructions?.(entry) ?? 0) > declared) {
      entry.error = "operation instructions exceeds amount specified";
      return failed(fee, tr(xdr.InvokeHostFunctionResult.invokeHostFunctionResourceLimitExceeded()));
    }
    if (result.pools) ledger.pools = result.pools;
    credit(source, call.tokenIn, -call.amountIn);
    entry.received = result.moved ?? result.amountOut;
    credit(accounts.get(call.to), call.tokenOut, entry.received);
    return succeeded(fee, tr(xdr.InvokeHostFunctionResult.invokeHostFunctionSuccess(Buffer.alloc(32))), {
      ...(!ledger.omitMeta && { resultMetaXdr: sorobanMeta(ledger.voidReturn ? xdr.ScVal.scvVoid() : call.returns(result.amountOut)) }),
      ...(!ledger.omitEvents && { events: { transactionEventsXdr: [], contractEventsXdr: [[...ledger.otherEvents, ...(result.events ?? []).map((e) => e.toXDR("base64"))]] } }),
    });
  }

  function credit(account, token, amount) {
    if (token === XLM_SAC) account.xlm += amount;
    else account.usdc += amount;
  }

  /** The contract call in a transaction: the vault's `pools` or `swap`, `swap_chained` of Aquarius's router, or
   *  `execute_strategy` of XOXNO's, which reads its tokens and its minimum from the route it is given. */
  function contractCall(tx) {
    const op = tx.operations[0];
    if (op.type !== "invokeHostFunction" || op.func.switch().name !== "hostFunctionTypeInvokeContract") return null;
    const invoke = op.func.invokeContract();
    const contract = StellarSdk.Address.fromScAddress(invoke.contractAddress()).toString();
    const name = invoke.functionName().toString();
    const args = invoke.args().map((a) => StellarSdk.scValToNative(a));
    if (contract === VAULT && name === "pools") return { name };
    if (contract === VAULT && name === "swap") {
      const [from, to, tokenIn, tokenOut, amountIn, minOut] = args;
      return { name, source: tx.source, from, to, tokenIn, tokenOut, amountIn: BigInt(amountIn), minOut: BigInt(minOut), returns: i128 };
    }
    if (contract === AQUARIUS.router && name === "swap_chained") {
      const [user, chain, tokenIn, amountIn, minOut] = args;
      return { name, router: contract, source: tx.source, from: user, to: user, chain, tokenIn, tokenOut: String(chain.at(-1)[2]), amountIn: BigInt(amountIn), minOut: BigInt(minOut), returns: u128, invoke, auth: op.auth };
    }
    if (contract === XOXNO.router && name === "execute_strategy") {
      const [user, amountIn, route] = args;
      const { amounts, assets, ops } = StellarSdk.scValToNative(xdr.ScVal.fromXDR(route));
      return { name, router: contract, source: tx.source, from: user, to: user, tokenIn: assets[ops[1]], tokenOut: assets[ops[2]], amountIn: BigInt(amountIn), minOut: amounts[ops[3]], returns: i128, invoke, auth: op.auth };
    }
    return null;
  }

  const run = (call) => (call?.name === "swap" ? runSwap(call) : call?.router ? runRouter(call) : { error: "HostError: Error(WasmVm, MissingValue)" });

  /** A router: the user's authorization for this very call and for the one transfer it makes, the balance, the
   *  minimum. The asset contracts record what really moved: what a router keeps goes to its owner, and it covers
   *  that up with a transfer it records itself and one by the asset contract that is undone before the call ends. */
  function runRouter(call) {
    const market = call.router === AQUARIUS.router ? ledger.aquarius : ledger.xoxno;
    const invocation = (contractFn, subInvocations = []) =>
      new xdr.SorobanAuthorizedInvocation({ function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(contractFn), subInvocations });
    const transfer = new xdr.InvokeContractArgs({
      contractAddress: StellarSdk.Address.fromString(call.tokenIn).toScAddress(),
      functionName: "transfer",
      args: [address(call.from), address(call.router), i128(call.amountIn)],
    });
    const needed = invocation(call.invoke, [invocation(transfer)]).toXDR("base64");
    const given = call.auth.filter((e) => e.credentials().switch().name === "sorobanCredentialsSourceAccount").map((e) => e.rootInvocation().toXDR("base64"));
    if (call.from !== call.source || !given.includes(needed)) return { error: "HostError: Error(Auth, InvalidAction)" };
    const user = accounts.get(call.from);
    const have = call.tokenIn === XLM_SAC ? user.xlm - minBalance(user) : user.usdc ?? -1n;
    if (have < call.amountIn) return { error: "HostError: Error(Contract, #10)" };
    if (!market || market.fails) return { error: "HostError: Error(Contract, #2001)" };
    const amountOut = poolsOut(call.tokenIn === XLM_SAC, call.amountIn, market);
    if (amountOut < call.minOut) return { error: "HostError: Error(Contract, #2006)" };
    const moved = amountOut - BigInt(Math.floor(Number(amountOut) * (market.keeps ?? 0)));
    const events = [transferEvent(call.tokenIn, call.from, call.router, call.amountIn), transferEvent(call.tokenOut, call.router, call.to, moved)];
    if (!market.keeps) return { amountOut, moved, events };
    return {
      amountOut,
      moved,
      events: [...events, transferEvent(call.tokenOut, call.router, USDC_ISSUER, amountOut - moved), transferEvent(call.router, call.router, call.to, amountOut)],
      undone: [transferEvent(call.tokenOut, call.router, call.to, amountOut)],
    };
  }

  /** The contract's checks, in its order: auth, amounts, the math, min_out, the transfer in. */
  function runSwap(call) {
    if (call.from !== call.source) return { error: "HostError: Error(Auth, InvalidAction)" };
    if (call.amountIn <= 0n || call.minOut < 0n) return { error: "HostError: Error(Contract, #1)" };
    let r;
    try {
      r = swap(ledger.pools, call.tokenIn, call.tokenOut, call.amountIn, ledger.now(), HITZ);
    } catch (err) {
      if (err instanceof VaultMathError) return { error: `HostError: Error(Contract, ${err.message})` };
      throw err;
    }
    if (r.amountOut < call.minOut) return { error: "HostError: Error(Contract, #3)" };
    const from = accounts.get(call.from);
    const to = accounts.get(call.to);
    if (!from || !to) return { error: "HostError: Error(Storage, MissingValue)" };
    const have = call.tokenIn === XLM_SAC ? from.xlm - minBalance(from) : from.usdc ?? -1n;
    if (have < call.amountIn) return { error: "HostError: Error(Contract, #10)" };
    if (call.tokenOut === USDC_SAC && to.usdc === null) return { error: "HostError: Error(Contract, #13)" };
    return r;
  }

  // ─── Soroban RPC ───────────────────────────────────────────────────────────

  const limited = () => new Response("rate limited", { status: 429, headers: { "Retry-After": "1" } });

  /** A call one of the hooks answers instead of the network. */
  function hooked(call, init) {
    ledger.calls.push(call);
    if (ledger.hang?.(call)) {
      return new Promise((_, reject) => init.signal.addEventListener("abort", () => reject(init.signal.reason)));
    }
    if (ledger.rateLimit?.(call)) return limited();
    const status = ledger.fail?.(call);
    return status ? new Response("error", { status }) : null;
  }

  function rpc(server, { method, params }, init) {
    const call = `${server} ${method}`;
    const instead = hooked(call, init);
    if (instead) return instead;
    if (ledger.rpcDown?.(method)) return new Response("unavailable", { status: 503 });
    tick();
    const ok = (result) => json({ jsonrpc: "2.0", id: 1, result });
    const full = ledger.queueFull?.(call);
    if (full === "error") return json({ jsonrpc: "2.0", id: 1, error: { code: -32603, message: "preflight queue full; retry later" } });
    if (full === "result") return ok({ error: "preflight queue full", latestLedger: ledgerSeq, events: [] });

    if (method === "simulateTransaction") {
      const tx = StellarSdk.TransactionBuilder.fromXDR(params.transaction, PASSPHRASE);
      const call = contractCall(tx);
      const [counted, resourceFee] = [INSTRUCTIONS[call?.name] ?? INSTRUCTIONS.swap, ROUTER_FEES[call?.name] ?? RESOURCE_FEE];
      const market = call?.router && (call.router === AQUARIUS.router ? ledger.aquarius : ledger.xoxno);
      const leeway = BigInt(params.resourceConfig?.instructionLeeway ?? 0);
      const margin = (counted * 4n) / 100n;
      const instructions = counted + (leeway > margin ? leeway : margin);
      const diagnostic = (inSuccessfulContractCall) => (event) => new xdr.DiagnosticEvent({ inSuccessfulContractCall, event }).toXDR("base64");
      const success = (retval, { events = [], undone = [] } = {}) =>
        ok({
          latestLedger: ledgerSeq,
          minResourceFee: resourceFee.toString(),
          results: [{ auth: [], xdr: retval.toXDR("base64") }],
          transactionData: market?.transactionData ?? new StellarSdk.SorobanDataBuilder().setResources(Number(instructions), 260, 1400).setResourceFee(resourceFee.toString()).build().toXDR("base64"),
          events: [...(market ? ledger.otherEvents : []), ...events.map(diagnostic(true)), ...undone.map(diagnostic(false))],
          ...(ledger.stateChanges && { stateChanges: ledger.stateChanges }),
        });
      if (call?.name === "pools") {
        const now = ledger.now();
        return success(
          xdr.ScVal.scvVec(
            ledger.pools.map((_, i) => {
              const s = poolState(ledger.pools, i, now);
              return xdr.ScVal.scvMap([
                mapEntry("asset", StellarSdk.Address.fromString(s.asset).toScVal()),
                mapEntry("deviation", i128(s.deviation)),
                mapEntry("dislocation", i128(s.dislocation)),
                mapEntry("fee", i128(s.fee)),
                mapEntry("hitz", i128(s.hitz)),
                mapEntry("reserve", i128(s.reserve)),
              ]);
            })
          )
        );
      }
      const r = run(call);
      return r.error ? ok({ error: `${r.error}\n\nEvent log (newest first):\n   0: [Diagnostic Event] ...`, latestLedger: ledgerSeq, events: [] }) : success(call.returns(r.amountOut), r);
    }

    if (method === "sendTransaction") {
      const tx = StellarSdk.TransactionBuilder.fromXDR(params.transaction, PASSPHRASE);
      const hash = tx.hash().toString("hex");
      const reject = (code) => ok({ status: "ERROR", hash, errorResultXdr: txResult(0n, xdr.TransactionResultResult[code]()), ...head() });
      const source = accounts.get(tx.source);
      if (!source) return reject("txNoAccount");
      if (pending.some((e) => e.hash === hash)) return ok({ status: "DUPLICATE", hash, ...head() });
      if (ledger.tryAgainLater > 0 || pending.some((e) => e.tx.source === tx.source)) {
        if (ledger.tryAgainLater > 0) ledger.tryAgainLater--;
        return ok({ status: "TRY_AGAIN_LATER", hash, ...head() });
      }
      const signed = tx.signatures.some((s) => StellarSdk.Keypair.fromPublicKey(tx.source).verify(tx.hash(), s.signature()));
      if (!signed) return reject("txBadAuth");
      if (ledger.behind > 0 && tx.operations[0].type === "invokeHostFunction") {
        ledger.behind--;
        return reject("txBadSeq");
      }
      if (!tx.timeBounds || Number(tx.timeBounds.maxTime) < ledger.time) return reject("txTooLate");
      if (BigInt(tx.sequence) !== source.sequence + 1n) return reject("txBadSeq");
      const op = tx.operations[0];
      const soroban = op.type === "invokeHostFunction";
      if (tx.operations.length !== 1) return reject("txMalformed");
      const declared = soroban ? tx.toEnvelope().v1().tx().ext().sorobanData() : null;
      if (soroban && !declared) return reject("txSorobanInvalid");
      if (BigInt(tx.fee) < CLASSIC_FEE + (declared ? declared.resourceFee().toBigInt() : 0n)) return reject("txInsufficientFee");
      const call = contractCall(tx);
      const bid = BigInt(tx.fee) - (declared ? declared.resourceFee().toBigInt() : 0n);
      const entry = { hash, tx, op, bid, type: soroban ? call?.name ?? "invoke" : op.type, call, status: "PENDING", applyAt: (Math.floor(ledger.time / LEDGER_SECONDS) + 1) * LEDGER_SECONDS };
      pending.push(entry);
      ledger.submitted.push(entry);
      ledger.onSubmit?.(entry);
      return ok({ status: "PENDING", hash, ...head() });
    }

    if (method === "getTransaction") {
      const found = transactions.get(params.hash);
      return ok(found ? { ...head(), txHash: params.hash, ...found } : { ...head(), status: "NOT_FOUND", txHash: params.hash });
    }
    return json({ jsonrpc: "2.0", id: 1, error: { code: -32601, message: "method not found" } });
  }

  // ─── Horizon ───────────────────────────────────────────────────────────────

  function horizon(url, init) {
    const path = url.pathname;
    const instead = hooked(`horizon ${path.startsWith("/accounts/") ? "/accounts" : path}`, init);
    if (instead) return instead;
    if (ledger.horizonDown?.(path)) return new Response("unavailable", { status: 503 });
    tick();
    if (path.startsWith("/accounts/")) {
      const id = path.slice("/accounts/".length);
      const a = accounts.get(id);
      if (!a) return json({ type: "https://stellar.org/horizon-errors/not_found", title: "Resource Missing", status: 404 }, 404);
      const zero = "0.0000000";
      return json({
        id,
        account_id: id,
        sequence: a.sequence.toString(),
        subentry_count: a.subentries,
        num_sponsoring: 0,
        num_sponsored: 0,
        balances: [
          ...(a.usdc === null
            ? []
            : [{ balance: decimal(a.usdc), limit: "922337203685.4775807", buying_liabilities: zero, selling_liabilities: zero, is_authorized: true, asset_type: "credit_alphanum4", asset_code: "USDC", asset_issuer: USDC_ISSUER }]),
          { balance: decimal(a.xlm), buying_liabilities: zero, selling_liabilities: zero, asset_type: "native" },
        ],
      });
    }
    if (path === "/order_book") {
      const q = Object.fromEntries(url.searchParams);
      const usdc = { asset_type: "credit_alphanum4", asset_code: "USDC", asset_issuer: USDC_ISSUER };
      if (q.selling_asset_type !== "native" || Object.entries(usdc).some(([key, value]) => q[`buying_${key}`] !== value)) return json({ status: 400 }, 400);
      const side = (sellNative) =>
        offers(sellNative)
          .slice(0, Number(q.limit ?? 20))
          .map((o) => ({ price_r: { n: Number(o.n), d: 10_000_000 }, price: decimal(o.n), amount: decimal(sellNative ? o.usdc : o.xlm) }));
      return json({ bids: side(true), asks: side(false), base: { asset_type: "native" }, counter: usdc });
    }
    return json({ status: 404 }, 404);
  }

  // ─── The route finders ─────────────────────────────────────────────────────

  function aquarius(url, init) {
    const call = `aquarius ${url.pathname.slice("/v1".length)}`;
    const instead = hooked(call, init);
    if (instead) return instead;
    if (call !== "aquarius /find-path/" || init.method !== "POST") return json({ detail: "Not found." }, 404);
    tick();
    const { token_in_address: tokenIn, token_out_address: tokenOut, amount } = JSON.parse(init.body);
    if (!ledger.aquarius) return json({ success: false, swap_chain_xdr: "", pools: [], tokens: [], tokens_addresses: [], amount: 0, amount_with_fee: 0 });
    const out = Number(poolsOut(tokenIn === XLM_SAC, BigInt(amount), ledger.aquarius.says ?? ledger.aquarius));
    const end = ledger.aquarius.endsIn ?? tokenOut;
    const hop = xdr.ScVal.scvVec([xdr.ScVal.scvVec([address(tokenIn), address(end)]), xdr.ScVal.scvBytes(Buffer.alloc(32, 7)), address(end)]);
    return json({ success: true, swap_chain_xdr: xdr.ScVal.scvVec([hop]).toXDR("base64"), pools: [HITZ], tokens: ["USDC", "native"], tokens_addresses: [tokenIn, end], amount: out, amount_with_fee: out });
  }

  /** XOXNO's quote server. The minimum it writes in its routes is worth nothing here: the bot must bring its own. */
  function xoxno(url, init) {
    const call = `xoxno ${url.pathname.slice("/api/v1".length)}`;
    const instead = hooked(call, init);
    if (instead) return instead;
    const { from, to, amount_in: amount, slippage, platform } = Object.fromEntries(url.searchParams);
    if (call !== "xoxno /quote" || !(BigInt(amount) > 0n) || platform !== "aggregator") return json({ code: "invalid_request", error: "unknown request" }, 400);
    tick();
    if (!ledger.xoxno) return json({ code: "no_route", error: "no route found" }, 404);
    const out = poolsOut(from === XLM_SAC, BigInt(amount), ledger.xoxno.says ?? ledger.xoxno);
    // A program of one swap, of all that comes in: version, tokens in and out, minimum, partner, one instruction, no split.
    const program = Buffer.from([ledger.xoxno.version ?? 1, 0, 2, 0, 0, 0, 0, 0, 1, 0, 3, 0, 1, 0, 2]);
    const route = xdr.ScVal.scvMap([
      mapEntry("amounts", xdr.ScVal.scvVec([i128(1n)])),
      mapEntry("assets", xdr.ScVal.scvVec([from, HITZ, ledger.xoxno.endsIn ?? to].map(address))),
      mapEntry("ops", xdr.ScVal.scvBytes(program)),
    ]);
    return json({ mode: "forward", platform, from, to, amountIn: amount, amountOut: out.toString(), hops: [], ...(slippage && { amountOutMin: "1", routeXdr: route.toXDR("base64"), ...("route" in ledger.xoxno && { routeXdr: ledger.xoxno.route }) }) });
  }

  async function handle(input, init) {
    const url = new URL(input);
    const answer = () => {
      if (url.host === "rpc.test") return rpc("rpc", JSON.parse(init.body), init);
      if (url.host === "rpc2.test") return rpc("rpc2", JSON.parse(init.body), init);
      if (url.host === "horizon.test") return horizon(url, init);
      if (url.host === "aqua.test") return aquarius(url, init);
      if (url.host === "xoxno.test") return xoxno(url, init);
      throw new Error(`the bot called an unexpected host: ${url.host}`);
    };
    const response = await answer();
    return ledger.loseAnswer?.(ledger.calls.at(-1)) ? new Response("bad gateway", { status: 502 }) : response;
  }

  return ledger;
}

export const BACKUP_RPC = "https://rpc2.test";

/** The bot's configuration against a simulated ledger. */
export function botConfig(ledger, keypair, overrides = {}) {
  return {
    rpcUrl: "https://rpc.test",
    horizonUrl: "https://horizon.test",
    networkPassphrase: PASSPHRASE,
    vault: VAULT,
    hitz: HITZ,
    usdcIssuer: USDC_ISSUER,
    address: keypair.publicKey(),
    keypair,
    live: true,
    minProfitXlm: 0.02,
    minProfitBps: 30,
    maxTradeXlm: 150,
    feeBufferXlm: 5,
    io: ledger.io,
    ...overrides,
  };
}
