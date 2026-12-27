// Legacy claims, against the whole Worker and a simulated Stellar network:
// each is paid once whatever goes wrong on the way, and only to a mailbox that
// says who its owner is. The sponsor's money is what is at stake here.

import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { Keypair } from "@stellar/stellar-sdk";
import { payOnce, PayoutPending } from "../functions/_lib/claim-ledger.ts";
import { paysItself } from "../functions/_lib/claim-providers.ts";
import { testDb } from "./helpers/d1.mjs";
import { deploy, wait } from "./helpers/worker.mjs";

const ALICE = "alice@gmail.com";
const OWED = { amount: "52.177089", xlmAmount: "10.5" };

/** The campaign's request for one email, as scripts/send-legacy-reparation.mjs makes it. */
const campaign = async (w, email, owed = OWED) => {
  const res = await w.send("/api/admin/legacy-reparation", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer campaign-secret" },
    body: JSON.stringify({ email, ...owed }),
  });
  return { status: res.status, body: await res.json() };
};

/** Ask for a link and open it in the same browser; what became of the claim. */
async function signIn(w, email = ALICE) {
  const browser = w.browser({ ip: `198.51.100.${Math.floor(Math.random() * 250)}` });
  assert.equal((await browser.post("/api/auth/login", { email })).status, 200);
  const res = await browser.post("/api/auth/verify", { token: w.linkFor(email) });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return res.body.claim;
}

const received = async (w, email = ALICE) => {
  const to = await w.addressOf(email);
  return [w.net.received(to, "HITZ"), w.net.received(to, "XLM")];
};
const record = async (w, email = ALICE) => JSON.parse(await w.env.MAGIC_LINKS.get(`reparation:${email}`));

/** Run `work` without its errors on the test's output, and return what they said. */
async function quietly(work) {
  const log = mock.method(console, "error", () => {});
  try {
    await work();
    return log.mock.calls.map((c) => c.arguments.join(" ")).join("\n");
  } finally {
    log.mock.restore();
  }
}

test("a claim is paid at the first sign-in, and the operator hears of it", async () => {
  const w = await deploy();
  assert.equal((await campaign(w, ALICE)).status, 200);
  assert.deepEqual(await received(w), [0, 0], "nothing moves until its owner comes");

  // The claim email's link: nobody asked for it in this browser, so the page asks first.
  const browser = w.browser();
  const token = w.linkFor(ALICE);
  assert.equal((await browser.post("/api/auth/verify", { token })).body.confirm, true);
  assert.deepEqual(await received(w), [0, 0]);
  const { claim } = (await browser.post("/api/auth/verify", { token, confirm: true })).body;
  assert.deepEqual([claim.status, claim.amount, claim.xlmAmount], ["paid", "52.177089", "10.5"]);
  assert.deepEqual(await received(w), [52.177089, 10.5]);
  assert.deepEqual(w.net.paid.map((p) => p.hash), [claim.txHash, claim.xlmTxHash]);
  assert.equal((await record(w)).status, "redeemed");
  assert.ok(w.mails.some((m) => m.to === "operator@example.com" && m.text.includes("52.177089")));

  assert.equal(await signIn(w), null);
  assert.deepEqual(await received(w), [52.177089, 10.5]);
});

test("someone without a claim gets none", async () => {
  const w = await deploy();
  await campaign(w, "bob@gmail.com");
  assert.equal(await signIn(w), null);
  assert.equal(w.net.sent.length, 0);
});

test("two sign-ins at the same moment pay a claim once", async () => {
  const w = await deploy();
  await campaign(w, ALICE);
  w.net.open(await w.addressOf(ALICE));
  await quietly(async () => {
    const claims = await Promise.all([signIn(w), signIn(w), signIn(w)]);
    assert.deepEqual(claims.map((c) => c.status).sort(), ["later", "later", "paid"]);
  });
  assert.deepEqual(await received(w), [52.177089, 10.5]);
  assert.equal((await record(w)).status, "redeemed", "the ones that came second leave the record alone");
});

