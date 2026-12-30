// The sign-in sheet's wallet list (app/lib/wallets.ts): that it matches what
// Stellar Wallets Kit supports, what it shows in each kind of browser, and
// that a Freighter user from before the rename to Varial stays connected.

import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { connectLink, requestLink } from "../app/lib/wallet-app.ts";
import {
  PENDING_APP,
  PHONE_APPS,
  WALLETS,
  forgetWallet,
  hasStoredWallet,
  isPhone,
  recentWallets,
  renameStoredFreighter,
  walletRows,
} from "../app/lib/wallets.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const kitFile = (path) => readFileSync(join(root, "node_modules/@creit.tech/stellar-wallets-kit/esm", path), "utf8");

/** What the kit is made of, read as text: loading it takes a browser. */
function kitWallets() {
  const list = kitFile("sdk/modules/utils.js");
  const [, body] = /function defaultModules[\s\S]*?const modules = \[([\s\S]*?)\]/.exec(list);
  return [...body.matchAll(/new (\w+)\(/g)].map(([, name]) => {
    const [, path] = new RegExp(`import \\{ ${name} \\} from "\\./([^"]+)"`).exec(list);
    return kitFile(`sdk/modules/${path}`);
  });
}

const surroundings = { apps: false, phone: false, found: null, recent: [] };
const ids = (rows) => rows.map((row) => row.wallet.id);
const rowOf = ({ main, more }, id) => [...main, ...more].find((row) => row.wallet.id === id);

/** localStorage as the kit left it. */
function store(entries) {
  const map = new Map(Object.entries(entries));
  globalThis.localStorage = {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => void map.set(key, String(value)),
    removeItem: (key) => void map.delete(key),
  };
  return map;
}

test("the sheet lists every wallet the kit supports without extra set-up, by the kit's id", () => {
  const sources = kitWallets();
  assert.ok(sources.length >= 15, `only ${sources.length} wallets found in the kit`);
  // MetaMask's module is a package of its own, and its id is written there.
  const kitIds = sources.map((source) =>
    source.includes("@metamask/connect-stellar") ? "metamask" : /export const \w+_ID = "([^"]+)"/.exec(source)?.[1]
  );
  assert.deepEqual(kitIds.toSorted(), WALLETS.map((wallet) => wallet.id).toSorted());
});

test("a wallet has the name the kit gives it, its own logo and a site to get it from", () => {
  const sources = kitWallets();
  for (const { id, name, url, icon } of WALLETS) {
    const source = sources.find((text) => text.includes(`_ID = "${id}"`));
    if (source) {
      assert.ok(source.includes(`"${name}"`), `the kit has another name for ${id}`);
      assert.ok(source.includes(`"${url}"`), `the kit has another site for ${id}`);
    }
    assert.ok(url.startsWith("https://"), url);
    assert.ok(existsSync(join(root, "public/wallets", icon)), `${icon} is missing from public/wallets`);
  }
});

test("on a phone, the apps and the wallets with a page of their own come first", () => {
  const rows = walletRows({ ...surroundings, phone: true, apps: true });
  assert.deepEqual(ids(rows.main), ["varial", "lobstr", "albedo", "xbull", "ghostsig"]);
  assert.equal(rowOf(rows, "varial").connect, "varial_app");
  assert.equal(rowOf(rows, "lobstr").connect, "lobstr_app");
  assert.equal(rows.main.length + rows.more.length, WALLETS.length);
});

test("on a phone that can't open the apps, only wallets that work there come first", () => {
  const rows = walletRows({ ...surroundings, phone: true, found: new Set() });
  assert.deepEqual(ids(rows.main), ["albedo", "xbull", "ghostsig"]);
  // Getting the app there wouldn't help: the page can't open it.
  assert.deepEqual([rowOf(rows, "varial").connect, rowOf(rows, "varial").note], [null, "On a computer"]);
  assert.deepEqual([rowOf(rows, "hana").connect, rowOf(rows, "hana").note], [null, "Get"]);
});

test("a wallet that calls itself beta software is never offered without those words, nor ahead of the others", () => {
  for (const [phone, apps] of [[true, true], [true, false], [false, false]]) {
    const { main } = walletRows({ ...surroundings, phone, apps, found: new Set(["ghostsig"]) });
    assert.equal(main.at(-1).wallet.id, "ghostsig");
    assert.equal(main.at(-1).note, "Beta, not audited");
  }
});

test("in a wallet's own browser, that wallet connects directly", () => {
  const rows = walletRows({ ...surroundings, phone: true, apps: true, found: new Set(["lobstr", "klever"]) });
  assert.equal(rowOf(rows, "lobstr").connect, "lobstr");
  assert.ok(ids(rows.main).includes("klever"));
});

