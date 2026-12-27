// Sign-in tokens share their KV namespace with other records (pending
// reparations, the arbitrage bot's state, alert markers). What a caller sends
// must never reach one of those, and what KV holds must not sign anybody in.
// How a token is used over HTTP is in signin.test.mjs.

import assert from "node:assert/strict";
import { test } from "node:test";
import { dropToken, isMagicToken, issueToken, readToken, useToken } from "../functions/_lib/magic-token.ts";
import { testDb } from "./helpers/d1.mjs";
import { fakeKv } from "./helpers/kv.mjs";

const NOW = 1_700_000_000_000;
const TEN_MINUTES = 600;

test("nothing but a token passes as one", () => {
  for (const value of [
    "",
    "reparation:bob@example.com",
    "arb:paused",
    "alert:low_balance",
    `signin:${"ab".repeat(32)}`,
    `notified:${"ab".repeat(32)}`,
    "AB".repeat(32),
    "ab".repeat(31),
    "ab".repeat(33),
    `${"ab".repeat(32)}\n`,
    ` ${"ab".repeat(32)}`,
    "zz".repeat(32),
    null,
    undefined,
    42,
    ["ab".repeat(32)],
  ]) {
    assert.equal(isMagicToken(value), false, JSON.stringify(value));
  }
});

test("a token stands for its email until it is used", async () => {
  const [kv, db] = [fakeKv(), testDb()];
  const token = await issueToken(kv, { email: "alice@example.com", browser: "digest" }, TEN_MINUTES, NOW);
  assert.match(token, /^[0-9a-f]{64}$/);
  const record = await readToken(kv, token, NOW);
  assert.deepEqual(record, { email: "alice@example.com", createdAt: NOW, expiresAt: NOW + TEN_MINUTES * 1000, browser: "digest" });
  assert.deepEqual(await readToken(kv, token, NOW), record, "reading it doesn't use it up");
  assert.equal(await useToken(kv, db, token, record), true);
  assert.equal(await readToken(kv, token, NOW), null);
});

test("a token is used once, even while KV still answers with its record", async () => {
  const [kv, db] = [fakeKv(), testDb()];
  const token = await issueToken(kv, { email: "alice@example.com" }, TEN_MINUTES, NOW);
  const record = await readToken(kv, token, NOW);
  // KV's reads can be a minute behind its deletes, so these five all hold the record.
  const wins = await Promise.all(Array.from({ length: 5 }, () => useToken(kv, db, token, record)));
  assert.deepEqual(wins.filter(Boolean), [true]);
});

test("a token that expired is dead, whether or not KV has dropped it", async () => {
  const kv = fakeKv();
  const token = await issueToken(kv, { email: "alice@example.com" }, TEN_MINUTES, NOW);
  assert.ok(await readToken(kv, token, NOW + 599_000));
  assert.equal(await readToken(kv, token, NOW + 600_000), null);
  assert.equal(kv.keys().length, 1);
});

test("what KV holds signs nobody in", async () => {
  const kv = fakeKv();
  const token = await issueToken(kv, { email: "alice@example.com" }, TEN_MINUTES, NOW);
  const [key] = kv.keys();
  assert.ok(!`${key} ${await kv.get(key)}`.includes(token));
  for (const found of [key, key.slice("signin:".length)]) assert.equal(await readToken(kv, found, NOW), null, found);
});

test("other records in the namespace can't be read or removed by naming their key", async () => {
  const kv = fakeKv();
  await kv.put("reparation:bob@example.com", JSON.stringify({ amount: "125", status: "pending", createdAt: 1 }));
  await kv.put("arb:last", JSON.stringify({ action: "none", email: "not-a-login@example.com", expiresAt: NOW * 2 }));
  await kv.put("ab".repeat(32), JSON.stringify({ email: "alice@example.com", createdAt: NOW, expiresAt: NOW * 2 }));
  const before = kv.keys();
  for (const key of before) {
    assert.equal(await readToken(kv, key, NOW), null, key);
    await dropToken(kv, key);
  }
  assert.deepEqual(kv.keys(), before);
});

test("a token whose email wasn't sent is withdrawn", async () => {
  const kv = fakeKv();
  const token = await issueToken(kv, { email: "alice@example.com" }, TEN_MINUTES, NOW);
  await dropToken(kv, token);
  assert.deepEqual(kv.keys(), []);
});
