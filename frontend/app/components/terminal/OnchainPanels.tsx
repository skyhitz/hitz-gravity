"use client";
/**
 * The HITZ Terminal's on-chain section: the lending pools, what a fall in XLM would liquidate, each liquidation,
 * the Stellar DeFi map and the borrowers. The data worker measures all of it from the Stellar ledger; the numbers
 * and words behind the cards are in onchainRows.ts. A dataset the visitor's plan lacks shows the plan that opens
 * it. Nothing here decides access; the server does.
 *
 * House style: no em-dashes.
 */
import { Fragment, useState, type ReactNode } from "react";
import { TimeSeriesChart } from "../TimeSeriesChart";
import { Body, Panel, usePoll } from "./Panels";
import { comparableTotals, type ShortDays } from "./defiSeries";
import { day, pct, price, short, timeUtc, units, usd, xlm } from "./format";
import {
  assetsText,
  BAND_TEXT,
  bandPrice,
  borrowerTotals,
  gapText,
  holding,
  isNear,
  ladderPrice,
  lenderNotes,
  lenders,
  lenderTotals,
  liquidationLine,
  movesText,
  pricedRows,
  rungs,
  shareText,
  sortBorrowers,
  splitLenders,
  sumRungs,
  totalTile,
  type BorrowerKey,
  type BorrowerRow,
  type LadderRow,
  type Lender,
  type LenderAsset,
  type Liquidation,
  type LiquidationTotal,
  type PoolInfo,
  type PoolStatus,
  type ReserveRow,
} from "./onchainRows";

const DAY_MS = 86_400_000;
/** The pools and the ladder are read every hour, and only the newest reading is shown: this far back is enough. */
const READ_SPAN_MS = 12 * 3_600_000;

// ─── Pieces ───────────────────────────────────────────────────────────────────

const EXPLORER = "https://stellar.expert/explorer/public";

/** An account, contract or transaction on the ledger explorer, its full id on hover. */
function OnLedger({ id, tx = false, children }: { id: string; tx?: boolean; children: ReactNode }) {
  return (
    <a href={`${EXPLORER}/${tx ? "tx" : id.startsWith("C") ? "contract" : "account"}/${id}`} target="_blank" rel="noopener noreferrer" title={id} className="text-accent hover:underline">
      {children}
    </a>
  );
}

