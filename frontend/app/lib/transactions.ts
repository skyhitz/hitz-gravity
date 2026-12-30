/**
 * transactions.ts: what became of the last transaction of each card, kept
 * outside the card.
 *
 * A card leaves the page when its owner opens another tab of the site, and a
 * reload takes everything with it. The transaction goes on all the same, and
 * somebody who comes back to an empty form sends it a second time. So a card
 * finds here how far it has got (lib/useTransaction.ts). One that isn't
 * finished is in sessionStorage too, and is taken up again after a reload.
 *
 * An account makes one transaction at a time: two would carry the same
 * sequence number, and Stellar would turn one of them down.
 */

import { notifyClaim } from "./gateway.ts";
import { sendSigned, type Progress, type Sent } from "./stellar.ts";
import { payCheckout } from "./terminal.ts";
import { resultOf, unsent, type TxResult } from "./tx-errors.ts";

export type Card = "swap" | "release" | "send" | "deposit" | "sign" | "plan";

/** Says how far it has come, with a new note when the card knows more by then. */
export type Report<Note = unknown> = (progress: Progress, note?: Note) => void;

export interface Transaction<Note = unknown> {
  account: string;
  /** What its card wrote down, to say afterwards what it was. It is stored as JSON: no bigints. */
  note: Note;
  /** `sent` stays while nobody can say what became of it, to ask again. */
  stage: Progress | { at: "done"; result: TxResult; sent?: Sent };
  /** The email address that hears of it once it went through, and what became of that email. */
  mailTo?: string;
  mail?: "sending" | "sent" | "failed";
}

/** Whether its account has to wait before it makes another one. */
export const isUnderWay = ({ stage, mail }: Transaction): boolean => stage.at !== "done" || mail === "sending";

type All = Readonly<Record<string, Transaction>>;

const NONE: All = {};
let all: All = NONE;
const watchers = new Set<() => void>();
const idOf = (card: Card, account: string) => `${card} ${account}`;

/** The three parts of a useSyncExternalStore. */
export const transactions = (): All => all;
export const noTransactions = (): All => NONE;
export function watchTransactions(tell: () => void): () => void {
  watchers.add(tell);
  return () => void watchers.delete(tell);
}

export const transactionOf = (from: All, card: Card, account: string): Transaction | undefined => from[idOf(card, account)];

/** Where the unfinished ones survive a reload of this tab. */
const KEPT = "skyhitz-transactions";

function set(next: All) {
  all = next;
  const open = Object.entries(all).filter(([, tx]) => isUnderWay(tx) || tx.mail === "failed" || (tx.stage.at === "done" && tx.stage.result.unsure));
  try {
    if (open.length) sessionStorage.setItem(KEPT, JSON.stringify(Object.fromEntries(open)));
    else sessionStorage.removeItem(KEPT);
  } catch {
    // Storage is blocked: a reload forgets them.
  }
  watchers.forEach((tell) => tell());
}

const change = (id: string, changes: Partial<Transaction>) => set({ ...all, [id]: { ...all[id], ...changes } });

/**
 * Makes a card's transaction. `send` prepares it, has it signed, sends it and
 * follows it to its end, and tells how far it has come (callContract in
 * contexts/WalletContext.tsx). Never rejects.
 */
export async function run<Note>(
  card: Card,
  order: Pick<Transaction<Note>, "account" | "note" | "mailTo">,
  send: (report: Report<Note>) => Promise<TxResult>
): Promise<TxResult> {
  const id = idOf(card, order.account);
  if (Object.values(all).some((tx) => tx.account === order.account && isUnderWay(tx))) {
    return unsent("Your last transaction isn't finished yet.");
  }
  set({ ...all, [id]: { ...order, stage: { at: "signing" } } });
  try {
    return finish(id, await send((stage, note = all[id].note as Note) => change(id, { stage, note })));
  } catch (err) {
    return finish(id, unsent(err, order.account));
  }
}

function finish(id: string, result: TxResult): TxResult {
  const { stage, mailTo } = all[id];
  change(id, { stage: { at: "done", result, sent: result.unsure && stage.at === "sent" ? stage : undefined } });
  if (result.success && mailTo) void mail(id);
  return result;
}

/** Follows one that was sent: after a reload, or again when nobody could say what became of it. */
async function follow(id: string) {
  const { stage } = all[id];
  const sent = stage.at === "done" ? stage.sent : stage.at === "sent" ? stage : undefined;
  if (!sent) return;
  change(id, { stage: { ...sent, at: "sent" } });
  // It rejects only when the SDK can't be downloaded.
  finish(id, await (sent.checkout ? payCheckout(sent) : sendSigned(sent.xdr)).catch(() => resultOf({ status: "UNKNOWN", hash: sent.hash, accepted: false }, false)));
}

/** Has the recipient told, with a link to claim it. The server does that once for a transfer, however often it is asked. */
async function mail(id: string) {
  const { mailTo, stage } = all[id];
  if (!mailTo || stage.at !== "done" || !stage.result.hash) return;
  change(id, { mail: "sending" });
  const told = await notifyClaim({ toEmail: mailTo, hash: stage.result.hash });
  change(id, { mail: told.ok ? "sent" : "failed" });
}

export const checkAgain = (card: Card, account: string): void => void follow(idOf(card, account));
export const mailAgain = (card: Card, account: string): void => void mail(idOf(card, account));

/** Takes a finished one off its card. */
export function clear(card: Card, account: string): void {
  const { [idOf(card, account)]: tx, ...others } = all;
  if (tx && !isUnderWay(tx)) set(others);
}

/** After a reload: goes on with what this tab hadn't finished. */
export function resumeTransactions(): void {
  let kept: All;
  try {
    kept = JSON.parse(sessionStorage.getItem(KEPT) ?? "{}");
  } catch {
    return; // Storage is blocked: nothing was kept.
  }
  for (const [id, tx] of Object.entries(kept)) {
    if (all[id]) continue; // It is still running: only the page around it was built again.
    set({ ...all, [id]: tx });
    if (tx.stage.at === "signing") {
      finish(id, unsent("This page reloaded before it got the signature."));
    } else if (tx.mail) {
      void mail(id);
    } else {
      void follow(id);
    }
  }
}
