"use client";

/**
 * AdminPanel: the /admin/ page. The tools (components/AdminTab.tsx) are
 * fetched only once the connected wallet turns out to be the token admin's;
 * anyone else sees a note instead of forms they couldn't execute. The
 * contract checks auth on every admin-only call either way.
 */

import dynamic from "next/dynamic";
import { useAdmin } from "../lib/useAdmin";
import { useWallet } from "../contexts/WalletContext";

function Loading() {
  return <div className="side-card shimmer" style={{ height: 220 }} role="status" aria-label="Loading" />;
}

const AdminTab = dynamic(() => import("./AdminTab"), { loading: Loading });

export default function AdminPanel() {
  const { publicKey } = useWallet();
  const { isAdmin, known } = useAdmin();

  if (isAdmin) return <AdminTab />;
  if (!known) return <Loading />;
  return (
    <div className="empty-state">
      <div className="eyebrow">Admin</div>
      <h2>For the token admin.</h2>
      <p>
        {publicKey
          ? "The connected account isn't the HITZ token's admin. These tools write to admin-only storage, so they open only for the admin's wallet."
          : "These tools write to admin-only storage. Connect the HITZ token admin's wallet to open them."}
      </p>
    </div>
  );
}
