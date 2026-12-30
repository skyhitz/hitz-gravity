// Connecting a wallet's phone app and signing with it (app/lib/wallet-app.ts), against a stand-in for
// WalletConnect's client: what the page opens, what it keeps while its visitor is in the app, and what happens
// when the phone drops the page or the visitor changes their mind.

import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { afterEach, beforeEach, mock, test } from "node:test";
import { currentRequest } from "../app/lib/wallet-request.ts";
import { PENDING_APP, PHONE_APPS } from "../app/lib/wallets.ts";

registerHooks({
  resolve(specifier, context, next) {
    return specifier === "@walletconnect/sign-client" ? { url: "test:walletconnect", shortCircuit: true } : next(specifier, context);
  },
  load(url, context, next) {
    if (url === "test:walletconnect") {
      return { format: "module", source: "export const SignClient = { init: (options) => globalThis.walletConnect.init(options) };", shortCircuit: true };
    }
    const loaded = next(url, context);
    if (!url.includes("/app/lib/wallet-app.ts")) return loaded;
    // As if the site had its Project ID.
    const source = String(loaded.source);
    const set = source.replace(/(PROJECT_ID: string = )"[^"]*"/, '$1"a-project"');
    assert.notEqual(set, source);
    return { ...loaded, source: set };
  },
});

const [VARIAL, LOBSTR] = PHONE_APPS;
const [ADDRESS, OTHER] = ["GAMAIN", "GATEST"];
const turns = async (n = 20) => {
  for (let i = 0; i < n; i++) await new Promise((resolve) => setImmediate(resolve));
};

/** WalletConnect's client and its relay, with the phone's apps at the other end. */
function walletConnect() {
  const handlers = new Map();
  const wc = {
    sessions: [],
    pairings: [{ topic: "ab12" }],
    /** Topics that were ended from here, and requests that were made. */
    ended: [],
    requests: [],
    transports: 0,
    /** Whether the relay takes a request. */
    reachable: true,
    emit: (name, event) => (handlers.get(name) ?? []).forEach((f) => f(event)),
    /** The visitor approves the connection in the app. */
    approve(accounts, topic = "new") {
      const session = { topic, pairingTopic: "ab12", expiry: Date.now() / 1000 + 7 * 86_400, namespaces: { stellar: { accounts } } };
      wc.sessions.push(session);
      wc.approval?.resolve(session);
      wc.emit("session_connect", { session });
    },
    init: async (options) => {
      wc.options = options;
      return wc.client;
    },
  };
  const remove = (topic) => (wc.sessions = wc.sessions.filter((s) => s.topic !== topic));
  wc.client = {
    session: { getAll: () => [...wc.sessions] },
    core: {
      relayer: { get connected() { return wc.reachable; }, restartTransport: async () => void (wc.transports += 1), transportOpen: async () => void (wc.transports += 1) },
      pairing: { getPairings: () => wc.pairings },
    },
    on: (name, f) => handlers.set(name, [...(handlers.get(name) ?? []), f]),
    off: (name, f) => handlers.set(name, (handlers.get(name) ?? []).filter((one) => one !== f)),
    connect: async () => {
      wc.approval = Promise.withResolvers();
      return { uri: "wc:ab12@2?relay-protocol=irn&symKey=cd", approval: () => wc.approval.promise };
    },
    disconnect: async ({ topic }) => {
      wc.ended.push(topic);
      remove(topic);
    },
    request({ topic, chainId, request }) {
      const answer = Promise.withResolvers();
      wc.requests.push({ topic, chainId, request, answer });
      queueMicrotask(() => {
        wc.emit("session_request_sent", { id: 17, topic, request });
        if (!wc.reachable) answer.reject(new Error("Failed to publish custom payload, please try again."));
      });
      return answer.promise;
    },
  };
  return wc;
}

let wc;
let opened;
let kept;
let shows;
let pages = 0;
/** The page is loaded afresh: nothing is left of it but what the browser stores. */
async function loadPage() {
  opened = [];
  shows = null;
  globalThis.window = { location: { origin: "https://skyhitz.io", set href(link) { opened.push(link); } } };
  globalThis.document = { visibilityState: "visible", addEventListener: (_, f) => (shows = f) };
  return import(`../app/lib/wallet-app.ts?page=${++pages}`);
}

