/**
 * wallet-app.ts: opens a wallet's phone app from the browser.
 *
 * On a phone a wallet is an app, and a page can't call into it the way it
 * calls a browser extension. WalletConnect carries the messages instead: a
 * link opens the app on the page's request, and the answer comes back through
 * WalletConnect's relay, encrypted end to end. A connection lasts 7 days.
 * Stellar Wallets Kit gets each app as one more wallet (appModules), so the
 * rest of the site signs with it as with any other.
 *
 * The app can't send its owner back here: they switch back by hand. By then
 * the phone may have cut the page's line to the relay, which catchUp() mends
 * when the page shows again, or dropped the page altogether, which
 * resumeApp() makes up for on the next load.
 */

import type { ModuleInterface, ModuleType } from "@creit.tech/stellar-wallets-kit";
import type { SignClient } from "@walletconnect/sign-client";
import { ask, currentRequest } from "./wallet-request.ts";
import { PHONE_APPS, WALLETS, isPhone, type PhoneApp } from "./wallets.ts";

/**
 * The site's Project ID at dashboard.walletconnect.com. Every visitor can read
 * it and it is no secret: the list of allowed domains in that dashboard keeps
 * other sites from using it. The relay turns away a site without one, so while
 * this is empty the apps aren't offered.
 */
export const PROJECT_ID: string = "";

/**
 * WalletConnect's relay, and the page that vouches to the app for which site
 * is asking (the library's own default). Both have to be in public/_headers,
 * or the browser blocks them (tests/site-files.test.mjs).
 */
export const RELAY_URL = "wss://relay.walletconnect.org";
export const VERIFY_URL = "https://verify.walletconnect.org";

/** Stellar's mainnet, as WalletConnect names it, and all this site ever asks of an app. */
const CHAIN = "stellar:pubnet";
const SIGN = "stellar_signXDR";

/** How long an app has to answer. WalletConnect's own limit. */
const ANSWER_MS = 5 * 60_000;
/** How long the relay has to take a new request. The library alone would keep trying for a minute. */
const RELAY_MS = 20_000;

type Client = InstanceType<typeof SignClient>;
type Session = ReturnType<Client["session"]["getAll"]>[number];

/** Whether this page can open the wallets' apps, which are on phones only. */
export function canOpenApps(): boolean {
  return PROJECT_ID !== "" && isPhone();
}

// ─── Links that open an app ──────────────────────────────────────────────────

/** Opens the app on a new connection. */
export function connectLink(app: PhoneApp, uri: string): string {
  return `${app.link}wc?uri=${encodeURIComponent(uri)}`;
}

/** Opens the app on a request that waits for it there. */
export function requestLink(app: PhoneApp, id: number, topic: string): string {
  return `${app.link}wc?requestId=${id}&sessionTopic=${topic}`;
}

// ─── The line to the relay ───────────────────────────────────────────────────

let client: Promise<Client> | null = null;
let onEnded = () => {};

/**
 * WalletConnect, downloaded and set up on first use. On its own this contacts
 * nobody, unless an app is connected already: the relay first hears of a
 * visitor when they choose an app.
 */
export function loadApps(): Promise<Client> {
  client ??= startClient().catch((err) => {
    client = null; // a failed download must not be remembered: the next call retries
    throw err;
  });
  return client;
}

async function startClient(): Promise<Client> {
  const { SignClient } = await import("@walletconnect/sign-client");
  const { origin } = window.location;
  const started = await SignClient.init({
    projectId: PROJECT_ID,
    relayUrl: RELAY_URL,
    telemetryEnabled: false,
    // What the app shows its owner. Varial refuses to sign unless the address
    // here is the one the request really comes from.
    metadata: { name: "Skyhitz", description: "HITZ on Stellar", url: origin, icons: [`${origin}/icon.png`] },
  });
  const ended = () => {
    if (!sessionOf(started)) onEnded(); // otherwise it was an older one, and the current one stands
  };
  started.on("session_delete", ended);
  started.on("session_expire", ended);
  document.addEventListener("visibilitychange", () => catchUp(started));
  return started;
}

/**
 * Fetches the answer that came while the visitor was in the app. The line has
 * to be opened afresh even if it looks fine: a phone cuts it without telling
 * the page.
 */
function catchUp({ core: { relayer } }: Client) {
  // A web wallet's request is opened by a call instead of a link, and has nothing to do with the relay.
  const waiting = typeof currentRequest()?.open === "string" || pendingApp();
  if (document.visibilityState !== "visible" || !waiting) return;
  (relayer.connected ? relayer.restartTransport() : relayer.transportOpen()).catch(() => {
    /* offline: the library tries again by itself */
  });
}

// ─── Connecting ──────────────────────────────────────────────────────────────

/** Opens an app to connect it, and gives the address its owner chose there. */
export function connectApp(app: PhoneApp, signal: AbortSignal): Promise<string> {
  const connect = async (ready: (link: string) => boolean) => {
    const started = await loadApps();
    const { uri = "", approval } = await inTime(
      started.connect({ optionalNamespaces: { stellar: { chains: [CHAIN], methods: [SIGN], events: [] } } })
    );
    const link = connectLink(app, uri);
    if (!ready(link)) throw new Error("Cancelled.");
    const pairing = uri.slice("wc:".length, uri.indexOf("@"));
    remember({ app: app.id, pairing, until: Date.now() + ANSWER_MS });
    try {
      window.location.href = link;
      return settle(started, await approval(), signal);
    } finally {
      if (pending()?.pairing === pairing) remember(null);
    }
  };
  return ask("connect", app.name, connect, signal);
}

