"use client";

/**
 * WalletNotice: a signature is waiting in the visitor's wallet. Says so, opens
 * the wallet when that takes a tap, and lets the visitor give up. The
 * WalletProvider mounts it once, whatever asked for the signature
 * (lib/wallet-request.ts).
 */

import { useSyncExternalStore } from "react";
import { currentRequest, isUp, watchRequest, type WalletRequest } from "../lib/wallet-request";

export function useWalletRequest(kind: WalletRequest["kind"]): WalletRequest | null {
  return useSyncExternalStore(
    watchRequest,
    () => currentRequest(kind),
    () => null
  );
}

export default function WalletNotice() {
  const request = useWalletRequest("sign");
  if (!request) return null;
  return (
    <div
      role="status"
      className="fixed inset-x-3 bottom-[calc(0.75rem+env(safe-area-inset-bottom))] z-60 mx-auto flex max-w-md items-center gap-2 rounded-2xl border border-border bg-card p-3 pl-4 shadow-2xl animate-fade-in"
    >
      <p className="min-w-0 flex-1 text-sm">{isUp(request) ? `Approve in ${request.wallet}` : `Contacting ${request.wallet}…`}</p>
      <button type="button" className="btn ghost btn-sm w-auto!" onClick={request.cancel}>
        Cancel
      </button>
      {!request.extension && <OpenWallet wallet={request.wallet} open={request.open} className="btn primary btn-sm w-auto!" />}
    </div>
  );
}

/** Brings a wallet up with a plain tap, which a browser never refuses. */
export function OpenWallet({ wallet, open, className }: Pick<WalletRequest, "wallet" | "open"> & { className: string }) {
  if (typeof open === "string") {
    return (
      <a href={open} className={className}>
        Open {wallet}
      </a>
    );
  }
  return (
    <button type="button" className={className} onClick={open ?? undefined} disabled={!open}>
      Open {wallet}
    </button>
  );
}
