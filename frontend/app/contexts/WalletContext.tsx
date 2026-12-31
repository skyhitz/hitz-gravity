"use client";

/**
 * WalletContext — unified auth surface for wallet + email users.
 *
 * The UI doesn't care *how* a user is connected. It just needs to know:
 *   - Are we connected?    → `publicKey !== null`
 *   - How?                 → `connectionType` ("wallet" | "email" | null)
 *   - Do a signed action   → `callContract(contractId, method, args)`
 *
 * Two concrete paths live behind `callContract`:
 *
 *   Wallet path:  build tx locally → simulate → assembleTransaction →
 *                 sign via Stellar Wallets Kit. On a phone the wallet can be
 *                 its own app (lib/wallet-app.ts).
 *
 *   Email path:   POST {contractId, method, argsXdr[]} to
 *                 /api/gateway/sign. The Worker derives the user's key from
 *                 the session cookie, inner-signs, and wraps it in a
 *                 FeeBumpTransaction signed by the sponsor.
 *                 The user's derived account is created on its first call
 *                 that can succeed, sponsored and with a zero balance
 *                 (transparent to the UI). Only transfers of HITZ, XLM and
 *                 USDC and vault swaps go through.
 *
 * Either way the page sends the signed transaction and follows it to its end
 * (sendSigned in lib/stellar.ts).
 *
 * One account at a time: connecting a wallet signs the email account out, and
 * the other way round (app/auth/verify/page.tsx).
 *
 * The sign() export is kept for legacy scenario components that still hand
 * XDR to the wallet directly. New code should use callContract().
 */

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
// Types only: the SDK itself is loaded on demand (lib/sdk.ts), and the kit further down.
import type { ModuleInterface } from "@creit.tech/stellar-wallets-kit";
import type * as StellarSdk from "@stellar/stellar-sdk";
import * as gateway from "../lib/gateway";
import { callSigned, checkSigned, sendSigned, type Progress } from "../lib/stellar";
import { logout as leaveTerminal } from "../lib/terminal";
import { resumeTransactions } from "../lib/transactions";
import { unsent, type TxResult } from "../lib/tx-errors";
import { appConnected, appModules, canOpenApps, connectApp, leaveApps, loadApps, pendingApp, resumeApp } from "../lib/wallet-app";
import { ask, askInWindow, cancelSignatures } from "../lib/wallet-request";
import { PHONE_APPS, WALLETS, hasStoredWallet, renameStoredFreighter } from "../lib/wallets";
import WalletNotice from "../components/WalletNotice";

// ─── Types ────────────────────────────────────────────────────────────────────

export type ConnectionType = "wallet" | "email" | null;

interface WalletContextValue {
  publicKey: string | null;
  email: string | null;
  connectionType: ConnectionType;
  /** Finishing a connection that a dropped page left open. The sign-in sheet keeps its own state. */
  connecting: boolean;
  /**
   * Loads what connecting a wallet takes, while the visitor reads the sheet,
   * and gives the kit ids of the wallets found in this browser.
   */
  prepareWallets: () => Promise<ReadonlySet<string>>;
  /**
   * Connects the wallet with this kit id (lib/wallets.ts). Rejects when the
   * wallet refuses or fails; false when `signal` called it off, or a later
   * attempt took its place.
   */
  connectWallet: (id: string, signal: AbortSignal) => Promise<boolean>;
  /** Send magic-link email. Returns `{ok, error?}` so the modal can render state. */
  connectEmail: (email: string) => Promise<{ ok: boolean; error?: string }>;
  /** Signs out of everything: the wallet, the email account and the Terminal. */
  disconnect: () => Promise<void>;
  /** From disconnecting until the server has ended the sign-ins too. */
  signingOut: boolean;
  /** Legacy — wallet-mode XDR signer; throws for email sessions. */
  sign: (xdr: string, networkPassphrase: string) => Promise<string>;
  /**
   * Unified contract-call primitive. Routes to wallet or gateway path.
   * Never rejects: whatever goes wrong is in the result, in words. A card
   * runs it with useTransaction (lib/useTransaction.ts), which keeps track of
   * it when the card or the page is gone.
   */
  callContract: (
    contractId: string,
    method: string,
    args: StellarSdk.xdr.ScVal[],
    report?: (progress: Progress) => void
  ) => Promise<TxResult>;
}