for (const asset of ["HITZ", "XLM"]) {
  test(`a payment of ${asset} that landed without the Worker hearing of it isn't made again`, async () => {
    const w = await deploy();
    await campaign(w, ALICE);
    w.net.unreported = (t) => t.asset === asset;
    await quietly(async () => assert.equal((await signIn(w)).status, "later"));
    const once = await received(w);
    assert.equal(once[asset === "HITZ" ? 0 : 1] > 0, true);

    const claim = await signIn(w);
    assert.equal(claim.status, "paid");
    assert.deepEqual(await received(w), [52.177089, 10.5]);
    assert.equal(w.net.paid.find((p) => p.asset === asset).hash, asset === "HITZ" ? claim.txHash : claim.xlmTxHash);
  });

  test(`a payment of ${asset} that went missing is made again only once it can't land any more`, async () => {
    const w = await deploy();
    await campaign(w, ALICE);
    w.net.dropped = (t) => t.asset === asset;
    await quietly(async () => assert.equal((await signIn(w)).status, "later"));
    w.net.dropped = null;
    const sent = w.net.sent.length;
    assert.equal((await signIn(w)).status, "later", "it could still land");
    assert.equal(w.net.sent.length, sent);
    wait(240);
    assert.equal((await signIn(w)).status, "paid");
    assert.deepEqual(await received(w), [52.177089, 10.5]);
  });

  test(`a payment of ${asset} that failed on chain is made again`, async () => {
    const w = await deploy();
    await campaign(w, ALICE);
    w.net.fails = (t) => t.asset === asset;
    await quietly(async () => assert.equal((await signIn(w)).status, "later"));
    assert.equal((await record(w)).status, "failed");
    w.net.fails = null;
    assert.equal((await signIn(w)).status, "paid");
    assert.deepEqual(await received(w), [52.177089, 10.5]);
  });
}

test("while the network can't say what became of a payment, none is made", async () => {
  const w = await deploy();
  await campaign(w, ALICE);
  w.net.unreported = (t) => t.asset === "HITZ";
  await quietly(async () => {
    await signIn(w);
    wait(3600);
    const { fetch } = globalThis;
    globalThis.fetch = (input, init) => (String(input).startsWith("https://horizon.test") ? Promise.resolve(new Response("unavailable", { status: 503 })) : fetch(input, init));
    const sent = w.net.sent.length;
    assert.equal((await signIn(w)).status, "later");
    assert.equal(w.net.sent.length, sent);
    globalThis.fetch = fetch;
  });
  assert.equal((await signIn(w)).status, "paid");
  assert.deepEqual(await received(w), [52.177089, 10.5]);
});

const payment = (hash) => ({ hash, expiresAt: Math.floor(Date.now() / 1000) + 60 });

test("a payment from before Horizon's oldest ledger isn't taken for one that never landed", async () => {
  const w = await deploy();
  await campaign(w, ALICE);
  w.net.unreported = (t) => t.asset === "HITZ";
  await quietly(async () => assert.equal((await signIn(w)).status, "later"));
  // Mailed again ten months on, which gives the claim another year.
  wait(300 * 86_400);
  assert.equal((await campaign(w, ALICE)).status, 200);
  wait(200 * 86_400);
  const sent = w.net.sent.length;
  assert.equal((await signIn(w)).status, "later");
  assert.equal(w.net.sent.length, sent);
  assert.deepEqual(await received(w), [52.177089, 0]);
});

test("while one request pays a leg, another doesn't start on it", async () => {
  const db = testDb();
  const leg = { address: "GBUSY", leg: "hitz", amount: "1" };
  const nothing = { outcome: async () => assert.fail("asked"), send: async () => assert.fail("sent") };
  const hash = await payOnce(db, leg, {
    ...nothing,
    send: async (signed) => {
      await assert.rejects(payOnce(db, leg, nothing), PayoutPending);
      await signed(payment("only"));
      await assert.rejects(payOnce(db, leg, nothing), PayoutPending);
      return "only";
    },
  });
  assert.equal(hash, "only");
});

test("a payer that was overtaken while it was slow sends nothing", async () => {
  const db = testDb();
  const leg = { address: "GSLOW", leg: "hitz", amount: "1" };
  const sends = [];
  const slow = payOnce(db, leg, {
    outcome: async () => assert.fail("nothing was sent before"),
    send: async (signed) => {
      wait(200); // longer than a leg may be held
      const quick = await payOnce(db, leg, {
        outcome: async () => assert.fail("nothing was sent before"),
        send: async (alsoSigned) => {
          await alsoSigned(payment("quick"));
          sends.push("quick");
          return "quick";
        },
      });
      assert.equal(quick, "quick");
      await signed(payment("slow"));
      sends.push("slow");
      return "slow";
    },
  });
  await assert.rejects(slow, PayoutPending);
  assert.deepEqual(sends, ["quick"]);
  assert.equal(await payOnce(db, leg, { outcome: async () => assert.fail(), send: async () => assert.fail() }), "quick");
});

test("a payment that never expires is refused before it is sent", async () => {
  const send = async (signed) => {
    await signed({ hash: "forever", expiresAt: 0 });
    assert.fail("sent");
  };
  await assert.rejects(payOnce(testDb(), { address: "G", leg: "xlm", amount: "1" }, { outcome: async () => "open", send }), /must expire/);
});

