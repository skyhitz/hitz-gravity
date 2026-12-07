"use client";
/**
 * The line of least resistance: which way five sources lean on XLM for the next 72 hours, what carries the call,
 * and every call's outcome, misses included, with its accuracy through time next to a coin flip, the trend rule
 * alone and the base rate. The one call the Terminal shows (docs/terminal/DESIGN.md, Dec 6, 2026): every call and
 * every miss is shown, hit rates only, never returns. Free sees each call once its 72 hours are over; paid plans
 * see it as it is made, with the vote now. The server decides which; this only lays out what it sends.
 *
 * House style: no em-dashes.
 */
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import type { PublicPlan } from "../../lib/terminal";
import { Body, usePoll } from "./Panels";
import { dayYear } from "./format";
import {
  agreement,
  callWord,
  dayAt,
  dayOf,
  delayed,
  GLYPH,
  hoursText,
  ledgerCells,
  levelsOf,
  money,
  needleAngle,
  nowMark,
  outcomeLine,
  pctText,
  RESULT_NAME,
  signed,
  sourceBase,
  stamp,
  summary,
  upgradePlan,
  weightRows,
  ZONES,
  zoneIndex,
  type Accuracy,
  type CallResult,
  type LiveReading,
  type ModelInfo,
  type RecordedCall,
  type ResistanceView,
  type SourceRecord,
  type WeightRow,
} from "./resistance";

const UP = ZONES[3].color;
const DOWN = ZONES[1].color;
/** The chart's two series: the call (the site's accent) and the trend rule alone (a light neutral, dashed). */
const CALL_LINE = "#0a84ff";
const TREND_LINE = "#c7c7cc";
const RESULT_CELL: Record<CallResult, string> = {
  hit: "bg-green/20 border-green/60 text-green",
  miss: "bg-red/20 border-red/60 text-red",
  neither: "bg-border border-border text-muted",
  gap: "bg-border border-border text-muted",
  neutral: "bg-border/60 border-border text-muted",
  pending: "border-dashed border-muted-soft text-muted",
};

export function ResistanceCard({ version, paid, plans }: { version: number; paid: boolean; plans: PublicPlan[] | null }) {
  const res = usePoll<ResistanceView>("resistance", { model: "v1" }, paid ? 60_000 : 300_000, version);
  const late = res?.ok ? delayed(res.meta) : false;
  return (
    <section aria-labelledby="lolr-title" className="bg-card border border-border rounded-lg min-w-0">
      <header className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1.5 px-3 sm:px-4 py-2.5 border-b border-border-soft">
        <div className="min-w-0 flex-1 basis-64">
          <h2 id="lolr-title" className="text-[11px] font-semibold tracking-[0.14em] uppercase">
            Line of least resistance <span className="hidden sm:inline text-muted font-normal">· XLM, the next 72 hours</span>
          </h2>
          <p className="text-[11px] text-muted">
            <span className="sm:hidden">XLM, the next 72 hours. </span>Which way five sources lean, what carries the call, and how every call has turned out.
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          {res?.ok ? (
            <span className="text-[10px] font-mono px-1.5 py-0.5 rounded border border-border text-muted" title={res.data.model.statusNote}>
              {res.data.model.id} · {res.data.model.test} {res.data.model.status}
            </span>
          ) : null}
          {res?.ok ? (
            late ? (
              <span className="whitespace-nowrap text-[10px] px-1.5 py-0.5 rounded bg-orange/15 text-orange font-mono">{Math.round(res.meta.delayed_by_minutes / 60)}H BEHIND</span>
            ) : (
              <span className="whitespace-nowrap text-[10px] px-1.5 py-0.5 rounded bg-green/15 text-green font-mono">LIVE</span>
            )
          ) : null}
        </div>
      </header>
      <div className="p-3 sm:p-4">
        <Body res={res} what="The line of least resistance">
          {(v) => <Card v={v} late={late} upgrade={upgradePlan(plans) ?? "Trader"} />}
        </Body>
      </div>
    </section>
  );
}

