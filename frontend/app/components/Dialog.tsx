"use client";

/**
 * Dialog: what the app shows over a page, as the browser's own modal dialog.
 * While it is up nothing behind it can be reached, by a tap, the keyboard or a
 * screen reader; Escape and Android's Back close it; and closing it puts the
 * focus back where it was. The page behind doesn't scroll (globals.css).
 *
 * The browser draws it above everything else, so it can be put anywhere in
 * the page. It scrolls when what is in it is taller than the screen.
 */

import { useLayoutEffect, useRef, type ReactNode } from "react";

interface Props {
  label: string;
  /** Escape or Android's Back was pressed: it is closed already, and has to come off the page. */
  onClose: () => void;
  /** How the page behind is dimmed. */
  className: string;
  children: ReactNode;
}

export default function Dialog({ label, onClose, className, children }: Props) {
  const ref = useRef<HTMLDialogElement>(null);

  useLayoutEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    // Taking it off the page doesn't give the focus back. Closing it first does.
    return () => dialog?.close();
  }, []);

  return (
    <dialog
      ref={ref}
      aria-label={label}
      className={`fixed inset-0 h-full max-h-none w-full max-w-none overflow-y-auto overscroll-contain bg-transparent text-foreground ${className}`}
      // Told late: in development React closes and reopens it as it mounts.
      onClose={(e) => {
        if (!e.currentTarget.open) onClose();
      }}
    >
      {children}
    </dialog>
  );
}
