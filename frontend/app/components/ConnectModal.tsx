"use client";

/**
 * ConnectModal: the sign-in sheet, the one way in for both kinds of account.
 *
 *   1. Email   sends a sign-in link, then says to check the inbox.
 *   2. Wallet  a row per wallet, ordered for this browser (lib/wallets.ts). A
 *              tap connects it; on a phone Varial and LOBSTR open as apps.
 *
 * Email comes first: it is the way in for most people, who have no wallet. On
 * a phone the sheet rises from the bottom, in reach of a thumb, and both ways
 * in fit on it without scrolling. On a computer its top edge stays put, so no
 * row moves away from under the pointer when the kit finds a wallet.
 *
 * The kit's own wallet window isn't used: it can't open a phone app.
 *
 * Whoever opens it (WalletButton, the Vault tab's not-connected card, the
 * swap) controls visibility. The sheet closes itself once a wallet is
 * connected. Closing it earlier calls off a wallet that isn't up yet, but not
 * one that is: approving there still connects.
 */

import { useEffect, useRef, useState, type FormEvent } from "react";
import { useWallet } from "../contexts/WalletContext";
import { canOpenApps } from "../lib/wallet-app";
import { currentRequest, isUp, whyNot } from "../lib/wallet-request";
import { isPhone, recentWallets, walletRows, type Wallet, type WalletRow } from "../lib/wallets";
import Dialog from "./Dialog";
import { OpenWallet, useWalletRequest } from "./WalletNotice";

interface Props {
  onClose: () => void;
}

type Step =
  | { at: "choose" }
  | { at: "sent"; email: string }
  | { at: "wallet"; row: WalletRow; error?: string };

export default function ConnectModal({ onClose }: Props) {
  const { connectWallet, prepareWallets } = useWallet();
  const [step, setStep] = useState<Step>({ at: "choose" });
  // Which wallets are in this browser. The rows are up before that is known.
  const [found, setFound] = useState<ReadonlySet<string> | null>(null);
  // Calls off the wallet that was chosen last.
  const attempt = useRef<AbortController | null>(null);

  useEffect(() => {
    prepareWallets().then(setFound, () => { /* offline: choosing a wallet tries again */ });
  }, [prepareWallets]);

  useEffect(
    () => () => {
      // Closed before the wallet came up: it shouldn't come up over whatever its owner does next.
      if (!isUp(currentRequest("connect"))) attempt.current?.abort();
    },
    []
  );

  const connect = async (row: WalletRow) => {
    if (!row.connect) return;
    const { signal } = (attempt.current = new AbortController());
    setStep({ at: "wallet", row });
    try {
      if (await connectWallet(row.connect, signal)) onClose();
    } catch (err) {
      const error = whyNot(err, row.wallet.name);
      setStep((now) => (now.at === "wallet" && now.row === row ? { ...now, error } : now));
    }
  };

  const chooseAgain = () => {
    attempt.current?.abort();
    setStep({ at: "choose" });
  };

  return (
    <Dialog
      label="Connect"
      onClose={onClose}
      className="backdrop:bg-[#050507]/80 backdrop:backdrop-blur-sm sm:backdrop:bg-[#050507]/96 sm:backdrop:backdrop-blur-2xl"
    >
      <div
        className="flex min-h-full items-end justify-center pt-12 sm:items-start sm:px-4 sm:pt-[12vh] sm:pb-4"
        onClick={(e) => {
          if (e.target === e.currentTarget) onClose();
        }}
      >
        <div className="sheet relative w-full rounded-t-3xl border border-b-0 border-border bg-card shadow-2xl sm:max-w-sm sm:rounded-3xl sm:border-b">
          {/* ── Header ───────────────────────────────────────────────── */}
          <div className="flex items-start justify-between gap-4 px-5 pt-5 pb-4 sm:px-6 sm:pt-6">
            <div className="space-y-1 min-w-0">
              <p className="text-accent text-xs tracking-widest uppercase font-medium">Connect</p>
              <h2 className="text-xl font-semibold tracking-tight">Enter the Gravity Field</h2>
            </div>
            <button
              onClick={onClose}
              aria-label="Close"
              className="shrink-0 w-9 h-9 rounded-full border border-border hover:border-muted transition-colors text-muted hover:text-foreground flex items-center justify-center"
            >
              ×
            </button>
          </div>

          {/* ── Body ─────────────────────────────────────────────────── */}
          <div className="px-5 pb-6 sm:px-6">
            {step.at === "choose" && (
              <>
                {/* The answer can come after a wallet was chosen instead. */}
                <EmailForm onSent={(email) => setStep((now) => (now.at === "choose" ? { at: "sent", email } : now))} />
                <div className="my-4 flex items-center gap-3 text-muted text-[11px] tracking-widest uppercase">
                  <div className="flex-1 h-px bg-border" />
                  <span>or a Stellar wallet</span>
                  <div className="flex-1 h-px bg-border" />
                </div>
                <WalletList found={found} onChoose={connect} />
                <p className="mt-4 text-[11px] text-muted leading-relaxed">
                  Email accounts are fully custodial: we derive a Stellar address from your email and pay the network
                  fees, so you never need XLM or a seed phrase.
                </p>
              </>
            )}
            {step.at === "sent" && <SentState email={step.email} onResend={() => setStep({ at: "choose" })} />}
            {step.at === "wallet" && (
              <Connecting row={step.row} error={step.error} onRetry={() => connect(step.row)} onBack={chooseAgain} />
            )}
          </div>
        </div>
      </div>
    </Dialog>
  );
}

