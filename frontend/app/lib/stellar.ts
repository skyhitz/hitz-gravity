// The SDK is loaded on demand (sdk.ts): this module is imported by every app
// page, so it takes the SDK's types only and awaits the code where it runs.
import type * as StellarSdk from "@stellar/stellar-sdk";
import { loadSdk, toHex, type Sdk } from "./sdk.ts";
import { sendAndFollow } from "./send.ts";
import { simulationError } from "./sim-error.ts";
import { resultOf, unsent, type TxResult } from "./tx-errors.ts";

const CONTRACT_ID =
  "CBAPZAZNNB4X3VPXV2LYA5RMV7XHXIVREES2GG7R5GUXDZ4R4CKOY4EU";
const NETWORK_PASSPHRASE = "Public Global Stellar Network ; September 2015";
const RPC_URL = "https://soroban-rpc.mainnet.stellar.gateway.fm";

let rpcServer: StellarSdk.rpc.Server | null = null;

/** The SDK and one RPC client for the page, created on first use. */
async function rpc(): Promise<{ sdk: Sdk; server: StellarSdk.rpc.Server }> {
  const sdk = await loadSdk();
  rpcServer ??= new sdk.rpc.Server(RPC_URL);
  return { sdk, server: rpcServer };
}

// ─── Helpers ───────────────────────────────────────────

/** A contract argument as [type, value], turned into an ScVal once the SDK is there. */
type Arg = [type: "address" | "i128" | "u32" | "bytes32", value: string | number | bigint];

function toScVal(sdk: Sdk, [type, value]: Arg): StellarSdk.xdr.ScVal {
  switch (type) {
    case "address":
      return sdk.Address.fromString(value as string).toScVal();
    case "i128":
      return sdk.nativeToScVal(BigInt(value), { type: "i128" });
    case "u32":
      return sdk.nativeToScVal(Number(value), { type: "u32" });
    case "bytes32": {
      const hex = value as string;
      const bytes = new Uint8Array(hex.match(/.{1,2}/g)!.map((b) => parseInt(b, 16)));
      return sdk.nativeToScVal(bytes, { type: "bytes" });
    }
    default:
      throw new Error(`Unknown type: ${type}`);
  }
}

// ─── Read-only calls (no signing) ─────────────────────

/** Any existing account works as the source of a read-only simulation. */
const SIM_SOURCE = "GBZXN7PIRZGNMHGA7MUUUF4GWPY5AYPV6LY4UV2GL6VJGIQRXFDNMADI";

/**
 * Simulate a read-only call on any contract and return its result. Nothing
 * is signed or sent. Simulation restores archived entries on its own, so a
 * view never fails for archival.
 */
export async function simulate(
  contractId: string,
  method: string,
  args: StellarSdk.xdr.ScVal[] = []
): Promise<StellarSdk.xdr.ScVal> {
  const { sdk, server } = await rpc();
  const account = new sdk.Account(SIM_SOURCE, "0");
  const contract = new sdk.Contract(contractId);
  const tx = new sdk.TransactionBuilder(account, {
    fee: "100",
    networkPassphrase: NETWORK_PASSPHRASE,
  })
    .addOperation(contract.call(method, ...args))
    .setTimeout(30)
    .build();

  const sim = await server.simulateTransaction(tx);
  if (sdk.rpc.Api.isSimulationError(sim)) {
    throw new Error(simulationError(sdk, sim));
  }
  if (!sdk.rpc.Api.isSimulationSuccess(sim)) {
    throw new Error("Simulation failed");
  }
  const result = sim.result;
  if (!result) throw new Error("No result from simulation");
  return result.retval;
}

/** A view of the HITZ token, as a native value. */
async function view(method: string, args: Arg[] = []): Promise<unknown> {
  const sdk = await loadSdk();
  return sdk.scValToNative(await simulate(CONTRACT_ID, method, args.map((a) => toScVal(sdk, a))));
}

export async function getSafetyLimit(): Promise<bigint> {
  return BigInt((await view("safety_limit")) as string | number | bigint);
}

export async function getTotalMass(): Promise<bigint> {
  return BigInt((await view("total_mass")) as string | number | bigint);
}

export async function getBalance(address: string): Promise<bigint> {
  return BigInt((await view("balance", [["address", address]])) as string | number | bigint);
}

/**
 * The stored vault flag. It's a cache: the token re-syncs it against the
 * live L on the account's next transfer, so prefer `isActuallyVaulted`.
 */
export async function isAccountVaulted(address: string): Promise<boolean> {
  return (await view("is_account_vaulted", [["address", address]])) as boolean;
}