beforeEach(() => {
  mock.timers.enable({ apis: ["setTimeout"] });
  globalThis.walletConnect = wc = walletConnect();
  kept = new Map();
  globalThis.localStorage = { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => void kept.set(k, String(v)), removeItem: (k) => void kept.delete(k) };
});
afterEach(() => {
  mock.timers.reset();
  assert.deepEqual([currentRequest("connect"), currentRequest("sign")], [null, null], "nothing stays on screen");
});

test("connecting opens the app and gives its address on Stellar's main network, whichever it lists first", async () => {
  const page = await loadPage();
  wc.sessions.push({ topic: "old", expiry: Date.now() / 1000 + 60, namespaces: { stellar: { accounts: [`stellar:pubnet:${OTHER}`] } } });
  const connected = page.connectApp(VARIAL, new AbortController().signal);
  await turns();
  assert.deepEqual(opened, ["freighterwallet://wc-redirect/wc?uri=wc%3Aab12%402%3Frelay-protocol%3Dirn%26symKey%3Dcd"]);
  assert.equal(currentRequest("connect").open, opened[0], "the same link is on the button, for a browser that didn't follow it");
  assert.equal(page.pendingApp(), VARIAL, "kept while the visitor is in the app");

  wc.approve([`stellar:testnet:${OTHER}`, `stellar:pubnet:${ADDRESS}`]);
  assert.equal(await connected, ADDRESS);
  assert.equal(page.pendingApp(), null);
  assert.deepEqual(wc.ended, ["old"], "one connection at a time");
  assert.equal(wc.options.telemetryEnabled, false);
  assert.equal(wc.options.metadata.url, "https://skyhitz.io");
});