function Card({ v, late, upgrade }: { v: ResistanceView; late: boolean; upgrade: string }) {
  if (!v.call) return <p className="text-xs text-muted py-4">No call recorded yet. The first is made the day after a close.</p>;
  return (
    <div className="space-y-5">
      <div className="grid gap-5 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
        <TheCall v={v} call={v.call} late={late} upgrade={upgrade} />
        <Weights call={v.call} model={v.model} live={v.live} accuracy={v.accuracy} late={late} upgrade={upgrade} />
      </div>
      <AccuracySection v={v} />
      <Ledger v={v} />
      <footer className="text-[11px] text-muted leading-relaxed border-t border-border-soft pt-3 space-y-1">
        <p>
          <strong className="text-foreground font-medium">Information only, not advice, and not a validated signal.</strong> {v.model.statusNote} The registered
          score runs after {dayYear(v.model.scoredAfter)}. Every call is shown, misses included. Hit rates only: the card shows no returns, and none are
          implied.
        </p>
        <details>
          <summary className="cursor-pointer hover:text-foreground">How the call is made</summary>
          <p className="mt-1 max-w-3xl">{v.model.rule}</p>
        </details>
      </footer>
    </div>
  );
}

// ─── The meter and the call ───────────────────────────────────────────────────

function TheCall({ v, call, late, upgrade }: { v: ResistanceView; call: RecordedCall; late: boolean; upgrade: string }) {
  const word = callWord(call, v.model);
  const lv = levelsOf(call);
  const mark = nowMark(v);
  const zone = ZONES[zoneIndex(call.score, v.model)];
  return (
    <div className="min-w-0 flex flex-col items-center text-center">
      <Meter model={v.model} score={call.score} word={word} now={mark} />
      <p className="mt-2 text-[10px] uppercase tracking-[0.18em] text-muted">{late ? "The latest call whose 72 hours are over" : "The call"}</p>
      <p className="mt-0.5 text-2xl font-semibold tracking-tight leading-tight" style={{ color: zone.color }}>
        {word}
      </p>
      <p className="font-mono text-[12px] text-muted tabular-nums">
        Score {signed(call.score)} of ±{Math.max(v.model.range.up, v.model.range.down)} · a call needs {v.model.callMargin}
      </p>
      <dl className="mt-3 w-full max-w-sm grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-left text-[12px]">
        <dt className="text-muted">Called</dt>
        <dd className="font-mono tabular-nums">
          {stamp(call.madeAt)} at {money(call.price)}
        </dd>
        {lv.first && lv.other ? (
          <>
            <dt className="text-muted">Calls first</dt>
            <dd className="font-mono tabular-nums">
              {money(lv.first.price)} <span className="text-muted">({lv.first.pct})</span>
            </dd>
            <dt className="text-muted">The other way</dt>
            <dd className="font-mono tabular-nums">
              {money(lv.other.price)} <span className="text-muted">({lv.other.pct})</span>
            </dd>
          </>
        ) : (
          <>
            <dt className="text-muted">Range</dt>
            <dd className="font-mono tabular-nums">
              {money(lv.down.price)} to {money(lv.up.price)}
            </dd>
          </>
        )}
        <dt className="text-muted">Outcome</dt>
        <dd>{outcomeLine(call, v.asOf)}</dd>
      </dl>
      {late ? (
        <p className="mt-3 w-full max-w-sm text-left text-[11px] text-muted border border-border-soft rounded-md px-2.5 py-2">
          The Free plan shows each call once its 72 hours are over, with how it turned out. <strong className="text-foreground">{upgrade}</strong> and up see
          each call as it is made, what carries it now, and the vote as it stands.{" "}
          <a href="#pricing" className="text-accent hover:underline">
            See plans
          </a>
        </p>
      ) : v.live ? (
        <p className="mt-3 w-full max-w-sm text-left text-[11px] text-muted">
          {v.live.direction === null ? (
            "The vote now needs more data than the data service has right now."
          ) : mark ? (
            <>
              The vote now, at {stamp(v.live.at)}: <strong className="text-foreground">{mark.word}</strong>, score {signed(mark.score)} (marked on the meter). The
              call stands as made; the next is made after the next daily close.
            </>
          ) : (
            <>The vote now, at {stamp(v.live.at)}, is the same: {callWord({ direction: v.live.direction, score: v.live.score }, v.model)}, score {signed(v.live.score)}.</>
          )}
        </p>
      ) : null}
    </div>
  );
}

