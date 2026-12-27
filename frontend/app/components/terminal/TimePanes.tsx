"use client";
/**
 * Daily charts under each other on one set of dates. Each pane has its own scale and, over it, the name and value of
 * each line, or of each band and their sum; the panes share the days, the crosshair and the date, so a day reads down
 * all of them. The values are the pointed day's, or the latest. Pointer, or the arrow keys: Shift moves 30 days, Home
 * and End go to the ends.
 * The geometry is in timePanes.ts, the look is the site's single chart's (TimeSeriesChart.tsx).
 *
 * House style: no em-dashes.
 */
import { useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import { axisLabel, dailyTicks, tickCount } from "../chartTime";
import { dayYear } from "./format";
import { indexAt, lastKnown, paneDomain, paneTicks, paneValue, runs, stackOf, tickText, type Pane } from "./timePanes";

const PAD = { top: 8, right: 54, bottom: 5, left: 2 };
const AXIS_H = 18;
/** A pane's axis has a label for so many pixels, two at the least. */
const TICK_PX = 55;
/** The words of each mark after the first take a row of their own over the lines. */
const MARK_ROW = 12;
const BAND_FILL = 0.22;
const WASH_FILL = 0.08;

const seconds = (day: string) => Date.parse(`${day}T00:00:00Z`) / 1000;
const inColor = (color: string) => ({ "--series": color }) as CSSProperties;

export function TimePanes({ days, panes, label, first = 170, others = 84 }: {
  days: string[];
  panes: Pane[];
  /** What the charts show, for a screen reader. */
  label: string;
  /** The first pane's height, and the others'. */
  first?: number;
  others?: number;
}) {
  const wrap = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [active, setActive] = useState<number | null>(null);

  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => setWidth(Math.floor(entry.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const inner = width - PAD.left - PAD.right;
  const stacks = useMemo(() => panes.map((p) => (p.stack ? stackOf(p.series) : null)), [panes]);
  const plots = useMemo(() => {
    if (inner <= 0 || days.length < 2) return [];
    const x = (i: number) => PAD.left + (i / (days.length - 1)) * inner;
    const zero = days.map(() => 0);
    return panes.map((pane, p) => {
      const h = p ? others : first;
      const stack = stacks[p];
      // Each line, and what the area under it stands on.
      const edges = stack?.edges ?? pane.series.map((s) => ({ from: zero, to: s.values }));
      const [lo, hi] = paneDomain(edges.map((e) => e.to));
      const top = PAD.top + MARK_ROW * Math.max(0, (pane.marks?.length ?? 0) - 1);
      const y = (v: number) => top + (1 - (v - lo) / (hi - lo)) * (h - top - PAD.bottom);
      const points = (values: readonly (number | null)[], from: number, to: number) => values.slice(from, to + 1).map((v, k) => `${x(from + k).toFixed(1)},${y(v!).toFixed(1)}`);
      const wash = pane.series.length === 1 && lo === 0 ? WASH_FILL : 0;
      const lines = pane.series.map((s, k) => {
        const { from, to } = edges[k];
        return {
          ...s,
          at: to,
          fill: stack ? BAND_FILL : wash,
          runs: runs(to, s.dashed).map((r) => {
            const path = `M${points(to, r.from, r.to).join("L")}`;
            // A band that begins under another rises from nothing the day before, so no hole opens between the two.
            const base = edges.slice(k + 1).some((e) => (e.to[r.from - 1] ?? null) !== null) ? r.from - 1 : r.from;
            return { ...r, path, area: `${path}L${points(from, base, r.to).reverse().join("L")}Z` };
          }),
        };
      });
      return {
        h,
        y,
        isSigned: lo < 0,
        ticks: paneTicks([lo, hi], Math.max(2, Math.round(h / TICK_PX))),
        // A band's line goes over the fill of the one above it.
        lines: stack ? lines.reverse() : lines,
      };
    });
  }, [days, panes, stacks, inner, first, others]);

  const last = days.length - 1;
  const rest = panes.length ? lastKnown(stacks[0]?.total ?? panes[0].series[0].values) : 0;
  const pointed = active !== null && active <= last ? active : null;
  const on = pointed ?? rest;
  const left = (i: number) => PAD.left + (last ? i / last : 0) * inner;

  const onKey = (e: KeyboardEvent) => {
    const step = e.shiftKey ? 30 : 1;
    if (e.key === "ArrowLeft") setActive(Math.max(0, on - step));
    else if (e.key === "ArrowRight") setActive(Math.min(last, on + step));
    else if (e.key === "Home") setActive(0);
    else if (e.key === "End") setActive(last);
    else if (e.key === "Escape") setActive(null);
    else return;
    e.preventDefault();
  };

  /** What is read off a pane on that day: its sum, when it has one, then each line or band. */
  const values = panes.map((pane, p) =>
    [...(pane.stack ? [{ name: pane.stack, color: null, values: stacks[p]!.total }] : []), ...pane.series].map((s) => ({ name: s.name, color: s.color, value: paneValue(s.values[on] ?? null, pane.unit) })),
  );
  const reading = values.flat().map((v) => `${v.name} ${v.value}`).join(", ");
  return (
    <div
      ref={wrap}
      className="ts-chart space-y-2"
      style={{ height: "auto" }}
      tabIndex={0}
      role="img"
      aria-label={days.length ? `${label}, ${dayYear(days[0])} to ${dayYear(days[last])}. ${dayYear(days[on])}: ${reading}. Use the arrow keys to read other days.` : label}
      onPointerMove={(e) => setActive(indexAt(e.clientX - e.currentTarget.getBoundingClientRect().left - PAD.left, inner, days.length))}
      onPointerLeave={() => setActive(null)}
      onKeyDown={onKey}
      onBlur={() => setActive(null)}
    >
      {panes.map((pane, p) => {
        const plot = plots[p];
        return (
          <div key={pane.stack ?? pane.series[0].name}>
            <div className="flex items-baseline justify-between gap-3 text-[11px] leading-snug">
              <span className="flex min-w-0 flex-wrap gap-x-4">
                {values[p].map((v) => (
                  <span key={v.name} className="flex items-baseline gap-1.5">
                    {v.color ? <span aria-hidden className={`shrink-0 self-center ${pane.stack ? "h-2 w-2 rounded-[2px]" : "h-0.5 w-3 rounded-full"}`} style={{ background: v.color }} /> : null}
                    <span className="text-muted">{v.name}</span>
                    <span className="font-mono tabular-nums">{v.value}</span>
                  </span>
                ))}
              </span>
              {p === 0 && days.length ? <span className="shrink-0 whitespace-nowrap font-mono text-muted">{dayYear(days[on])}</span> : null}
            </div>
            <svg width={width || undefined} height={p ? others : first} aria-hidden>
              {plot?.ticks.map((v) => (
                <g key={v}>
                  <line className={plot.isSigned && v === 0 ? "cross" : "grid"} x1={PAD.left} x2={PAD.left + inner} y1={plot.y(v)} y2={plot.y(v)} />
                  <text className="tick" x={PAD.left + inner + 8} y={plot.y(v)} dominantBaseline="middle">
                    {tickText(v, pane.unit)}
                  </text>
                </g>
              ))}
              {plot
                ? pane.marks?.map((m, k) => {
                    const x = left(m.at);
                    // The words lean toward the middle, and a second mark's sit under the first's.
                    const isLate = x > PAD.left + inner / 2;
                    return (
                      <g key={m.text}>
                        <line className="cross" x1={x} x2={x} y1={0} y2={plot.h} strokeDasharray="1 3" />
                        <text className="tick" x={x + (isLate ? -6 : 6)} y={9 + k * MARK_ROW} textAnchor={isLate ? "end" : "start"} stroke="var(--card)" strokeWidth={3} paintOrder="stroke">
                          {m.text}
                        </text>
                      </g>
                    );
                  })
                : null}
              {plot && pointed !== null ? <line className="cross" x1={left(pointed)} x2={left(pointed)} y1={0} y2={plot.h} /> : null}
              {plot?.lines.map((s) => (
                <g key={s.name} style={inColor(s.color)}>
                  {s.runs.map((r) =>
                    r.from === r.to ? (
                      <circle key={r.from} cx={left(r.from)} cy={plot.y(s.at[r.from]!)} r={1.5} fill={s.color} />
                    ) : (
                      <g key={r.from}>
                        {s.fill ? <path d={r.area} fill={s.color} fillOpacity={s.fill} /> : null}
                        <path className="line" d={r.path} strokeDasharray={r.dashed ? "3 5" : undefined} />
                      </g>
                    ),
                  )}
                  {(s.at[on] ?? null) === null ? null : <circle className="end" cx={left(on)} cy={plot.y(s.at[on]!)} r={4} />}
                </g>
              ))}
            </svg>
          </div>
        );
      })}
      {plots.length ? (
        <svg width={width} height={AXIS_H} aria-hidden className="!mt-0">
          {dailyTicks(days.map(seconds), tickCount(inner)).map((t) => {
            const x = left((t - seconds(days[0])) / 86_400);
            // A label on the first or last day leans inward, so it is not cut off.
            const anchor = x - PAD.left < 30 ? "start" : PAD.left + inner - x < 30 ? "end" : "middle";
            return (
              <text key={t} className="tick" x={x} y={AXIS_H - 5} textAnchor={anchor}>
                {axisLabel(t, seconds(days[last]) - seconds(days[0]), days.length, true)}
              </text>
            );
          })}
        </svg>
      ) : null}
    </div>
  );
}
