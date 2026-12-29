/**
 * wallet-request.ts: what waits for the visitor's approval in a wallet outside
 * this page, in its phone app or in a window of its own.
 *
 * The page asks the browser to bring the wallet up, and often it won't: Safari
 * opens a window only straight from a tap, not once a transaction has been
 * prepared, and Android follows a link to an app only within a few seconds of
 * one. So the request is on screen too, with a button that opens the wallet:
 * in the sign-in sheet (components/ConnectModal.tsx) while connecting, and in
 * the notice (components/WalletNotice.tsx) while signing.
 */

import { errorMessage } from "./errors.ts";

export interface WalletRequest {
  kind: "connect" | "sign";
  /** The wallet's name. */
  wallet: string;
  /** Brings the wallet up: a link to its app, or a call that opens its window. Null until it is ready. */
  open: string | (() => void) | null;
  /** Stops waiting for the answer. */
  cancel: () => void;
}

let waiting: WalletRequest | null = null;
const watchers = new Set<() => void>();

function setWaiting(next: WalletRequest | null) {
  waiting = next;
  watchers.forEach((tell) => tell());
}

/** The two halves of a useSyncExternalStore. */
export const currentRequest = (): WalletRequest | null => waiting;
export function watchRequest(tell: () => void): () => void {
  watchers.add(tell);
  return () => void watchers.delete(tell);
}

/**
 * Puts a request on screen until its answer comes, it is cancelled, or
 * `signal` calls it off. `send` makes the request, and calls `ready` with what
 * brings the wallet up as soon as there is one. `ready` answers whether the
 * request is still the one on screen.
 */
export async function ask<T>(
  kind: WalletRequest["kind"],
  wallet: string,
  send: (ready: (open: string | (() => void)) => boolean) => Promise<T>,
  signal?: AbortSignal
): Promise<T> {
  let cancel = () => {};
  const cancelled = new Promise<never>((_, reject) => {
    cancel = () => reject(new Error("Cancelled."));
  });
  signal?.addEventListener("abort", cancel);

  let mine: WalletRequest = { kind, wallet, open: null, cancel };
  setWaiting(mine);
  const ready = (open: string | (() => void)) => {
    if (waiting !== mine) return false;
    setWaiting((mine = { ...mine, open }));
    return true;
  };

  try {
    return await Promise.race([send(ready), cancelled]);
  } catch (err) {
    throw new Error(whyNot(err, wallet));
  } finally {
    if (waiting === mine) setWaiting(null);
  }
}

/**
 * A signature from a wallet that opens a window of its own. `sign` opens it,
 * and is called again when the visitor taps the button.
 */
export function signInWindow<T>(wallet: string, sign: () => Promise<T>): Promise<T> {
  return ask("sign", wallet, (ready) => {
    return new Promise<T>((resolve, reject) => {
      let windows = 0;
      const open = () => {
        const mine = ++windows;
        sign().then(resolve, (err) => {
          // GHOSTSIG says so when the browser blocked its window, and then the
          // button is still there to tap. Albedo and xBull never say anything.
          // An older window that is closed says nothing about the newer one.
          if (err?.ext !== "popup_blocked" && mine === windows) reject(err);
        });
      };
      ready(open);
      open();
    });
  });
}

/** Why a wallet didn't do what it was asked, for the visitor to read. */
export function whyNot(err: unknown, wallet: string): string {
  const message = errorMessage(err);
  if (/reject|declin|denied/i.test(message)) return `You declined in ${wallet}.`;
  // xBull's window, closed: the message is its event library's own.
  if (/popup was closed|no elements in sequence/i.test(message)) return `${wallet}'s window was closed.`;
  if (/expired|in time/i.test(message)) return `${wallet} didn't answer in time. Please try again.`;
  // The app ended the connection while a signature was waiting (lib/wallet-app.ts).
  if (/user disconnected/i.test(message)) return `${wallet} is no longer connected. Connect it again.`;
  // WalletConnect's relay, or a download that failed.
  if (/publish|socket|subscribing|interrupted|chunk/i.test(message)) {
    return `Couldn't reach ${wallet}. Check your connection and try again.`;
  }
  return message;
}