test("an app on another network can't be connected, and is told so", async () => {
  const page = await loadPage();
  const connected = page.connectApp(LOBSTR, new AbortController().signal);
  await turns();
  wc.approve([`stellar:testnet:${OTHER}`]);
  await assert.rejects(connected, /no address on Stellar's main network/);
  assert.deepEqual(wc.ended, ["new"]);
});

test("an approval that comes after the visitor gave up connects nobody", async () => {
  const page = await loadPage();
  const sheet = new AbortController();
  const connected = page.connectApp(VARIAL, sheet.signal);
  await turns();
  sheet.abort();
  await assert.rejects(connected, { message: "Cancelled." });
  assert.equal(page.pendingApp(), null, "nor on the next load");
  wc.approve([`stellar:pubnet:${ADDRESS}`]);
  await turns();
  assert.deepEqual(wc.ended, ["new"]);
  assert.deepEqual(wc.sessions, []);
});

test("without a line to the relay it says so after 20 seconds, and opens no app", async () => {
  const page = await loadPage();
  wc.client.connect = () => new Promise(() => {});
  const connected = page.connectApp(VARIAL, new AbortController().signal);
  await turns();
  mock.timers.tick(20_000);
  await assert.rejects(connected, { message: "Couldn't reach Varial. Check your connection and try again." });
  assert.deepEqual(opened, []);
});

test("when the phone dropped the page, the next load takes the answer: one that is there already, or comes later", async () => {
  for (const early of [true, false]) {
    void (await loadPage()).connectApp(VARIAL, new AbortController().signal);
    await turns();
    currentRequest("connect").cancel = () => {}; // that page is gone
    const page = await loadPage();
    const left = currentRequest("connect");
    assert.equal(page.pendingApp(), VARIAL);
    if (early) wc.approve([`stellar:pubnet:${ADDRESS}`]);
    const resumed = page.resumeApp(new AbortController().signal);
    await turns();
    if (!early) wc.approve([`stellar:pubnet:${ADDRESS}`]);
    assert.equal(await resumed, ADDRESS);
    await turns();
    assert.equal(page.pendingApp(), null);
    assert.ok(left);
    wc.sessions = [];
  }
});

test("a late approval doesn't take over from an account that signed in meanwhile", async () => {
  kept.set(PENDING_APP, JSON.stringify({ app: VARIAL.id, pairing: "ab12", until: Date.now() + 60_000 }));
  const page = await loadPage();
  const other = new AbortController();
  const resumed = page.resumeApp(other.signal);
  await turns();
  other.abort();
  await assert.rejects(resumed);
  assert.equal(page.pendingApp(), null);
});

test("an attempt nobody answered in five minutes is forgotten", async () => {
  kept.set(PENDING_APP, JSON.stringify({ app: VARIAL.id, pairing: "ab12", until: Date.now() - 1 }));
  const page = await loadPage();
  assert.equal(page.pendingApp(), null);
  await assert.rejects(page.resumeApp(new AbortController().signal));
});

const connection = (address = ADDRESS, topic = "current") => ({ topic, expiry: Date.now() / 1000 + 600, namespaces: { stellar: { accounts: [`stellar:pubnet:${address}`] } } });

test("signing opens the app on the request, and gives back what it signed", async () => {
  const page = await loadPage();
  wc.sessions.push(connection());
  const [varial] = page.appModules(() => assert.fail("still connected"));
  const signed = varial.signTransaction("AAAA", { address: ADDRESS });
  await turns();
  assert.deepEqual(opened, ["freighterwallet://wc-redirect/wc?requestId=17&sessionTopic=current"]);
  assert.equal(currentRequest("sign").open, opened[0]);
  const [{ topic, chainId, request, answer }] = wc.requests;
  // Only a signature is asked for: the page sends the transaction itself.
  assert.deepEqual([topic, chainId, request], ["current", "stellar:pubnet", { method: "stellar_signXDR", params: { xdr: "AAAA" } }]);
  answer.resolve({ signedXDR: "BBBB" });
  assert.deepEqual(await signed, { signedTxXdr: "BBBB" });
});

test("a signature the relay never took says so, and the app isn't opened on nothing", async () => {
  const page = await loadPage();
  wc.sessions.push(connection());
  wc.reachable = false;
  const [varial] = page.appModules(() => {});
  await assert.rejects(varial.signTransaction("AAAA", { address: ADDRESS }), { message: "Couldn't reach Varial. Check your connection and try again." });
  assert.deepEqual(opened, []);
});

test("an app that isn't connected as this account anymore can't be asked, and its visitor is signed out", async () => {
  const page = await loadPage();
  wc.sessions.push(connection(OTHER), { ...connection(), expiry: Date.now() / 1000 - 1 });
  let ended = 0;
  const [varial] = page.appModules(() => (ended += 1));
  await assert.rejects(varial.signTransaction("AAAA", { address: ADDRESS }), { message: "Varial is no longer connected. Connect it again." });
  assert.equal(ended, 1);
  assert.deepEqual(wc.requests, []);
  assert.equal(await page.appConnected(ADDRESS), false);
  assert.equal(await page.appConnected(OTHER), true);
});

test("disconnecting in the app signs the visitor out, but not when it was an older connection", async () => {
  const page = await loadPage();
  let ended = 0;
  page.appModules(() => (ended += 1));
  await page.loadApps();
  wc.sessions = [connection()];
  wc.emit("session_delete", { topic: "older" });
  assert.equal(ended, 0);
  wc.sessions = [];
  wc.emit("session_delete", { topic: "current" });
  assert.equal(ended, 1);
});

test("leaving ends the connection and what it was made with, so the relay hears from this visitor no more", async () => {
  const page = await loadPage();
  page.leaveApps(); // nothing was loaded: nobody is contacted
  await page.loadApps();
  wc.sessions = [connection()];
  page.leaveApps();
  await turns();
  assert.deepEqual(wc.ended, ["current", "ab12"]);
});

test("back from the app the line to the relay is opened afresh, and only then", async () => {
  const page = await loadPage();
  await page.loadApps();
  shows();
  assert.equal(wc.transports, 0, "a visitor without an app never talks to the relay");
  wc.sessions = [connection()];
  shows();
  assert.equal(wc.transports, 1);
  document.visibilityState = "hidden";
  shows();
  assert.equal(wc.transports, 1);
});