// ─── Context ──────────────────────────────────────────────────────────────────

const WalletContext = createContext<WalletContextValue | null>(null);

// ─── Stellar Wallets Kit, loaded on demand ───────────────────────────────────
//
// The kit uses @preact/signals whose effects fire synchronously at module-eval
// time. A top-level import would mutate <html> CSS vars before React hydrates,
// causing a server/client attribute mismatch. Dynamic import() defers the
// entire module until after mount so the DOM is already owned by React. It
// also keeps a few hundred KB from visitors who never connect a wallet.

type Kit = Awaited<ReturnType<typeof startKit>>;

/** Set once the kit has loaded, for code that can't wait for a promise. */
let kitReady: Kit | null = null;
let kitLoading: Promise<Kit> | null = null;

async function startKit() {
  const [{ StellarWalletsKit, KitEventType, Networks }, state, { defaultModules }] = await Promise.all([
    import("@creit.tech/stellar-wallets-kit"),
    import("@creit.tech/stellar-wallets-kit/state"),
    import("@creit.tech/stellar-wallets-kit/modules/utils"),
  ]);
  const isApp = () => PHONE_APPS.some((app) => app.id === state.selectedModuleId.value);
  const apps = appModules(() => {
    if (isApp()) StellarWalletsKit.disconnect();
  });
  const modules = [...defaultModules(), ...apps];
  // Every signature the site asks for goes through here: it can be given up while the wallet
  // stays silent, and what comes back is checked. The apps ask by themselves (lib/wallet-app.ts).
  for (const wallet of modules) {
    const sign = wallet.signTransaction.bind(wallet);
    wallet.signTransaction = async (xdr, opts) => {
      const answer = await (apps.includes(wallet) ? sign(xdr, opts) : askWallet(wallet, "sign", () => sign(xdr, opts)));
      await checkSigned(xdr, answer.signedTxXdr);
      return answer;
    };
  }
  StellarWalletsKit.init({ modules, network: Networks.PUBLIC });
  return { StellarWalletsKit, KitEventType, state, modules, isApp };
}

/** Asks a web wallet or an extension, with the request on screen until it answers. */
function askWallet<T>(
  { productId, productName }: ModuleInterface,
  kind: "connect" | "sign",
  call: () => Promise<T>,
  signal?: AbortSignal
): Promise<T> {
  const inWindow = WALLETS.some(({ id, web }) => web && id === productId);
  return inWindow
    ? askInWindow({ kind, wallet: productName, signal }, call)
    : ask({ kind, wallet: productName, extension: true, signal }, call);
}

/** The kit is a singleton, set up once per page however often the provider mounts. */
function loadKit(): Promise<Kit> {
  kitLoading ??= startKit().then(
    (kit) => (kitReady = kit),
    (err) => {
      kitLoading = null; // a failed download must not be remembered: the next call retries
      throw err;
    }
  );
  return kitLoading;
}

// ─── Provider ─────────────────────────────────────────────────────────────────

