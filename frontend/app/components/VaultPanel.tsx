"use client";

/**
 * VaultPanel: the Vault tab (/vault/). The sell-to-release card for a
 * vaulted account, and otherwise the safe-orbit message with the send card.
 * On a wide screen the account's orbit sits beside them.
 *
 * A visitor with no account gets one card across the tab instead, as on
 * /admin/: what the tab shows once connected, and a Connect button.
 */

import { useEffect, useRef, useState, type Ref } from "react";
import ReleaseCard, { ReleaseNote } from "./ReleaseCard";
import SendToEmail from "./SendToEmail";
import AccountPulse from "./AccountPulse";
import ConnectModal from "./ConnectModal";
import { useWallet } from "../contexts/WalletContext";
import { useProtocol } from "../contexts/ProtocolContext";

export default function VaultPanel() {
  const { publicKey } = useWallet();
  const { vaulted } = useProtocol();

  // A sale that frees the account takes the release card off the page while its owner looks at the end of
  // it: show them what came in its place, which says what they sold.
  const safe = useRef<HTMLDivElement>(null);
  const before = useRef(vaulted);
  useEffect(() => {
    if (before.current && vaulted === false) safe.current?.scrollIntoView({ block: "nearest" });
    before.current = vaulted;
  }, [vaulted]);

  // Without an account there is no balance to be safe or vaulted with, and
  // the orbit beside the card would only say "connect a wallet" again.
  if (!publicKey) return <NotConnected />;

  return (
    <div className="vault-layout">
      <div className="stack-lg">
        {vaulted === true ? <ReleaseCard /> : <SafeOrbit ref={safe} />}
        {/* A vaulted account can only send into a pool, which the card above does. */}
        {vaulted !== true && <SendToEmail />}
      </div>
      {/* The orbit is on the Monitor tab too; on a phone this page stays as short as before. */}
      <div className="wide-only-block">
        <AccountPulse />
      </div>
    </div>
  );
}

/** Safe-orbit message: the connected account is under the Event Horizon. */
function SafeOrbit({ ref }: { ref: Ref<HTMLDivElement> }) {
  return (
    <div ref={ref} className="empty-state scroll-mt-32">
      <OrbitGlyph />
      <div className="eyebrow">Safe Orbit</div>
      <h2>You&apos;re free to move.</h2>
      <p>
        Your balance is below the Event Horizon: you can send HITZ anywhere and trade freely. If a purchase ever takes
        you over L you&apos;ll be Vaulted, and this tab will show how much to sell into the vault to get free again.
      </p>
      <ReleaseNote />
    </div>
  );
}

/** No account yet: what the tab is for, and the same connect dialog as the nav's button. */
function NotConnected() {
  const { connecting } = useWallet();
  const [connectOpen, setConnectOpen] = useState(false);

  return (
    <div className="empty-state idle">
      <OrbitGlyph />
      <div className="eyebrow">Not connected</div>
      <h2>Connect to see your orbit.</h2>
      <p>
        Connect a wallet or sign in with email to see where your balance sits against the Event Horizon. Under it, you
        can send HITZ to any email address from here. Over it, you&apos;re Vaulted, and this tab shows how much to sell
        into the vault to get free again.
      </p>
      <button type="button" className="btn primary" onClick={() => setConnectOpen(true)} disabled={connecting}>
        {connecting ? "Connecting…" : "Connect"}
      </button>
      {connectOpen && <ConnectModal onClose={() => setConnectOpen(false)} />}
    </div>
  );
}

function OrbitGlyph() {
  return (
    <div className="glyph" aria-hidden>
      <svg
        width="22"
        height="22"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <circle cx="12" cy="12" r="9" />
        <circle cx="12" cy="12" r="3" />
      </svg>
    </div>
  );
}