test("on a computer, extensions found come first and Varial and LOBSTR show either way", () => {
  const rows = walletRows({ ...surroundings, found: new Set(["rabet", "varial"]) });
  assert.deepEqual(ids(rows.main), ["varial", "lobstr", "albedo", "xbull", "ghostsig", "rabet"]);
  assert.deepEqual([rowOf(rows, "varial").connect, rowOf(rows, "varial").note], ["varial", "Detected"]);
  assert.deepEqual([rowOf(rows, "lobstr").connect, rowOf(rows, "lobstr").note], [null, "Install"]);
});

test("until the kit has looked, any wallet can be tried, and looking moves none that was on screen", () => {
  for (const phone of [true, false]) {
    const before = walletRows({ ...surroundings, phone, apps: phone });
    assert.ok([...before.main, ...before.more].every((row) => row.connect));
    const after = walletRows({ ...surroundings, phone, apps: phone, found: new Set(["hana", "scopuly"]) });
    assert.deepEqual(ids(after.main).slice(0, before.main.length), ids(before.main));
  }
});

test("a wallet used here before leads, by its extension or its app", () => {
  const rows = walletRows({ ...surroundings, phone: true, apps: true, recent: ["albedo", "lobstr_app"] });
  assert.deepEqual(ids(rows.main), ["albedo", "lobstr", "varial", "xbull", "ghostsig"]);
});

test("a stored Freighter session goes on as Varial, and nothing else changes", () => {
  const stored = store({
    "@StellarWalletsKit/activeAddress": "GABC",
    "@StellarWalletsKit/selectedModuleId": "freighter",
    "@StellarWalletsKit/usedWalletsIds": '["freighter","albedo","varial"]',
  });
  renameStoredFreighter();
  assert.equal(stored.get("@StellarWalletsKit/selectedModuleId"), "varial");
  assert.deepEqual(recentWallets(), ["varial", "albedo"]);
  assert.ok(hasStoredWallet());

  const other = store({ "@StellarWalletsKit/selectedModuleId": "xbull", "@StellarWalletsKit/usedWalletsIds": "nonsense" });
  renameStoredFreighter();
  assert.equal(other.get("@StellarWalletsKit/selectedModuleId"), "xbull");
  assert.deepEqual(recentWallets(), []);
  assert.equal(hasStoredWallet(), false);
});

test("signing in by email leaves no wallet that would take over on the next load", () => {
  const stored = store({
    "@StellarWalletsKit/activeAddress": "GABC",
    "@StellarWalletsKit/selectedModuleId": "albedo",
    "@StellarWalletsKit/usedWalletsIds": '["albedo"]',
    [PENDING_APP]: '{"app":"varial_app","pairing":"ab12","until":9999999999999}',
  });
  forgetWallet();
  assert.equal(hasStoredWallet(), false);
  assert.equal(stored.has(PENDING_APP), false);
  assert.deepEqual(recentWallets(), ["albedo"], "it still leads the list");
});

test("the names of the kit's stored values are still the ones read here", () => {
  const keys = kitFile("types/storage.js");
  for (const key of ["activeAddress", "selectedModuleId", "usedWalletsIds"]) {
    assert.ok(keys.includes(`@StellarWalletsKit/${key}`), `${key} moved: returning visitors would look signed out`);
  }
});

test("phones and tablets are told from computers, an iPad that says it is a Mac included", () => {
  const nav = (userAgent, maxTouchPoints = 0) => ({ userAgent, maxTouchPoints });
  assert.ok(isPhone(nav("Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15", 5)));
  assert.ok(isPhone(nav("Mozilla/5.0 (Linux; Android 16; Pixel 9) AppleWebKit/537.36", 5)));
  assert.ok(isPhone(nav("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15", 5)));
  assert.equal(isPhone(nav("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15")), false);
  assert.equal(isPhone(nav("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36", 10)), false);
});

test("the links that open an app are the ones it listens for", () => {
  const [varial, lobstr] = PHONE_APPS;
  assert.equal(
    connectLink(varial, "wc:ab12@2?relay-protocol=irn&symKey=cd"),
    "freighterwallet://wc-redirect/wc?uri=wc%3Aab12%402%3Frelay-protocol%3Dirn%26symKey%3Dcd"
  );
  assert.equal(requestLink(varial, 17, "ab12"), "freighterwallet://wc-redirect/wc?requestId=17&sessionTopic=ab12");
  assert.equal(connectLink(lobstr, "wc:ab12@2"), "lobstr://wc?uri=wc%3Aab12%402");
});
