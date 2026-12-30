/**
 * wallets.ts: the wallets the sign-in sheet lists, their order, and how each
 * one is reached from the browser the visitor is in.
 *
 * Stellar Wallets Kit does the talking to a wallet (contexts/WalletContext.tsx).
 * The list is written down here instead of read from the kit so that it is on
 * screen the moment the sheet opens, while the kit is still downloading.
 * tests/wallets.test.mjs compares the two: a kit update that adds, renames or
 * drops a wallet fails there until this list follows.
 */

/** A wallet's phone app, which a page can open with a link (lib/wallet-app.ts). */
export interface PhoneApp {
  /** Its id in the kit. The wallet's own id there stands for its browser extension. */
  id: string;
  name: string;
  /** What the links that open it start with, as the wallet registered it with WalletConnect. */
  link: string;
}

export interface Wallet {
  /** The kit's id for it. */
  id: string;
  name: string;
  /** Where to get it. */
  url: string;
  /** Its logo, in public/wallets/. */
  icon: string;
  /**
   * The words beside a wallet that works in any browser: it is a page of its
   * own, opened beside this one. A wallet without them has to be in the
   * browser already, as an extension or because the page is open in the
   * wallet's own browser.
   */
  web?: string;
  app?: PhoneApp;
}

export const WALLETS: readonly Wallet[] = [
  {
    id: "varial",
    name: "Varial",
    url: "https://varialwallet.com",
    icon: "varial.png",
    // Formerly Freighter, and the app kept that name in its links. It ignores
    // one that doesn't start with exactly this: the app opens and nothing
    // happens, with no error anywhere.
    app: { id: "varial_app", name: "Varial", link: "freighterwallet://wc-redirect/" },
  },
  {
    id: "lobstr",
    name: "LOBSTR",
    url: "https://lobstr.co",
    icon: "lobstr.png",
    app: { id: "lobstr_app", name: "LOBSTR", link: "lobstr://" },
  },
  { id: "albedo", name: "Albedo", url: "https://albedo.link/", icon: "albedo.png", web: "Web wallet" },
  { id: "xbull", name: "xBull", url: "https://xbull.app", icon: "xbull.png", web: "Web wallet" },
  // Its own page: "GHOSTSIG is beta software. It has not been audited. Use it at your own risk."
  { id: "ghostsig", name: "GHOSTSIG", url: "https://ghostsig.dev", icon: "ghostsig.svg", web: "Beta, not audited" },
  { id: "hana", name: "Hana Wallet", url: "https://hanawallet.io/", icon: "hana.png" },
  { id: "rabet", name: "Rabet", url: "https://rabet.io/", icon: "rabet.png" },
  { id: "metamask", name: "MetaMask", url: "https://metamask.io", icon: "metamask.svg" },
  { id: "onekey", name: "OneKey Wallet", url: "https://onekey.so/", icon: "onekey.png" },
  { id: "BitgetWallet", name: "Bitget Wallet", url: "https://web3.bitget.com", icon: "bitget.png" },
  { id: "klever", name: "Klever Wallet", url: "https://klever.io/", icon: "klever.png" },
  { id: "scopuly", name: "Scopuly", url: "https://extension.scopuly.com/", icon: "scopuly.png" },
  { id: "dcent", name: "D'CENT Wallet", url: "https://dcentwallet.com", icon: "dcent.svg" },
  { id: "fordefi", name: "Fordefi", url: "https://www.fordefi.com", icon: "fordefi.png" },
  { id: "cactuslink", name: "Cactus Link", url: "https://www.mycactus.com", icon: "cactuslink.png" },
];

export const PHONE_APPS: readonly PhoneApp[] = WALLETS.flatMap((w) => (w.app ? [w.app] : []));

// ─── What the sheet shows ────────────────────────────────────────────────────

export interface WalletRow {
  wallet: Wallet;
  /** The kit id a tap connects. Null when it can't work here: the row links to the wallet's site. */
  connect: string | null;
  /** The few words beside the name. */
  note: string;
}

export interface Surroundings {
  /** The page can open the wallets' phone apps. */
  apps: boolean;
  /** A phone or a tablet, where a browser has no extensions to install. */
  phone: boolean;
  /** Kit ids of the wallets found in this browser. Null until the kit has looked. */
  found: ReadonlySet<string> | null;
  /** Kit ids by last use, newest first. */
  recent: readonly string[];
}