export function WalletProvider({ children }: { children: ReactNode }) {
  const [publicKey, setPublicKey] = useState<string | null>(null);
  const [email, setEmail] = useState<string | null>(null);
  const [connectionType, setConnectionType] = useState<ConnectionType>(null);
  const [connecting, setConnecting] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  // Detaches this provider's listeners from the kit; null until they are attached.
  const detachKit = useRef<(() => void) | null>(null);
  const mounted = useRef(false);
  // Calls off the last attempt to connect: a later one, or disconnecting, takes its place.
  const attempt = useRef<AbortController | null>(null);

  /**
   * The kit, loaded, initialized and wired to this provider's state. Called
   * on mount when there is a wallet session to restore, and otherwise the
   * first time the visitor does something that needs a wallet.
   */
  const attachKit = useCallback(async () => {
    const kit = await loadKit();
    if (mounted.current && !detachKit.current) {
      const { StellarWalletsKit, KitEventType } = kit;
      // Fires at once with the session the kit had stored, and then on every change.
      const offState = StellarWalletsKit.on(KitEventType.STATE_UPDATED, (e) => {
        if (e.payload.address) {
          setPublicKey(e.payload.address);
          setEmail(null);
          setConnectionType("wallet");
        } else {
          // Only drop wallet state if we were in wallet mode. Use the
          // functional setter so we read the latest mode, not a stale
          // capture from effect-mount.
          setConnectionType((cur) => {
            if (cur === "wallet") {
              setPublicKey(null);
              return null;
            }
            return cur;
          });
        }
      });
      const offDisconnect = StellarWalletsKit.on(KitEventType.DISCONNECT, () => {
        // Only drop if we were in wallet mode — email session is unaffected.
        setConnectionType((cur) => {
          if (cur === "wallet") {
            setPublicKey(null);
            return null;
          }
          return cur;
        });
      });
      detachKit.current = () => {
        offState();
        offDisconnect();
      };
    }
    return kit;
  }, []);

  /**
   * One attempt to connect the wallet with this kit id. `answer` asks it for
   * its address. Once the kit has loaded nothing waits before that call: a web
   * wallet opens a window, which Safari allows only straight from a tap.
   */
  const connect = useCallback(
    async (id: string, answer: (kit: Kit, signal: AbortSignal) => Promise<string>, calledOff?: AbortSignal): Promise<boolean> => {
      attempt.current?.abort();
      const current = (attempt.current = new AbortController());
      const { signal } = current;
      calledOff?.addEventListener("abort", () => current.abort());
      try {
        const kit = kitReady ?? (await attachKit());
        // Tapped again, or another wallet, while the kit was downloading: only the last one is asked.
        if (signal.aborted) return false;
        const address = await answer(kit, signal);
        if (signal.aborted) return false;
        if (!address) throw new Error("The wallet shared no address.");
        // Both change together, and only now: until this wallet has answered,
        // the account in use before it still signs. From here on it doesn't:
        // an email session left open would be back on the next load.
        cancelSignatures();
        void gateway.logout();
        kit.state.selectedModuleId.value = id;
        kit.state.activeAddress.value = address;
        if (!kit.isApp()) leaveApps();
        setPublicKey(address);
        setEmail(null);
        setConnectionType("wallet");
        return true;
      } catch (err) {
        if (signal.aborted) return false;
        throw err;
      }
    },
    [attachKit]
  );

  // ── Init: runs once after hydration, client-only ──────────────────────────
  // Independent restores:
  //   (a) wallet session: from the kit's persisted storage
  //   (b) email session: from our HttpOnly cookie, read via /api/auth/session
  //   (c) a connection half made: a phone may drop the page while its owner is
  //       in the wallet's app approving it
  useEffect(() => {
    let cancelled = false;
    mounted.current = true;
    renameStoredFreighter();
    resumeTransactions();

    // (b) Email session — one fetch on mount.
    gateway.me().then((res) => {
      if (cancelled || !res.ok) return;
      // A wallet took its place and signing out didn't get through at the time.
      if (hasStoredWallet()) return void gateway.logout();
      setPublicKey(res.data.publicKey);
      setEmail(res.data.email);
      setConnectionType("email");
    });

    // (a) Wallet restore, only when the kit has a session stored. A visitor
    // who never connected a wallet doesn't download the kit at all.
    if (hasStoredWallet()) {
      attachKit()
        .then(async ({ StellarWalletsKit, state, modules, isApp }) => {
          const address = state.activeAddress.value;
          if (cancelled || !address) return;
          setPublicKey(address);
          setEmail(null);
          setConnectionType("wallet");
          // It shows as connected at once, and is dropped if it can't sign
          // anymore: an app's connection ends after 7 days or on its owner's
          // word, and a kit update can drop a wallet.
          const known = modules.some((wallet) => wallet.productId === state.selectedModuleId.value);
          const gone = !known || (isApp() && !(await appConnected(address)));
          // Unless another one was connected while we looked.
          if (gone && state.activeAddress.value === address) await StellarWalletsKit.disconnect();
        })
        .catch(() => { /* the kit or WalletConnect didn't load: signing tries again */ });
    }

    // (c) The answer is usually at the relay by now. After 10 seconds without
    // one the button is back, though a later answer still connects.
    const app = pendingApp();
    if (app) {
      setConnecting(true);
      const enough = setTimeout(() => setConnecting(false), 10_000);
      connect(app.id, (_, signal) => resumeApp(signal))
        .catch(() => { /* declined, or too late */ })
        .finally(() => {
          clearTimeout(enough);
          setConnecting(false);
        });
    }

    return () => {
      cancelled = true;
      mounted.current = false;
      detachKit.current?.();
      detachKit.current = null;
    };
  }, [attachKit, connect]);

  // ── Actions ───────────────────────────────────────────────────────────────

  const prepareWallets = useCallback(async () => {
    if (canOpenApps()) loadApps().catch(() => { /* choosing an app tries again */ });
    const { StellarWalletsKit } = await attachKit();
    const wallets = await StellarWalletsKit.refreshSupportedWallets();
    return new Set(wallets.filter((wallet) => wallet.isAvailable).map((wallet) => wallet.id));
  }, [attachKit]);

  const connectWallet = useCallback(
    (id: string, calledOff: AbortSignal) =>
      connect(
        id,
        async ({ modules }, signal) => {
          const app = PHONE_APPS.find((a) => a.id === id);
          if (app) return connectApp(app, signal);
          const wallet = modules.find((w) => w.productId === id);
          if (!wallet) throw new Error("This wallet isn't supported anymore.");
          return (await askWallet(wallet, "connect", () => wallet.getAddress(), signal)).address;
        },
        calledOff
      ),
    [connect]
  );

  const connectEmail = useCallback(async (addr: string) => {
    const res = await gateway.login(addr);
    return res.ok ? { ok: true } : { ok: false, error: res.error };
  }, []);

  const disconnect = useCallback(async () => {
    attempt.current?.abort();
    cancelSignatures();
    // Off the page at once. The rest takes a request, and on a bad line the page would look connected for as long.
    setPublicKey(null);
    setEmail(null);
    setConnectionType(null);
    setSigningOut(true);
    // All of them, whichever is in use: on a shared computer nobody may find another one still signed in.
    await Promise.all([
      Promise.allSettled([gateway.logout(), leaveTerminal()]).then(() => setSigningOut(false)),
      connectionType === "wallet" &&
        attachKit()
          .then(({ StellarWalletsKit }) => StellarWalletsKit.disconnect())
          .catch(() => { /* ignore */ }),
    ]);
  }, [connectionType, attachKit]);

  const sign = useCallback(
    async (xdr: string, networkPassphrase: string): Promise<string> => {
      if (connectionType !== "wallet" || !publicKey) {
        throw new Error("sign() is wallet-only; use callContract() for email sessions");
      }
      const { StellarWalletsKit, state } = await attachKit();
      if (state.activeAddress.value !== publicKey) throw new Error("This account is no longer connected.");
      const { signedTxXdr } = await StellarWalletsKit.signTransaction(xdr, { networkPassphrase, address: publicKey });
      return signedTxXdr;
    },
    [publicKey, connectionType, attachKit]
  );

  const callContract = useCallback(
    async (
      contractId: string,
      method: string,
      args: StellarSdk.xdr.ScVal[],
      report?: (progress: Progress) => void
    ): Promise<TxResult> => {
      if (!publicKey || !connectionType) return unsent("You're not connected.");
      if (connectionType === "email") {
        const signed = await gateway.sign(contractId, method, args);
        return signed.ok ? sendSigned(signed.data.xdr, report) : unsent(signed.error);
      }
      return callSigned(publicKey, contractId, method, args, (xdr, opts) => sign(xdr, opts.networkPassphrase), report);
    },
    [publicKey, connectionType, sign]
  );

  return (
    <WalletContext.Provider
      value={{
        publicKey,
        email,
        connectionType,
        connecting,
        prepareWallets,
        connectWallet,
        connectEmail,
        disconnect,
        signingOut,
        sign,
        callContract,
      }}
    >
      {children}
      <WalletNotice />
    </WalletContext.Provider>
  );
}

// ─── Hook ─────────────────────────────────────────────────────────────────────

export function useWallet(): WalletContextValue {
  const ctx = useContext(WalletContext);
  if (!ctx) throw new Error("useWallet must be used inside <WalletProvider>");
  return ctx;
}