// ─── Email ────────────────────────────────────────────────────────────────────

function EmailForm({ onSent }: { onSent: (email: string) => void }) {
  const { connectEmail } = useWallet();
  const [email, setEmail] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const field = useRef<HTMLInputElement>(null);

  // On a phone the keyboard would cover the wallets.
  useEffect(() => {
    if (!isPhone()) field.current?.focus();
  }, []);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = email.trim();
    if (!trimmed) return;
    setSending(true);
    setError(null);
    const res = await connectEmail(trimmed);
    if (res.ok) return onSent(trimmed);
    setSending(false);
    setError(res.error ?? null);
  };

  return (
    <form onSubmit={submit} className="space-y-2">
      <div className="flex gap-2 max-[359px]:flex-col">
        <input
          ref={field}
          type="email"
          required
          aria-label="Email"
          autoComplete="email"
          placeholder="you@skyhitz.io"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          // iOS zooms the page into a field with smaller text than 16px.
          className="inp min-w-0 flex-1 text-base!"
          disabled={sending}
        />
        <button
          type="submit"
          disabled={sending || email.trim().length === 0}
          className="shrink-0 px-4 py-2.5 rounded-[10px] text-sm font-semibold transition-colors bg-accent hover:bg-accent-hover text-white disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
        >
          {sending ? "Sending…" : "Email me a link"}
        </button>
      </div>
      {error && (
        <p className="text-xs text-red" role="alert">
          {error}
        </p>
      )}
    </form>
  );
}

function SentState({ email, onResend }: { email: string; onResend: () => void }) {
  return (
    <div className="space-y-4 py-2">
      <div className="flex items-center justify-center w-14 h-14 rounded-2xl bg-green/10 border border-green/20 text-green text-2xl mx-auto">
        ✓
      </div>
      <div className="text-center space-y-1">
        <p className="text-sm text-foreground">Check your inbox.</p>
        <p className="text-xs text-muted">
          We sent a sign-in link to <span className="text-foreground">{email}</span>. The link expires in 10 minutes.
        </p>
      </div>
      <button
        onClick={onResend}
        className="w-full text-xs text-muted hover:text-foreground underline underline-offset-2 cursor-pointer"
      >
        Use a different email
      </button>
    </div>
  );
}

// ─── Wallets ──────────────────────────────────────────────────────────────────

