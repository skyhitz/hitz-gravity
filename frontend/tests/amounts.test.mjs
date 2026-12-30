// Amounts, as they are typed, read and shown (app/lib/swap.ts). A comma that
// is dropped makes 5 of 0,5: ten times the money.

import assert from "node:assert/strict";
import { test } from "node:test";
import { fieldAmount, formatStroops, parseAmount, typedAmount } from "../app/lib/swap.ts";

/** What a field holds after these keys, one at a time. */
const type = (keys, decimals) => [...keys].reduce((held, key) => typedAmount(held + key, decimals), "");

test("a comma is a decimal point, as on many phones' number pads", () => {
  for (const [keys, held] of [["0,5", "0.5"], ["1,25", "1.25"], ["12.5", "12.5"], [",5", "0.5"], [".5", "0.5"], ["1000", "1000"], ["7,", "7."]]) assert.equal(type(keys), held, keys);
  assert.equal(parseAmount(type("0,5")), 5_000_000n);
  assert.equal(parseAmount(type("7,")), 70_000_000n);
});

test("a second point, a letter and a decimal too many can't be typed", () => {
  assert.equal(type("1.2.3"), "1.23");
  assert.equal(type("1,2.3"), "1.23");
  assert.equal(type("12abc -3"), "123");
  assert.equal(type("0.123456789"), "0.1234567");
  assert.equal(type("0.1234567", 2), "0.12");
});

test("a pasted amount loses what stands between its thousands", () => {
  for (const [pasted, held] of [["1,234.56", "1234.56"], ["1.234,56", "1234.56"], ["1,234,567", "1234567"], ["1.234.567", "1234567"], ["1,234,567.8901", "1234567.8901"], ["19 731,5", "19731.5"], ["$ 12.50 ", "12.50"]]) {
    assert.equal(typedAmount(pasted), held, pasted);
  }
});

test("what is put into a field reads back as the same amount", () => {
  for (const units of [1n, 5_000_000n, 197_310_000_000n, 197_312_345_678n, 12_345_678_901_234_567n]) assert.equal(parseAmount(typedAmount(fieldAmount(units))), units);
  assert.equal(formatStroops(197_312_345_678n), "19,731.2345678");
});
