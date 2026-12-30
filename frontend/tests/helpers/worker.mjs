// The whole Worker in Node: functions/worker.ts behind fetch(), as a browser
// or a script reaches it. D1 is SQLite with the real migrations (d1.mjs), KV
// is in memory (kv.mjs), mail is kept instead of sent, and Stellar is a small
// simulated network behind `fetch`: it applies the transactions the Worker
// signs, decoded from their XDR, with the checks the real one makes (sequence
// number, time bounds, signatures, balances).
//
// Time is the simulation's own. It moves when nothing is going on but waiting,
// so a request that polls for 40 seconds takes none, and when a test calls
// `wait`.
//
// Importing this file replaces the process's fetch, setTimeout and Date.now.
// Every test file runs in a process of its own (`node --test`).

import { existsSync, readFileSync } from "node:fs";
import { createRequire, registerHooks, stripTypeScriptTypes } from "node:module";
import { fileURLToPath } from "node:url";
import * as StellarSdk from "@stellar/stellar-sdk";
import { testDb } from "./d1.mjs";
import { fakeKv } from "./kv.mjs";

const { xdr } = StellarSdk;

// What the Worker's bundler does and Node doesn't: imports without an extension, TypeScript that has to be
// compiled rather than stripped, and the runtime's own mail module. The Stellar SDK is the browser build, the one
// the deployed Worker contains: it talks through fetch, where Node's opens connections of its own.
globalThis.self ??= globalThis;
const SDK = fileURLToPath(new URL("../../node_modules/@stellar/stellar-sdk/dist/stellar-sdk.min.js", import.meta.url));
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "cloudflare:email") {
      return { url: "data:text/javascript,export class EmailMessage { constructor(from, to, raw) { Object.assign(this, { from, to, raw }); } }", shortCircuit: true };
    }
    if (specifier === "@stellar/stellar-sdk") return { url: "sdk:browser", shortCircuit: true };
    if (/^\.\.?\//.test(specifier) && context.parentURL?.startsWith("file:")) {
      const file = new URL(`${specifier}.ts`, context.parentURL);
      if (existsSync(fileURLToPath(file))) return next(file.href, context);
    }
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url === "sdk:browser") {
      const names = Object.keys(createRequire(import.meta.url)(SDK)).filter((name) => name !== "default");
      const source = `import { createRequire } from "node:module";\nexport const { ${names.join(", ")} } = createRequire(${JSON.stringify(import.meta.url)})(${JSON.stringify(SDK)});`;
      return { format: "module", source, shortCircuit: true };
    }
    if (!/\/(functions|app)\/.*\.ts$/.test(url)) return next(url, context);
    return { format: "module", source: stripTypeScriptTypes(readFileSync(fileURLToPath(url), "utf8"), { mode: "transform" }), shortCircuit: true };
  },
});

const PASSPHRASE = StellarSdk.Networks.PUBLIC;
const HITZ = "CBAPZAZNNB4X3VPXV2LYA5RMV7XHXIVREES2GG7R5GUXDZ4R4CKOY4EU";
const VAULT = "CDEISYZM526FZJ4PDWNVKD7UHXFO4ATT46K47YTUQAOLWZQV64ANNBWU";
export const SITE = "https://skyhitz.io";

// ─── Time ────────────────────────────────────────────────────────────────────

let clock = 1_798_400_000_000;
Date.now = () => clock;

const { setTimeout: realSetTimeout, clearTimeout: realClearTimeout } = globalThis;
const timers = new Map();
/** Requests the simulated network hasn't answered yet: until it has, time stands still. */
let underWay = 0;
let ticking = false;
let lastTimer = 0;
globalThis.setTimeout = (fn, ms = 0, ...args) => {
  timers.set(++lastTimer, { due: clock + ms, run: () => fn(...args) });
  tick();
  return lastTimer;
};
globalThis.clearTimeout = (id) => (typeof id === "number" ? timers.delete(id) : realClearTimeout(id));

