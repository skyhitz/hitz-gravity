/**
 * wallet-request.ts: what waits for the visitor's approval in their wallet: in
 * its phone app, in a window of its own, or in its extension.
 *
 * The page asks the browser to bring the wallet up, and often it won't: Safari
 * opens a window only straight from a tap, not once a transaction has been
 * prepared, and Android follows a link to an app only within a few seconds of
 * one. And a wallet may never answer. So what waits is on screen too, with a
 * button that opens the wallet and one that gives up: in the sign-in sheet
 * (components/ConnectModal.tsx) while connecting, and in the notice
 * (components/WalletNotice.tsx) while signing.
 */

import { errorMessage } from "./errors.ts";

export interface WalletRequest {
  kind: "connect" | "sign";
  /** The wallet's name. */
  wallet: string;
  /** An extension, which comes up by itself: there is nothing to open. */
  extension?: boolean;
  /** Brings the wallet up: a link to its app, or a call that opens its window. Null until it is ready. */
  open: string | (() => void) | null;
  /** Stops waiting for the answer. */
  cancel: () => void;
}

type Asked = Pick<WalletRequest, "kind" | "wallet" | "extension"> & { signal?: AbortSignal };

/** Whether it reached the wallet, or at least its window or app can be opened. Until then nobody can approve it. */
export const isUp = (request: WalletRequest | null): boolean => !!request && (request.open !== null || !!request.extension);

/** Newest last. */
let waiting: readonly WalletRequest[] = [];
const watchers = new Set<() => void>();

function setWaiting(next: readonly WalletRequest[]) {
  waiting = next;
  watchers.forEach((tell) => tell());
}

/** The two halves of a useSyncExternalStore: the newest request of a kind. The one before it is back once it ends. */
export const currentRequest = (kind: WalletRequest["kind"]): WalletRequest | null =>
  waiting.filter((request) => request.kind === kind).pop() ?? null;
export function watchRequest(tell: () => void): () => void {
  watchers.add(tell);
  return () => void watchers.delete(tell);
}

/** Stops waiting for every signature: the account that would sign is no longer the one in use. */
export function cancelSignatures(): void {
  for (const { kind, cancel } of waiting) if (kind === "sign") cancel();
}

/**
 * Puts a request on screen until its answer comes, it is cancelled, or
 * `signal` calls it off. `send` makes the request, and calls `ready` with what
 * brings the wallet up as soon as there is one. `ready` answers whether anyone
 * still waits for the request.
 */
export async function ask<T>(
  { signal, ...request }: Asked,
  send: (ready: (open: string | (() => void)) => boolean) => Promise<T>
): Promise<T> {
  let cancel = () => {};
  const cancelled = new Promise<never>((_, reject) => {
    cancel = () => reject(new Error("Cancelled."));
  });
  signal?.addEventListener("abort", cancel);

  let mine: WalletRequest = { ...request, open: null, cancel };
  setWaiting([...waiting, mine]);
  const ready = (open: string | (() => void)) => {
    if (!waiting.includes(mine)) return false;
    const opened = { ...mine, open };
    setWaiting(waiting.map((one) => (one === mine ? opened : one)));
    mine = opened;
    return true;
  };

  try {
    return await Promise.race([send(ready), cancelled]);
  } catch (err) {
    throw new Error(whyNot(err, request.wallet));
  } finally {
    setWaiting(waiting.filter((one) => one !== mine));
  }
}

/**
 * Asks a wallet that opens a window of its own. `call` opens it, and is called
 * again when the visitor taps the button.
 */
export function askInWindow<T>(request: Asked, call: () => Promise<T>): Promise<T> {
  return ask(request, (ready) => {
    return new Promise<T>((resolve, reject) => {
      let windows = 0;
      const open = () => {
        const mine = ++windows;
        call().then(resolve, (err) => {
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
  // What browsers say when the visitor, or a private window, keeps a site from storing anything.
  if (/access is denied|operation is insecure/i.test(message)) {
    return `This browser doesn't let sites store data, and ${wallet} needs that. Allow it in the browser's settings, then try again.`;
  }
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
