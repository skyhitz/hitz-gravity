// Signing in by email, against the whole Worker: links, sessions, and what
// another site or a hostile address can't do. (The claims a sign-in pays:
// claims.test.mjs.)

import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { Keypair, Networks, TransactionBuilder } from "@stellar/stellar-sdk";
import { signSession, verifySession } from "../functions/_lib/jwt.ts";
import { deploy, SITE, wait } from "./helpers/worker.mjs";

const ALICE = "alice@gmail.com";
const SESSION = "__Host-hitz_session";

/** Ask for a link in `browser` and return its token. */
async function askFor(w, browser, email = ALICE) {
  const res = await browser.post("/api/auth/login", { email });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return w.linkFor(email);
}

test("a link signs in the browser that asked for it, once", async () => {
  const w = await deploy();
  const browser = w.browser();
  const token = await askFor(w, browser);
  const res = await browser.post("/api/auth/verify", { token });
  const publicKey = await w.addressOf(ALICE);
  assert.deepEqual([res.status, res.body], [200, { email: ALICE, publicKey, claim: null }]);
  assert.deepEqual((await browser.get("/api/auth/me")).body, { email: ALICE, publicKey });
  assert.equal(w.net.sent.length, 0, "signing in does nothing on chain");

  const again = await browser.post("/api/auth/verify", { token });
  assert.equal(again.status, 401);
  assert.match(again.body.error, /expired or was already used/);
});

test("a link used five times at once signs in once", async () => {
  const w = await deploy();
  const browser = w.browser();
  const token = await askFor(w, browser);
  const answers = await Promise.all(Array.from({ length: 5 }, () => browser.post("/api/auth/verify", { token })));
  assert.deepEqual(answers.map((a) => a.status).sort(), [200, 401, 401, 401, 401]);
});

test("in another browser a link asks whose account it is first, and isn't used up by asking", async () => {
  const w = await deploy();
  const asker = w.browser();
  const token = await askFor(w, asker);
  const other = w.browser();
  for (let i = 0; i < 2; i++) {
    const res = await other.post("/api/auth/verify", { token });
    assert.deepEqual([res.status, res.body, other.cookies.size], [200, { confirm: true, email: ALICE }, 0]);
  }
  // Only a yes counts as one.
  for (const confirm of ["true", 1, null]) assert.equal((await other.post("/api/auth/verify", { token, confirm })).body.confirm, true);

  assert.equal((await other.post("/api/auth/verify", { token, confirm: true })).body.email, ALICE);
  assert.equal((await other.get("/api/auth/session")).body.email, ALICE);
  assert.equal((await asker.post("/api/auth/verify", { token })).status, 401);
});

test("every link a browser asked for in the last minutes signs it in", async () => {
  const w = await deploy();
  const browser = w.browser();
  const first = await askFor(w, browser);
  await askFor(w, browser);
  assert.equal((await browser.post("/api/auth/verify", { token: first })).body.email, ALICE);
});

test("fetching a link, as a mail scanner does, neither signs in nor uses it up", async () => {
  const w = await deploy();
  const browser = w.browser();
  const token = await askFor(w, browser);
  const res = await w.send(`/api/auth/verify?token=${token}`);
  assert.deepEqual([res.status, res.headers.getSetCookie()], [404, []]);
  assert.equal((await browser.post("/api/auth/verify", { token })).status, 200);
});

test("a link is good for ten minutes", async () => {
  const w = await deploy();
  const browser = w.browser();
  const token = await askFor(w, browser);
  wait(601);
  assert.equal((await browser.post("/api/auth/verify", { token })).status, 401);
});

test("the cookies can't be read by scripts, sent by other sites or set by other hosts", async () => {
  const w = await deploy();
  const browser = w.browser();
  const asked = await browser.post("/api/auth/login", { email: ALICE });
  const signedIn = await browser.post("/api/auth/verify", { token: w.linkFor(ALICE) });
  const signedOut = await browser.post("/api/auth/logout");
  for (const { headers } of [asked, signedIn, signedOut]) {
    const [cookie, ...none] = headers.getSetCookie();
    assert.equal(none.length, 0);
    // The __Host- prefix asks for Secure, Path=/ and no Domain; a browser drops the cookie otherwise.
    assert.match(cookie, /^__Host-hitz_(session|browser)=[^;]*; Path=\/; HttpOnly; Secure; SameSite=Strict; Max-Age=\d+$/);
  }
});

test("signing out ends every copy of the session, and only that session", async () => {
  const w = await deploy();
  const [laptop, phone] = [w.browser(), w.browser()];
  for (const b of [laptop, phone]) await b.post("/api/auth/verify", { token: await askFor(w, b) });
  const copy = w.browser();
  copy.cookies.set(SESSION, laptop.cookies.get(SESSION));
  assert.equal((await copy.get("/api/auth/me")).status, 200);

  await laptop.post("/api/auth/logout");
  assert.equal(laptop.cookies.has(SESSION), false);
  assert.equal((await copy.get("/api/auth/me")).status, 401);
  assert.equal((await copy.post("/api/gateway/sign", {})).status, 401);
  assert.equal((await phone.get("/api/auth/me")).status, 200);
});