/** Once everything else has had its turn, the clock moves on to the timer that is due first. */
function tick() {
  if (ticking) return;
  ticking = true;
  realSetTimeout(() => {
    ticking = false;
    if (!underWay) {
      const [id, timer] = [...timers].reduce((first, one) => (one[1].due < first[1].due ? one : first), [0, { due: Infinity }]);
      if (!timers.delete(id)) return;
      clock = Math.max(clock, timer.due);
      timer.run();
    }
    if (timers.size) tick();
  }, 1);
}

export const now = () => clock;
/** Let `seconds` pass. */
export const wait = (seconds) => void (clock += seconds * 1000);

// ─── The network ─────────────────────────────────────────────────────────────

const units = (decimal) => BigInt(Math.round(Number(decimal) * 1e7));
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const LEDGER_MS = 5_000;
/** How far back Horizon goes. */
const HISTORY_MS = 395 * 86_400_000;

function result(code, operations = []) {
  const body = code === "txSuccess" || code === "txFailed" ? xdr.TransactionResultResult[code](operations) : xdr.TransactionResultResult[code]();
  return new xdr.TransactionResult({ feeCharged: new xdr.Int64(100), result: body, ext: new xdr.TransactionResultExt(0) }).toXDR("base64");
}

/** What the ledger kept of a transaction: here, only the amount its contract call answered with. */
function meta(returned) {
  const sorobanMeta =
    returned === undefined ? null : new xdr.SorobanTransactionMetaV2({ ext: new xdr.SorobanTransactionMetaExt(0), returnValue: StellarSdk.nativeToScVal(returned, { type: "i128" }) });
  const v4 = new xdr.TransactionMetaV4({ ext: new xdr.ExtensionPoint(0), txChangesBefore: [], operations: [], txChangesAfter: [], sorobanMeta, events: [], diagnosticEvents: [] });
  return new xdr.TransactionMeta(4, v4).toXDR("base64");
}

/** What the test network's vault pays out for whatever it is sold. */
export const PAID_OUT = 12_345_678_900n;

