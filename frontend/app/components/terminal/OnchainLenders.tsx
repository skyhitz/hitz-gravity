"use client";
/**
 * The lenders card: each lender's part of the debt, which picks its pools; every pool's size, use, rate and borrowers;
 * and in an opened pool its assets and its history. The numbers and words are in onchainRows.ts.
 *
 * House style: no em-dashes.
 */
import { useMemo, useState, type ReactNode } from "react";
import type { Result } from "../../lib/terminal";
import { Body, Panel, usePoll, usePollState } from "./Panels";
import { dayYear, pct, units, usd } from "./format";
import {
  lenderGroups,
  lenderNotes,
  lenders,
  lenderTotals,
  poolHistory,
  poolHolds,
  shareText,
  splitAssets,
  splitLenders,
  type Lender,
  type LenderAsset,
  type LenderGroup,
  type PoolInfo,
  type PoolStatus,
  type ReserveRow,
} from "./onchainRows";
import { Amount, CELL, CELL_FIRST, HEAD, HEAD_FIRST, Labeled, Meter, Note } from "./onchainUi";
import { TimePanes } from "./TimePanes";

/** The pools are read every hour, and only the newest reading is shown: this far back is enough. */
export const READ_SPAN_MS = 12 * 3_600_000;

const STATUS: Record<Exclude<PoolStatus, "active">, { cls: string; means: string }> = {
  "on ice": { cls: "bg-orange/15 text-orange", means: "On ice: no new borrowing." },
  frozen: { cls: "bg-red/15 text-red", means: "Frozen: no new deposits or borrowing." },
  setup: { cls: "bg-border text-muted", means: "Setup: not open yet." },
};

const StatusTag = ({ status }: { status: PoolStatus | null }) =>
  status === null || status === "active" ? null : <span className={`shrink-0 whitespace-nowrap rounded px-1.5 py-px font-mono text-[10px] ${STATUS[status].cls}`}>{status}</span>;

const rate = (apr: number | null) => (apr === null ? "n/a" : pct(apr * 100, 2, false));
const poolsText = (n: number) => (n === 1 ? "1 pool" : `${n} pools`);

/** Each lender's part of the debt; one of them picked shows its pools alone. */
function Groups({ groups, picked, onPick }: { groups: LenderGroup[]; picked: string | null; onPick: (name: string | null) => void }) {
  const borrowedUsd = groups.reduce((s, g) => s + g.borrowedUsd, 0);
  const all = { name: "All", borrowedUsd, pools: groups.reduce((s, g) => s + g.pools, 0) };
  return (
    <div role="group" aria-label="Lender" className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
      {[all, ...groups].map((g, i) => {
        const name = i ? g.name : null;
        const isOn = picked === name;
        return (
          <button
            key={g.name}
            type="button"
            aria-pressed={isOn}
            onClick={() => onPick(name)}
            className={`space-y-1 rounded-lg border px-2.5 py-2 text-left ${isOn ? "border-accent bg-accent/10" : "border-border-soft hover:border-border hover:bg-card-hover"}`}
          >
            <span className="flex items-baseline justify-between gap-2 text-[12px]">
              {g.name}
              <span className="shrink-0 text-[10px] text-muted">{poolsText(g.pools)}</span>
            </span>
            <span className="block font-mono text-[14px] tabular-nums">{usd(g.borrowedUsd)}</span>
            <Meter share={borrowedUsd ? g.borrowedUsd / borrowedUsd : 0} />
          </button>
        );
      })}
    </div>
  );
}

function PoolButton({ lender, open, onToggle, children }: { lender: Lender; open: boolean; onToggle: () => void; children?: ReactNode }) {
  return (
    <button type="button" aria-expanded={open} onClick={onToggle} className="flex min-w-0 max-w-full items-center gap-2 text-left hover:text-accent">
      {/* U+25B8, not U+25B6: iPhones draw that one as an emoji button. */}
      <span aria-hidden className={`shrink-0 text-[13px] leading-none text-muted transition-transform ${open ? "rotate-90" : ""}`}>
        ▸
      </span>
      <span className="truncate">{lender.name}</span>
      {children}
    </button>
  );
}

function AssetRow({ asset: a }: { asset: LenderAsset }) {
  return (
    <tr className="bg-background/50">
      <th scope="row" className={`${CELL_FIRST} max-w-0 truncate pl-5 font-mono font-normal`}>
        {a.symbol}
      </th>
      <td className={CELL}>
        <Amount value={a.suppliedUsd} what={units(a.supplied)} />
      </td>
      <td className={CELL}>
        <Amount value={a.borrowedUsd} what={units(a.borrowed)} />
      </td>
      <td className={CELL}>{shareText(a.used)}</td>
      <td className={CELL}>{rate(a.borrowApr)}</td>
      <td className={CELL}>{rate(a.supplyApr)}</td>
    </tr>
  );
}

