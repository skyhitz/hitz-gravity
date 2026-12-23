/**
 * Pieces the on-chain section's cards share (OnchainPanels.tsx, OnchainLeverage.tsx, OnchainActivity.tsx).
 *
 * House style: no em-dashes.
 */
import type { ReactNode } from "react";
import { usd } from "./format";
import { accountText, explorerUrl } from "./onchainRows";

/** An account, contract or transaction on its chain's explorer, its full id on hover. */
export function OnLedger({ id, tx = false, children }: { id: string; tx?: boolean; children: ReactNode }) {
  return (
    <a href={explorerUrl(id, tx)} target="_blank" rel="noopener noreferrer" title={id} className="text-accent hover:underline">
      {children}
    </a>
  );
}

/** Who an account is, as far as anyone knows. */
export const Account = ({ id, label }: { id: string; label?: string | null }) => <OnLedger id={id}>{label ?? accountText(id)}</OnLedger>;

export function Stat({ label, value, sub, dot }: { label: string; value: string; sub?: string; dot?: string }) {
  return (
    <div className="min-w-0">
      <p className="flex items-center gap-1.5 text-[10px] uppercase tracking-[0.14em] text-muted">
        {dot ? <span aria-hidden className={`h-2 w-2 shrink-0 rounded-[2px] ${dot}`} /> : null}
        {label}
      </p>
      <p className="font-mono text-[18px] leading-snug">{value}</p>
      {sub ? <p className="text-[11px] leading-snug text-muted">{sub}</p> : null}
    </div>
  );
}

/** A share as a thin bar on its track; the number always stands beside it. */
export function Meter({ share, fill = "bg-accent" }: { share: number | null; fill?: string }) {
  return (
    <span aria-hidden className="block h-1 w-full overflow-hidden rounded-full bg-border">
      <span className={`block h-full rounded-full ${fill}`} style={{ width: `${Math.min(1, Math.max(0, share ?? 0)) * 100}%` }} />
    </span>
  );
}

/** A dollar figure with the amount behind it. */
export function Amount({ value, what }: { value: number | null; what?: string }) {
  return (
    <>
      <span className="block">{value === 0 ? "$0" : usd(value)}</span>
      {what ? <span className="block text-[11px] text-muted">{what}</span> : null}
    </>
  );
}

export const Note = ({ children }: { children: ReactNode }) => <p className="text-[11px] leading-snug text-muted">{children}</p>;

/** The one label whose words need a word: it says where the XLM came from, not whose wallet it is. */
export const LabelNote = ({ labels }: { labels: (string | null)[] }) =>
  labels.some((l) => l?.startsWith("SDF chain")) ? <Note>SDF chain: most of the XLM it received traces back to SDF; who owns it is not known.</Note> : null;

export const HEAD = "whitespace-nowrap py-1.5 pl-3 text-right text-[10px] font-normal uppercase tracking-[0.1em] text-muted lg:pl-6";
export const HEAD_FIRST = "py-1.5 text-left text-[10px] font-normal uppercase tracking-[0.1em] text-muted";
export const CELL = "whitespace-nowrap py-2 pl-3 text-right align-top font-mono text-[12px] tabular-nums lg:pl-6";
export const CELL_FIRST = "py-2 text-left align-top text-[12px]";

/** The same numbers on a phone, each under its label. */
export const Labeled = ({ label, children }: { label: ReactNode; children: ReactNode }) => (
  <div className="min-w-0">
    <dt className="text-[10px] uppercase tracking-[0.1em] text-muted">{label}</dt>
    <dd className="font-mono text-[12px] tabular-nums">{children}</dd>
  </div>
);