/**
 * Whether the account is stuck right now: it holds more than the live L and
 * isn't a registered pool or router. This is what the token's sender gate
 * enforces, whatever the stored flag says.
 */
export async function isActuallyVaulted(address: string): Promise<boolean> {
  return (await view("is_actually_vaulted", [["address", address]])) as boolean;
}

export async function isPool(address: string): Promise<boolean> {
  return (await view("is_pool", [["address", address]])) as boolean;
}

export async function isRouter(address: string): Promise<boolean> {
  return (await view("is_router", [["address", address]])) as boolean;
}

/**
 * Enumerate every currently-registered pool. Backed by the contract's
 * `list_pools` view (V4 addition), which maintains a `Vec<Address>` in
 * instance storage in lockstep with every register / remove call.
 * Authoritative — no RPC event retention dependency.
 */
export async function listPools(): Promise<string[]> {
  return ((await view("list_pools")) as string[]) ?? [];
}

/** See `listPools`. */
export async function listRouters(): Promise<string[]> {
  return ((await view("list_routers")) as string[]) ?? [];
}

export async function getDecimals(): Promise<number> {
  return Number(await view("decimals"));
}

export async function getName(): Promise<string> {
  return (await view("name")) as string;
}

export async function getSymbol(): Promise<string> {
  return (await view("symbol")) as string;
}

/**
 * The token's admin (`admin()` view), or null once the role is renounced.
 *
 * Cached in-module after the first successful read: the admin changes so
 * rarely that re-polling on every render cycle would be wasteful.
 */
let adminCache: Promise<string | null> | null = null;

export async function getAdmin(): Promise<string | null> {
  if (adminCache) return adminCache;
  adminCache = (async () => {
    try {
      return (((await view("admin")) as string | null | undefined) ?? null);
    } catch {
      adminCache = null; // allow retry next call
      return null;
    }
  })();
  return adminCache;
}

export interface PendingUpgrade {
  /** Hex Wasm hash. */
  wasmHash: string;
  /** Unix seconds from which `upgrade` can run. */
  eta: number;
}

/** A proposed upgrade waiting out its 7-day timelock, if any. Works for the token and the vault. */
export async function getPendingUpgrade(contractId: string = CONTRACT_ID): Promise<PendingUpgrade | null> {
  const sdk = await loadSdk();
  const native = sdk.scValToNative(await simulate(contractId, "pending_upgrade")) as
    | { wasm_hash: Uint8Array; eta: bigint }
    | null
    | undefined;
  if (!native) return null;
  return { wasmHash: toHex(native.wasm_hash), eta: Number(native.eta) };
}

// ─── Write calls (signed by the wallet) ───────────────

/**
 * How long a transaction stays valid after it is built, in seconds. Its owner
 * may have to open an app, unlock it, read and approve, then come back here to
 * send it. The API builds its transactions with the same limit
 * (DEFAULT_VALID_FOR_S).
 */
export const SIGNING_WINDOW_S = 300;

/** How far a transaction has come, for the page to show. */
export type Progress =
  /** It is being prepared, or waits for its signature. With `step`, the wallet asks twice (callSigned), and this is the first or the second time. */
  | { at: "signing"; step?: 1 | 2 }
  | ({ at: "sent" } & Sent);

/** A signed transaction on its way to the network. */
export interface Sent {
  xdr: string;
  hash: string;
  /** Unix seconds: once this has passed it can't go through anymore. */
  validUntil: number;
  /** The Terminal checkout it pays. The Terminal's server sends it then (payCheckout in terminal.ts). */
  checkout?: string;
}

/** Has the account's wallet sign a transaction. */
type SignTransaction = (xdr: string, opts: { networkPassphrase: string; address?: string }) => Promise<string>;

/**
 * A contract call that the account's own wallet signs and pays for: built,
 * simulated, signed, sent and followed to its end.
 *
 * Simulation can find that some ledger entries the call touches have expired
 * out to cold storage (Soroban TTL, about 30 days without use). They have to
 * be restored first, by a transaction of its own because Soroban takes one
 * operation per envelope, so the wallet asks twice. That is kept explicit
 * rather than routed through a sponsor: wallet users opted out of gas
 * sponsorship by connecting a key.
 */
