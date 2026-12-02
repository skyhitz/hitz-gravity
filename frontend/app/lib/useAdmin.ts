"use client";

/**
 * Whether the connected wallet is the HITZ token's admin. The admin address
 * is read once from the contract (lib/stellar.ts caches it), so the app shell
 * and the /admin page can both ask without a second read.
 *
 * This only decides what the UI shows. The contract checks auth on every
 * admin-only call, so hiding the tools just saves a visitor from forms they
 * couldn't execute anyway.
 */

import { useEffect, useState } from "react";
import { getAdmin } from "./stellar";
import { useWallet } from "../contexts/WalletContext";

export function useAdmin(): { isAdmin: boolean; known: boolean } {
  const { publicKey } = useWallet();
  const [admin, setAdmin] = useState<{ address: string | null; known: boolean }>({ address: null, known: false });

  useEffect(() => {
    let cancelled = false;
    getAdmin().then((address) => {
      if (!cancelled) setAdmin({ address, known: true });
    });
    return () => {
      cancelled = true;
    };
  }, []);

  return { isAdmin: !!publicKey && !!admin.address && publicKey === admin.address, known: admin.known };
}
