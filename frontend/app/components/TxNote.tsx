"use client";

/**
 * TxNote: what a card says about its transaction, under its button: that it is
 * on its way, that it went through, or why it didn't and what that means for
 * the account.
 *
 * It is always on the page, empty when there is nothing to say: a screen
 * reader only announces what changes in a place it knows. On a phone it comes
 * up below the edge of the screen, so it scrolls into view, clear of the tabs
 * above and of what WalletNotice shows below.
 */

import { useEffect, useRef, useState, type ReactNode } from "react";
import { type CardTransaction } from "../lib/useTransaction";
import type { TxResult } from "../lib/tx-errors";

interface Props<Note> {
  of: CardTransaction<Note>;
  /** "Swapping 5 XLM for HITZ" */
  doing: (note: Note) => string;
  /** What to say once it went through. */
  done: (note: Note, result: TxResult) => ReactNode;
}

export default function TxNote<Note>({ of: { tx, checkAgain }, doing, done }: Props<Note>) {
  const box = useRef<HTMLDivElement>(null);
  const at = tx?.stage.at;
  const shown = useRef(at);
  useEffect(() => {
    // Not what was here already when the card came on the page.
    if (at === shown.current) return;
    shown.current = at;
    if (at) return keepInView(box.current!);
  }, [at]);

  return (
    <div ref={box} role="status" className="scroll-mt-32 scroll-mb-24 text-left">
      {tx && <Content tx={tx} doing={doing} done={done} checkAgain={checkAgain} />}
    </div>
  );
}

/**
 * Scrolls to it, and stays with it while the page settles: the form above it
 * empties and the account is read again, and an iPhone doesn't make up for
 * what that moves. Over once somebody scrolls.
 */
function keepInView(note: HTMLElement): () => void {
  const layout = new ResizeObserver(() => note.scrollIntoView({ block: "nearest" })); // Calls it at once, too.
  layout.observe(document.body);
  layout.observe(note.parentElement!);
  const stop = () => {
    clearTimeout(settled);
    layout.disconnect();
    SCROLLS.forEach((event) => removeEventListener(event, stop));
  };
  const settled = setTimeout(stop, 5000);
  SCROLLS.forEach((event) => addEventListener(event, stop, { passive: true }));
  return stop;
}

const SCROLLS = ["wheel", "touchmove", "keydown"];

function Content<Note>({ tx: { note, stage }, doing, done, checkAgain }: Omit<Props<Note>, "of"> & { tx: NonNullable<CardTransaction<Note>["tx"]>; checkAgain: () => void }) {
  if (stage.at === "signing") {
    return stage.step ? (
      <Alert tone="info" icon="i">
        Stellar had archived some data this needs, so your wallet asks twice: first to bring it back, then for the transaction itself.
      </Alert>
    ) : null;
  }
  if (stage.at === "sent") {
    return (
      <Alert tone="info" icon="◌">
        {doing(note)}. <Wait key={stage.hash} validUntil={stage.validUntil} />
      </Alert>
    );
  }
  const { result } = stage;
  if (result.success) {
    return (
      <Alert tone="info" icon="✓">
        {done(note, result)} <Explorer hash={result.hash} />
      </Alert>
    );
  }
  return (
    <Alert tone={result.declined ? "plain" : result.unsure ? "warn" : "danger"} icon={result.declined ? "i" : "!"}>
      {result.error} <Explorer hash={result.hash} />
      {result.unsure && (
        <button type="button" className="btn ghost btn-sm" style={{ marginTop: 10 }} onClick={checkAgain}>
          Check again
        </button>
      )}
    </Alert>
  );
}

/** How long it can take. Nobody has to stay for it: it is still here when they come back. */
function Wait({ validUntil }: { validUntil: number }) {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), 20_000);
    return () => clearTimeout(timer);
  }, []);
  if (!slow) return <>This usually takes a few seconds.</>;
  const time = new Date(validUntil * 1000).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  return <>This takes longer than usual. It goes through or expires by {time}: there is nothing to do but wait.</>;
}

function Alert({ tone, icon, children }: { tone: "info" | "warn" | "danger" | "plain"; icon: string; children: ReactNode }) {
  return (
    <div className={`alert ${tone}`} style={{ marginTop: 14 }}>
      <span className="icon" aria-hidden>
        {icon}
      </span>
      <div style={{ wordBreak: "break-word" }}>{children}</div>
    </div>
  );
}

function Explorer({ hash }: { hash?: string }) {
  if (!hash) return null;
  return (
    <a
      href={`https://stellar.expert/explorer/public/tx/${hash}`}
      target="_blank"
      rel="noopener noreferrer"
      className="whitespace-nowrap text-accent underline"
    >
      View transaction
    </a>
  );
}
