// What waits for the visitor in their wallet (app/lib/wallet-request.ts): it is on screen while it waits, it can
// always be given up, and what is said when it doesn't work out.

import assert from "node:assert/strict";
import { test } from "node:test";
import { ask, askInWindow, cancelSignatures, currentRequest, isUp, watchRequest, whyNot } from "../app/lib/wallet-request.ts";

/** A promise that is settled from outside. */
function answer() {
  const it = {};
  it.promise = new Promise((yes, no) => Object.assign(it, { yes, no }));
  return it;
}
const turn = () => new Promise((resolve) => setImmediate(resolve));
/** Nothing may stay on screen once nothing waits. */
const nothingWaits = () => assert.deepEqual([currentRequest("sign"), currentRequest("connect")], [null, null]);

test("a request is on screen until its answer comes, and the wallet can be opened as soon as there is something to open", async () => {
  const wallet = answer();
  let ready;
  let told = 0;
  const stop = watchRequest(() => (told += 1));
  const asked = ask({ kind: "sign", wallet: "Varial" }, (r) => ((ready = r), wallet.promise));
  assert.equal(currentRequest("sign").wallet, "Varial");
  assert.equal(currentRequest("connect"), null);
  assert.equal(isUp(currentRequest("sign")), false, "nobody can approve what hasn't reached the wallet");

  assert.equal(ready("freighterwallet://wc"), true);
  assert.equal(currentRequest("sign").open, "freighterwallet://wc");
  assert.ok(isUp(currentRequest("sign")));

  wallet.yes("signed");
  assert.equal(await asked, "signed");
  nothingWaits();
  assert.equal(told, 3);
  stop();
  assert.equal(ready("freighterwallet://wc"), false, "nobody waits for it anymore");
  nothingWaits();
});

test("an extension comes up by itself: there is nothing to open, and it can be approved at once", async () => {
  const wallet = answer();
  const asked = ask({ kind: "sign", wallet: "Rabet", extension: true }, () => wallet.promise);
  assert.equal(currentRequest("sign").open, null);
  assert.ok(isUp(currentRequest("sign")));
  wallet.yes(1);
  await asked;
  assert.equal(isUp(null), false);
});

test("a wallet that never answers can be given up", async () => {
  const asked = ask({ kind: "sign", wallet: "Rabet", extension: true }, () => new Promise(() => {}));
  currentRequest("sign").cancel();
  await assert.rejects(asked, { message: "Cancelled." });
  nothingWaits();
});

test("closing the sheet calls the request off", async () => {
  const closed = new AbortController();
  const asked = ask({ kind: "connect", wallet: "LOBSTR", signal: closed.signal }, () => new Promise(() => {}));
  closed.abort();
  await assert.rejects(asked, { message: "Cancelled." });
  nothingWaits();
});

test("a second request comes on top, and the first one is back once it ends", async () => {
  const [first, second] = [answer(), answer()];
  const asked = [ask({ kind: "sign", wallet: "Varial" }, () => first.promise), ask({ kind: "sign", wallet: "xBull" }, () => second.promise)];
  assert.equal(currentRequest("sign").wallet, "xBull");
  second.no(new Error("User rejected"));
  await assert.rejects(asked[1], { message: "You declined in xBull." });
  assert.equal(currentRequest("sign").wallet, "Varial");
  first.yes("signed");
  assert.equal(await asked[0], "signed");
  nothingWaits();
});

test("disconnecting gives up every signature that waits, and leaves a connection that is being made alone", async () => {
  const connecting = answer();
  const connect = ask({ kind: "connect", wallet: "Albedo" }, () => connecting.promise);
  const signatures = ["Varial", "xBull"].map((wallet) => ask({ kind: "sign", wallet }, () => new Promise(() => {})));
  cancelSignatures();
  for (const signature of signatures) await assert.rejects(signature, { message: "Cancelled." });
  assert.equal(currentRequest("sign"), null);
  assert.equal(currentRequest("connect").wallet, "Albedo");
  connecting.yes("G");
  assert.equal(await connect, "G");
  nothingWaits();
});

test("a web wallet's window opens at once, straight from the tap, and again from the button", async () => {
  const windows = [];
  const asked = askInWindow({ kind: "sign", wallet: "Albedo" }, () => {
    windows.push(answer());
    return windows.at(-1).promise;
  });
  assert.equal(windows.length, 1, "Safari blocks a window that opens later");
  currentRequest("sign").open();
  assert.equal(windows.length, 2);
  // The visitor closes the older one and approves in the newer one.
  windows[0].no(new Error("popup was closed"));
  await turn();
  assert.equal(currentRequest("sign").wallet, "Albedo");
  windows[1].yes("signed");
  assert.equal(await asked, "signed");
  nothingWaits();
});

test("a window the browser blocked isn't a no: the button is still there to open it", async () => {
  const windows = [];
  const asked = askInWindow({ kind: "connect", wallet: "GHOSTSIG" }, () => {
    windows.push(answer());
    return windows.at(-1).promise;
  });
  windows[0].no({ code: -1, message: "The popup was blocked", ext: "popup_blocked" });
  await turn();
  assert.ok(currentRequest("connect"));
  currentRequest("connect").open();
  windows[1].no({ code: -4, message: "The user rejected this request." });
  await assert.rejects(asked, { message: "You declined in GHOSTSIG." });
  nothingWaits();
});

test("a wallet's refusal reads as a sentence, whatever the wallet sends", () => {
  const cases = [
    [{ code: 5000, message: "User rejected." }, "You declined in Varial."],
    [{ code: -4, message: "Action request was rejected by the user." }, "You declined in Varial."],
    [{ code: 6000, message: "User disconnected." }, "Varial is no longer connected. Connect it again."],
    [{ message: "Proposal expired", code: 0 }, "Varial didn't answer in time. Please try again."],
    [{ code: -1, message: "no elements in sequence" }, "Varial's window was closed."],
    [new Error("Failed to publish custom payload, please try again."), "Couldn't reach Varial. Check your connection and try again."],
    [{ code: -3, message: "Varial is not connected" }, "Varial is not connected"],
    // Browsers that keep the site from storing anything: Chrome, then Safari and Firefox.
    [
      new Error("Failed to read the 'localStorage' property from 'Window': Access is denied for this document."),
      "This browser doesn't let sites store data, and Varial needs that. Allow it in the browser's settings, then try again.",
    ],
    [new Error("The operation is insecure."), "This browser doesn't let sites store data, and Varial needs that. Allow it in the browser's settings, then try again."],
  ];
  for (const [error, expected] of cases) {
    assert.equal(whyNot(error, "Varial"), expected);
    // The sheet may get it already put in words.
    assert.equal(whyNot(new Error(expected), "Varial"), expected);
  }
});