test("signing out clears the cookie even when the database is down", async (t) => {
  const w = await deploy();
  const browser = w.browser();
  await browser.post("/api/auth/verify", { token: await askFor(w, browser) });
  t.mock.method(console, "error", () => {});
  t.mock.method(w.env.DB, "prepare", () => {
    throw new Error("D1 is down");
  });
  assert.equal((await browser.post("/api/auth/logout")).status, 200);
  assert.equal(browser.cookies.has(SESSION), false);
});

test("a session without an id, which could never be signed out, is no session", async () => {
  const exp = Math.floor(Date.now() / 1000) + 60;
  const secret = "00".repeat(32);
  assert.ok(await verifySession(await signSession({ id: "1", email: ALICE, publicKey: "G", exp }, secret), secret));
  assert.equal(await verifySession(await signSession({ email: ALICE, publicKey: "G", exp }, secret), secret), null);
});

test("another site can't make a visitor's browser use the gateway", async () => {
  const w = await deploy();
  const paths = ["auth/login", "auth/verify", "auth/logout", "gateway/sign", "gateway/notify", "gateway/resolve", "admin/legacy-reparation"];
  const from = [{ Origin: "https://evil.example" }, { Origin: "https://docs.skyhitz.io" }, { Origin: "http://skyhitz.io" }, { Origin: "null" }, { "Sec-Fetch-Site": "cross-site" }, { "Sec-Fetch-Site": "same-site" }];
  for (const headers of from) {
    for (const path of paths) {
      const res = await w.send(`/api/${path}`, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify({ email: ALICE }) });
      assert.deepEqual([res.status, (await res.json()).code], [403, "cross_site"], `${path} from ${JSON.stringify(headers)}`);
    }
  }
  assert.equal(w.mails.length, 0);

  // A program says nothing about where it calls from, and the public API is for every site.
  assert.equal((await w.send("/api/gateway/resolve", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email: ALICE }) })).status, 200);
  const swap = await w.send("/api/v1/swap", { method: "POST", headers: { "Content-Type": "application/json", Origin: "https://evil.example" }, body: "{}" });
  assert.equal(swap.status, 400);
});

test("a body another site may send without asking isn't read as JSON", async () => {
  const w = await deploy();
  for (const type of ["text/plain", "text/plain; application/json", "application/x-www-form-urlencoded;application/json", ""]) {
    const res = await w.browser().post("/api/auth/login", { email: ALICE }, { "Content-Type": type });
    assert.equal(res.status, 400, type);
  }
  assert.equal((await w.browser().post("/api/auth/login", { email: ALICE }, { "Content-Type": "Application/JSON; charset=utf-8" })).status, 200);
  assert.equal(w.mails.length, 1);
});

test("a mailbox gets three links in ten minutes, however its address is written", async () => {
  const w = await deploy();
  const forms = ["victim@gmail.com", "vic.tim+1@gmail.com", "v.i.c.t.i.m@googlemail.com", "victim+2@gmail.com", "VICTIM+news@gmail.com"];
  const answers = [];
  for (const [i, email] of forms.entries()) answers.push((await w.browser({ ip: `203.0.113.${i}` }).post("/api/auth/login", { email })).status);
  assert.deepEqual(answers, [200, 200, 200, 429, 429]);
});

test("an address that isn't one plain mailbox is refused", async () => {
  const w = await deploy();
  const refused = ["x<a@b.com>", "x<y@b.com", '"x"@b.com', "x,y@b.com", "a@b.com,c@d.com", "a@b.com\r\nBcc: c@d.com", '"a b"@c.com', "a@b", "a@b.c", "a@@b.com", "a b@c.com", "a@-b.com", "a@b..com", "@b.com", "a@", "ü@b.com", "a@bücher.de", `${"a".repeat(65)}@b.com`, `a@${"b.".repeat(130)}com`, "a@[127.0.0.1]"];
  for (const email of refused) {
    for (const [path, body] of [["auth/login", { email }], ["gateway/resolve", { email }], ["gateway/notify", { toEmail: email, hash: "ab".repeat(32) }]]) {
      assert.equal((await w.browser().post(`/api/${path}`, body)).status, 400, `${path} ${email}`);
    }
  }
  assert.equal(w.mails.length, 0);
  let i = 0;
  for (const email of ["a@b.co", " First.Last+tag@Sub.Example.COM ", "o'neil_99@xn--bcher-kva.de", "a@b.xn--p1ai"]) {
    assert.equal((await w.browser({ ip: `203.0.113.${++i}` }).post("/api/auth/login", { email })).status, 200, email);
  }
});

test("when the mail can't be sent, no token is left and neither the caller nor the log learns why or who", async () => {
  const w = await deploy();
  const log = mock.method(console, "error", () => {});
  w.env.SEND_EMAIL.send = async () => {
    throw new Error(`550 no mailbox <${ALICE}> at mx.internal`);
  };
  const res = await w.browser().post("/api/auth/login", { email: ALICE });
  log.mock.restore();
  assert.deepEqual([res.status, res.body], [500, { error: "The email could not be sent. Try again in a few minutes." }]);
  assert.deepEqual(w.env.MAGIC_LINKS.keys(), []);
  const said = log.mock.calls.map((c) => c.arguments.join(" ")).join("\n");
  assert.match(said, /550 no mailbox <<address>> at mx\.internal/);
  assert.ok(!said.includes(ALICE));
});