function inTime<T>(work: Promise<T>): Promise<T> {
  const limit = new Promise<never>((_, reject) => {
    setTimeout(() => reject(new Error("The socket took too long.")), RELAY_MS);
  });
  return Promise.race([work, limit]);
}

/** Keeps a new connection and ends the ones before it, or ends the new one when nobody waits for it anymore. */
function settle(started: Client, session: Session, signal: AbortSignal): string {
  const address = addressOf(session);
  if (signal.aborted || !address) {
    end(started, session.topic);
    throw new Error("The app shared no address.");
  }
  for (const { topic } of started.session.getAll()) {
    if (topic !== session.topic) end(started, topic);
  }
  return address;
}

function end(started: Client, topic: string) {
  started.disconnect({ topic, reason: { code: 6000, message: "User disconnected." } }).catch(() => {
    /* offline: the app keeps showing it until it expires */
  });
}

/** "stellar:pubnet:G…" */
function addressOf(session: Session): string | undefined {
  return session.namespaces.stellar?.accounts[0]?.split(":")[2];
}

/** The newest live connection, to this address if one is given. */
function sessionOf(started: Client, address?: string): Session | undefined {
  return started.session
    .getAll()
    .filter((session) => session.expiry * 1000 > Date.now() && (!address || addressOf(session) === address))
    .sort((a, b) => b.expiry - a.expiry)[0];
}

/** Whether the app this address came from is still connected. */
export async function appConnected(address: string): Promise<boolean> {
  return !!sessionOf(await loadApps(), address);
}

/** Ends the connection: the visitor disconnected, or connected another wallet. */
export function leaveApps(): void {
  client?.then((started) => started.session.getAll().forEach(({ topic }) => end(started, topic))).catch(() => {});
}

// ─── When the page was dropped meanwhile ─────────────────────────────────────

/** What is kept in localStorage while an app is open to connect. */
interface Pending {
  app: string;
  /** WalletConnect's name for this attempt. The connection that comes of it carries it too. */
  pairing: string;
  until: number;
}

const PENDING_KEY = "skyhitz-connecting-app";

function remember(attempt: Pending | null) {
  try {
    if (attempt) localStorage.setItem(PENDING_KEY, JSON.stringify(attempt));
    else localStorage.removeItem(PENDING_KEY);
  } catch {
    // Storage is blocked: a dropped page then starts over.
  }
}

function pending(): Pending | null {
  try {
    const attempt: Pending | null = JSON.parse(localStorage.getItem(PENDING_KEY) ?? "null");
    return attempt && attempt.until > Date.now() ? attempt : null;
  } catch {
    return null;
  }
}

/** The app that was open to connect when the page was dropped, while its answer can still come. */
export function pendingApp(): PhoneApp | null {
  const id = pending()?.app;
  return PHONE_APPS.find((app) => app.id === id) ?? null;
}

/** Waits for that app's answer, which may be at the relay already. */
export async function resumeApp(signal: AbortSignal): Promise<string> {
  const attempt = pending();
  if (!attempt) throw new Error("No app was open.");
  const started = await loadApps();
  const session = await new Promise<Session>((resolve, reject) => {
    const look = () => {
      const found = started.session.getAll().find((s) => s.pairingTopic === attempt.pairing);
      if (found) stop(() => resolve(found));
    };
    const giveUp = () => stop(() => reject(new Error("The app didn't answer.")));
    const stop = (settleWith: () => void) => {
      clearTimeout(timer);
      signal.removeEventListener("abort", giveUp);
      started.off("session_connect", look);
      settleWith();
    };
    const timer = setTimeout(giveUp, attempt.until - Date.now());
    signal.addEventListener("abort", giveUp);
    started.on("session_connect", look);
    look();
  });
  remember(null);
  return settle(started, session, signal);
}

// ─── The apps, as wallets in the kit ─────────────────────────────────────────

/** Opens an app to sign a transaction. */
function signInApp(app: PhoneApp, xdr: string, address?: string): Promise<{ signedTxXdr: string }> {
  return ask("sign", app.name, async (ready) => {
    const started = await loadApps();
    const session = sessionOf(started, address);
    if (!session) {
      onEnded();
      throw new Error(`${app.name} is no longer connected. Connect it again.`);
    }
    const request = { method: SIGN, params: { xdr } };
    // Comes when the relay has the request, and also when it couldn't be sent.
    // Then there is nothing in the app to see, and request() below fails.
    const sent = (event: { id: number; topic: string; request: unknown }) => {
      if (event.request !== request || !started.core.relayer.connected) return;
      const link = requestLink(app, event.id, event.topic);
      if (ready(link)) window.location.href = link;
    };
    started.on("session_request_sent", sent);
    try {
      const { signedXDR } = await started.request<{ signedXDR: string }>({ topic: session.topic, chainId: CHAIN, request });
      return { signedTxXdr: signedXDR };
    } finally {
      started.off("session_request_sent", sent);
    }
  });
}

/** `ended` is called when a connection ends on the app's side. */
export function appModules(ended: () => void): ModuleInterface[] {
  onEnded = ended;
  if (!PROJECT_ID) return [];
  const unused = () => Promise.reject(new Error("This site only asks an app to sign transactions."));
  return WALLETS.flatMap(({ app, url, icon }) => {
    if (!app) return [];
    return {
      moduleType: "BRIDGE_WALLET" as ModuleType,
      productId: app.id,
      productName: app.name,
      productUrl: url,
      productIcon: `/wallets/${icon}`,
      isAvailable: async () => true,
      getAddress: async () => ({ address: await connectApp(app, new AbortController().signal) }),
      signTransaction: (xdr, opts) => signInApp(app, xdr, opts?.address),
      signAuthEntry: unused,
      signMessage: unused,
      getNetwork: unused,
      disconnect: async () => leaveApps(),
    };
  });
}