export async function callSigned(
  account: string,
  contractId: string,
  method: string,
  args: StellarSdk.xdr.ScVal[],
  signTransaction: SignTransaction,
  report?: (progress: Progress) => void
): Promise<TxResult> {
  let signed: string;
  try {
    const { sdk, server } = await rpc();
    const sign = (tx: StellarSdk.Transaction) =>
      signTransaction(tx.toXDR(), { networkPassphrase: NETWORK_PASSPHRASE, address: account });
    const buildAndSimulate = async () => {
      const tx = new sdk.TransactionBuilder(await readAccount(sdk, server, account), {
        fee: "10000000",
        networkPassphrase: NETWORK_PASSPHRASE,
      })
        .addOperation(new sdk.Contract(contractId).call(method, ...args))
        .setTimeout(SIGNING_WINDOW_S)
        .build();
      return { tx, sim: await server.simulateTransaction(tx) };
    };

    let { tx, sim } = await buildAndSimulate();
    if (sdk.rpc.Api.isSimulationRestore(sim)) {
      report?.({ at: "signing", step: 1 });
      const restored = await sendSigned(await sign(await buildRestore(sdk, server, account, sim.restorePreamble)));
      if (!restored.success) {
        return {
          success: false,
          error: "Stellar had archived some data this needs, and bringing it back didn't work. What you asked for wasn't sent, so it's safe to try again.",
        };
      }
      report?.({ at: "signing", step: 2 });
      ({ tx, sim } = await buildAndSimulate());
    }
    if (sdk.rpc.Api.isSimulationError(sim)) throw new Error(simulationError(sdk, sim));
    signed = await sign(sdk.rpc.assembleTransaction(tx, sim).build());
  } catch (err: unknown) {
    return unsent(err, account);
  }
  return sendSigned(signed, report);
}

/**
 * Refuses a wallet's answer that isn't the transaction it was asked to sign.
 * That it may come wrapped in a fee bump, somebody else paying its fee,
 * changes nothing: what is inside has to be the same.
 */
export async function checkSigned(asked: string, signed: string): Promise<void> {
  const sdk = await loadSdk();
  const hashOf = (xdr: string) => {
    const tx = sdk.TransactionBuilder.fromXDR(xdr, NETWORK_PASSPHRASE);
    return ("innerTransaction" in tx ? tx.innerTransaction : tx).hash().toString("hex");
  };
  let same = false;
  try {
    same = hashOf(signed) === hashOf(asked);
  } catch {
    // Not a transaction at all.
  }
  if (!same) throw new Error("Your wallet sent back something else than it was asked to sign.");
}

/** What there is to know about a signed transaction before it is sent. */
export function readSigned(sdk: Sdk, xdr: string): Sent {
  const tx = sdk.TransactionBuilder.fromXDR(xdr, NETWORK_PASSPHRASE);
  const { timeBounds } = "innerTransaction" in tx ? tx.innerTransaction : tx;
  return { xdr, hash: tx.hash().toString("hex"), validUntil: Number(timeBounds?.maxTime ?? 0) };
}

/**
 * Sends a transaction that has all its signatures, a wallet's or the
 * gateway's for an email account, and follows it to its end. `report` hears of
 * it before it goes out, so that nothing can be on its way unnoticed. Calling
 * this again with the same one is safe: it is followed, not done twice.
 */
export async function sendSigned(xdr: string, report?: (progress: Progress) => void): Promise<TxResult> {
  const { sdk, server } = await rpc();
  let sent: Sent;
  try {
    sent = readSigned(sdk, xdr);
  } catch {
    return unsent("The answer wasn't a signed transaction");
  }
  report?.({ at: "sent", ...sent });
  const tx = sdk.TransactionBuilder.fromXDR(xdr, NETWORK_PASSPHRASE);
  const outcome = await sendAndFollow(server, tx);
  const result = resultOf(outcome, "innerTransaction" in tx);
  if (outcome.status === "SUCCESS" && outcome.seen.returnValue) {
    const returned: unknown = sdk.scValToNative(outcome.seen.returnValue);
    if (typeof returned === "bigint") result.returned = returned.toString();
  }
  return result;
}

/** The transaction that brings archived ledger entries back, which `preamble` lists. */
async function buildRestore(
  sdk: Sdk,
  server: StellarSdk.rpc.Server,
  account: string,
  preamble: StellarSdk.rpc.Api.SimulateTransactionRestoreResponse["restorePreamble"]
): Promise<StellarSdk.Transaction> {
  const draft = new sdk.TransactionBuilder(await readAccount(sdk, server, account), {
    fee: "100",
    networkPassphrase: NETWORK_PASSPHRASE,
  })
    .setSorobanData(preamble.transactionData.build())
    .addOperation(sdk.Operation.restoreFootprint({}))
    .setTimeout(SIGNING_WINDOW_S)
    .build();
  const sim = await server.simulateTransaction(draft);
  if (sdk.rpc.Api.isSimulationError(sim)) throw new Error(simulationError(sdk, sim));
  return sdk.rpc.assembleTransaction(draft, sim).build();
}