const CX = 120;
const CY = 112;
const R = 88;
/** A hairline instrument: the arc's width, and half the gap between two zones (degrees). */
const ARC = 6;
const GAP = 1.1;
/** The site's inks: the unlit zones are the border tone, the needle and hub the foreground, the card behind them. */
const TRACK = "#2a2a2c";
const INK = "#f5f5f7";
const QUIET = "#8e8e93";
const SURFACE = "#141416";
const rad = (deg: number) => (deg * Math.PI) / 180;
const at = (r: number, deg: number) => [CX + r * Math.sin(rad(deg)), CY - r * Math.cos(rad(deg))] as const;
const pts = (...xy: (readonly [number, number])[]) => xy.map(([x, y]) => `${x.toFixed(2)},${y.toFixed(2)}`).join(" ");
const arc = (r: number, a0: number, a1: number) => {
  const [x0, y0] = at(r, a0);
  const [x1, y1] = at(r, a1);
  return `M${x0.toFixed(2)},${y0.toFixed(2)}A${r},${r} 0 0 1 ${x1.toFixed(2)},${y1.toFixed(2)}`;
};

/**
 * A thin half dial in five zones with only the call's zone lit, a hairline needle at the call's score on a small
 * neutral hub, and a small mark outside the arc for the vote now when it differs. The needle's position and the
 * call's word below say what the lit zone says, so it reads without color.
 */
function Meter({ model, score, word, now }: { model: ModelInfo; score: number; word: string; now: { angle: number; word: string; score: number } | null }) {
  const angle = needleAngle(score, model);
  const lit = zoneIndex(score, model);
  const label = `Meter: ${word}, score ${signed(score)} on a dial from strong down to strong up${now ? `; the vote now is ${now.word}, ${signed(now.score)}` : ""}.`;
  const edge = R + ARC / 2;
  return (
    <svg viewBox="0 0 240 130" className="w-full max-w-[280px]" role="img" aria-label={label}>
      <title>{label}</title>
      {ZONES.map((z, i) => (
        <path key={z.key} d={arc(R, -90 + 36 * i + GAP, -90 + 36 * (i + 1) - GAP)} stroke={i === lit ? z.color : TRACK} strokeWidth={ARC} fill="none">
          <title>{z.label}</title>
        </path>
      ))}
      {now ? (
        <g>
          <polygon points={pts(at(edge + 2, now.angle), at(edge + 8, now.angle - 2.6), at(edge + 8, now.angle + 2.6))} fill={QUIET} />
          <text
            x={at(edge + 16, now.angle)[0]}
            y={at(edge + 16, now.angle)[1]}
            fill={QUIET}
            fontSize={7.5}
            letterSpacing={1}
            textAnchor="middle"
            dominantBaseline="middle"
            className="font-mono"
          >
            NOW
          </text>
        </g>
      ) : null}
      <text x={CX - R} y={CY + 13} fill={QUIET} fontSize={8} letterSpacing={1.2} textAnchor="middle">
        DOWN
      </text>
      <text x={CX + R} y={CY + 13} fill={QUIET} fontSize={8} letterSpacing={1.2} textAnchor="middle">
        UP
      </text>
      <polygon points={pts(at(R - 11, angle), at(2.2, angle - 90), at(2.2, angle + 90))} fill={INK} />
      <circle cx={CX} cy={CY} r={5} fill={INK} />
      <circle cx={CX} cy={CY} r={2} fill={SURFACE} />
    </svg>
  );
}

// ─── What carries the weight ──────────────────────────────────────────────────

function Weights({ call, model, live, accuracy, late, upgrade }: { call: RecordedCall; model: ModelInfo; live: LiveReading | null; accuracy: Accuracy; late: boolean; upgrade: string }) {
  const rows = weightRows(call, model, live, accuracy);
  const max = Math.max(...rows.map((r) => r.weight), 1);
  const up = rows.filter((r) => r.side === "up").reduce((t, r) => t + r.weight, 0);
  const down = rows.filter((r) => r.side === "down").reduce((t, r) => t + r.weight, 0);
  return (
    <div className="min-w-0">
      <div className="flex items-baseline justify-between gap-2 mb-1.5">
        <h3 className="text-[10px] uppercase tracking-[0.14em] text-muted">What carries the weight</h3>
        <p className="text-[11px] font-mono tabular-nums text-muted">
          <span style={{ color: DOWN }}>down {down}</span> · <span style={{ color: UP }}>up {up}</span>
        </p>
      </div>
      <div className="hidden sm:grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] gap-2 text-[9px] uppercase tracking-[0.14em] text-muted mb-1 px-1">
        <span />
        <span className="w-[150px] flex justify-between">
          <span>Down</span>
          <span>Up</span>
        </span>
        <span />
      </div>
      <ul className="divide-y divide-border-soft">
        {rows.map((r) => (
          <WeightLine key={r.key} r={r} max={max} live={live} late={late} upgrade={upgrade} />
        ))}
      </ul>
    </div>
  );
}