const idleText = (n: number) => (n === 1 ? "1 more asset that nobody borrows" : `${n} more assets that nobody borrows`);

/** The opened pool by day, from the first day it was read. */
function History({ res, pool }: { res: Result<{ rows: ReserveRow[] }> | null; pool: string }) {
  if (!res) return <div className="shimmer h-24 rounded" />;
  if (!res.ok) return <Note>{res.status === 429 ? "Its history will load shortly: too many requests for now." : "Its history did not load; it will try again."}</Note>;
  const { days, panes } = poolHistory(res.data.rows, pool);
  if (days.length < 2) return <Note>{days.length ? `Its history starts on ${dayYear(days[0])}: the chart needs a second day.` : "It has no history yet."}</Note>;
  return <TimePanes days={days} panes={panes} label="The pool by day" first={110} others={64} />;
}

export function LendersPanel({ version, className }: { version: number; className?: string }) {
  const res = usePoll<{ rows: ReserveRow[]; pools?: PoolInfo[] }>("lending", { resolution: "1h" }, 300_000, version, READ_SPAN_MS);
  const [lender, setLender] = useState<string | null>(null);
  // The largest pool is open until the reader opens another or closes it.
  const [picked, setPicked] = useState<string | null | undefined>(undefined);
  const [all, setAll] = useState(false);

  const read = res?.ok ? res.data : null;
  const list = useMemo(() => (read ? lenders(read.rows, read.pools) : []), [read]);
  const groups = lenderGroups(list);
  const its = lender === null ? list : list.filter((l) => l.lender === lender);
  const { main, small } = splitLenders(its);
  const shown = all || !main.length ? its : main;
  const open = picked === undefined ? (shown[0]?.pool ?? null) : picked;
  const daily = usePollState<{ rows: ReserveRow[] }>("lending", { pool: open ?? undefined, resolution: "1d" }, 600_000, version, undefined, open !== null);

  const toggle = (l: Lender) => () => setPicked(l.pool === open ? null : l.pool);
  const pick = (name: string | null) => {
    setLender(name);
    setPicked(undefined);
    setAll(false);
  };
  return (
    <Panel title="Lenders" sub="What each pool holds and lends, and at what rate" meta={res?.ok ? res.meta : undefined} className={className}>
      <Body res={res} what="Every lending pool: supplied, borrowed, rates and borrowers">
        {() => {
          if (!list.length) return <p className="text-xs text-muted">No pool was read in the last 12 hours.</p>;
          const newest = Math.max(...list.map((l) => l.t));
          const sum = lenderTotals(its);
          const meanings = (["on ice", "frozen", "setup"] as const).filter((s) => shown.some((l) => l.status === s)).map((s) => STATUS[s].means);
          if (shown.some((l) => l.lender === "Precept")) meanings.push("Precept: Templar's pools on Stellar; its others are on NEAR.");
          const opened = shown.find((l) => l.pool === open);
          const { main: assets, idle } = splitAssets(opened?.assets ?? []);
          const history = <History res={daily.current ? daily.res : null} pool={open ?? ""} />;
          return (
            <div className="space-y-3">
              {groups.length > 1 ? <Groups groups={groups} picked={lender} onPick={pick} /> : null}
              {/* The last column stands off the edge: an opened pool has a ground of its own. */}
              <table className="hidden w-full md:table [&_tr>*:last-child]:pr-2">
                <thead>
                  <tr>
                    <th scope="col" className={`${HEAD_FIRST} w-full`}>
                      Pool
                    </th>
                    {["Supplied", "Borrowed", "Used", "Borrow rate", "Borrowers"].map((h) => (
                      <th key={h} scope="col" className={HEAD}>
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                {shown.map((l) => (
                  <tbody key={l.pool} className="border-t border-border-soft">
                    <tr className="hover:bg-card-hover">
                      <th scope="row" className={`${CELL_FIRST} max-w-0 font-normal`}>
                        <PoolButton lender={l} open={l.pool === open} onToggle={toggle(l)} />
                        <span className="flex flex-wrap items-center gap-x-2 pl-4 text-[11px] text-muted">
                          <StatusTag status={l.status} />
                          {lenderNotes(l, newest).map((n) => (
                            <span key={n}>{n}</span>
                          ))}
                        </span>
                      </th>
                      <td className={CELL}>
                        <Amount value={l.suppliedUsd} what={poolHolds(l, "supplied")} />
                      </td>
                      <td className={CELL}>
                        <Amount value={l.borrowedUsd} what={poolHolds(l, "borrowed")} />
                      </td>
                      <td className={CELL}>
                        <span className="ml-auto flex w-24 items-center gap-2">
                          <Meter share={l.used} />
                          <span className="w-10 shrink-0">{shareText(l.used)}</span>
                        </span>
                      </td>
                      <td className={CELL}>
                        {l.rate ? (
                          <>
                            <span className="text-[11px] text-muted">{l.rate.symbol}</span> {rate(l.rate.apr)}
                          </>
                        ) : null}
                      </td>
                      <td className={CELL}>{l.borrowers ?? ""}</td>
                    </tr>
                    {l === opened ? (
                      <>
                        {assets.length ? (
                          <tr className="bg-background/50">
                            <th scope="col" className={`${HEAD_FIRST} pl-5`}>
                              Asset
                            </th>
                            {["Supplied", "Borrowed", "Used", "Borrow rate", "Supply rate"].map((h) => (
                              <th key={h} scope="col" className={HEAD}>
                                {h}
                              </th>
                            ))}
                          </tr>
                        ) : null}
                        {assets.map((a) => (
                          <AssetRow key={a.asset} asset={a} />
                        ))}
                        <tr className="bg-background/50">
                          <td colSpan={6} className="space-y-2 px-5 pb-3 pt-2">
                            {idle ? <Note>{idleText(idle)}</Note> : null}
                            {history}
                          </td>
                        </tr>
                      </>
                    ) : null}
                  </tbody>
                ))}
                <tfoot className="border-t border-border">
                  <tr>
                    <th scope="row" className={`${CELL_FIRST} pl-4 font-normal text-muted`}>
                      {its.length === 1 ? "1 pool" : `All ${its.length} pools`}
                    </th>
                    <td className={CELL}>
                      <Amount value={sum.suppliedUsd} />
                    </td>
                    <td className={CELL}>
                      <Amount value={sum.borrowedUsd} />
                    </td>
                    <td className={CELL}>{shareText(sum.used)}</td>
                    <td />
                    <td />
                  </tr>
                </tfoot>
              </table>

              <div className="md:hidden">
                <Note>
                  {usd(sum.suppliedUsd)} supplied and {usd(sum.borrowedUsd)} borrowed in {poolsText(its.length)}
                </Note>
                <ul className="divide-y divide-border-soft">
                  {shown.map((l) => (
                    <li key={l.pool} className="space-y-1.5 py-2.5">
                      <div className="flex items-center justify-between gap-2 text-[13px]">
                        <PoolButton lender={l} open={l.pool === open} onToggle={toggle(l)}>
                          <StatusTag status={l.status} />
                        </PoolButton>
                        {l.borrowers === null ? null : <span className="shrink-0 text-[11px] text-muted">{l.borrowers === 1 ? "1 borrower" : `${l.borrowers} borrowers`}</span>}
                      </div>
                      {lenderNotes(l, newest).map((n) => (
                        <Note key={n}>{n}</Note>
                      ))}
                      <dl className="grid grid-cols-4 gap-2">
                        <Labeled label="Supplied">{usd(l.suppliedUsd)}</Labeled>
                        <Labeled label="Borrowed">{usd(l.borrowedUsd)}</Labeled>
                        <Labeled label="Used">{shareText(l.used)}</Labeled>
                        <Labeled
                          label={
                            l.rate ? (
                              <>
                                <span className="normal-case">{l.rate.symbol}</span> rate
                              </>
                            ) : (
                              "Rate"
                            )
                          }
                        >
                          {l.rate ? rate(l.rate.apr) : "n/a"}
                        </Labeled>
                      </dl>
                      <Meter share={l.used} />
                      {l === opened ? (
                        <div className="space-y-3 rounded bg-background/50 p-2">
                          <ul className="space-y-2">
                            {assets.map((a) => (
                              <li key={a.asset}>
                                <p className="truncate font-mono text-[12px]">{a.symbol}</p>
                                <dl className="grid grid-cols-4 gap-2">
                                  <Labeled label="Supplied">
                                    <Amount value={a.suppliedUsd} what={units(a.supplied)} />
                                  </Labeled>
                                  <Labeled label="Borrowed">
                                    <Amount value={a.borrowedUsd} what={units(a.borrowed)} />
                                  </Labeled>
                                  <Labeled label="Borrow">{rate(a.borrowApr)}</Labeled>
                                  <Labeled label="Supply">{rate(a.supplyApr)}</Labeled>
                                </dl>
                              </li>
                            ))}
                          </ul>
                          {idle ? <Note>{idleText(idle)}</Note> : null}
                          {history}
                        </div>
                      ) : null}
                    </li>
                  ))}
                </ul>
              </div>

              {main.length && small.length ? (
                <button type="button" aria-expanded={all} onClick={() => setAll(!all)} className="mcard-toggle">
                  {all ? "Hide" : "Show"} {small.length} small or idle pool{small.length === 1 ? "" : "s"}
                </button>
              ) : null}
              {meanings.length ? <Note>{meanings.join(" ")}</Note> : null}
            </div>
          );
        }}
      </Body>
    </Panel>
  );
}
