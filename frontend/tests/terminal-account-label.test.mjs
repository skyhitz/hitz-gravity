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
    [["settlement", "weekly settlement with Kraken, Wednesdays 12:01 UTC", "Kraken"], "settlement with Kraken"],
    [["otc_client", "OTC buyer through Coinbase", "Coinbase"], "OTC buyer through Coinbase"],
    [["otc_client", null, "Coinbase"], "OTC client of Coinbase"],
    [["trading_hub", null, "Binance"], "trading hub"],
    [["exchange_ops", "hot wallet funded by Binance (inferred)", "Binance"], "Binance"],
    [["exchange", "Binance hot", "Binance"], "Binance"],
  ];
  for (const [[cls, name, exchange], want] of cases) assert.equal(accountLabel(cls, name, exchange), want, cls);
});

test("SDF's own wallets always say SDF, and a linked wallet never reads as SDF itself", () => {
  const cases = [
    [["sdf", null], "SDF"],
    [["sdf", "SDF Direct Development (Hot 2)"], "SDF Direct Development (Hot 2)"],
    [["sdf", "FCAOC"], "SDF's FCAOC"],
    [["sdf_linked", null], "SDF-linked"],
    [["sdf_linked", "SDF chain (inferred)"], "SDF chain"],
    [["sdf_linked", "SDF chain: intake"], "SDF chain: intake"],
    [["sdf_linked", "Stellar Quest"], "Stellar Quest (SDF-linked)"],
  ];
  for (const [[cls, name], want] of cases) assert.equal(accountLabel(cls, name, null), want, `${cls} ${name}`);
});

test("every other account by its clean name or its class; an unlabeled one by nothing (the list shows its address)", () => {
  assert.equal(accountLabel("coinbase_cluster", null, null), "Coinbase-created");
  assert.equal(accountLabel("whale_active", null, null), "active whale");
  assert.equal(accountLabel("whale_dormant", null, null), "dormant whale");
  assert.equal(accountLabel("custodian", " NGNC B2B Hot 1", null), "NGNC B2B Hot 1");
  assert.equal(accountLabel("unknown", null, null), null);
});

test("a short tag: never \"inferred\", never \"wallet\", no article", () => {
  const classes = ["exchange", "exchange_ops", "sdf", "sdf_linked", "custodian", "settlement", "otc_client", "trading_hub", "coinbase_cluster", "whale_active", "whale_dormant", "burn", "spam"];
  for (const cls of classes) {
    const label = accountLabel(cls, null, null);
    assert.ok(label && !/inferred|wallet|^(a|an) /i.test(label), `${cls}: ${label}`);
  }
});