function Stat({ label, value, sub, dot }: { label: string; value: string; sub?: string; dot?: string }) {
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
function Meter({ share, fill = "bg-accent" }: { share: number | null; fill?: string }) {
  return (
    <span aria-hidden className="block h-1 w-full overflow-hidden rounded-full bg-border">
      <span className={`block h-full rounded-full ${fill}`} style={{ width: `${Math.min(1, Math.max(0, share ?? 0)) * 100}%` }} />
    </span>
  );
}

/** A dollar figure with the amount behind it. */
function Amount({ value, what }: { value: number | null; what?: string }) {
  return (
    <>
      <span className="block">{value === 0 ? "$0" : usd(value)}</span>
      {what ? <span className="block text-[11px] text-muted">{what}</span> : null}
    </>
  );
}

/** One side of a position; an account with no collateral left (a bad debt) says so once. */
const Side = ({ value, holds }: { value: number | null; holds: string }) => (holds === "none" ? <span className="text-muted">none</span> : <Amount value={value} what={holds} />);

const Note = ({ children }: { children: ReactNode }) => <p className="text-[11px] leading-snug text-muted">{children}</p>;

const HEAD = "whitespace-nowrap py-1.5 pl-3 text-right text-[10px] font-normal uppercase tracking-[0.1em] text-muted lg:pl-6";
const HEAD_FIRST = "py-1.5 text-left text-[10px] font-normal uppercase tracking-[0.1em] text-muted";
const CELL = "whitespace-nowrap py-2 pl-3 text-right align-top font-mono text-[12px] tabular-nums lg:pl-6";
const CELL_FIRST = "py-2 text-left align-top text-[12px]";

/** The same numbers on a phone, each under its label. */
const Labeled = ({ label, children }: { label: ReactNode; children: ReactNode }) => (
  <div className="min-w-0">
    <dt className="text-[10px] uppercase tracking-[0.1em] text-muted">{label}</dt>
    <dd className="font-mono text-[12px] tabular-nums">{children}</dd>
  </div>
);

// ─── Lenders ──────────────────────────────────────────────────────────────────

const STATUS: Record<Exclude<PoolStatus, "active">, { cls: string; means: string }> = {
  "on ice": { cls: "bg-orange/15 text-orange", means: "On ice: no new borrowing." },
  frozen: { cls: "bg-red/15 text-red", means: "Frozen: no new deposits or borrowing." },
  setup: { cls: "bg-border text-muted", means: "Setup: not open yet." },
};

const StatusTag = ({ status }: { status: PoolStatus | null }) =>
  status === null || status === "active" ? null : <span className={`shrink-0 whitespace-nowrap rounded px-1.5 py-px font-mono text-[10px] ${STATUS[status].cls}`}>{status}</span>;

const rate = (apr: number | null) => (apr === null ? "n/a" : pct(apr * 100, 2, false));

function PoolButton({ lender, open, onToggle }: { lender: Lender; open: boolean; onToggle: () => void }) {
  return (
    <button type="button" aria-expanded={open} onClick={onToggle} className="flex min-w-0 max-w-full items-center gap-2 text-left hover:text-accent">
      {/* U+25B8, not U+25B6: iPhones draw that one as an emoji button. */}
      <span aria-hidden className={`shrink-0 text-[13px] leading-none text-muted transition-transform ${open ? "rotate-90" : ""}`}>
        ▸
      </span>
      <span className="truncate">{lender.name}</span>
      <StatusTag status={lender.status} />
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

export function LendersPanel({ version, className }: { version: number; className?: string }) {
  const res = usePoll<{ rows: ReserveRow[]; pools?: PoolInfo[] }>("lending", { resolution: "1h" }, 300_000, version, READ_SPAN_MS);
  // The largest pool is open until the reader opens another or closes it.
  const [picked, setPicked] = useState<string | null | undefined>(undefined);
  const [all, setAll] = useState(false);
  return (
    <Panel title="Lenders" sub="Every Blend pool, its debt and its rates" meta={res?.ok ? res.meta : undefined} className={className}>
      <Body res={res} what="Every lending pool: supplied, borrowed, rates and borrowers">
        {(d) => {
          const list = lenders(d.rows, d.pools);
          if (!list.length) return <p className="text-xs text-muted">No pool was read in the last 12 hours.</p>;
          const newest = Math.max(...list.map((l) => l.t));
          const { main, small } = splitLenders(list);
          const shown = all || !main.length ? list : main;
          const open = picked === undefined ? shown[0].pool : picked;
          const sum = lenderTotals(list);
          const meanings = (["on ice", "frozen", "setup"] as const).filter((s) => shown.some((l) => l.status === s)).map((s) => STATUS[s].means);
          const toggle = (l: Lender) => () => setPicked(l.pool === open ? null : l.pool);
          return (
            <div className="space-y-2">
              <table className="hidden w-full md:table">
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
                        {lenderNotes(l, newest).map((n) => (
                          <span key={n} className="block pl-4 text-[11px] text-muted">
                            {n}
                          </span>
                        ))}
                      </th>
                      <td className={CELL}>
                        <Amount value={l.suppliedUsd} />
                      </td>
                      <td className={CELL}>
                        <Amount value={l.borrowedUsd} />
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
                    {l.pool === open ? (
                      <>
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
                        {l.assets.map((a) => (
                          <AssetRow key={a.asset} asset={a} />
                        ))}
                      </>
                    ) : null}
                  </tbody>
                ))}
                <tfoot className="border-t border-border">
                  <tr>
                    <th scope="row" className={`${CELL_FIRST} pl-4 font-normal text-muted`}>
                      {list.length === 1 ? "1 pool" : `All ${list.length} pools`}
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
                  {usd(sum.suppliedUsd)} supplied and {usd(sum.borrowedUsd)} borrowed in {list.length === 1 ? "1 pool" : `${list.length} pools`}
                </Note>
                <ul className="divide-y divide-border-soft">
                  {shown.map((l) => (
                    <li key={l.pool} className="space-y-1.5 py-2.5">
                      <div className="flex items-center justify-between gap-2 text-[13px]">
                        <PoolButton lender={l} open={l.pool === open} onToggle={toggle(l)} />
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
                      {l.pool === open ? (
                        <ul className="space-y-2 rounded bg-background/50 p-2">
                          {l.assets.map((a) => (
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
                      ) : null}
                    </li>
                  ))}
                </ul>
              </div>

              {main.length && small.length ? (
                <button type="button" aria-expanded={all} onClick={() => setAll(!all)} className="mcard-toggle">
                  {all ? "Hide small pools" : `Show ${small.length} small pool${small.length === 1 ? "" : "s"}`}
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

// ─── The liquidation ladder ───────────────────────────────────────────────────

const accountsText = (n: number) => (n === 1 ? "1 account" : `${n} accounts`);

export function LadderPanel({ version, className }: { version: number; className?: string }) {
  const res = usePoll<{ rows: LadderRow[] }>("ladder", { resolution: "1h" }, 300_000, version, READ_SPAN_MS);
  return (
    <Panel title="If XLM falls" sub="The debt each fall would liquidate" meta={res?.ok ? res.meta : undefined} className={className}>
      <Body res={res} what="The liquidation ladder: the debt each fall in XLM would liquidate">
        {(d) => {
          if (!d.rows.length) return <p className="text-xs text-muted">No borrower was read in the last 12 hours.</p>;
          const ladder = rungs(d.rows);
          const now = ladderPrice(d.rows);
          const near = sumRungs(ladder.filter((r) => r.band <= 10));
          const far = sumRungs(ladder.filter((r) => r.band > 10));
          const rise = rungs(d.rows, "short");
          const riseAll = sumRungs(rise);
          const riseNear = sumRungs(rise.filter((r) => r.band <= 10));
          const top = Math.max(1, ...ladder.map((r) => r.debtUsd));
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
                      <td className="whitespace-nowrap py-1.5 pl-3 text-right font-mono text-[11px] tabular-nums text-muted">{bandPrice(now, r.band)}</td>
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
              <Note>Debt backed by XLM in every Blend pool, from XLM at {price(now)}.</Note>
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

export function OnchainLiquidationsPanel({ version, className }: { version: number; className?: string }) {
  const res = usePoll<{ liquidations?: Liquidation[]; totals?: LiquidationTotal[]; loading?: { from: number; to: number } | null }>(
    "auctions",
    { limit: LIQUIDATIONS_READ },
    60_000,
    version,
    30 * DAY_MS,
  );
  return (
    <Panel title="On-chain liquidations" sub="One line each: what was sold to repay what" meta={res?.ok ? res.meta : undefined} className={className}>
      <Body res={res} what="Blend's liquidations">
        {(d) => {
          // A data worker from before this list existed sends only raw auction events.
          if (!d.liquidations) return <p className="text-xs text-muted">This list is being rebuilt and will be back soon.</p>;
          const list = d.liquidations;
          const totals = d.totals ?? [];
          // Who bought comes only with Institutional: the column is there when the server sent it.
          const buyers = list.some((l) => l.fillers !== undefined);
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
                <div className="xl:relative xl:min-h-[300px] xl:flex-1">
                  <div
                    tabIndex={0}
                    role="region"
                    aria-label="Liquidations, newest first"
                    className="max-h-[360px] overflow-auto rounded outline-none focus-visible:ring-1 focus-visible:ring-accent xl:absolute xl:inset-0 xl:max-h-none"
                  >
                    <table className="hidden w-full md:table">
                      <thead className="sticky top-0 z-10 bg-card">
                        <tr>
                          {["When (UTC)", "Pool", "Account"].map((h) => (
                            <th key={h} scope="col" className={`${HEAD_FIRST} pr-3`}>
                              {h}
                            </th>
                          ))}
                          {["Sold", "Repaid", "Discount", "Took"].map((h) => (
                            <th key={h} scope="col" className={HEAD}>
                              {h}
                            </th>
                          ))}
                          {buyers ? (
                            <th scope="col" className={HEAD}>
                              Buyer
                            </th>
                          ) : null}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-border-soft">
                        {list.map((l) => {
                          const x = liquidationLine(l);
                          return (
                            <tr key={l.id} className="hover:bg-card-hover">
                              <td className={`${CELL_FIRST} whitespace-nowrap pr-3 font-mono tabular-nums`}>
                                <LiquidationWhen l={l} />
                              </td>
                              <td className={`${CELL_FIRST} pr-3`}>{l.pool_name ?? short(l.pool)}</td>
                              <td className={`${CELL_FIRST} pr-3 font-mono`}>{l.account ? <OnLedger id={l.account}>{short(l.account)}</OnLedger> : "n/a"}</td>
                              <td className={CELL}>
                                <Amount value={x.collateralUsd} what={`${x.sold ? "" : "offers "}${assetsText(l.collateral)}`} />
                              </td>
                              <td className={CELL}>
                                <Amount value={x.debtUsd} what={`${x.sold ? "" : "owes "}${assetsText(l.debt)}`} />
                              </td>
                              <td className={CELL}>{discountText(l)}</td>
                              <td className={`${CELL} whitespace-nowrap ${outcomeTone(l)}`}>{x.outcome}</td>
                              {buyers ? (
                                <td className={CELL}>
                                  {l.fillers?.length ? <OnLedger id={l.fillers[0]}>{short(l.fillers[0])}</OnLedger> : ""}
                                  {(l.fillers?.length ?? 0) > 1 ? <span className="text-muted"> +{l.fillers!.length - 1}</span> : null}
                                </td>
                              ) : null}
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
                              {l.account ? <OnLedger id={l.account}>{short(l.account)}</OnLedger> : "n/a"}
                              {l.fillers?.length ? (
                                <>
                                  {" bought by "}
                                  <OnLedger id={l.fillers[0]}>{short(l.fillers[0])}</OnLedger>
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

interface DefiRow {
  day: string;
  protocol: string;
  name: string;
  held_usd: number | null;
  borrowed_usd: number | null;
}

/** Above any asset's worth, so each protocol comes as one row a day: this card shows protocols, not assets. */
const ONE_ROW_EACH = 1_000_000_000_000;

export function DefiPanel({ version, className }: { version: number; className?: string }) {
  const res = usePoll<{ rows: DefiRow[]; incomplete?: (ShortDays & { name: string })[] }>("defi", { min_usd: ONE_ROW_EACH }, 600_000, version, 30 * DAY_MS);
  return (
    <Panel title="Stellar DeFi" sub="What each protocol holds and lends, by day" meta={res?.ok ? res.meta : undefined} className={className}>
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
          // Only days every protocol listed was measured in full: a protocol or a pool joining the map is not growth.
          const { points, from, short: left } = comparableTotals(d.rows, d.incomplete);
          const latestShort = (d.incomplete ?? []).find((s) => latest >= s.from && latest <= s.to);
          return (
            <div className="space-y-2">
              {points.length > 1 ? <TimeSeriesChart points={points} color="var(--accent)" label="Held" formatValue={(v) => usd(v)} formatTick={(v) => usd(v, 0)} daily /> : null}
              {from ? (
                <Note>
                  {points.length > 1
                    ? `Totals from ${day(from)}, the first day every protocol listed was measured.`
                    : `The totals line needs two days with every protocol listed; the first was ${day(from)}.`}
                </Note>
              ) : null}
              {left ? <Note>{`${left.from === left.to ? `${day(left.from)} is` : `${day(left.from)} to ${day(left.to)} are`} not in the line: Blend's largest pool was not read yet.`}</Note> : null}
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
            </div>
          );
        }}
      </Body>
    </Panel>
  );
}

// ─── Borrowers (Institutional) ────────────────────────────────────────────────

const BORROWERS_READ = 500;
const BORROWERS_SHOWN = 10;
const SORTS: { key: BorrowerKey; label: string; desc: boolean }[] = [
  { key: "debt", label: "Debt", desc: true },
  { key: "health", label: "Health", desc: false },
  { key: "price", label: "Liquidated at", desc: true },
  { key: "distance", label: "XLM move", desc: false },
];

export function BorrowersPanel({ version, className }: { version: number; className?: string }) {
  const res = usePoll<{ rows: BorrowerRow[]; pools?: PoolInfo[]; symbols?: Record<string, string>; prices?: Record<string, number> }>("borrowers", { limit: BORROWERS_READ }, 600_000, version);
  const [sort, setSort] = useState<{ key: BorrowerKey; desc: boolean }>({ key: "debt", desc: true });
  const [all, setAll] = useState(false);
  // The same column again turns the order around; another starts with its most telling end.
  const by = (key: BorrowerKey) => () => setSort((s) => (s.key === key ? { key, desc: !s.desc } : { key, desc: SORTS.find((x) => x.key === key)!.desc }));
  return (
    <Panel title="Borrowers" sub="What each account owes, and what liquidates it" meta={res?.ok ? res.meta : undefined} className={className}>
      <Body res={res} what="The borrower map: each account's debt and liquidation price">
        {(d) => {
          if (!d.rows.length) return <p className="text-xs text-muted">No borrower recorded yet.</p>;
          const rows = pricedRows(d.rows);
          const t = borrowerTotals(rows);
          const names = new Map((d.pools ?? []).map((p) => [p.pool, p.name]));
          const poolName = (id: string) => names.get(id) ?? short(id);
          const sorted = sortBorrowers(rows, sort.key, sort.desc);
          const shown = all ? sorted : sorted.slice(0, BORROWERS_SHOWN);
          const position = (r: BorrowerRow) => ({ collateral: holding(r.collateral ?? {}, d.symbols, d.prices), debt: holding(r.debt ?? {}, d.symbols, d.prices) });
          const who = (r: BorrowerRow) => (
            <>
              <OnLedger id={r.account}>{r.label ?? short(r.account)}</OnLedger>
              {r.label ? <span className="block font-mono text-[11px] text-muted">{short(r.account)}</span> : null}
            </>
          );
          const move = (r: BorrowerRow) => (
            <>
              <span className={isNear(r) ? "text-red" : r.move === null ? "text-muted" : ""}>{movesText(r.move)}</span>
              {r.move === null ? null : (
                <span className="mt-1 block">
                  <Meter share={Math.abs(r.move)} fill={isNear(r) ? "bg-red" : "bg-accent"} />
                </span>
              )}
            </>
          );
          return (
            <div className="space-y-3">
              <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
                <Stat label={rows.length >= BORROWERS_READ ? "Largest accounts" : "Accounts"} value={t.accounts.toLocaleString("en-US")} sub={`in ${new Set(rows.map((r) => r.pool)).size} pools`} />
                <Stat label="Owed" value={usd(t.debtUsd)} />
                <Stat label="Largest account" value={shareText(t.largestShare)} sub="of all debt" />
                <Stat label="Within a 10% XLM move" value={t.near.debtUsd ? usd(t.near.debtUsd) : "$0"} sub={accountsText(t.near.accounts)} />
              </div>

              <table className="hidden w-full md:table">
                <thead>
                  <tr>
                    <th scope="col" className={HEAD_FIRST}>
                      Account
                    </th>
                    <th scope="col" className={HEAD_FIRST}>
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
                  {shown.map((r) => {
                    const p = position(r);
                    return (
                      <tr key={`${r.pool}-${r.account}`} className="hover:bg-card-hover">
                        <th scope="row" className={`${CELL_FIRST} whitespace-nowrap pr-3 font-mono font-normal`}>
                          {who(r)}
                        </th>
                        <td className={CELL_FIRST}>{poolName(r.pool)}</td>
                        <td className={CELL}>
                          <Side value={r.collateral_usd} holds={p.collateral} />
                        </td>
                        <td className={CELL}>
                          <Side value={r.debt_usd} holds={p.debt} />
                        </td>
                        <td className={CELL}>{r.health === null ? "n/a" : r.health.toFixed(2)}</td>
                        <td className={CELL}>{r.liq_price === null ? <span className="text-muted">n/a</span> : price(r.liq_price)}</td>
                        <td className={CELL}>
                          <span className="ml-auto block w-20">{move(r)}</span>
                        </td>
                      </tr>
                    );
                  })}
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
                  {shown.map((r) => {
                    const p = position(r);
                    return (
                      <li key={`${r.pool}-${r.account}`} className="space-y-1.5 py-2.5">
                        <div className="flex items-baseline justify-between gap-2 text-[12px]">
                          <span className="font-mono">{who(r)}</span>
                          <span className="truncate text-muted">{poolName(r.pool)}</span>
                        </div>
                        <dl className="grid grid-cols-3 gap-x-2 gap-y-1.5">
                          <Labeled label="Collateral">
                            <Side value={r.collateral_usd} holds={p.collateral} />
                          </Labeled>
                          <Labeled label="Debt">
                            <Side value={r.debt_usd} holds={p.debt} />
                          </Labeled>
                          <Labeled label="Health">{r.health === null ? "n/a" : r.health.toFixed(2)}</Labeled>
                          <Labeled label="Liquidated at">{r.liq_price === null ? "n/a" : price(r.liq_price)}</Labeled>
                          <div className="col-span-2">
                            <Labeled label="XLM move">{move(r)}</Labeled>
                          </div>
                        </dl>
                      </li>
                    );
                  })}
                </ul>
              </div>

              {sorted.length > BORROWERS_SHOWN ? (
                <button type="button" aria-expanded={all} onClick={() => setAll(!all)} className="mcard-toggle">
                  {all ? `Show the first ${BORROWERS_SHOWN}` : `Show all ${sorted.length}`}
                </button>
              ) : null}
              <Note>
                XLM move: how far XLM must fall (-) or rise (+) to liquidate the account; n/a when XLM alone would not.
                {shown.some((r) => r.label?.startsWith("SDF chain")) ? " SDF chain: most of the XLM it received traces back to SDF; who owns it is not known." : ""}
              </Note>
            </div>
          );
        }}
      </Body>
    </Panel>
  );
}

// ─── The section ──────────────────────────────────────────────────────────────

export function OnchainSection({ version }: { version: number }) {
  return (
    <section id="onchain" aria-labelledby="onchain-title" className="scroll-mt-16 space-y-3">
      <div>
        <h2 id="onchain-title" className="text-base font-semibold tracking-tight">
          On-chain lending
        </h2>
        <p className="text-xs text-muted">Who lends and borrows on Stellar, what a fall in XLM would liquidate, and each liquidation, measured from the ledger.</p>
      </div>
      <div className="grid gap-3 xl:grid-cols-3">
        <LendersPanel version={version} className="xl:col-span-2" />
        <LadderPanel version={version} />
      </div>
      <div className="grid gap-3 xl:grid-cols-3">
        <OnchainLiquidationsPanel version={version} className="xl:col-span-2" />
        <DefiPanel version={version} />
      </div>
      <BorrowersPanel version={version} />
    </section>
  );
}
