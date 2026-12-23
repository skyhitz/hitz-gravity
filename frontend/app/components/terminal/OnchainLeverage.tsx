"use client";
/**
 * The top of the on-chain section: its figures in one strip, and on-chain leverage by day beside the perpetuals. The
 * figures, the series and the sentences are in onchainLeverage.ts, the charts in TimePanes.tsx.
 *
 * House style: no em-dashes.
 */
import { useMemo, useState } from "react";
import type { PublicPlan, Result } from "../../lib/terminal";
import { Body, DelayBadge, Panel, PlanCut } from "./Panels";
import { dayYear, stamp } from "./format";
import {
  freeTiles,
  lateLines,
  LEVERAGE_RANGES,
  leverageNotes,
  leverageTable,
  leverageView,
  loadingText,
  sidesText,
  summaryTiles,
  zenexText,
  type LeverageAnswer,
  type LeverageRangeKey,
} from "./onchainLeverage";
import type { DefiAnswer } from "./defiSeries";
import { unmatchedText, type LiquidationsAnswer } from "./onchainRows";
import { LabelNote, Note, Stat } from "./onchainUi";
import { furtherPlan } from "./planReach";
import { cutByPlan } from "./sdfRange";
import { TimePanes } from "./TimePanes";

// ─── The figures ──────────────────────────────────────────────────────────────

/** Five figures fill their rows: two a row on a phone with the last across, then three and two, then one row. */
const cellOf = (i: number, n: number) => (n === 5 ? `${i === 4 ? "col-span-2 " : ""}${i < 3 ? "sm:col-span-2" : "sm:col-span-3"} lg:col-span-1` : "sm:col-span-2");

/**
 * The section in figures. They come with on-chain leverage; a plan without it, or an answer that failed, gets the two
 * every plan has: what the DeFi map's last day had lent out, and the week's liquidations.
 */
export function OnchainSummary({ leverage, map, liquidations, waiting, further }: {
  leverage: Result<LeverageAnswer> | null;
  map: Result<DefiAnswer> | null;
  liquidations: Result<LiquidationsAnswer> | null;
  /** The plan, or an answer the plan opens, is still on its way. */
  waiting: boolean;
  /** The plan that opens the rest of the figures, when the visitor's does not. */
  further: string | null;
}) {
  const now = leverage?.ok ? leverage.data.now : null;
  const all = now ? summaryTiles(now) : [];
  const week = liquidations?.ok ? liquidations.data.totals?.find((t) => t.days === 7) : undefined;
  const tiles = all.length ? all : freeTiles(map?.ok ? map.data : null, week);
  const unmatched = unmatchedText(now?.unmatched);
  if (waiting || (!tiles.length && (map === null || liquidations === null))) return <div className="shimmer h-24 rounded-lg" />;
  if (!tiles.length) return null;
  const from = all.length ? leverage : liquidations?.ok ? liquidations : map;
  return (
    <div className="overflow-hidden rounded-lg border border-border bg-card">
      <div className="flex items-center justify-between gap-2 border-b border-border-soft px-3 py-1.5">
        <span className="font-mono text-[10px] text-muted">All lenders{all.length ? ` · last read ${stamp(now!.at)}` : ""}</span>
        <DelayBadge meta={from?.ok ? from.meta : undefined} />
      </div>
      <div className={`grid grid-cols-2 gap-x-4 gap-y-3 p-3 sm:grid-cols-6 ${tiles.length === 5 ? "lg:grid-cols-5" : ""}`}>
        {tiles.map((t, i) => (
          <div key={t.label} className={cellOf(i, tiles.length)}>
            <Stat {...t} />
          </div>
        ))}
        {further ? (
          <p className="col-span-2 self-center text-[11px] leading-snug text-muted">
            The live totals, the largest wallet and what is near liquidation open with the <strong className="text-foreground">{further}</strong> plan.{" "}
            <a href="#pricing" className="text-accent hover:underline">
              See plans
            </a>
          </p>
        ) : null}
      </div>
      {all.length && (now!.late.length || unmatched || now!.top_label) ? (
        <div className="space-y-1 px-3 pb-3">
          {lateLines(now!.late).map((line) => (
            <Note key={line}>{line}</Note>
          ))}
          {unmatched ? <Note>{unmatched} Only the total borrowed counts it.</Note> : null}
          <LabelNote labels={[now!.top_label]} />
        </div>
      ) : null}
    </div>
  );
}

