"use client";

/**
 * useTransaction: a card's own transaction, and what its button says while the
 * account is busy with one. components/TxNote.tsx shows the rest.
 */

import { useEffect, useEffectEvent, useSyncExternalStore } from "react";
import { useWalletRequest } from "../components/WalletNotice";
import { useWallet } from "../contexts/WalletContext";
import {
  checkAgain,
  clear,
  isUnderWay,
  mailAgain,
  noTransactions,
  run,
  transactionOf,
  transactions,
  watchTransactions,
  type Card,
  type Report,
  type Transaction,
} from "./transactions";
import { unsent, type TxResult } from "./tx-errors";
import { isUp, type WalletRequest } from "./wallet-request";

export interface CardTransaction<Note> {
  /** The connected account's last one from this card. */
  tx: Transaction<Note> | undefined;
  /** What the button says while the account can't make another one. Null when it can. */
  busy: string | null;
  run: (note: Note, send: (report: Report<Note>) => Promise<TxResult>, mailTo?: string) => Promise<TxResult>;
  /** Takes a finished one off the card: its owner went on to something else. */
  clear: () => void;
  checkAgain: () => void;
  mailAgain: () => void;
}

/** `onSuccess` reads again what it changed. It is called on the card that is on the page by then, not only on the one that made it. */
export function useTransaction<Note>(card: Card, onSuccess?: () => void): CardTransaction<Note> {
  const { publicKey } = useWallet();
  const all = useSyncExternalStore(watchTransactions, transactions, noTransactions);
  const request = useWalletRequest("sign");
  const account = publicKey ?? "";
  const tx = transactionOf(all, card, account) as Transaction<Note> | undefined;
  const underWay = Object.values(all).find((one) => one.account === account && isUnderWay(one));

  const succeeded = tx?.stage.at === "done" && tx.stage.result.success;
  const reread = useEffectEvent(() => onSuccess?.());
  useEffect(() => {
    if (succeeded) reread();
  }, [succeeded]);

  return {
    tx,
    busy: !underWay ? null : underWay === tx ? doing(tx, request) : "Finishing your last transaction…",
    run: (note, send, mailTo) => (publicKey ? run(card, { account, note, mailTo }, send) : Promise.resolve(unsent("You're not connected."))),
    clear: () => clear(card, account),
    checkAgain: () => checkAgain(card, account),
    mailAgain: () => mailAgain(card, account),
  };
}

function doing({ stage }: Transaction, request: WalletRequest | null): string {
  if (stage.at === "done") return "Sending the email…";
  if (stage.at === "sent") return "Confirming…";
  if (!request) return "Preparing…";
  const step = stage.step ? ` (${stage.step} of 2)` : "";
  return `${isUp(request) ? "Approve in" : "Contacting"} ${request.wallet}…${step}`;
}