/** The account with its sequence number. The SDK's getAccount says "not found" for a dropped line as well. */
async function readAccount(sdk: Sdk, server: StellarSdk.rpc.Server, address: string): Promise<StellarSdk.Account> {
  const accountId = sdk.Keypair.fromPublicKey(address).xdrPublicKey();
  const { entries } = await server.getLedgerEntries(sdk.xdr.LedgerKey.account(new sdk.xdr.LedgerKeyAccount({ accountId })));
  if (!entries.length) throw new Error("This account isn't open on Stellar yet: it needs some XLM first.");
  return new sdk.Account(address, entries[0].val.account().seqNum().toString());
}

async function buildAndSend(
  publicKey: string,
  method: string,
  callArgs: Arg[],
  signTransaction: SignTransaction
): Promise<TxResult> {
  const sdk = await loadSdk();
  return callSigned(publicKey, CONTRACT_ID, method, callArgs.map((a) => toScVal(sdk, a)), signTransaction);
}

export async function mint(
  publicKey: string,
  to: string,
  amount: bigint,
  signTransaction: SignTransaction
): Promise<TxResult> {
  return buildAndSend(publicKey, "mint", [
    ["address", to],
    ["i128", amount],
  ], signTransaction);
}

export async function transfer(
  publicKey: string,
  from: string,
  to: string,
  amount: bigint,
  signTransaction: SignTransaction
): Promise<TxResult> {
  return buildAndSend(publicKey, "transfer", [
    ["address", from],
    ["address", to],
    ["i128", amount],
  ], signTransaction);
}

export async function approve(
  publicKey: string,
  from: string,
  spender: string,
  amount: bigint,
  expirationLedger: number,
  signTransaction: SignTransaction
): Promise<TxResult> {
  return buildAndSend(publicKey, "approve", [
    ["address", from],
    ["address", spender],
    ["i128", amount],
    ["u32", expirationLedger],
  ], signTransaction);
}

export async function transferFrom(
  publicKey: string,
  spender: string,
  from: string,
  to: string,
  amount: bigint,
  signTransaction: SignTransaction
): Promise<TxResult> {
  return buildAndSend(publicKey, "transfer_from", [
    ["address", spender],
    ["address", from],
    ["address", to],
    ["i128", amount],
  ], signTransaction);
}

export async function burn(
  publicKey: string,
  from: string,
  amount: bigint,
  signTransaction: SignTransaction
): Promise<TxResult> {
  return buildAndSend(publicKey, "burn", [
    ["address", from],
    ["i128", amount],
  ], signTransaction);
}

export async function registerPoolAddress(
  publicKey: string,
  address: string,
  signTransaction: SignTransaction
): Promise<TxResult> {
  return buildAndSend(publicKey, "register_pool_address", [
    ["address", address],
  ], signTransaction);
}

export async function removePoolAddress(
  publicKey: string,
  address: string,
  signTransaction: SignTransaction
): Promise<TxResult> {
  return buildAndSend(publicKey, "remove_pool_address", [
    ["address", address],
  ], signTransaction);
}

export async function registerRouterAddress(
  publicKey: string,
  address: string,
  signTransaction: SignTransaction
): Promise<TxResult> {
  return buildAndSend(publicKey, "register_router_address", [
    ["address", address],
  ], signTransaction);
}

export async function removeRouterAddress(
  publicKey: string,
  address: string,
  signTransaction: SignTransaction
): Promise<TxResult> {
  return buildAndSend(publicKey, "remove_router_address", [
    ["address", address],
  ], signTransaction);
}

// ─── Utilities ─────────────────────────────────────────

export function formatHitz(raw: bigint, decimals = 7): string {
  const divisor = BigInt(10 ** decimals);
  const whole = raw / divisor;
  const frac = raw % divisor;
  if (frac === 0n) return whole.toLocaleString("en-US");
  const fracStr = frac.toString().padStart(decimals, "0").replace(/0+$/, "");
  return `${whole.toLocaleString("en-US")}.${fracStr}`;
}

export function parseHitz(human: string, decimals = 7): bigint {
  const parts = human.split(".");
  const whole = BigInt(parts[0] || "0");
  let frac = 0n;
  if (parts[1]) {
    const fracStr = parts[1].padEnd(decimals, "0").slice(0, decimals);
    frac = BigInt(fracStr);
  }
  return whole * BigInt(10 ** decimals) + frac;
}

export { CONTRACT_ID, RPC_URL, NETWORK_PASSPHRASE };