// ─── By day ───────────────────────────────────────────────────────────────────

function LeverageTable({ view }: { view: ReturnType<typeof leverageView> }) {
  const { head, rows } = leverageTable(view);
  return (
    <div className="mcard-table overflow-x-auto" style={{ maxHeight: 480 }} tabIndex={0} role="region" aria-label="On-chain leverage by day, newest first">
      <table>
        <thead>
          <tr>
            <th scope="col">Day (UTC)</th>
            {head.map((h) => (
              <th key={h} scope="col">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.day}>
              <td className="whitespace-nowrap">{r.day}</td>
              {r.cells.map((c, i) => (
                <td key={head[i]}>{c}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function OnchainLeveragePanel({ res, plans }: { res: Result<LeverageAnswer> | null; plans: PublicPlan[] | null }) {
  const [range, setRange] = useState<LeverageRangeKey>("1Y");
  const [asTable, setAsTable] = useState(false);
  const days = LEVERAGE_RANGES.find((r) => r.key === range)!.days;
  const answer = res?.ok ? res.data : null;
  const view = useMemo(() => (answer ? leverageView(answer, days) : null), [answer, days]);
  const controls = view?.days.length ? (
    <>
      <div className="mcard-seg" role="group" aria-label="Time range">
        {LEVERAGE_RANGES.map((r) => (
          <button key={r.key} type="button" className={range === r.key ? "on" : ""} aria-pressed={range === r.key} onClick={() => setRange(r.key)}>
            {r.key}
          </button>
        ))}
      </div>
      <button type="button" className="mcard-toggle" aria-pressed={asTable} onClick={() => setAsTable(!asTable)}>
        {asTable ? "Chart" : "Table"}
      </button>
    </>
  ) : null;
  return (
    <Panel title="On-chain leverage" sub="By day, beside the perpetuals" meta={res?.ok ? res.meta : undefined} controls={controls}>
      <Body res={res} what="On-chain leverage by day">
        {(d, m) => {
          if (!view?.days.length) return <p className="text-xs text-muted">No day recorded yet: the history is being loaded.</p>;
          const shown = d.rows.filter((r) => r.day >= view.days[0]);
          const { marked, more } = leverageNotes(shown, d.since, d.rates);
          const zenex = zenexText(d.zenex);
          const loading = loadingText(view.days, d.rows);
          return (
            <div className="gap-6 space-y-4 xl:grid xl:grid-cols-[minmax(0,1fr)_260px] xl:space-y-0">
              <div className="min-w-0 space-y-2">
                {loading ? <Note>{loading}</Note> : null}
                {asTable ? <LeverageTable view={view} /> : <TimePanes days={view.days} panes={view.panes} label="On-chain leverage by day" />}
                {cutByPlan(d.rows, days, m) ? <PlanCut plan={m.plan} since={dayYear(d.rows[0].day)} further={furtherPlan(plans, m.plan, "daily_days")} /> : null}
              </div>
              <div className="space-y-2.5">
                {d.now.at === null ? null : <Note>{sidesText(d.now)}</Note>}
                {zenex ? <Note>{zenex}</Note> : null}
                {marked.map((n) => (
                  <Note key={n}>{n}</Note>
                ))}
                {more.length ? (
                  <details className="text-[11px] leading-snug text-muted">
                    <summary className="cursor-pointer hover:text-foreground">How this is counted</summary>
                    <div className="mt-1.5 space-y-1.5">
                      {more.map((n) => (
                        <p key={n}>{n}</p>
                      ))}
                    </div>
                  </details>
                ) : null}
              </div>
            </div>
          );
        }}
      </Body>
    </Panel>
  );
}
