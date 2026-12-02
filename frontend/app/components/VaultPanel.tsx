"use client";

/**
 * VaultPanel: the Vault tab (/vault/). The sell-to-release card for a
 * vaulted account, and otherwise the safe-orbit message with the send card
 * for signed-in users. On a wide screen the account's orbit sits beside them.
 */

import ReleaseCard from "./ReleaseCard";
import SendToEmail from "./SendToEmail";
import AccountPulse from "./AccountPulse";
import { useWallet } from "../contexts/WalletContext";
import { useProtocol } from "../contexts/ProtocolContext";

export default function VaultPanel() {
  const { publicKey } = useWallet();
  const { vaulted } = useProtocol();

  return (
    <div className="vault-layout">
      <div className="stack-lg">
        {vaulted === true ? <ReleaseCard /> : <SafeOrbit />}
        {/* Only signed-in users (wallet or email session) can send: a
            disconnected visitor has no account to send from. A vaulted
            account can only send into a pool, which the card above does. */}
        {publicKey && vaulted !== true && <SendToEmail />}
      </div>
      {/* The orbit is on the Monitor tab too; on a phone this page stays as short as before. */}
      <div className="wide-only-block">
        <AccountPulse />
      </div>
    </div>
  );
}

/** Safe-orbit message, and the fallback when no wallet is connected. */
function SafeOrbit() {
  return (
    <div className="empty-state">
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
      <div className="eyebrow">Safe Orbit</div>
      <h2>You&apos;re free to move.</h2>
      <p>
        Your balance is below the Event Horizon: you can send HITZ anywhere and trade freely. If a purchase ever takes
        you over L you&apos;ll be Vaulted, and this tab will show how much to sell into the vault to get free again.
      </p>
    </div>
  );
}