export function network() {
  const accounts = new Map();
  const transactions = new Map();
  const net = {
    /** Every payment that landed: { to, asset: "HITZ" | "XLM", amount, hash }. */
    paid: [],
    /** Every vault swap that landed: { from, to, tokenIn, tokenOut, amountIn, hash }. */
    swapped: [],
    /** Hashes in the order they were accepted. */
    sent: [],
    /** Test hooks, each over { hash, tx, asset }: the RPC never reports it; it is accepted and never lands; it lands and fails. */
    unreported: null,
    dropped: null,
    fails: null,
    /** (method) => boolean: answer that RPC call with HTTP 503; or the call gets through and its answer is lost. */
    rpcDown: null,
    answerLost: null,
    /** (entry) => void: called as a transaction is accepted. */
    onSend: null,
    open: (id, xlm = "0") => void accounts.set(id, { xlm: units(xlm), sequence: 100n }),
    has: (id) => accounts.has(id),
    /** HITZ or XLM an address has been paid, in display units. */
    received: (to, asset) => Number(net.paid.filter((p) => p.to === to && p.asset === asset).reduce((sum, p) => sum + p.amount, 0n)) / 1e7,
    /** Somebody else's transaction, already in the ledger: a transfer to an email's address. */
    transfer(from, to, amount) {
      const source = new StellarSdk.Account(from.publicKey(), "1");
      const args = [StellarSdk.Address.fromString(from.publicKey()).toScVal(), StellarSdk.Address.fromString(to).toScVal(), StellarSdk.nativeToScVal(units(amount), { type: "i128" })];
      const tx = new StellarSdk.TransactionBuilder(source, { fee: "100", networkPassphrase: PASSPHRASE }).addOperation(new StellarSdk.Contract(HITZ).call("transfer", ...args)).setTimeout(60).build();
      tx.sign(from);
      const hash = tx.hash().toString("hex");
      transactions.set(hash, { tx, landsAt: clock, ok: true });
      return hash;
    },
  };

  /** Apply what the ledgers closed so far would have. */
  function settle() {
    for (const t of transactions.values()) {
      if (t.apply && clock >= t.landsAt) {
        const apply = t.apply;
        t.apply = null;
        if (t.ok) apply();
      }
    }
  }

  function effect(tx, hash) {
    const [op, second] = tx.operations;
    if (op.type === "payment" && op.asset.isNative()) {
      return { asset: "XLM", apply: () => net.paid.push({ to: op.destination, asset: "XLM", amount: units(op.amount), hash }) };
    }
    if (op.type === "invokeHostFunction") {
      const call = op.func.invokeContract();
      const args = call.args().map((a) => StellarSdk.scValToNative(a));
      const called = `${StellarSdk.Address.fromScAddress(call.contractAddress())} ${call.functionName()}`;
      if (called === `${VAULT} swap`) {
        const [from, to, tokenIn, tokenOut, amountIn] = args;
        return { asset: null, returns: PAID_OUT, apply: () => net.swapped.push({ from, to, tokenIn, tokenOut, amountIn, hash }) };
      }
      if (called !== `${HITZ} transfer`) throw new Error("a call the test network doesn't know");
      const [, to, amount] = args;
      return { asset: "HITZ", apply: () => net.paid.push({ to, asset: "HITZ", amount, hash }) };
    }
    if (op.type === "beginSponsoringFutureReserves" && second.type === "createAccount") return { asset: null, apply: () => net.open(second.destination) };
    throw new Error(`an operation the test network doesn't know: ${op.type}`);
  }

  function rpc({ id, method, params }) {
    if (net.rpcDown?.(method)) return new Response("unavailable", { status: 503 });
    settle();
    const ledger = { latestLedger: Math.floor(clock / LEDGER_MS), latestLedgerCloseTime: String(Math.floor(clock / 1000)), oldestLedger: 1, oldestLedgerCloseTime: "0" };
    const ok = (body) => json({ jsonrpc: "2.0", id, result: { ...ledger, ...body } });
    if (method === "getLedgerEntries") {
      const entries = params.keys.flatMap((key) => {
        const address = StellarSdk.StrKey.encodeEd25519PublicKey(xdr.LedgerKey.fromXDR(key, "base64").account().accountId().ed25519());
        const a = accounts.get(address);
        if (!a) return [];
        const entry = new xdr.AccountEntry({
          accountId: StellarSdk.Keypair.fromPublicKey(address).xdrAccountId(),
          balance: new xdr.Int64(a.xlm.toString()),
          seqNum: new xdr.Int64(a.sequence.toString()),
          numSubEntries: 0,
          inflationDest: null,
          flags: 0,
          homeDomain: "",
          thresholds: Buffer.from([1, 0, 0, 0]),
          signers: [],
          ext: new xdr.AccountEntryExt(0),
        });
        return [{ key, xdr: xdr.LedgerEntryData.account(entry).toXDR("base64"), lastModifiedLedgerSeq: 1 }];
      });
      return ok({ entries });
    }
    if (method === "simulateTransaction") {
      return ok({ minResourceFee: "20000", results: [{ auth: [], xdr: xdr.ScVal.scvVoid().toXDR("base64") }], transactionData: new StellarSdk.SorobanDataBuilder().setResourceFee("20000").build().toXDR("base64"), events: [] });
    }
    if (method === "sendTransaction") {
      const envelope = StellarSdk.TransactionBuilder.fromXDR(params.transaction, PASSPHRASE);
      const hash = envelope.hash().toString("hex");
      // In a fee bump somebody else pays for the transaction, and the ledger knows it by either hash.
      const tx = envelope.innerTransaction ?? envelope;
      const isSignedBy = (address, signed) => signed.signatures.some((s) => StellarSdk.Keypair.fromPublicKey(address).verify(signed.hash(), s.signature()));
      const refuse = (code) => ok({ status: "ERROR", hash, errorResultXdr: result(code) });
      if (transactions.has(hash)) return ok({ status: "DUPLICATE", hash });
      const source = accounts.get(tx.source);
      if (!source) return refuse("txNoAccount");
      if (BigInt(tx.sequence) !== source.sequence + 1n) return refuse("txBadSeq");
      if (Number(tx.timeBounds?.maxTime ?? 0) * 1000 < clock) return refuse("txTooLate");
      if (!isSignedBy(tx.source, tx) || (envelope !== tx && !isSignedBy(envelope.feeSource, envelope))) return refuse("txBadAuth");
      const { asset, apply, returns } = effect(tx, hash);
      const entry = { hash, tx, asset };
      net.sent.push(entry);
      net.onSend?.(entry);
      if (!net.dropped?.(entry)) {
        source.sequence += 1n;
        const landing = { tx: envelope, apply, returns, ok: !net.fails?.(entry), landsAt: clock + LEDGER_MS, hidden: net.unreported?.(entry) ?? false };
        for (const name of [hash, tx.hash().toString("hex")]) transactions.set(name, landing);
      }
      return ok({ status: "PENDING", hash });
    }
    if (method === "getTransaction") {
      const t = transactions.get(params.hash);
      if (!t || t.hidden || clock < t.landsAt) return ok({ status: "NOT_FOUND" });
      const done = { ledger: 1, createdAt: String(Math.floor(t.landsAt / 1000)), applicationOrder: 1, feeBump: "innerTransaction" in t.tx, envelopeXdr: t.tx.toXDR(), resultMetaXdr: meta(t.returns) };
      return ok({ ...done, status: t.ok ? "SUCCESS" : "FAILED", resultXdr: result(t.ok ? "txSuccess" : "txFailed") });
    }
    throw new Error(`the Worker made an RPC call the test network doesn't know: ${method}`);
  }

  function horizon(path) {
    settle();
    const closed = (ledger) => new Date(ledger * LEDGER_MS).toISOString();
    const [latest, elder] = [Math.floor(clock / LEDGER_MS), Math.floor((clock - HISTORY_MS) / LEDGER_MS)];
    if (path === "/") return json({ history_latest_ledger: latest, history_latest_ledger_closed_at: closed(latest), history_elder_ledger: elder });
    const [, kind, id] = path.split("/");
    if (kind === "ledgers") return Number(id) >= elder ? json({ sequence: Number(id), closed_at: closed(Number(id)) }) : json({ status: 410 }, 410);
    if (kind === "accounts") {
      const a = accounts.get(id);
      return a
        ? json({ id, sequence: String(a.sequence), subentry_count: 0, num_sponsoring: 0, num_sponsored: 0, balances: [{ asset_type: "native", balance: (Number(a.xlm) / 1e7).toFixed(7), selling_liabilities: "0.0000000" }] })
        : json({ status: 404 }, 404);
    }
    if (kind === "transactions") {
      const t = transactions.get(id);
      return t && clock >= t.landsAt && t.landsAt >= clock - HISTORY_MS ? json({ hash: id, successful: t.ok }) : json({ status: 404 }, 404);
    }
    throw new Error(`the Worker asked Horizon for something the test network doesn't know: ${path}`);
  }

  async function answer(request) {
    const url = new URL(request.url);
    // The page (app/lib/stellar.ts) and the Worker each ask a server of their own, on the same network.
    if (url.host === "rpc.test" || url.host === "soroban-rpc.mainnet.stellar.gateway.fm") {
      const call = await request.json();
      const response = rpc(call);
      if (net.answerLost?.(call.method)) throw new TypeError("Failed to fetch");
      return response;
    }
    if (url.host === "horizon.test") return horizon(url.pathname);
    throw new Error(`the Worker called an unexpected host: ${url.host}`);
  }
  globalThis.fetch = async (input, init) => {
    underWay += 1;
    try {
      return await answer(new Request(input, init));
    } finally {
      underWay -= 1;
    }
  };
  return net;
}

