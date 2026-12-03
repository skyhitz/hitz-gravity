/**
 * How the terminal names an account in the transfer list, the way the data worker's alerts name it
 * (accountLabel in its src/services/terminalQueries.ts). The exchange name stands for the account only when the
 * account is one of that exchange's wallets (exchange, exchange_ops). A settlement account, an OTC client or a
 * trading hub carries the exchange it deals with, so it is named for what it is: "a settlement account with
 * Kraken", never "Kraken" (which made rows read "Kraken to Kraken"). SDF's own wallets always say SDF, and a
 * linked wallet never reads as SDF itself. Classes found by behavior say they are inferred.
 *
 * Pure and erasable TypeScript, run in Node by tests/terminal-account-label.test.mjs. House style: no em-dashes.
 */

const CLASS_LABEL: Record<string, string> = {
  exchange: "an exchange",
  exchange_ops: "an exchange wallet",
  sdf: "SDF",
  sdf_linked: "an SDF-linked wallet (inferred)",
  custodian: "a custodian",
  settlement: "a settlement account",
  otc_client: "an OTC client (inferred)",
  trading_hub: "a trading hub (inferred)",
  // Created by a Coinbase account, owner unknown: not Coinbase, so never named like it.
  coinbase_cluster: "a Coinbase-created wallet (owner unknown)",
  whale_active: "an active whale (inferred)",
  whale_dormant: "a dormant whale (inferred)",
  burn: "a burn address",
  spam: "a spam account",
};

const SAYS_SDF = /\bSDF\b|Stellar Development Foundation/;
/** An address-book name as text: no zero-width characters, no stray spaces; null when nothing is left. */
const cleanName = (s: string | null): string | null => (s ?? "").replace(/[​-‍⁠﻿]/g, "").replace(/\s+/g, " ").trim() || null;

/** Null for an account the address book has not labeled; the list shows its short address instead. */
export function accountLabel(cls: string, rawName: string | null, exchange: string | null): string | null {
  const name = cleanName(rawName);
  switch (cls) {
    case "exchange":
    case "exchange_ops":
      return exchange ?? name ?? CLASS_LABEL[cls];
    case "settlement":
      return exchange ? `a settlement account with ${exchange}` : CLASS_LABEL.settlement;
    case "otc_client":
      // The data worker's label rule names them "OTC buyer through Coinbase".
      return name?.startsWith("OTC ") ? `an ${name} (inferred)` : exchange ? `an OTC client of ${exchange} (inferred)` : CLASS_LABEL.otc_client;
    case "trading_hub":
      return name ?? CLASS_LABEL.trading_hub;
    case "sdf":
      return !name ? CLASS_LABEL.sdf : SAYS_SDF.test(name) ? name : `SDF's ${name}`;
    case "sdf_linked":
      return !name ? CLASS_LABEL.sdf_linked : SAYS_SDF.test(name) ? name : `${name} (SDF-linked)`;
    default:
      return name ?? CLASS_LABEL[cls] ?? null;
  }
}