test("the campaign can be run again: who was paid is left alone, who wasn't gets another email", async () => {
  const w = await deploy();
  await campaign(w, ALICE);
  await campaign(w, "bob@gmail.com");
  await signIn(w);
  const mails = w.mails.length;

  assert.deepEqual((await campaign(w, ALICE)).status, 409);
  await w.env.MAGIC_LINKS.delete(`reparation:${ALICE}`);
  assert.deepEqual((await campaign(w, ALICE)).body.code, "already_paid");
  assert.equal(w.mails.length, mails);

  assert.equal((await campaign(w, "bob@gmail.com", { amount: "7" })).status, 200);
  assert.equal(await signIn(w), null);
  assert.equal((await signIn(w, "bob@gmail.com")).amount, "7");
  assert.deepEqual([await received(w), await received(w, "bob@gmail.com")], [[52.177089, 10.5], [7, 0]]);
});

test("a claim half paid before the ledger existed gets its other half only", async () => {
  const w = await deploy();
  await w.env.MAGIC_LINKS.put(`reparation:${ALICE}`, JSON.stringify({ ...OWED, status: "failed", txHash: "ab".repeat(32), createdAt: 1 }));
  assert.equal((await campaign(w, ALICE)).status, 409);
  assert.equal((await signIn(w)).status, "paid");
  assert.deepEqual(await received(w), [0, 10.5]);
});

test("a claim at any other mail domain waits until the operator has checked it", async () => {
  const w = await deploy();
  const email = "someone@mailinator.com";
  const address = await w.addressOf(email);
  await campaign(w, email);
  const held = { status: "held", amount: "52.177089", xlmAmount: "10.5" };
  assert.deepEqual([await signIn(w, email), await signIn(w, email)], [held, held]);
  assert.deepEqual([w.net.sent.length, w.net.has(address)], [0, false], "the sponsor spends and locks nothing");

  const told = w.mails.filter((m) => m.to === "operator@example.com");
  assert.equal(told.length, 1, "one email, however often they sign in");
  const command = /INSERT INTO claim_releases[^"]+/.exec(told[0].text)?.[0];
  assert.ok(command?.includes(address), told[0].text);

  w.env.DB.raw.exec(command);
  assert.equal((await signIn(w, email)).status, "paid");
  assert.deepEqual(await received(w, email), [52.177089, 10.5]);
});

test("a domain is trusted by its exact name", () => {
  for (const email of [ALICE, "a@hotmail.com", "a@yahoo.co.uk", "a@icloud.com", "a@proton.me"]) assert.equal(paysItself(email), true, email);
  for (const domain of ["mailinator.com", "getnada.com", "gmail.co", "gmial.com", "mail.gmail.com", "gmail.com.evil.example", "xgmail.com", "outlook.co.uk", "yahoo.hr", "Microsoft:", ""]) {
    assert.equal(paysItself(`a@${domain}`), false, domain);
  }
});

test("what goes to the log about a claim names nobody", async () => {
  const w = await deploy();
  await campaign(w, ALICE);
  w.net.rpcDown = () => true;
  const said = await quietly(async () => assert.equal((await signIn(w)).status, "later"));
  assert.match(said, /was not paid/);
  assert.ok(!said.includes("alice"), said);
});

test("the migration writes down the claims paid before it", () => {
  const db = testDb({ before: "0008" });
  const sponsor = "GBER7ROBYH5NFFKXCDGTSMUKTDQ4U3MEUTUCPJRZZY6EYZVEFDBVNJNB";
  const [later, listed] = [Keypair.random().publicKey(), "GDC7EHVHC7AVACNN3A2HMHJV5YKKRQRE4H5YT5ESEKELLY33JPWSEQDN"];
  const event = (id, from, to, stroops) =>
    db.raw
      .prepare("INSERT INTO hitz_events (id, ledger, ts, tx_hash, name, topics, data) VALUES (?, 1, '2026-08-24T10:00:00Z', ?, 'transfer', ?, ?)")
      .run(id, `tx-${id}`, JSON.stringify([from, to]), JSON.stringify(String(stroops)));
  event("1", sponsor, later, 521770890n);
  event("2", later, sponsor, 1n); // somebody else's transfers
  event("3", later, listed, 2n);
  event("4", sponsor, listed, 3n); // a leg the migration lists itself: its own row stands
  db.migrate();
  const rows = (address) => db.raw.prepare("SELECT leg, amount, status, substr(tx_hash, 1, 8) AS tx FROM claim_payouts WHERE address = ? ORDER BY leg").all(address).map((r) => ({ ...r }));
  assert.deepEqual(rows(later), [{ leg: "hitz", amount: "52.1770890", status: "paid", tx: "tx-1" }]);
  assert.deepEqual(rows(listed), [{ leg: "hitz", amount: "52.1770890", status: "paid", tx: "31a8f3b8" }]);
  assert.deepEqual(rows(sponsor), []);
  assert.equal(db.raw.prepare("SELECT COUNT(*) AS n FROM claim_payouts").get().n, 17);
});
