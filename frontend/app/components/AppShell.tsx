"use client";

/**
 * AppShell: the frame around the app's tabs, Trade, Vault, Monitor and Admin.
 * Each tab is its own page with its own URL (/trade/, /vault/, /monitor/,
 * /admin/), and the home page is the Trade tab. They share this shell through
 * app/(app)/(tabs)/layout.tsx, so moving between tabs keeps the nav, the
 * pulse bar and the wallet session and swaps only the panel below.
 *
 * The tab bar is links, and the active tab comes from the URL. A tab's code
 * is fetched when it is first opened, or a moment earlier when the pointer
 * reaches its link: the links don't prefetch on sight, so a visitor who came
 * to trade or to read doesn't download the charts, the send form or the
 * admin tools.
 *
 * An account that is vaulted already when it comes in on Trade is taken to
 * the Vault tab, the place to act from. One that a purchase vaults stays where
 * it is: the swap has just said what was bought, or has a second part to make.
 * On every other tab a banner says so and links there, so the state is never
 * invisible.
 *
 * The sticky chain: <nav> then the tab bar. The pulse bar scrolls away.
 */

import { useEffect, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { useRouter, useSelectedLayoutSegment } from "next/navigation";
import WalletButton from "./WalletButton";
import PulseBar from "./PulseBar";
import ConsentModal from "./ConsentModal";
import { CONSENT_KEY } from "../lib/consent";
import { CONTRACT_ID } from "../lib/stellar";
import { useAdmin } from "../lib/useAdmin";
import { useTransaction } from "../lib/useTransaction";
import { useWallet } from "../contexts/WalletContext";
import { useProtocol } from "../contexts/ProtocolContext";

type Tab = "trade" | "vault" | "monitor" | "admin";

const ALL_TABS: { key: Tab; href: string; label: string; icon: string }[] = [
  { key: "trade", href: "/trade/", label: "Trade", icon: "◈" },
  { key: "vault", href: "/vault/", label: "Vault", icon: "⬡" },
  { key: "monitor", href: "/monitor/", label: "Monitor", icon: "≡" },
  { key: "admin", href: "/admin/", label: "Admin", icon: "⚙" },
];

/** The tab a URL shows: the home page and /trade/ are both the Trade tab. */
function tabOf(segment: string | null): Tab {
  return segment === "vault" || segment === "monitor" || segment === "admin" ? segment : "trade";
}

export default function AppShell({ children }: { children: ReactNode }) {
  const router = useRouter();
  const tab = tabOf(useSelectedLayoutSegment());
  const { publicKey, disconnect } = useWallet();
  const { vaulted } = useProtocol();
  const { isAdmin } = useAdmin();
  const { tx: swap } = useTransaction("swap");

  // The Admin tab shows for the admin's wallet, and on /admin/ itself so the
  // page a visitor opened is always marked in the bar.
  const tabs = ALL_TABS.filter((t) => t.key !== "admin" || isAdmin || tab === "admin");

  // Consent modal.
  const [hydration, setHydration] = useState({ hydrated: false, consentGiven: false });
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- client-only localStorage read on mount
    setHydration({ hydrated: true, consentGiven: !!localStorage.getItem(CONSENT_KEY) });
  }, []);
  const { hydrated, consentGiven } = hydration;
  const showModal = hydrated && publicKey !== null && !consentGiven;

  // Null until the account's state has been read: only that first answer moves
  // the page, and not away from a swap that a reload interrupted.
  const prevVaulted = useRef<boolean | null>(null);
  useEffect(() => {
    const was = prevVaulted.current;
    prevVaulted.current = vaulted;
    if (vaulted === true && was === null && tab === "trade" && !swap) router.push("/vault/");
  }, [vaulted, tab, router, swap]);

  return (
    <div style={{ minHeight: "100vh", display: "flex", flexDirection: "column" }}>
      {showModal && <ConsentModal onAccept={() => setHydration((prev) => ({ ...prev, consentGiven: true }))} onDecline={disconnect} />}

      {/* ── Sticky nav ────────────────────────────────────────────────── */}
      <nav className="nav">
        <div className="nav-inner">
          {/* The brand, not the page's heading: each page has its own h1. */}
          <Link href="/" className="logo" aria-label="Skyhitz home">
            <span className="logo-mark" aria-hidden />
            <span className="logo-name">SKYHITZ</span>
          </Link>
          <div className="nav-right">
            <Link href="/terminal/" className="nav-link">
              Terminal
            </Link>
            <Link href="/integrate/" className="nav-link wide-only">
              Integrate
            </Link>
            <WalletButton />
          </div>
        </div>
      </nav>

      {/* ── Pulse bar ─────────────────────────────────────────────────── */}
      <PulseBar />

      {/* ── Main ──────────────────────────────────────────────────────── */}
      <main className="main">
        <nav className="tabs-bar" aria-label="App">
          {tabs.map(({ key, href, label, icon }) => {
            const active = tab === key;
            return (
              <Link
                key={key}
                href={href}
                prefetch={false}
                aria-current={active ? "page" : undefined}
                className={active ? "tab active" : "tab"}
                onPointerEnter={() => router.prefetch(href)}
                onFocus={() => router.prefetch(href)}
                onTouchStart={() => router.prefetch(href)}
              >
                <span className="tab-ico" aria-hidden>
                  {icon}
                </span>
                <span>{label}</span>
                {key === "vault" && vaulted === true && (
                  <span className="badge vault-badge" aria-label="Your account is vaulted">
                    ●
                  </span>
                )}
              </Link>
            );
          })}
        </nav>

        {/* On every tab but Vault, while the account is vaulted. */}
        {vaulted === true && tab !== "vault" && (
          <div className="vault-notice">
            <span className="dot" aria-hidden />
            <div>
              <div className="txt">
                <strong>Your account is Vaulted.</strong>
              </div>
              <div className="sub">
                You can only send HITZ to a registered pool. Sell into the vault to get back under L, or wait for L to
                rise. <Link href="/vault/">Sell to release →</Link>
              </div>
            </div>
          </div>
        )}

        <div className="tab-panel" key={tab}>
          {children}
        </div>
      </main>

      {/* ── Footer ────────────────────────────────────────────────────── */}
      <footer className="footer">
        <div className="footer-inner">
          <p className="contract">
            <span className="network">Mainnet</span>
            <span className="sep" aria-hidden>
              ·
            </span>
            {CONTRACT_ID}
          </p>
          <div className="footer-links">
            <Link href="/whitepaper/">Whitepaper</Link>
            <Link href="/terminal/">Terminal</Link>
            <Link href="/integrate/">API &amp; MCP</Link>
            <a href="https://docs.skyhitz.io/">Docs</a>
            <a href="https://github.com/skyhitz/hitz-gravity" target="_blank" rel="noopener noreferrer">
              GitHub ↗
            </a>
            <a href="https://github.com/skyhitz/hitz-gravity/blob/main/LEGAL.md" target="_blank" rel="noopener noreferrer">
              Legal
            </a>
            <a
              href={`https://stellar.expert/explorer/public/contract/${CONTRACT_ID}`}
              target="_blank"
              rel="noopener noreferrer"
            >
              Stellar Expert →
            </a>
          </div>
        </div>
      </footer>
    </div>
  );
}
