// How the terminal names an account in the transfer list (app/components/terminal/accountLabel.ts): an
// exchange's own wallets by the exchange, every other account by what it is. A settlement account or an OTC
// client carries the exchange it deals with, and showing that exchange as the account made rows read
// "Kraken to Kraken" and "Coinbase to Coinbase".

import assert from "node:assert/strict";
import { test } from "node:test";
import { accountLabel } from "../app/components/terminal/accountLabel.ts";

test("an exchange's own wallets read as the exchange; accounts that only deal with one never do", () => {
  const cases = [
    [["exchange", "Kraken ColdStorage", "Kraken"], "Kraken"],
    [["exchange_ops", "deposit wallet sweeping to Coinbase", "Coinbase"], "Coinbase"],
    [["settlement", "weekly settlement with Kraken, Wednesdays 12:01 UTC", "Kraken"], "a settlement account with Kraken"],
    [["otc_client", "OTC buyer through Coinbase", "Coinbase"], "an OTC buyer through Coinbase (inferred)"],
    [["otc_client", null, "Coinbase"], "an OTC client of Coinbase (inferred)"],
    [["trading_hub", null, "Binance"], "a trading hub (inferred)"],
  ];
  for (const [[cls, name, exchange], want] of cases) assert.equal(accountLabel(cls, name, exchange), want, cls);
});

test("SDF's own wallets always say SDF, and a linked wallet never reads as SDF itself", () => {
  const cases = [
    [["sdf", null], "SDF"],
    [["sdf", "SDF Direct Development (Hot 2)"], "SDF Direct Development (Hot 2)"],
    [["sdf", "FCAOC"], "SDF's FCAOC"],
    [["sdf_linked", null], "an SDF-linked wallet (inferred)"],
    [["sdf_linked", "SDF chain (inferred)"], "SDF chain (inferred)"],
    [["sdf_linked", "Stellar Quest"], "Stellar Quest (SDF-linked)"],
  ];
  for (const [[cls, name], want] of cases) assert.equal(accountLabel(cls, name, null), want, `${cls} ${name}`);
});

test("every other account by its clean name or its class; an unlabeled one by nothing (the list shows its address)", () => {
  assert.equal(accountLabel("coinbase_cluster", null, null), "a Coinbase-created wallet (owner unknown)");
  assert.equal(accountLabel("whale_active", null, null), "an active whale (inferred)");
  assert.equal(accountLabel("custodian", " NGNC B2B Hot 1", null), "NGNC B2B Hot 1");
  assert.equal(accountLabel("unknown", null, null), null);
});
