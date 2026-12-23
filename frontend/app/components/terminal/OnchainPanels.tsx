"use client";
/**
 * The HITZ Terminal's on-chain section, top to bottom: its figures, on-chain leverage (OnchainLeverage.tsx), the lenders
 * (OnchainLenders.tsx) beside what wallets did (OnchainActivity.tsx), the liquidations beside the liquidation ladder,
 * the borrowers, and the Stellar DeFi map. The data worker measures all of it from the ledgers; the numbers and words
 * are in onchainRows.ts, onchainLeverage.ts and defiSeries.ts.
 *
 * A part the visitor's plan does not open asks for nothing and is named at the end, with the plan that opens it. That is
 * read from the plan table: nothing here decides access, the server does.
 *
 * House style: no em-dashes.
 */
import { useState } from "react";
import type { PlanId, PublicPlan, Result } from "../../lib/terminal";
import { Body, Panel, usePoll } from "./Panels";
import { comparableTotals, heldView, joinedLate, joinedText, type DefiAnswer } from "./defiSeries";
import { day, pct, price, short, timeUtc, usd, xlm } from "./format";
import { ActivityPanel } from "./OnchainActivity";
import { LendersPanel, READ_SPAN_MS } from "./OnchainLenders";
import { OnchainLeveragePanel, OnchainSummary } from "./OnchainLeverage";
import { LEVERAGE_FROM, type LeverageAnswer, type LeverageNow } from "./onchainLeverage";
import {
  assetsText,
  BAND_TEXT,
  bandPrice,
  borrowerTotals,
  gapText,
  holding,
  isNear,
  ladderPrice,
  liquidationLine,
  movesText,
  pricedRows,
  rungs,
  shareText,
  sortBorrowers,
  splitDust,
  sumRungs,
  toLiquidation,
  totalTile,
  unmatchedText,
  unreadText,
  type BorrowerKey,
  type BorrowerRow,
  type LadderRow,
  type Liquidation,
  type LiquidationsAnswer,
  type PoolInfo,
  type Unmatched,
} from "./onchainRows";
import { Account, Amount, CELL, CELL_FIRST, HEAD, HEAD_FIRST, LabelNote, Labeled, Meter, Note, OnLedger, Stat } from "./onchainUi";
import { opensWith, planOpens } from "./planReach";
import { TimePanes } from "./TimePanes";

const DAY_MS = 86_400_000;

// ─── The liquidation ladder ───────────────────────────────────────────────────

const accountsText = (n: number) => (n === 1 ? "1 account" : `${n} accounts`);

