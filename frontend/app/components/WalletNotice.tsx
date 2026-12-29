"use client";

/**
 * WalletNotice: a signature is waiting in a wallet outside this page, in its
 * phone app or a window of its own. Says so, opens the wallet, and lets the
 * visitor give up. The WalletProvider mounts it once, whatever asked for the
 * signature (lib/wallet-request.ts).
 */

import { useSyncExternalStore } from "react";
import { currentRequest, watchRequest, type WalletRequest } from "../lib/wallet-request";

export function useWalletRequest(kind: WalletRequest["kind"]): WalletRequest | null {
  const request = useSyncExternalStore(watchRequest, currentRequest, () => null);
  return request?.kind === kind ? request : null;
}

export default function WalletNotice() {
  const request = useWalletRequest("sign");
  if (!request) return null;
  return (
    <div
      role="status"
      className="fixed inset-x-3 bottom-3 z-60 mx-auto flex max-w-md items-center gap-2 rounded-2xl border border-border bg-card p-3 pl-4 shadow-2xl animate-fade-in"
    >
      <p className="min-w-0 flex-1 text-sm">Approve in {request.wallet}</p>
      <button type="button" className="btn ghost btn-sm w-auto!" onClick={request.cancel}>
        Cancel
      </button>
      <OpenWallet wallet={request.wallet} open={request.open} className="btn primary btn-sm w-auto!" />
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