/** The rows to show at once, and the ones behind "More wallets". */
export function walletRows({ apps, phone, found, recent }: Surroundings): { main: WalletRow[]; more: WalletRow[] } {
  const rows = WALLETS.map((wallet): WalletRow => {
    if (found?.has(wallet.id) && !wallet.web) return { wallet, connect: wallet.id, note: "Detected" };
    if (wallet.app && apps) return { wallet, connect: wallet.app.id, note: "Opens the app" };
    if (wallet.web) return { wallet, connect: wallet.id, note: wallet.web };
    // Until the kit has looked, a tap tries: the wallet may well be there.
    if (!found) return { wallet, connect: wallet.id, note: "" };
    // Varial and LOBSTR, on a phone where the page can't open their apps: in the apps' own browsers it can't either.
    if (phone && wallet.app) return { wallet, connect: null, note: "On a computer" };
    return { wallet, connect: null, note: phone ? "Get" : "Install" };
  });

  /** 0 for the wallet used last, then 1, 2, and so on; the same high number for those never used here. */
  const lastUse = ({ wallet }: WalletRow) => {
    const at = recent.findIndex((id) => id === wallet.id || id === wallet.app?.id);
    return at < 0 ? recent.length : at;
  };

  // At once: the wallets that work here, the ones used here before and, on a
  // computer, Varial and LOBSTR to install. The wallets used before lead. Past
  // them the order never changes: a wallet the kit reports later comes in below
  // the ones that are up already.
  const main = rows
    .filter((row) => (row.connect && row.note) || lastUse(row) < recent.length || (!phone && row.wallet.app))
    .sort((a, b) => lastUse(a) - lastUse(b));
  const more = rows.filter((row) => !main.includes(row));
  return { main, more };
}

/**
 * Whether this is a phone or a tablet: the devices where a wallet is an app
 * and not a browser extension. An iPad says it is a Mac, and gives itself
 * away by its touch screen.
 */
export function isPhone(nav: { userAgent: string; maxTouchPoints: number } = navigator): boolean {
  return /Android|iPhone|iPad|iPod/i.test(nav.userAgent) || (/Macintosh/.test(nav.userAgent) && nav.maxTouchPoints > 1);
}

// ─── What the kit remembers between visits ───────────────────────────────────

/** The kit's own localStorage keys (its LocalStorageKeys), needed before it is loaded. */
const STORED = {
  address: "@StellarWalletsKit/activeAddress",
  wallet: "@StellarWalletsKit/selectedModuleId",
  recent: "@StellarWalletsKit/usedWalletsIds",
};

/** Reading storage throws where a browser blocks it, and then nothing was stored either. */
function stored(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

/**
 * Whether a wallet was connected when the visitor left. The kit restores a
 * session from the address and nothing else, so without one the kit isn't
 * downloaded until the visitor asks to connect.
 */
export function hasStoredWallet(): boolean {
  return !!stored(STORED.address);
}

/** Kit ids of the wallets used here, newest first. */
export function recentWallets(): string[] {
  try {
    const ids: unknown = JSON.parse(stored(STORED.recent) ?? "[]");
    return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string") : [];
  } catch {
    return [];
  }
}

/** Where lib/wallet-app.ts keeps the app that is open to connect, in case the phone drops the page meanwhile. */
export const PENDING_APP = "skyhitz-connecting-app";

/** Signs the wallet out before the next load: its owner signed in by email instead. */
export function forgetWallet(): void {
  try {
    localStorage.removeItem(STORED.address);
    localStorage.removeItem(PENDING_APP);
  } catch {
    // Storage is blocked: nothing was stored.
  }
}

/**
 * Freighter became Varial, and kit 2.8 changed its id along with the name
 * without changing what it had stored. A returning Freighter user would still
 * look connected, and every signature would fail with "Please set the wallet
 * first". Must run before the kit loads: it reads storage as it loads.
 */
export function renameStoredFreighter(): void {
  try {
    if (stored(STORED.wallet) === "freighter") localStorage.setItem(STORED.wallet, "varial");
    const recent = recentWallets();
    if (recent.includes("freighter")) {
      const renamed = recent.map((id) => (id === "freighter" ? "varial" : id));
      localStorage.setItem(STORED.recent, JSON.stringify([...new Set(renamed)]));
    }
  } catch {
    // Storage is blocked: there is nothing to rename.
  }
}