// ─── The Worker ──────────────────────────────────────────────────────────────

const { default: worker } = await import("../../functions/worker.ts");
const { deriveAddress, getServerKeys } = await import("../../functions/_lib/derive.ts");

/** The text of a message as a mail program shows it: every part decoded. */
function readable(raw) {
  return raw.replace(/(?:^|\r?\n)([A-Za-z0-9+/=\r\n]{60,})(?=\r?\n--|\s*$)/g, (block, body) => {
    const text = Buffer.from(body.replace(/\s/g, ""), "base64").toString("utf8");
    return /^[\x09\x0a\x0d\x20-\x7e\u00a0-\uffff]*$/.test(text) ? `\n${text}` : block;
  });
}

/** A deployed Worker with nothing in it: its bindings, its network and ways to reach it. */
export async function deploy(vars = {}) {
  const net = network();
  const mails = [];
  const env = {
    ASSETS: { fetch: async () => new Response("a page") },
    MAGIC_LINKS: fakeKv(),
    DB: testDb(),
    SEND_EMAIL: { send: async (m) => void mails.push({ to: m.to, raw: m.raw, text: readable(m.raw) }) },
    APP_URL: SITE,
    EMAIL_FROM: "noreply@skyhitz.io",
    EMAIL_FROM_NAME: "HITZ",
    HITZ_CONTRACT_ID: HITZ,
    RPC_URL: "https://rpc.test",
    HORIZON_URL: "https://horizon.test",
    NETWORK_PASSPHRASE: PASSPHRASE,
    SUPPORT_EMAIL: "operator@example.com",
    MASTER_SECRET: "5a".repeat(32),
    LEGACY_REPARATION_TOKEN: "campaign-secret",
    USDC_ISSUER: "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN",
    ...vars,
  };
  const sponsor = (await getServerKeys(env.MASTER_SECRET)).sponsorKeypair.publicKey();
  net.open(sponsor, "1000");

  /** One request as the edge hands it to the Worker, and everything it left running. */
  async function send(path, { ip = "203.0.113.7", ...init } = {}) {
    const headers = new Headers(init.headers);
    headers.set("CF-Connecting-IP", ip);
    const tasks = [];
    const response = await worker.fetch(new Request(`${SITE}${path}`, { ...init, headers }), env, { waitUntil: (p) => tasks.push(p) });
    await Promise.all(tasks);
    return response;
  }

  /** A browser with the site open: it keeps cookies and says where its requests come from. */
  function browser(options = {}) {
    const cookies = new Map();
    return {
      cookies,
      async post(path, body, headers = {}) {
        const response = await send(path, {
          ...options,
          method: "POST",
          headers: { "Content-Type": "application/json", Origin: SITE, "Sec-Fetch-Site": "same-origin", ...(cookies.size ? { Cookie: [...cookies].map(([k, v]) => `${k}=${v}`).join("; ") } : {}), ...headers },
          body: typeof body === "string" ? body : JSON.stringify(body ?? {}),
        });
        for (const line of response.headers.getSetCookie()) {
          const [, name, value] = /^([^=]+)=([^;]*)/.exec(line);
          if (/Max-Age=0/.test(line)) cookies.delete(name);
          else cookies.set(name, value);
        }
        return { status: response.status, headers: response.headers, body: await response.json() };
      },
      async get(path) {
        const response = await send(path, { ...options, headers: cookies.size ? { Cookie: [...cookies].map(([k, v]) => `${k}=${v}`).join("; ") } : {} });
        return { status: response.status, body: await response.json() };
      },
    };
  }

  return {
    env,
    net,
    mails,
    sponsor,
    send,
    browser,
    addressOf: (email) => deriveAddress(email, env.MASTER_SECRET),
    /** The token in the newest sign-in or claim link mailed to `email`. */
    linkFor: (email) => /\/auth\/verify\/\?token=([0-9a-f]{64})/.exec(mails.findLast((m) => m.to === email)?.text ?? "")?.[1],
    /** What is left to run: the cron, as Cloudflare starts it. */
    async cron(cron = "*/5 * * * *") {
      const tasks = [];
      await worker.scheduled({ cron }, env, { waitUntil: (p) => tasks.push(p) });
      await Promise.all(tasks);
    },
  };
}