test("an error nobody expected is logged without the address it names", async () => {
  const w = await deploy();
  const log = mock.method(console, "error", () => {});
  const { prepare } = w.env.DB;
  w.env.DB.prepare = (sql) => {
    if (sql.includes("rate_counters")) throw new Error(`D1_ERROR: near "${ALICE}"`);
    return prepare(sql);
  };
  const res = await w.browser().post("/api/auth/login", { email: ALICE });
  await w.cron();
  log.mock.restore();
  assert.equal(res.status, 500);
  const said = log.mock.calls.map((c) => c.arguments.join(" "));
  for (const tag of [/^\[worker\] POST \/api\/auth\/login Error: D1_ERROR/, /^\[sponsor\] failed: D1_ERROR/]) assert.ok(said.some((line) => tag.test(line)), `${tag}\n${said.join("\n")}`);
  assert.ok(!said.join("\n").includes(ALICE));
});

test("the cron forgets used tokens and ended sessions once they would have expired", async (t) => {
  const w = await deploy();
  const browser = w.browser();
  await browser.post("/api/auth/verify", { token: await askFor(w, browser) });
  await browser.post("/api/auth/logout");
  // The simulated network has no events for the ingestion, the cron's other work.
  t.mock.method(console, "error", () => {});
  t.mock.method(console, "log", () => {});
  const left = async (days) => {
    wait(days * 86_400);
    await w.cron();
    return w.env.DB.raw.prepare("SELECT id FROM spent").all().map((r) => r.id.split(":")[0]);
  };
  assert.deepEqual((await left(0)).sort(), ["session", "signin"]);
  assert.deepEqual(await left(1), ["session"]);
  assert.deepEqual(await left(30), []);
});

test("a mailbox gets five emails a day about transfers to it, however its address is written", async () => {
  const w = await deploy();
  const sender = Keypair.random();
  const answers = [];
  for (const [i, email] of ["bob@gmail.com", "b.ob@gmail.com", "bob+1@gmail.com", "bob+2@gmail.com", "bob@googlemail.com", "bo.b@gmail.com"].entries()) {
    const hash = w.net.transfer(sender, await w.addressOf(email), "1");
    answers.push((await w.browser({ ip: `203.0.113.${i}` }).post("/api/gateway/notify", { toEmail: email, hash })).status);
  }
  assert.deepEqual(answers, [200, 200, 200, 200, 200, 429]);
  assert.equal(w.mails.length, 5);
});

test("the site's own origin is the only one a sign-in link leads to", async () => {
  const w = await deploy();
  await askFor(w, w.browser());
  const links = w.mails[0].text.match(/https?:\/\/[^\s"'<>)]+token=/g);
  assert.ok(links.length > 0);
  for (const link of links) assert.equal(link, `${SITE}/auth/verify/?token=`);
});

// ─── The Terminal ─────────────────────────────────────────────────────────────

/** Signs a wallet in to the Terminal, as its page does after a tap on "Sign in". */
async function signInWallet(browser, wallet) {
  const account = wallet.publicKey();
  const challenge = (await browser.post("/api/terminal/auth/challenge", { account })).body;
  const tx = TransactionBuilder.fromXDR(challenge.xdr, Networks.PUBLIC);
  tx.sign(wallet);
  assert.equal((await browser.post("/api/terminal/auth/verify", { account, xdr: tx.toXDR() })).status, 200);
}

const onTerminal = async (browser) => {
  const { account, via, plan } = (await browser.get("/api/terminal/me")).body;
  return { account, via, plan };
};

test("the Terminal goes by the email account in use, not by a wallet that signed in there before", async () => {
  const w = await deploy();
  const browser = w.browser();
  const wallet = Keypair.random();
  await signInWallet(browser, wallet);
  assert.deepEqual(await onTerminal(browser), { account: wallet.publicKey(), via: "wallet", plan: "free" });

  const account = await w.addressOf(ALICE);
  await w.env.DB.prepare("INSERT INTO terminal_grants (account, plan, until, note, created_at) VALUES (?, 'institutional', NULL, 'test', 0)").bind(account).run();
  await browser.post("/api/auth/verify", { token: await askFor(w, browser) });
  assert.deepEqual(await onTerminal(browser), { account, via: "email", plan: "institutional" });

  // Connecting a wallet ends the email session, and the wallet's sign-in counts again.
  await browser.post("/api/auth/logout");
  assert.deepEqual(await onTerminal(browser), { account: wallet.publicKey(), via: "wallet", plan: "free" });
  // Disconnect ends both.
  await browser.post("/api/terminal/auth/logout");
  assert.deepEqual(await onTerminal(browser), { account: null, via: "none", plan: "free" });
});
