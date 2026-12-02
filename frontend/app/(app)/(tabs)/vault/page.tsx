/**
 * /vault/: the Vault tab, the connected account's own gravity. A vaulted
 * account gets the sell-to-release card, a free one the safe-orbit message
 * and the send card, and a visitor with no account a way to connect
 * (components/VaultPanel.tsx).
 *
 * What it shows depends on the wallet, so it stays out of the search index.
 *
 * House style: no em-dashes. Use commas or periods.
 */

import type { Metadata } from "next";
import VaultPanel from "../../../components/VaultPanel";
import { pageMetadata } from "../../../lib/seo";

export const metadata: Metadata = pageMetadata({
  title: "Your HITZ vault. Event Horizon, sending and release",
  description:
    "See where your HITZ account sits against the Event Horizon, send HITZ to an email address, or sell into the Sovereign Vault to release a vaulted account.",
  path: "/vault/",
  index: false,
});

export default function VaultPage() {
  return (
    <>
      <h1 className="sr-only">Your HITZ vault</h1>
      <VaultPanel />
    </>
  );
}