function voteText(r: WeightRow): ReactNode {
  if (r.side === null) return <span className="text-muted">{r.vote === "neutral" ? "Neutral: no side" : "No vote"}</span>;
  if (r.against) return <span style={{ color: r.side === "up" ? UP : DOWN }}>{r.side === "up" ? "Up" : "Down"}, against the call</span>;
  return (
    <span style={{ color: r.side === "up" ? UP : DOWN }}>
      {r.side === "up" ? "Up" : "Down"}
      {r.carries !== null ? <span className="text-muted">, {pctText(r.carries)} of the call</span> : null}
    </span>
  );
}

function WeightLine({ r, max, live, late, upgrade }: { r: WeightRow; max: number; live: LiveReading | null; late: boolean; upgrade: string }) {
  const len = (r.weight / max) * 50;
  const changed = r.now !== null && r.now !== r.vote;
  return (
    <li className="py-2 px-1">
      <div className="grid grid-cols-[minmax(0,1fr)_auto] sm:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-x-2 gap-y-1">
        <span className="text-[12px] truncate">
          {r.name} <span className="text-muted font-mono text-[11px]">×{r.weight}</span>
        </span>
        <span className="relative h-2 w-full sm:w-[150px] order-last col-span-2 sm:order-none sm:col-span-1 rounded-sm bg-border-soft" aria-hidden>
          <span className="absolute inset-y-[-3px] left-1/2 w-px bg-muted-soft" />
          {r.side ? (
            <span
              className="absolute inset-y-0 rounded-sm"
              style={{ left: r.side === "up" ? "calc(50% + 1px)" : `calc(${50 - len}% - 1px)`, width: `${len}%`, background: r.side === "up" ? UP : DOWN, opacity: r.against ? 0.55 : 1 }}
            />
          ) : null}
        </span>
        <span className="text-[11px] text-right">{voteText(r)}</span>
      </div>
      <p className="mt-0.5 text-[11px] text-muted leading-snug">
        {r.reading ? (
          <>
            <span className="text-foreground/80">Now:</span> {r.reading}
            {changed ? <span className="text-foreground/80"> (votes {r.now} now)</span> : null}
          </>
        ) : (
          r.what
        )}
      </p>
      <p className="text-[10.5px] text-muted-soft leading-snug">Tested: {r.tested}</p>
      {r.key === "leverage" ? (
        <details className="mt-1 text-[11px]">
          <summary className="cursor-pointer text-muted hover:text-foreground">The five leans inside it</summary>
          {live ? (
            <ul className="mt-1 space-y-0.5">
              {live.leverage.map((p) => (
                <li key={p.key} className="grid grid-cols-[7.5rem_4rem_1fr] gap-2">
                  <span className="text-muted">{p.name}</span>
                  <span className="font-mono" style={{ color: p.lean === "up" ? UP : p.lean === "down" ? DOWN : undefined }}>
                    {p.lean === "none" ? "n/a" : p.lean}
                  </span>
                  <span className="text-muted truncate" title={p.reading}>
                    {p.reading}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-1 text-muted">
              Accounts long, funding, takers, order books and whale flows, each with its reading: {late ? `${upgrade} and up` : "paid plans"}.{" "}
              <a href="#pricing" className="text-accent hover:underline">
                See plans
              </a>
            </p>
          )}
        </details>
      ) : null}
    </li>
  );
}

// ─── Accuracy through time ────────────────────────────────────────────────────

function Tile({ k, v, s, note, strong = false, className = "" }: { k: string; v: string; s: string; note?: string; strong?: boolean; className?: string }) {
  return (
    <div className={`px-3 py-2 border-r border-b border-border-soft min-w-0 ${className}`}>
      <p className="text-[10px] uppercase tracking-[0.14em] text-muted truncate">{k}</p>
      <p className={`font-mono text-[18px] tabular-nums leading-tight ${strong ? "text-foreground" : "text-foreground/85"}`}>{v}</p>
      <p className="text-[11px] text-muted">{s}</p>
      {note ? <p className="text-[10.5px] text-muted-soft leading-snug">{note}</p> : null}
    </div>
  );
}

function AccuracySection({ v }: { v: ResistanceView }) {
  const a = v.accuracy;
  const s = summary(a);
  const agree = agreement(v.record);
  const names = new Map(v.model.sources.map((x) => [x.key, x.name]));
  return (
    <div className="min-w-0">
      <div className="flex flex-wrap items-baseline justify-between gap-2 mb-2">
        <h3 className="text-[10px] uppercase tracking-[0.14em] text-muted">Accuracy through time</h3>
        <p className="text-[11px] text-muted">
          {a.pending
            ? `${a.recorded} calls since the ${dayOf(v.model.since)} close: ${a.scored} scored, ${a.pending} still running or being scored.`
            : `${a.recorded} calls since the ${dayOf(v.model.since)} close, all scored.`}
        </p>
      </div>
      <div className="border border-border-soft rounded-md overflow-hidden">
        <div className="grid grid-cols-2 lg:grid-cols-5 -mr-px -mb-px">
          <Tile k="Hit rate" v={s.hit.value} s={s.hit.sub} note="Up and down calls whose level came first" strong className="col-span-2 lg:col-span-1" />
          <Tile k="Trend rule alone" v={s.trend.value} s={s.trend.sub} note="Its own direction, on the same days and levels" />
          <Tile k="Base rate" v={s.base.value} s={s.base.sub} note="What always calling that side would have scored" />
          <Tile k="Coin flip" v="50%" s="The bar to beat" note="Each level about as likely to come first" />
          <Tile k="Registered sample" v={s.sample.value} s={s.sample.sub} note={`${s.sampleOutcome}. Interim: scored after ${dayYear(v.model.scoredAfter)}.`} />
        </div>
      </div>
      <div className="mt-3 grid gap-4 lg:grid-cols-[minmax(0,7fr)_minmax(0,5fr)]">
        <div className="min-w-0">
          <HitRateChart series={a.series} />
          {agree.n > 0 && agree.same === agree.n ? (
            <p className="mt-1 text-[11px] text-muted">
              The two lines are one: all {agree.n} scored calls went the trend rule&apos;s way, so nothing yet tells the call apart from the trend rule alone.
            </p>
          ) : null}
        </div>
        <div className="min-w-0 space-y-3 text-[11px]">
          <div>
            <h4 className="text-[10px] uppercase tracking-[0.14em] text-muted mb-1">By score</h4>
            {a.byScore.length ? (
              <ul className="space-y-1">
                {a.byScore.map((b) => (
                  <ShareRow key={b.score} label={`Score ${signed(b.score)}`} right={b.right} n={b.n} share={b.share} />
                ))}
              </ul>
            ) : (
              <p className="text-muted">No up or down call scored yet.</p>
            )}
          </div>
          <div>
            <h4 className="text-[10px] uppercase tracking-[0.14em] text-muted mb-1">By source: votes that matched the outcome, against the base rate</h4>
            <ul className="space-y-1.5">
              {v.model.sources.map((src) => {
                const r = a.sources[src.key];
                return r ? (
                  <SourceRow key={src.key} label={names.get(src.key) ?? src.key} r={r} />
                ) : (
                  <li key={src.key} className="grid grid-cols-[8.5rem_1fr] gap-2">
                    <span className="text-muted truncate">{src.name}</span>
                    <span className="text-muted-soft">No vote on a scored day yet</span>
                  </li>
                );
              })}
            </ul>
            <p className="mt-1.5 text-muted-soft leading-snug">
              Lift is a source&apos;s hit rate minus the base rate of the sides it voted. A source that only follows a trending market scores high and adds nothing.
            </p>
          </div>
          <p className="text-muted">
            Time to the first touch (median): {hoursText(a.hoursToTouch.hit)} for a hit, {hoursText(a.hoursToTouch.miss)} for a miss.
          </p>
        </div>
      </div>
    </div>
  );
}

function ShareRow({ label, right, n, share }: { label: string; right: number; n: number; share: number | null }) {
  return (
    <li className="grid grid-cols-[8.5rem_1fr_5.5rem] items-center gap-2">
      <span className="text-muted truncate">{label}</span>
      <span className="relative h-2 rounded-sm bg-border-soft" aria-hidden>
        <span className="absolute inset-y-0 left-0 rounded-sm" style={{ width: `${(share ?? 0) * 100}%`, background: CALL_LINE }} />
        <span className="absolute inset-y-[-2px] left-1/2 w-px bg-muted" title="50%" />
      </span>
      <span className="font-mono tabular-nums text-right">
        {right} of {n} <span className="text-muted">{pctText(share)}</span>
      </span>
    </li>
  );
}

/** A source's hit rate, its bar marked at the base rate of the sides it voted, and its lift over that. */
function SourceRow({ label, r }: { label: string; r: SourceRecord }) {
  const b = sourceBase(r);
  return (
    <li className="grid grid-cols-[8.5rem_1fr_5.5rem] items-center gap-x-2">
      <span className="text-muted truncate">{label}</span>
      <span className="relative h-2 rounded-sm bg-border-soft" aria-hidden>
        <span className="absolute inset-y-0 left-0 rounded-sm" style={{ width: `${(r.share ?? 0) * 100}%`, background: CALL_LINE }} />
        {b ? <span className="absolute inset-y-[-2px] w-px bg-foreground/70" style={{ left: `${b.at * 100}%` }} title={`Base rate ${b.base}`} /> : null}
      </span>
      <span className="font-mono tabular-nums text-right">
        {r.withOutcome} of {r.votes} <span className="text-muted">{pctText(r.share)}</span>
      </span>
      {b ? (
        <span className="col-start-2 col-span-2 text-muted-soft">
          Base rate {b.base}, lift <span className="font-mono tabular-nums text-foreground/85">{b.lift}</span>
        </span>
      ) : null}
    </li>
  );
}

const CH = 190;
const PAD = { top: 12, right: 64, bottom: 24, left: 36 };

/** The hit rate after each scored call, the trend rule's on the same calls, and a coin flip; a crosshair reads each point. */
function HitRateChart({ series }: { series: Accuracy["series"] }) {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [active, setActive] = useState<number | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setWidth(Math.floor(e.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const geo = useMemo(() => {
    const innerW = width - PAD.left - PAD.right;
    if (!series.length || innerW <= 0) return null;
    const innerH = CH - PAD.top - PAD.bottom;
    const x = (i: number) => PAD.left + (series.length === 1 ? innerW / 2 : (i / (series.length - 1)) * innerW);
    const y = (v: number) => PAD.top + (1 - v) * innerH;
    const line = (key: "share" | "trendShare") => series.map((p, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(p[key]).toFixed(1)}`).join("");
    return { x, y, innerW, call: line("share"), trend: line("trendShare") };
  }, [series, width]);

  const last = series.length - 1;
  const onKey = (e: KeyboardEvent) => {
    if (!series.length) return;
    if (e.key === "ArrowLeft") setActive((i) => Math.max(0, (i ?? last) - 1));
    else if (e.key === "ArrowRight") setActive((i) => Math.min(last, (i ?? last) + 1));
    else if (e.key === "Home") setActive(0);
    else if (e.key === "End") setActive(last);
    else if (e.key === "Escape") setActive(null);
    else return;
    e.preventDefault();
  };
  const nearest = (clientX: number) => {
    if (!geo || !ref.current || !series.length) return null;
    const rel = (clientX - ref.current.getBoundingClientRect().left - PAD.left) / geo.innerW;
    return Math.max(0, Math.min(last, Math.round(rel * last)));
  };
  const p = active !== null && active <= last ? series[active] : null;
  const end = series[last];
  const summaryText = end
    ? `Hit rate after each scored call, from the call made ${dayAt(series[0].madeAt)} to the one made ${dayAt(end.madeAt)}: ${end.right} of ${end.n} (${pctText(end.share)}); the trend rule alone ${end.trendRight} of ${end.n} (${pctText(end.trendShare)}); a coin flip 50%. Use the arrow keys to read each call.`
    : "No call scored yet.";
  const same = end ? Math.abs(end.share - end.trendShare) < 0.03 : false;

  return (
    <div className="min-w-0">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-muted mb-1">
        <span className="text-[10px] uppercase tracking-[0.14em]">Hit rate so far, after each scored call</span>
        <span className="flex items-center gap-1.5">
          <svg width="18" height="6" aria-hidden>
            <line x1="1" x2="17" y1="3" y2="3" stroke={CALL_LINE} strokeWidth="2" strokeLinecap="round" />
          </svg>
          The call
        </span>
        <span className="flex items-center gap-1.5">
          <svg width="18" height="6" aria-hidden>
            <line x1="1" x2="17" y1="3" y2="3" stroke={TREND_LINE} strokeWidth="1.5" strokeDasharray="4 3" />
          </svg>
          Trend rule alone
        </span>
        <span className="flex items-center gap-1.5">
          <svg width="18" height="6" aria-hidden>
            <line x1="1" x2="17" y1="3" y2="3" stroke="#5a5a5e" strokeWidth="1" strokeDasharray="1 3" />
          </svg>
          Coin flip
        </span>
      </div>
      <div
        ref={ref}
        className="ts-chart"
        style={{ height: CH }}
        tabIndex={0}
        role="img"
        aria-label={summaryText}
        onPointerMove={(e) => setActive(nearest(e.clientX))}
        onPointerLeave={() => setActive(null)}
        onKeyDown={onKey}
        onBlur={() => setActive(null)}
      >
        {geo && end ? (
          <svg width={width} height={CH} aria-hidden>
            {[0, 0.25, 0.5, 0.75, 1].map((t) => (
              <g key={t}>
                <line className="grid" x1={PAD.left} x2={PAD.left + geo.innerW} y1={geo.y(t)} y2={geo.y(t)} strokeDasharray={t === 0.5 ? "1 3" : undefined} style={t === 0.5 ? { stroke: "#5a5a5e" } : undefined} />
                <text className="tick" x={PAD.left - 6} y={geo.y(t)} textAnchor="end" dominantBaseline="middle">
                  {t * 100}%
                </text>
              </g>
            ))}
            <text className="tick" x={PAD.left} y={CH - 6} textAnchor="start">
              {dayAt(series[0].madeAt)}
            </text>
            <text className="tick" x={PAD.left + geo.innerW} y={CH - 6} textAnchor="end">
              {dayAt(end.madeAt)}
            </text>
            <path d={geo.call} fill="none" stroke={CALL_LINE} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
            <path d={geo.trend} fill="none" stroke={TREND_LINE} strokeWidth={1.5} strokeDasharray="4 3" strokeLinejoin="round" />
            <circle cx={geo.x(last)} cy={geo.y(end.share)} r={4} fill={CALL_LINE} stroke="#141416" strokeWidth={2} />
            {same ? (
              <text className="tick" x={PAD.left + geo.innerW + 8} y={geo.y(end.share)} dominantBaseline="middle" style={{ fill: "#f5f5f7" }}>
                Both {pctText(end.share)}
              </text>
            ) : (
              <>
                <text className="tick" x={PAD.left + geo.innerW + 8} y={geo.y(end.share)} dominantBaseline="middle" style={{ fill: "#f5f5f7" }}>
                  Call {pctText(end.share)}
                </text>
                <text className="tick" x={PAD.left + geo.innerW + 8} y={geo.y(end.trendShare)} dominantBaseline="middle">
                  Trend {pctText(end.trendShare)}
                </text>
              </>
            )}
            <text className="tick" x={PAD.left + geo.innerW + 8} y={geo.y(0.5)} dominantBaseline="middle">
              50%
            </text>
            {p && active !== null ? (
              <>
                <line className="cross" x1={geo.x(active)} x2={geo.x(active)} y1={PAD.top} y2={CH - PAD.bottom} />
                <circle cx={geo.x(active)} cy={geo.y(p.share)} r={4} fill={CALL_LINE} stroke="#141416" strokeWidth={2} />
              </>
            ) : null}
          </svg>
        ) : (
          <div className="h-full flex items-center justify-center text-[11px] text-muted">{end ? "" : "No call scored yet."}</div>
        )}
        {geo && p && active !== null ? (
          <div className="ts-tip" style={{ left: Math.min(Math.max(geo.x(active), 90), width - 90) }}>
            <b>
              {p.right} of {p.n} hit ({pctText(p.share)})
            </b>
            <span>
              After the {dayAt(p.madeAt)} call · trend rule {p.trendRight} of {p.n} ({pctText(p.trendShare)})
            </span>
          </div>
        ) : null}
      </div>
    </div>
  );
}

// ─── Every call ───────────────────────────────────────────────────────────────

function Ledger({ v }: { v: ResistanceView }) {
  const cells = ledgerCells(v.record, v.model, v.asOf);
  const [focus, setFocus] = useState<string | null>(null);
  const shown = cells.find((c) => c.key === focus) ?? null;
  const results: CallResult[] = ["hit", "miss", "neither", "gap", "neutral", "pending"];
  const present = results.filter((r) => cells.some((c) => c.result === r));
  return (
    <div className="min-w-0">
      <div className="flex flex-wrap items-baseline justify-between gap-2 mb-1.5">
        <h3 className="text-[10px] uppercase tracking-[0.14em] text-muted">Every call, oldest first</h3>
        <ul className="flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-muted">
          {present.map((r) => (
            <li key={r} className="flex items-center gap-1">
              <span className={`inline-flex h-4 w-4 items-center justify-center rounded-sm border text-[10px] ${RESULT_CELL[r]}`}>{GLYPH[r]}</span>
              {RESULT_NAME[r]}
            </li>
          ))}
          <li className="flex items-center gap-1">
            <span className="inline-block h-1 w-3 rounded-full bg-foreground/70" />
            Registered-sample day
          </li>
        </ul>
      </div>
      <ol className="flex flex-wrap gap-1" aria-label="Every call, oldest first">
        {cells.map((c) => (
          <li key={c.key} className="flex flex-col items-center gap-0.5">
            <button
              type="button"
              aria-label={c.label}
              title={c.label}
              onMouseEnter={() => setFocus(c.key)}
              onMouseLeave={() => setFocus((f) => (f === c.key ? null : f))}
              onFocus={() => setFocus(c.key)}
              onBlur={() => setFocus((f) => (f === c.key ? null : f))}
              className={`h-6 w-6 rounded-[4px] border text-[12px] leading-none font-mono focus:outline-none focus-visible:ring-2 focus-visible:ring-accent ${RESULT_CELL[c.result]}`}
            >
              {c.glyph}
            </button>
            <span className={`h-1 w-3 rounded-full ${c.sample ? "bg-foreground/70" : "bg-transparent"}`} aria-hidden />
          </li>
        ))}
      </ol>
      <p className="mt-1.5 min-h-[2.5em] text-[11px] text-muted" aria-live="polite">
        {shown ? shown.label : "Point at or tab to a call to read it. Every call is here, misses included."}
      </p>
      <details className="mt-1">
        <summary className="cursor-pointer text-[11px] text-muted hover:text-foreground">The calls as a table</summary>
        <div className="mcard-table mt-2" style={{ maxHeight: 320 }}>
          <table>
            <caption>
              Every {v.model.id} call since the {dayOf(v.model.since)} close, newest first. Levels are where each call is scored: which one the price touched first
              within 72 hours.
            </caption>
            <thead>
              <tr>
                <th scope="col">Close</th>
                <th scope="col">Called (UTC)</th>
                <th scope="col">Call</th>
                <th scope="col">Price</th>
                <th scope="col">Up level</th>
                <th scope="col">Down level</th>
                <th scope="col">First</th>
                <th scope="col">Result</th>
              </tr>
            </thead>
            <tbody>
              {[...v.record].reverse().map((c) => (
                <tr key={c.day}>
                  <td>
                    {dayOf(c.day)}
                    {c.sampleDay ? " •" : ""}
                  </td>
                  <td>{stamp(c.madeAt).replace(" UTC", "")}</td>
                  <td>
                    {callWord(c, v.model)} {signed(c.score)}
                  </td>
                  <td>{money(c.price)}</td>
                  <td>{money(c.upLevel)}</td>
                  <td>{money(c.downLevel)}</td>
                  <td>{c.outcome ?? "pending"}</td>
                  <td>
                    {GLYPH[c.result]} {RESULT_NAME[c.result]}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </div>
  );
}