function WalletList({ found, onChoose }: { found: ReadonlySet<string> | null; onChoose: (row: WalletRow) => void }) {
  const [open, setOpen] = useState(false);
  const [here] = useState(() => ({ apps: canOpenApps(), phone: isPhone(), recent: recentWallets() }));
  const { main, more } = walletRows({ ...here, found });

  return (
    <div className="-mx-2">
      {main.map((row) => (
        <Row key={row.wallet.id} row={row} onChoose={onChoose} />
      ))}
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="flex min-h-11 w-full items-center gap-2 rounded-xl px-2 text-sm text-muted transition-colors hover:bg-card-hover hover:text-foreground cursor-pointer"
      >
        {open ? "Fewer wallets" : "More wallets"}
        <svg
          aria-hidden
          className={`w-3 h-3 transition-transform duration-200 ${open ? "rotate-180" : ""}`}
          fill="none"
          viewBox="0 0 24 24"
          stroke="currentColor"
          strokeWidth={2.5}
        >
          <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
        </svg>
      </button>
      {open && (
        <>
          {here.phone && (
            <p className="px-2 pt-1 pb-2 text-xs text-muted">
              These work on a computer, or when you open skyhitz.io in the wallet&apos;s own browser.
            </p>
          )}
          {more.map((row) => (
            <Row key={row.wallet.id} row={row} onChoose={onChoose} />
          ))}
        </>
      )}
    </div>
  );
}

function Row({ row, onChoose }: { row: WalletRow; onChoose: (row: WalletRow) => void }) {
  const { wallet, note } = row;
  const className =
    "flex min-h-13 w-full items-center gap-3 rounded-xl px-2 text-left transition-colors hover:bg-card-hover active:bg-card-hover cursor-pointer";
  const content = (
    <>
      <Logo wallet={wallet} size={36} />
      <span className="flex-1 truncate text-[15px] font-medium">{wallet.name}</span>
      <span className={`shrink-0 text-xs ${note === "Detected" ? "text-green" : "text-muted"}`}>{note}</span>
    </>
  );
  // It can't work in this browser: the row leads to where it can be had.
  if (!row.connect) {
    return (
      <a href={wallet.url} target="_blank" rel="noopener noreferrer" className={className}>
        {content}
      </a>
    );
  }
  return (
    <button type="button" className={className} onClick={() => onChoose(row)}>
      {content}
    </button>
  );
}

function Logo({ wallet, size }: { wallet: Wallet; size: number }) {
  return (
    // eslint-disable-next-line @next/next/no-img-element -- a few KB from this site, and the static export has no image optimizer
    <img src={`/wallets/${wallet.icon}`} alt="" width={size} height={size} className="shrink-0 rounded-[22%]" />
  );
}

/** Waiting for the chosen wallet to answer, or saying why it didn't. */
function Connecting({
  row: { wallet, connect },
  error,
  onRetry,
  onBack,
}: {
  row: WalletRow;
  error?: string;
  onRetry: () => void;
  onBack: () => void;
}) {
  const app = wallet.app && wallet.app.id === connect;
  const request = useWalletRequest("connect");
  const up = isUp(request);
  const how = app
    ? "Connect in the app, then come back here."
    : wallet.web
      ? `${wallet.name} opens in its own window. Come back here when you're done.`
      : `Look for ${wallet.name}'s window, then come back here.`;

  return (
    <div className="flex flex-col items-center gap-5 pt-2 text-center">
      <span className={error ? "" : "pulse-dot"}>
        <Logo wallet={wallet} size={64} />
      </span>
      <div className="space-y-1" role="status">
        <p className="font-medium">
          {error ? `${wallet.name} didn't connect` : up ? `Approve in ${wallet.name}` : `Contacting ${wallet.name}…`}
        </p>
        <p className={`text-sm ${error ? "text-red" : "text-muted"}`}>{error ?? how}</p>
      </div>
      <div className="w-full space-y-2">
        {error || (up && request?.extension) ? (
          <button type="button" className="btn primary" onClick={onRetry}>
            Try again
          </button>
        ) : (
          <OpenWallet wallet={wallet.name} open={request?.open ?? null} className="btn primary" />
        )}
        <button type="button" className="btn ghost" onClick={onBack}>
          Choose another way
        </button>
      </div>
      {app && (
        <p className="text-xs text-muted">
          No {wallet.name} yet?{" "}
          <a href={wallet.url} target="_blank" rel="noopener noreferrer" className="text-foreground underline underline-offset-2">
            Get the app
          </a>
        </p>
      )}
    </div>
  );
}
