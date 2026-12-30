/**
 * sim-error.ts: why a simulated call would fail, in the network's own words.
 *
 * The RPC used to put everything in `error`: the code, then a log of the
 * events behind it. Now `error` is the code alone, "HostError: Error(Contract,
 * #10)", and the events come beside it (seen on mainnet on Dec 30, 2026, RPC
 * 30.0.1). The code says little on its own: #10 is a balance error when an
 * asset's contract raises it and TradeTooSmall when the vault does. So this
 * writes the log again, in the form the RPC used, for the two functions that
 * explain a failure: explain (tx-errors.ts) for people, and explainFailure
 * (functions/_lib/vault-api.ts) for the API.
 *
 * The page and the Worker both use it, each with its own copy of the SDK.
 */

import type * as StellarSdk from "@stellar/stellar-sdk";

type Sdk = Pick<typeof StellarSdk, "scValToNative" | "StrKey">;

/** `error` with the error events behind it, newest first: the last one is where it started. */
export function simulationError(sdk: Sdk, sim: { error: string; events?: StellarSdk.xdr.DiagnosticEvent[] }): string {
  if (sim.error.includes("Event log")) return sim.error;
  const lines = (sim.events ?? []).flatMap((event) => errorLine(sdk, event)).reverse();
  if (!lines.length) return sim.error;
  return `${sim.error}\n\nEvent log (newest first):\n${lines.map((line, i) => `   ${i}: ${line}`).join("\n")}`;
}

/** One line for an event that reports an error, none for the others or one that can't be read. */
function errorLine(sdk: Sdk, diagnostic: StellarSdk.xdr.DiagnosticEvent): string[] {
  try {
    const event = diagnostic.event();
    const { topics, data } = { topics: event.body().v0().topics(), data: event.body().v0().data() };
    if (topics.length !== 2 || topics[1].switch().name !== "scvError" || sdk.scValToNative(topics[0]) !== "error") return [];
    const id = event.contractId();
    const contract = id ? `contract:${sdk.StrKey.encodeContract(id as unknown as Buffer)}, ` : "";
    return [`[Diagnostic Event] ${contract}topics:[error, ${errorCode(topics[1].error())}], data:${show(sdk.scValToNative(data))}`];
  } catch {
    return [];
  }
}

/** "Error(Contract, #10)" or "Error(WasmVm, InvalidAction)". */
function errorCode(error: StellarSdk.xdr.ScError): string {
  const type = error.switch().name.replace(/^sce/, "");
  return `Error(${type}, ${type === "Contract" ? `#${error.contractCode()}` : error.code().name.replace(/^scec/, "")})`;
}

function show(value: unknown): string {
  if (typeof value === "string") return `"${value}"`;
  if (Array.isArray(value)) return `[${value.map(show).join(", ")}]`;
  return String(value);
}
