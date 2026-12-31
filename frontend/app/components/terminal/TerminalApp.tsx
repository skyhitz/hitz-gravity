"use client";
/**
 * The HITZ Terminal: XLM's line of least resistance (ResistanceCard.tsx), with the market, leverage and
 * on-chain flow data behind it, on one screen. Free visitors see the market an hour ago and each call once
 * its 72 hours are over; paid plans see it live, with the tape, leverage, books, SDF supply, alerts and
 * the API. The data comes from /api/terminal/* (functions/_lib/terminal/), which reads it from the
 * data worker; nothing here decides what a visitor may see.
 *
 * House style: no em-dashes.
 */
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import WalletButton from "../WalletButton";
import { useWallet } from "../../contexts/WalletContext";
import * as api from "../../lib/terminal";
import {
  TERMINAL_API_URL,
  TERMINAL_CURL,
  TERMINAL_ENDPOINTS,
  TERMINAL_HEADLINE,
  TERMINAL_INTRO,
  type Me,
  type PublicPlan,
} from "../../lib/terminal";
import { KeysAndHooks, Pricing, useTerminalSignIn } from "./Account";
import { AlertsPanel, BooksPanel, FeedPanel, FlowsPanel, LeveragePanel, LiquidationsPanel, OverviewStrip, SdfPanel, SpreadsPanel, TransfersPanel } from "./Panels";
import { stamp } from "./format";
import { OnchainSection } from "./OnchainPanels";
import { CatalystPanel } from "./CatalystPanel";
import { ResistanceCard } from "./ResistanceCard";

