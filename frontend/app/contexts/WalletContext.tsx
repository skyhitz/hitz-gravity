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
 *                 sign via Stellar Wallets Kit → submit via RPC → poll.
 *                 On a phone the wallet can be its own app (lib/wallet-app.ts).
 *
 *   Email path:   POST {contractId, method, argsXdr[]} to
 *                 /api/gateway/execute. The Worker derives the user's key
 *                 from the session cookie, inner-signs, wraps in a
 *                 FeeBumpTransaction signed by the sponsor, submits, polls.
 *                 The user's derived account is created on its first call
 *                 that can succeed, sponsored and with a zero balance
 *                 (transparent to the UI). Only transfers of HITZ, XLM and
 *                 USDC and vault swaps go through.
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
// Types only: the SDK itself is loaded on demand (lib/sdk.ts).
import type * as StellarSdk from "@stellar/stellar-sdk";
import * as gateway from "../lib/gateway";
import { errorMessage } from "../lib/errors";
import { loadSdk } from "../lib/sdk";
import {
  NETWORK_PASSPHRASE,
  RPC_URL,
  SIGNING_WINDOW_S,
  restoreArchivedState,
  type TxResult,
} from "../lib/stellar";
import { appConnected, appModules, canOpenApps, connectApp, leaveApps, loadApps, pendingApp, resumeApp } from "../lib/wallet-app";
import { signInWindow } from "../lib/wallet-request";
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
   * wallet refuses or fails; false when a later attempt took this one's place.
   */
  connectWallet: (id: string) => Promise<boolean>;
  /** Send magic-link email. Returns `{ok, error?}` so the modal can render state. */
  connectEmail: (email: string) => Promise<{ ok: boolean; error?: string }>;
  /** Disconnect whichever mode is active. */
  disconnect: () => Promise<void>;
  /** Legacy — wallet-mode XDR signer; throws for email sessions. */
  sign: (xdr: string, networkPassphrase: string) => Promise<string>;
  /** Unified contract-call primitive. Routes to wallet or gateway path. */
  callContract: (
    contractId: string,
    method: string,
    args: StellarSdk.xdr.ScVal[]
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
  for (const wallet of modules) {
    if (!WALLETS.some(({ id, web }) => web && id === wallet.productId)) continue;
    const sign = wallet.signTransaction.bind(wallet);
    wallet.signTransaction = (xdr, opts) => signInWindow(wallet.productName, () => sign(xdr, opts));
  }
  StellarWalletsKit.init({ modules, network: Networks.PUBLIC });
  return { StellarWalletsKit, KitEventType, state, modules, isApp };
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

// ─── Wallet-mode contract call ───────────────────────────────────────────────
// Mirrors the existing buildAndSend in lib/stellar.ts but generic over
// contractId. Kept inline because we want the entire flow — sim, prepare,
// sign, submit, poll — in one place per mode.

async function walletCallContract(
  publicKey: string,
  sign: (xdr: string, networkPassphrase: string) => Promise<string>,
  contractId: string,
  method: string,
  args: StellarSdk.xdr.ScVal[]
): Promise<TxResult> {
  try {
    const sdk = await loadSdk();
    const server = new sdk.rpc.Server(RPC_URL);
    const contract = new sdk.Contract(contractId);

    // Fresh sequence + simulate on each attempt. Called twice in the rare
    // TTL-restore path (pre-restore to detect archival, post-restore to
    // get final assembled tx against live state).
    const buildAndSimulate = async () => {
      const account = await server.getAccount(publicKey);
      const tx = new sdk.TransactionBuilder(account, {
        fee: "10000000",
        networkPassphrase: NETWORK_PASSPHRASE,
      })
        .addOperation(contract.call(method, ...args))
        .setTimeout(SIGNING_WINDOW_S)
        .build();
      const sim = await server.simulateTransaction(tx);
      return { tx, sim };
    };

    let { tx, sim } = await buildAndSimulate();
    if (sdk.rpc.Api.isSimulationError(sim)) {
      return { success: false, error: sim.error };
    }
    // Soroban TTL: ~30 days of inactivity archives state to cold storage.
    // If the sim returned a restorePreamble, submit a user-signed
    // RestoreFootprintOp first, then re-simulate against live state. The
    // user sees one extra wallet prompt — no failed tx, no manual steps.
    if (sdk.rpc.Api.isSimulationRestore(sim)) {
      await restoreArchivedState(
        publicKey,
        sim.restorePreamble,
        (xdr, opts) => sign(xdr, opts.networkPassphrase)
      );
      ({ tx, sim } = await buildAndSimulate());
      if (sdk.rpc.Api.isSimulationError(sim)) {
        return { success: false, error: sim.error };
      }
    }
    const prepared = sdk.rpc.assembleTransaction(tx, sim).build();
    const signedXdr = await sign(prepared.toXDR(), NETWORK_PASSPHRASE);
    const signedTx = sdk.TransactionBuilder.fromXDR(signedXdr, NETWORK_PASSPHRASE);

    const response = await server.sendTransaction(signedTx);
    if (response.status === "ERROR") {
      // Decode the result XDR so the operator (and user) see the actual
      // reason, not a generic "submission failed". Most common cases:
      //   txBAD_AUTH   → destination has no classic account (SAC refuses)
      //   txBAD_SEQ    → stale sequence; rarely hit because we getAccount fresh
      //   txNO_ACCOUNT → source doesn't exist (shouldn't be reachable here)
      // If decoding itself fails we fall back to the opaque string.
      let detail = "";
      try {
        const xdrStr = response.errorResult?.toXDR("base64");
        if (xdrStr) detail = `: ${xdrStr}`;
        const code = response.errorResult?.result().switch().name;
        if (code) detail = `: ${code}`;
      } catch {
        /* fall through to generic */
      }
      return { success: false, error: `Transaction submission failed${detail}` };
    }

    let getResponse = await server.getTransaction(response.hash);
    while (getResponse.status === "NOT_FOUND") {
      await new Promise((r) => setTimeout(r, 1000));
      getResponse = await server.getTransaction(response.hash);
    }
    if (getResponse.status === "SUCCESS") {
      return { success: true, hash: response.hash };
    }
    return {
      success: false,
      hash: response.hash,
      error: `Transaction failed: ${getResponse.status}`,
    };
  } catch (err) {
    return { success: false, error: errorMessage(err) };
  }
}

// ─── Provider ─────────────────────────────────────────────────────────────────

export function WalletProvider({ children }: { children: ReactNode }) {
  const [publicKey, setPublicKey] = useState<string | null>(null);
  const [email, setEmail] = useState<string | null>(null);
  const [connectionType, setConnectionType] = useState<ConnectionType>(null);
  const [connecting, setConnecting] = useState(false);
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
    async (id: string, answer: (kit: Kit, signal: AbortSignal) => Promise<string>): Promise<boolean> => {
      attempt.current?.abort();
      const { signal } = (attempt.current = new AbortController());
      try {
        const kit = kitReady ?? (await attachKit());
        // Tapped again, or another wallet, while the kit was downloading: only the last one is asked.
        if (signal.aborted) return false;
        const address = await answer(kit, signal);
        if (signal.aborted) return false;
        // Both change together, and only now: until this wallet has answered,
        // the one connected before it still signs.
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

    // (b) Email session — one fetch on mount.
    gateway.me().then((res) => {
      if (cancelled) return;
      if (res.ok) {
        setPublicKey(res.data.publicKey);
        setEmail(res.data.email);
        setConnectionType("email");
      }
    });

    // (a) Wallet restore, only when the kit has a session stored. A visitor
    // who never connected a wallet doesn't download the kit at all.
    if (hasStoredWallet()) {
      attachKit()
        .then(async ({ StellarWalletsKit, state, modules, isApp }) => {
          const address = state.activeAddress.value;
          if (cancelled || !address) return;
          // Wallet address overrides email if both exist — wallet is the
          // more "active" connection (user took an action since page load).
          setPublicKey(address);
          setEmail(null);
          setConnectionType("wallet");
          // It shows as connected at once, and is dropped if it can't sign
          // anymore: an app's connection ends after 7 days or on its owner's
          // word, and a kit update can drop a wallet.
          const known = modules.some((wallet) => wallet.productId === state.selectedModuleId.value);
          if (!known || (isApp() && !(await appConnected(address)))) await StellarWalletsKit.disconnect();
        })
        .catch(() => { /* the kit or WalletConnect didn't load: signing tries again */ });
    }

    // (c) The answer is usually at the relay by now. After 10 seconds without
    // one the button is back, though a later answer still connects.
    const app = pendingApp();
    if (app) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- client-only localStorage read on mount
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
    (id: string) =>
      connect(id, async ({ modules }, signal) => {
        const app = PHONE_APPS.find((a) => a.id === id);
        if (app) return connectApp(app, signal);
        const wallet = modules.find((w) => w.productId === id);
        if (!wallet) throw new Error("This wallet isn't supported anymore.");
        return (await wallet.getAddress()).address;
      }),
    [connect]
  );

  const connectEmail = useCallback(async (addr: string) => {
    const res = await gateway.login(addr);
    return res.ok ? { ok: true } : { ok: false, error: res.error };
  }, []);

  const disconnect = useCallback(async () => {
    attempt.current?.abort();
    if (connectionType === "wallet") {
      const { StellarWalletsKit } = await attachKit();
      await StellarWalletsKit.disconnect().catch(() => { /* ignore */ });
    } else if (connectionType === "email") {
      await gateway.logout();
    }
    setPublicKey(null);
    setEmail(null);
    setConnectionType(null);
  }, [connectionType, attachKit]);

  const sign = useCallback(
    async (xdr: string, networkPassphrase: string): Promise<string> => {
      if (connectionType !== "wallet") {
        throw new Error("sign() is wallet-only; use callContract() for email sessions");
      }
      const { StellarWalletsKit } = await attachKit();
      const { signedTxXdr } = await StellarWalletsKit.signTransaction(xdr, {
        networkPassphrase,
        address: publicKey ?? undefined,
      });
      return signedTxXdr;
    },
    [publicKey, connectionType, attachKit]
  );

  const callContract = useCallback(
    async (
      contractId: string,
      method: string,
      args: StellarSdk.xdr.ScVal[]
    ): Promise<TxResult> => {
      if (!publicKey || !connectionType) {
        return { success: false, error: "not connected" };
      }
      if (connectionType === "email") {
        const res = await gateway.execute(contractId, method, args);
        if (!res.ok) return { success: false, error: res.error };
        return { success: true, hash: res.data.hash };
      }
      return walletCallContract(publicKey, sign, contractId, method, args);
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
