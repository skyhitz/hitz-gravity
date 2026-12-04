/**
 * How the terminal names an account in the transfer list, the way the data worker's alerts name it
 * (accountLabel in its src/services/terminalQueries.ts): a short tag, so a row reads "active whale to Binance".
 * The exchange name stands for the account only when the account is one of that exchange's wallets (exchange,
 * exchange_ops). A settlement account, an OTC client or a trading hub carries the exchange it deals with, so it
 * is named for what it is: "settlement with Kraken", never "Kraken" (which made rows read "Kraken to Kraken").
 * SDF's own wallets always say SDF, and a linked wallet never reads as SDF itself.
 *
 * Pure and erasable TypeScript, run in Node by tests/terminal-account-label.test.mjs. House style: no em-dashes.
 */

const CLASS_LABEL: Record<string, string> = {
  exchange: "exchange",
  exchange_ops: "exchange",
  sdf: "SDF",
  sdf_linked: "SDF-linked",
  custodian: "custodian",
  settlement: "settlement",
  otc_client: "OTC client",
  trading_hub: "trading hub",
  // Created by a Coinbase account, owner unknown: not Coinbase, so never named like it.
  coinbase_cluster: "Coinbase-created",
  whale_active: "active whale",
  whale_dormant: "dormant whale",
  burn: "burn address",
  spam: "spam",
};

const SAYS_SDF = /\bSDF\b|Stellar Development Foundation/;
/** An address-book name as text: no zero-width characters, no "(inferred)" (older labels), no stray spaces;
 *  null when nothing is left. */
const cleanName = (s: string | null): string | null =>
  (s ?? "").replace(/[​-‍⁠﻿]/g, "").replace(/\s*\(inferred\)/gi, "").replace(/\s+/g, " ").trim() || null;

/** Null for an account the address book has not labeled; the list shows its short address instead. */
export function accountLabel(cls: string, rawName: string | null, exchange: string | null): string | null {
  const name = cleanName(rawName);
  switch (cls) {
    case "exchange":
    case "exchange_ops":
      return exchange ?? name ?? CLASS_LABEL[cls];
    case "settlement":
      return exchange ? `settlement with ${exchange}` : CLASS_LABEL.settlement;
    case "otc_client":
      // The data worker's label rule names them "OTC buyer through Coinbase".
      return name?.startsWith("OTC ") ? name : exchange ? `OTC client of ${exchange}` : CLASS_LABEL.otc_client;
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