export function LadderPanel({ version, now, className }: { version: number; now: Pick<LeverageNow, "late" | "unmatched"> | null; className?: string }) {
  const res = usePoll<{ rows: LadderRow[] }>("ladder", { resolution: "1h" }, 300_000, version, READ_SPAN_MS);
  return (
    <Panel title="If XLM falls" sub="The debt each fall would liquidate" meta={res?.ok ? res.meta : undefined} className={className}>
      <Body res={res} what="The liquidation ladder: the debt each fall in XLM would liquidate">
        {(d) => {
          if (!d.rows.length) return <p className="text-xs text-muted">No borrower was read in the last 12 hours.</p>;
          const ladder = rungs(d.rows);
          const at = ladderPrice(d.rows);
          const near = sumRungs(ladder.filter((r) => r.band <= 10));
          const far = sumRungs(ladder.filter((r) => r.band > 10));
          const rise = rungs(d.rows, "short");
          const riseAll = sumRungs(rise);
          const riseNear = sumRungs(rise.filter((r) => r.band <= 10));
          const top = Math.max(1, ...ladder.map((r) => r.debtUsd));
          const missing = now ? [unreadText(now.late), unmatchedText(now.unmatched)].filter((m) => m !== null).join(" ") : "";
          return (
            <div className="space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <Stat
                  dot="bg-red"
                  label="Within 10%"
                  value={near.debtUsd ? usd(near.debtUsd) : "$0"}
                  sub={near.accounts ? `${accountsText(near.accounts)}, ${xlm(near.collateralXlm)} XLM behind it` : "no account"}
                />
                <Stat
                  dot="bg-accent"
                  label="Further away"
                  value={far.debtUsd ? usd(far.debtUsd) : "$0"}
                  sub={far.accounts ? `${accountsText(far.accounts)}, ${xlm(far.collateralXlm)} XLM behind it` : "no account"}
                />
              </div>
              <table className="w-full">
                <thead>
                  <tr>
                    <th scope="col" className={HEAD_FIRST}>
                      Fall
                    </th>
                    <th scope="col" className={HEAD}>
                      XLM at
                    </th>
                    <td className="w-full" />
                    <th scope="col" className={HEAD}>
                      Debt
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {ladder.map((r) => (
                    <tr key={r.band} className="group hover:bg-card-hover">
                      <th scope="row" className="whitespace-nowrap py-1.5 text-left font-mono text-[11px] font-normal">
                        {BAND_TEXT[r.band]}
                      </th>
                      <td className="whitespace-nowrap py-1.5 pl-3 text-right font-mono text-[11px] tabular-nums text-muted">{bandPrice(at, r.band)}</td>
                      <td className="relative py-1.5 pl-3">
                        {r.debtUsd ? (
                          <span aria-hidden className={`block h-2.5 min-w-[2px] rounded-r-[4px] ${r.band <= 10 ? "bg-red" : "bg-accent"}`} style={{ width: `${(r.debtUsd / top) * 100}%` }} />
                        ) : null}
                        {r.debtUsd ? (
                          <span className="ts-tip hidden group-hover:block" style={{ top: "auto", bottom: "100%", left: "50%" }}>
                            <b>{usd(r.debtUsd)}</b>
                            <span>
                              {accountsText(r.accounts)}, {xlm(r.collateralXlm)} XLM behind it
                            </span>
                          </span>
                        ) : null}
                      </td>
                      <td className={`whitespace-nowrap py-1.5 pl-3 text-right font-mono text-[11px] tabular-nums ${r.debtUsd ? "" : "text-muted"}`}>{r.debtUsd ? usd(r.debtUsd) : "$0"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <Note>
                Debt backed by XLM at every lender, from XLM at {price(at)}.{missing ? ` ${missing}` : ""}
              </Note>
              {riseAll.debtUsd ? (
                <Note>
                  A rise liquidates those who borrowed XLM instead: {usd(riseAll.debtUsd)} from {accountsText(riseAll.accounts)}, {riseNear.debtUsd ? usd(riseNear.debtUsd) : "none"} within 10%.
                </Note>
              ) : null}
            </div>
          );
        }}
      </Body>
    </Panel>
  );
}

// ─── Liquidations ─────────────────────────────────────────────────────────────

/** The newest ones of the last 30 days (a week on Free: the server decides). */
const LIQUIDATIONS_READ = 50;

const when = (t: number) => `${day(t)}, ${timeUtc(t)}`;

function LiquidationWhen({ l }: { l: Liquidation }) {
  return l.tx_hash ? (
    <OnLedger id={l.tx_hash} tx>
      {when(l.t)}
    </OnLedger>
  ) : (
    <>{when(l.t)}</>
  );
}

const outcomeTone = (l: Liquidation) => (l.status === "open" ? "text-orange" : l.status === "cancelled" ? "text-muted" : "");
const discountText = (l: Liquidation) => (l.discount === null ? "" : pct(l.discount * 100, 1, false));

export function OnchainLiquidationsPanel({ res, isBeside, className }: {
  res: Result<LiquidationsAnswer> | null;
  /** Another card stands beside it on a wide screen: the list then fills that card's height, and scrolls. */
  isBeside: boolean;
  className?: string;
}) {
  return (
    <Panel title="On-chain liquidations" sub="One line each: what was sold to repay what" meta={res?.ok ? res.meta : undefined} className={className}>
      <Body res={res} what="On-chain liquidations">
        {(d) => {
          // A data worker from before this list existed sends only raw auction events.
          if (!d.liquidations) return <p className="text-xs text-muted">This list is being rebuilt and will be back soon.</p>;
          const list = d.liquidations;
          const totals = d.totals ?? [];
          // Who bought comes only with Institutional.
          const hasBuyers = list.some((l) => l.fillers?.length);
          return (
            <div className="flex h-full flex-col gap-3">
              {totals.length ? (
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                  {totals.map((t) => (
                    <div key={t.days ?? "all"} className={t.days === null ? "col-span-2 sm:col-span-1" : ""}>
                      <Stat {...totalTile(t)} />
                    </div>
                  ))}
                  {totals.length === 1 ? (
                    <p className="self-center text-[11px] text-muted sm:col-span-2">
                      30 days of liquidations and the all-time total open with the Trader plan.{" "}
                      <a href="#pricing" className="text-accent hover:underline">
                        See plans
                      </a>
                    </p>
                  ) : null}
                </div>
              ) : null}
              {d.loading ? <Note>{gapText(d.loading)}</Note> : null}
              {list.length ? (
                <div className={isBeside ? "xl:relative xl:min-h-[300px] xl:flex-1" : ""}>
                  <div
                    tabIndex={0}
                    role="region"
                    aria-label="Liquidations, newest first"
                    className={`max-h-[360px] overflow-auto rounded outline-none focus-visible:ring-1 focus-visible:ring-accent ${isBeside ? "xl:absolute xl:inset-0 xl:max-h-none" : ""}`}
                  >
                    <table className="hidden w-full md:table">
                      <thead className="sticky top-0 z-10 bg-card">
                        <tr>
                          {["When (UTC)", "Pool", hasBuyers ? "Account, buyer" : "Account"].map((h) => (
                            <th key={h} scope="col" className={`${HEAD_FIRST} whitespace-nowrap pr-3 lg:pr-6 ${h === "Pool" ? "w-full" : ""}`}>
                              {h}
                            </th>
                          ))}
                          {["Sold", "Repaid", "Discount", "Took"].map((h) => (
                            <th key={h} scope="col" className={HEAD}>
                              {h}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-border-soft">
                        {list.map((l) => {
                          const x = liquidationLine(l);
                          return (
                            <tr key={l.id} className="hover:bg-card-hover">
                              <td className={`${CELL_FIRST} whitespace-nowrap pr-3 font-mono tabular-nums lg:pr-6`}>
                                <LiquidationWhen l={l} />
                              </td>
                              <td className={`${CELL_FIRST} pr-3 lg:pr-6`}>{l.pool_name ?? short(l.pool)}</td>
                              <td className={`${CELL_FIRST} whitespace-nowrap pr-3 font-mono`}>
                                {l.account ? <Account id={l.account} /> : "n/a"}
                                {l.fillers?.length ? (
                                  <span className="block text-[11px] text-muted">
                                    to <Account id={l.fillers[0]} />
                                    {l.fillers.length > 1 ? ` +${l.fillers.length - 1}` : ""}
                                  </span>
                                ) : null}
                              </td>
                              <td className={CELL}>
                                <Amount value={x.collateralUsd} what={`${x.sold ? "" : "offers "}${assetsText(l.collateral)}`} />
                              </td>
                              <td className={CELL}>
                                <Amount value={x.debtUsd} what={`${x.sold ? "" : "owes "}${assetsText(l.debt)}`} />
                              </td>
                              <td className={CELL}>{discountText(l)}</td>
                              <td className={`${CELL} ${outcomeTone(l)}`}>
                                {/* Words in place of a time may take two lines. */}
                                <span className={l.status === "filled" ? "" : "whitespace-normal"}>{x.outcome}</span>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                    <ul className="divide-y divide-border-soft md:hidden">
                      {list.map((l) => {
                        const x = liquidationLine(l);
                        return (
                          <li key={l.id} className="space-y-1.5 py-2.5">
                            <div className="flex items-baseline justify-between gap-2 text-[12px]">
                              <span className="truncate">{l.pool_name ?? short(l.pool)}</span>
                              <span className="shrink-0 font-mono">
                                <LiquidationWhen l={l} />
                              </span>
                            </div>
                            <dl className="grid grid-cols-4 gap-2">
                              <Labeled label={x.sold ? "Sold" : "Offers"}>
                                <Amount value={x.collateralUsd} what={assetsText(l.collateral)} />
                              </Labeled>
                              <Labeled label={x.sold ? "Repaid" : "Owes"}>
                                <Amount value={x.debtUsd} what={assetsText(l.debt)} />
                              </Labeled>
                              <Labeled label="Discount">{discountText(l) || "n/a"}</Labeled>
                              <Labeled label={l.status === "filled" ? "Took" : "Status"}>
                                <span className={outcomeTone(l)}>{x.outcome}</span>
                              </Labeled>
                            </dl>
                            <p className="font-mono text-[11px] text-muted">
                              {l.account ? <Account id={l.account} /> : "n/a"}
                              {l.fillers?.length ? (
                                <>
                                  {" bought by "}
                                  <Account id={l.fillers[0]} />
                                  {l.fillers.length > 1 ? ` +${l.fillers.length - 1}` : ""}
                                </>
                              ) : null}
                            </p>
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                </div>
              ) : (
                <p className="text-xs text-muted">No liquidation in this window.</p>
              )}
              {list.length >= LIQUIDATIONS_READ ? <Note>The {LIQUIDATIONS_READ} newest.</Note> : null}
            </div>
          );
        }}
      </Body>
    </Panel>
  );
}

// ─── The Stellar DeFi map ─────────────────────────────────────────────────────

/** Above any asset's worth, so each protocol comes as one row a day: this card shows protocols, not assets. */
const ONE_ROW_EACH = 1_000_000_000_000;

export function DefiPanel({ res }: { res: Result<DefiAnswer> | null }) {
  return (
    <Panel title="Stellar DeFi" sub="What each protocol holds and lends, by day" meta={res?.ok ? res.meta : undefined}>
      <Body res={res} what="The Stellar DeFi map">
        {(d) => {
          if (!d.rows.length) return <p className="text-xs text-muted">No day recorded yet.</p>;
          const latest = d.rows.reduce((m, r) => (r.day > m ? r.day : m), "");
          const byProtocol = new Map<string, { name: string; held: number; borrowed: number }>();
          for (const r of d.rows.filter((x) => x.day === latest)) {
            const p = byProtocol.get(r.protocol) ?? { name: r.name, held: 0, borrowed: 0 };
            p.held += r.held_usd ?? 0;
            p.borrowed += r.borrowed_usd ?? 0;
            byProtocol.set(r.protocol, p);
          }
          const rows = [...byProtocol.values()].sort((a, b) => b.held - a.held);
          // A protocol or a pool joining the map is not growth: the line has only what was measured all along, and in full.
          const late = joinedLate(d.rows);
          const { points, from, short: left } = comparableTotals(
            d.rows.filter((r) => !late.some((p) => p.protocol === r.protocol)),
            d.incomplete,
          );
          const joined = joinedText(late);
          const latestShort = (d.incomplete ?? []).find((s) => latest >= s.from && latest <= s.to);
          return (
            <div className="gap-6 space-y-3 xl:grid xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)] xl:space-y-0">
              <div className="min-w-0 space-y-2">
                {points.length > 1 ? <TimePanes {...heldView(points)} label="What the protocols hold, by day" first={220} /> : null}
                {from ? (
                  <Note>
                    {points.length > 1
                      ? `Totals from ${day(from)}, the first day every protocol in the line was measured.`
                      : `The totals line needs two days with every protocol listed; the first was ${day(from)}.`}
                  </Note>
                ) : null}
                {left ? <Note>{`${left.from === left.to ? `${day(left.from)} is` : `${day(left.from)} to ${day(left.to)} are`} not in the line: Blend's largest pool was not read yet.`}</Note> : null}
                {joined ? <Note>{joined}</Note> : null}
              </div>
              <div className="min-w-0 space-y-2">
                <table className="w-full">
                  <thead>
                    <tr>
                      <th scope="col" className={HEAD_FIRST}>
                        {day(latest)}
                      </th>
                      <th scope="col" className={HEAD}>
                        Held
                      </th>
                      <th scope="col" className={HEAD}>
                        Lent out
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border-soft">
                    {rows.map((p) => (
                      <tr key={p.name}>
                        <th scope="row" className="py-1 text-left text-[12px] font-normal">
                          {p.name}
                        </th>
                        <td className="py-1 pl-3 text-right font-mono text-[12px] tabular-nums">{usd(p.held)}</td>
                        <td className="py-1 pl-3 text-right font-mono text-[12px] tabular-nums text-muted">{p.borrowed ? usd(p.borrowed) : ""}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {latestShort ? <Note>{`${latestShort.name} is short on ${day(latest)}: its largest pool was not read yet.`}</Note> : null}
                {byProtocol.has("templar-lending") ? <Note>Templar also holds coins that are not on Stellar, such as BTC and ZEC. They are not counted here.</Note> : null}
              </div>
            </div>
          );
        }}
      </Body>
    </Panel>
  );
}

// ─── Borrowers (Institutional) ────────────────────────────────────────────────

const BORROWERS_READ = 500;
const BORROWERS_SHOWN = 12;
const SORTS: { key: BorrowerKey; label: string; desc: boolean }[] = [
  { key: "debt", label: "Debt", desc: true },
  { key: "health", label: "Health", desc: false },
  { key: "distance", label: "Distance", desc: false },
];

/** One side of a position; an account with no collateral left (a bad debt) says so once. */
const Side = ({ value, holds }: { value: number | null; holds: string }) => (holds === "none" ? <span className="text-muted">none</span> : <Amount value={value} what={holds} />);

function Who({ r }: { r: BorrowerRow }) {
  return (
    <>
      <Account id={r.account} label={r.label} />
      {r.position ? <span className="text-muted"> #{r.position}</span> : null}
      {r.label ? <span className="block text-[11px] text-muted">{short(r.account)}</span> : null}
    </>
  );
}

/** What must happen for the loan to be liquidated: "XLM -78.0%", "collateral -9.9%", or "now". */
function Move({ r }: { r: BorrowerRow }) {
  const at = toLiquidation(r);
  if (!at) return <span className="text-muted">n/a</span>;
  const words = movesText(at.move);
  return (
    <>
      {words === "now" ? null : <span className="text-[11px] text-muted">{at.of} </span>}
      <span className={isNear(r) ? "text-red" : ""}>{words}</span>
    </>
  );
}

const MoveMeter = ({ r }: { r: BorrowerRow }) => <Meter share={Math.abs(toLiquidation(r)?.move ?? 0)} fill={isNear(r) ? "bg-red" : "bg-accent"} />;
/** XLM's price at that point, where XLM decides it. */
const atPrice = (r: BorrowerRow) => (r.liq_price === null ? null : `at ${price(r.liq_price)}`);

export function BorrowersPanel({ version }: { version: number }) {
  const res = usePoll<{ rows: BorrowerRow[]; pools?: PoolInfo[]; unmatched?: Unmatched[]; symbols?: Record<string, string>; prices?: Record<string, number> }>("borrowers", { limit: BORROWERS_READ }, 600_000, version);
  const [sort, setSort] = useState<{ key: BorrowerKey; desc: boolean }>({ key: "debt", desc: true });
  const [all, setAll] = useState(false);
  // The same column again turns the order around; another starts with its most telling end.
  const by = (key: BorrowerKey) => () => setSort((s) => (s.key === key ? { key, desc: !s.desc } : { key, desc: SORTS.find((x) => x.key === key)!.desc }));
  return (
    <Panel title="Borrowers" sub="Each loan, and what would liquidate it" meta={res?.ok ? res.meta : undefined}>
      <Body res={res} what="The borrower map: each account's debt and liquidation price">
        {(d) => {
          if (!d.rows.length) return <p className="text-xs text-muted">No borrower recorded yet.</p>;
          const rows = pricedRows(d.rows);
          const t = borrowerTotals(rows);
          const names = new Map((d.pools ?? []).map((p) => [p.pool, p.name]));
          const poolName = (id: string) => names.get(id) ?? short(id);
          const { main, dust } = splitDust(rows);
          const sorted = sortBorrowers(main, sort.key, sort.desc);
          const shown = all ? sorted : sorted.slice(0, BORROWERS_SHOWN);
          const collateral = (r: BorrowerRow) => <Side value={r.collateral_usd} holds={holding(r.collateral ?? {}, d.symbols, d.prices)} />;
          const debt = (r: BorrowerRow) => <Side value={r.debt_usd} holds={holding(r.debt ?? {}, d.symbols, d.prices)} />;
          const keyOf = (r: BorrowerRow) => `${r.pool}-${r.account}-${r.position ?? ""}`;
          const unmatched = unmatchedText(d.unmatched);
          return (
            <div className="space-y-3">
              <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
                <Stat label={rows.length >= BORROWERS_READ ? "Largest accounts" : "Accounts"} value={t.accounts.toLocaleString("en-US")} sub={`in ${new Set(rows.map((r) => r.pool)).size} pools`} />
                <Stat label="Owed" value={usd(t.debtUsd)} sub="by all of them, with interest" />
                <Stat label="Largest account" value={shareText(t.largestShare)} sub="of what they owe" />
                <Stat label="Within 10%" value={t.near.debtUsd ? usd(t.near.debtUsd) : "$0"} sub={`${accountsText(t.near.accounts)} near liquidation`} />
              </div>
              {unmatched ? <Note>{unmatched} It is not listed here.</Note> : null}

              <table className="hidden w-full md:table">
                <thead>
                  <tr>
                    <th scope="col" className={HEAD_FIRST}>
                      Account
                    </th>
                    <th scope="col" className={`${HEAD_FIRST} w-1/3`}>
                      Pool
                    </th>
                    <th scope="col" className={HEAD}>
                      Collateral
                    </th>
                    {SORTS.map((s) => (
                      <th key={s.key} scope="col" aria-sort={sort.key !== s.key ? "none" : sort.desc ? "descending" : "ascending"} className={HEAD}>
                        <button type="button" onClick={by(s.key)} className={`uppercase tracking-[0.1em] hover:text-foreground ${sort.key === s.key ? "text-foreground" : ""}`}>
                          {sort.key === s.key ? <span aria-hidden>{sort.desc ? "↓ " : "↑ "}</span> : null}
                          {s.label}
                        </button>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-border-soft">
                  {shown.map((r) => (
                    <tr key={keyOf(r)} className="hover:bg-card-hover">
                      <th scope="row" className={`${CELL_FIRST} whitespace-nowrap pr-3 font-mono font-normal lg:pr-6`}>
                        <Who r={r} />
                      </th>
                      <td className={CELL_FIRST}>{poolName(r.pool)}</td>
                      <td className={CELL}>{collateral(r)}</td>
                      <td className={CELL}>{debt(r)}</td>
                      <td className={CELL}>{r.health === null ? <span className="text-muted">n/a</span> : r.health.toFixed(2)}</td>
                      <td className={CELL}>
                        <span className="flex items-center justify-end gap-2">
                          <span className="w-14 shrink-0">
                            <MoveMeter r={r} />
                          </span>
                          <span className="w-[7.75rem] shrink-0">
                            <Move r={r} />
                          </span>
                        </span>
                        <span className="block text-[11px] text-muted">{atPrice(r)}</span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>

              <div className="space-y-1 md:hidden">
                <div className="mcard-seg w-fit max-w-full overflow-x-auto" role="group" aria-label="Sort by">
                  {SORTS.map((s) => (
                    <button key={s.key} type="button" aria-pressed={sort.key === s.key} className={`whitespace-nowrap ${sort.key === s.key ? "on" : ""}`} onClick={by(s.key)}>
                      {s.label}
                      {sort.key === s.key ? (sort.desc ? " ↓" : " ↑") : ""}
                    </button>
                  ))}
                </div>
                <ul className="divide-y divide-border-soft">
                  {shown.map((r) => (
                    <li key={keyOf(r)} className="space-y-1.5 py-2.5">
                      <div className="flex items-baseline justify-between gap-2 text-[12px]">
                        <span className="font-mono">
                          <Who r={r} />
                        </span>
                        <span className="truncate text-muted">{poolName(r.pool)}</span>
                      </div>
                      <dl className="grid grid-cols-3 gap-x-2 gap-y-1.5">
                        <Labeled label="Collateral">{collateral(r)}</Labeled>
                        <Labeled label="Debt">{debt(r)}</Labeled>
                        <Labeled label="Health">{r.health === null ? "n/a" : r.health.toFixed(2)}</Labeled>
                        <div className="col-span-3 flex items-baseline justify-between gap-2">
                          <dt className="text-[10px] uppercase tracking-[0.1em] text-muted">Distance</dt>
                          <dd className="font-mono text-[12px] tabular-nums">
                            <Move r={r} /> <span className="text-[11px] text-muted">{atPrice(r)}</span>
                          </dd>
                        </div>
                      </dl>
                      <MoveMeter r={r} />
                    </li>
                  ))}
                </ul>
              </div>

              {sorted.length > BORROWERS_SHOWN ? (
                <button type="button" aria-expanded={all} onClick={() => setAll(!all)} className="mcard-toggle">
                  {all ? `Show the first ${BORROWERS_SHOWN}` : `Show all ${sorted.length}`}
                </button>
              ) : null}
              <Note>
                Distance: how far XLM must fall (-) or rise (+) to liquidate the loan, and its price then. Where XLM does not decide it, how far the collateral must fall. n/a: no price for part of it, or no collateral left.
              </Note>
              {dust ? <Note>{dust === 1 ? "1 loan under $1 is counted above, not listed." : `${dust} loans under $1 are counted above, not listed.`}</Note> : null}
              <LabelNote labels={shown.map((r) => r.label)} />
            </div>
          );
        }}
      </Body>
    </Panel>
  );
}

// ─── What the plan does not open ──────────────────────────────────────────────

const PARTS: { dataset: string; title: string; what: string }[] = [
  { dataset: "onchain_leverage", title: "On-chain leverage", what: "Debt backed by XLM and XLM borrowed, by day since May 2024, with and without the largest wallet." },
  { dataset: "lending", title: "Lenders", what: "Every pool: supplied, borrowed, rates, borrowers and history." },
  { dataset: "activity", title: "Activity", what: "Large deposits, withdrawals, loans and repayments as they happen." },
  { dataset: "ladder", title: "If XLM falls", what: "The debt each fall in XLM would liquidate." },
  { dataset: "borrowers", title: "Borrowers", what: "Each account's debt, health and distance to liquidation." },
];

/** The parts the plan lacks, in one card: what each shows, and the plan that opens it. */
function LockedParts({ parts, plans }: { parts: typeof PARTS; plans: PublicPlan[] | null }) {
  return (
    <section className="rounded-lg border border-border bg-card">
      <header className="flex items-center justify-between gap-2 border-b border-border-soft px-3 py-2">
        <h3 className="text-[11px] font-semibold uppercase tracking-[0.14em]">More in this section</h3>
        <a href="#pricing" className="shrink-0 text-[11px] text-accent hover:underline">
          See plans
        </a>
      </header>
      <ul className="grid gap-x-6 gap-y-3 p-3 sm:grid-cols-2 lg:grid-cols-[repeat(auto-fit,minmax(200px,1fr))]">
        {parts.map((p) => {
          const plan = opensWith(plans, p.dataset);
          return (
            <li key={p.dataset} className="space-y-0.5">
              <p className="flex items-baseline justify-between gap-2 text-[12px] font-medium">
                {p.title}
                {plan ? <span className="shrink-0 text-[11px] font-normal text-muted">{plan} plan</span> : null}
              </p>
              <p className="text-[11px] leading-snug text-muted">{p.what}</p>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

// ─── The section ──────────────────────────────────────────────────────────────

export function OnchainSection({ version, plan, plans, isPlanKnown }: {
  version: number;
  /** The visitor's plan; null when it could not be read, and then each part asks and the server says. */
  plan: PlanId | null;
  plans: PublicPlan[] | null;
  /** Both answers are in, or failed. */
  isPlanKnown: boolean;
}) {
  const opens = (dataset: string) => isPlanKnown && planOpens(plans, plan, dataset) !== false;
  const locked = isPlanKnown ? PARTS.filter((p) => !opens(p.dataset)) : [];
  const hasLeverage = opens("onchain_leverage");
  // Read here because two parts or more show each; these two are every plan's.
  const leverage = usePoll<LeverageAnswer>("onchain_leverage", { from: LEVERAGE_FROM }, 600_000, version, undefined, hasLeverage);
  const liquidations = usePoll<LiquidationsAnswer>("auctions", { limit: LIQUIDATIONS_READ }, 60_000, version, 30 * DAY_MS);
  const map = usePoll<DefiAnswer>("defi", { min_usd: ONE_ROW_EACH }, 600_000, version, 30 * DAY_MS);
  const wide = (dataset: string) => (opens(dataset) ? "xl:col-span-2" : "xl:col-span-3");
  return (
    <section id="onchain" aria-labelledby="onchain-title" className="scroll-mt-16 space-y-3">
      <div>
        <h2 id="onchain-title" className="text-base font-semibold tracking-tight">
          On-chain lending and leverage
        </h2>
        <p className="text-xs text-muted">Every loan at Blend, BLNT, Templar and XOXNO: who lends, who borrows against XLM, and what would be liquidated. Read from the ledgers.</p>
      </div>
      <OnchainSummary leverage={leverage} map={map} liquidations={liquidations} waiting={!isPlanKnown || (hasLeverage && leverage === null)} further={isPlanKnown && !hasLeverage ? opensWith(plans, "onchain_leverage") : null} />
      {isPlanKnown ? null : <div className="shimmer h-96 rounded-lg" />}
      {hasLeverage ? <OnchainLeveragePanel res={leverage} plans={plans} /> : null}
      {opens("lending") || opens("activity") ? (
        <div className="grid gap-3 xl:grid-cols-3">
          {opens("lending") ? <LendersPanel version={version} className={wide("activity")} /> : null}
          {opens("activity") ? <ActivityPanel version={version} className={opens("lending") ? "" : "xl:col-span-3"} /> : null}
        </div>
      ) : null}
      <div className="grid gap-3 xl:grid-cols-3">
        <OnchainLiquidationsPanel res={liquidations} isBeside={opens("ladder")} className={wide("ladder")} />
        {opens("ladder") ? <LadderPanel version={version} now={leverage?.ok ? leverage.data.now : null} /> : null}
      </div>
      {opens("borrowers") ? <BorrowersPanel version={version} /> : null}
      <DefiPanel res={map} />
      {locked.length ? <LockedParts parts={locked} plans={plans} /> : null}
    </section>
  );
}