export default function TerminalApp() {
  const { publicKey, connectionType, signingOut } = useWallet();
  const [me, setMe] = useState<Me | null>(null);
  /** The first answer to "who is this" came, or failed: `me` is null in between and after a failure. */
  const [isMeAnswered, setIsMeAnswered] = useState(false);
  const [plans, setPlans] = useState<PublicPlan[] | null>(null);
  const [version, setVersion] = useState(0);
  const refresh = useCallback(() => setVersion((v) => v + 1), []);
  const { signIn, busy, error } = useTerminalSignIn(refresh);

  useEffect(() => {
    api.plans().then(setPlans).catch(() => setPlans([]));
  }, []);
  useEffect(() => {
    // Until the server has signed them out it would still answer with their plan and keys.
    (signingOut ? Promise.resolve(api.NOBODY) : api.me())
      .then(setMe)
      .catch(() => setMe(null))
      .finally(() => setIsMeAnswered(true));
  }, [version, publicKey, connectionType, signingOut]);

  const paid = !!me && me.plan !== "free";
  const needsSignIn = connectionType === "wallet" && !!publicKey && me !== null && (me.via === "none" || me.account !== publicKey);
  const signedIn = !!me?.account && (me.via === "wallet" || me.via === "email");

  return (
    <div className="min-h-screen bg-background text-foreground">
      <nav className="sticky top-0 z-20 border-b border-border bg-background/85 backdrop-blur-md">
        <div className="frame h-12 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <Link href="/" className="text-muted text-sm hover:text-foreground">
              ←
            </Link>
            <span className="font-mono text-sm tracking-[0.12em] sm:tracking-[0.2em] text-orange">HITZ</span>
            <span className="font-mono text-sm tracking-[0.12em] sm:tracking-[0.2em] hidden min-[420px]:inline">TERMINAL</span>
            <span className="hidden sm:inline text-[10px] font-mono px-1.5 py-0.5 rounded border border-border text-muted">XLM</span>
          </div>
          <div className="flex items-center gap-3">
            <a href="#onchain" className="hidden md:inline text-xs text-muted hover:text-foreground">
              On-chain
            </a>
            <a href="#pricing" className="hidden md:inline text-xs text-muted hover:text-foreground">
              Plans
            </a>
            <a href="#api" className="hidden md:inline text-xs text-muted hover:text-foreground">
              API
            </a>
            {me ? (
              <span className={`shrink-0 whitespace-nowrap text-[10px] font-mono px-1.5 py-0.5 rounded ${paid ? "bg-accent/15 text-accent" : "bg-border text-muted"}`}>
                {me.plan_name.toUpperCase()}
                {me.until ? <span className="hidden sm:inline">{` · ${stamp(me.until)}`}</span> : null}
              </span>
            ) : null}
            {needsSignIn ? (
              <button onClick={signIn} disabled={busy} className="text-xs rounded bg-accent hover:bg-accent-hover text-white px-2 py-1 disabled:opacity-50">
                {busy ? "Signing" : "Sign in"}
              </button>
            ) : null}
            <WalletButton />
          </div>
        </div>
        {error ? <p className="frame pb-2 text-xs text-red">{error}</p> : null}
      </nav>

      <main className="frame py-6 space-y-6">
        <header className="space-y-1">
          <h1 className="text-lg font-semibold tracking-tight">{TERMINAL_HEADLINE}</h1>
          <p className="text-xs text-muted max-w-3xl leading-relaxed">{TERMINAL_INTRO}</p>
        </header>

        <OverviewStrip version={version} fast={paid} />

        <ResistanceCard version={version} paid={paid} plans={plans} />

        <div className="grid gap-3 lg:grid-cols-3">
          <div className="space-y-3 min-w-0">
            <SpreadsPanel version={version} fine={paid} plans={plans} />
            <BooksPanel version={version} />
            <FlowsPanel version={version} />
          </div>
          <div className="space-y-3 min-w-0">
            <LiquidationsPanel version={version} fine={paid} />
            <FeedPanel version={version} />
            <LeveragePanel version={version} />
          </div>
          <div className="space-y-3 min-w-0">
            <AlertsPanel version={version} />
            <TransfersPanel version={version} />
            <SdfPanel version={version} plans={plans} />
          </div>
        </div>

        <CatalystPanel version={version} />

        <OnchainSection version={version} plan={me?.plan ?? null} plans={plans} isPlanKnown={isMeAnswered && plans !== null} />

        <Pricing plans={plans} me={me} onPaid={refresh} />

        {signedIn && me ? <KeysAndHooks me={me} onChange={refresh} /> : null}

        {/* This section's paragraph is written a second time in lib/page-markdown.ts, the page's markdown version: change both. */}
        <section id="api" className="space-y-3 scroll-mt-16">
          <p className="text-muted text-xs uppercase tracking-[0.18em]">Developer API</p>
          <h2 className="text-2xl font-semibold tracking-tight">The same data, from your code</h2>
          <p className="text-sm text-muted max-w-3xl">
            Every panel is an endpoint under <span className="font-mono text-foreground">{TERMINAL_API_URL}</span>. Without a key you get the free
            shape (an hour behind, hourly bins, a week, and each line of least resistance call once its 72 hours are over). Pro and Institutional keys
            get live data at the plan&apos;s resolution and history. Times are ISO dates or milliseconds; answers carry a{" "}
            <span className="font-mono">meta</span> block saying exactly what window you got.
          </p>
          <pre className="bg-card border border-border rounded-lg p-3 text-[12px] font-mono overflow-x-auto">{TERMINAL_CURL}</pre>
          <div className="bg-card border border-border rounded-lg divide-y divide-border-soft">
            {TERMINAL_ENDPOINTS.map(([path, what]) => (
              <div key={path} className="flex flex-wrap justify-between gap-2 px-3 py-1.5 text-[12px]">
                <span className="font-mono">{path}</span>
                <span className="text-muted">{what}</span>
              </div>
            ))}
          </div>
        </section>

        <footer className="text-[11px] text-muted space-y-1 border-t border-border pt-4">
          <p>Information only, not advice. Data is for the subscriber&apos;s own use: no redistribution or resale.</p>
          <p>
            Payments are a swap in the HITZ Sovereign Vault: your USDC or XLM buys HITZ, which goes to the treasury, and the vault keeps its fee.
            Read the{" "}
            <a href="https://github.com/skyhitz/hitz-gravity/blob/main/LEGAL.md" target="_blank" rel="noreferrer" className="text-accent hover:underline">
              legal disclosure
            </a>{" "}
            before paying.
          </p>
        </footer>
      </main>
    </div>
  );
}
