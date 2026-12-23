"use client";
/**
 * Daily charts under each other on one set of dates. Each pane has its own scale and, over it, the name and value of
 * each line; the panes share the days, the crosshair and the date, so a day reads down the whole stack. The values
 * are the pointed day's, or the latest. Pointer, or the arrow keys: Shift moves 30 days, Home and End go to the ends.
 * The geometry is in timePanes.ts, the look is the site's single chart's (TimeSeriesChart.tsx).
 *
 * House style: no em-dashes.
 */
import { useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import { axisLabel, dailyTicks, tickCount } from "../chartTime";
import { dayYear } from "./format";
import { indexAt, lastKnown, paneDomain, paneTicks, paneValue, runs, tickText, type Pane } from "./timePanes";

const PAD = { top: 8, right: 54, bottom: 5, left: 2 };
const AXIS_H = 18;
/** A pane this tall has room for a third label on its axis. */
const TALL = 130;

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
  const plots = useMemo(() => {
    if (inner <= 0 || days.length < 2) return [];
    const x = (i: number) => PAD.left + (i / (days.length - 1)) * inner;
    return panes.map((pane, p) => {
      const h = p ? others : first;
      const [lo, hi] = paneDomain(pane.series.map((s) => s.values));
      const y = (v: number) => PAD.top + (1 - (v - lo) / (hi - lo)) * (h - PAD.top - PAD.bottom);
      const at = (values: (number | null)[], i: number) => `${x(i).toFixed(1)},${y(values[i]!).toFixed(1)}`;
      return {
        h,
        y,
        isSigned: lo < 0,
        ticks: paneTicks([lo, hi], h >= TALL ? 3 : 2),
        lines: pane.series.map((s) => ({
          ...s,
          // A wash under the line, where it is the only one.
          hasWash: pane.series.length === 1 && lo === 0,
          runs: runs(s.values, s.dashed).map((r) => {
            const path = Array.from({ length: r.to - r.from + 1 }, (_, k) => `${k ? "L" : "M"}${at(s.values, r.from + k)}`).join("");
            return { ...r, path, area: `${path}L${x(r.to).toFixed(1)},${y(0).toFixed(1)}L${x(r.from).toFixed(1)},${y(0).toFixed(1)}Z` };
          }),
        })),
      };
    });
  }, [days, panes, inner, first, others]);

  const last = days.length - 1;
  const rest = panes.length ? lastKnown(panes[0].series[0].values) : 0;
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

  const reading = panes.flatMap((p) => p.series.map((s) => `${s.name} ${paneValue(s.values[on] ?? null, p.unit)}`)).join(", ");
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
          <div key={pane.series[0].name}>
            <div className="flex items-baseline justify-between gap-3 text-[11px] leading-snug">
              <span className="flex min-w-0 flex-wrap gap-x-4">
                {pane.series.map((s) => (
                  <span key={s.name} className="flex items-baseline gap-1.5">
                    <span aria-hidden className="h-0.5 w-3 shrink-0 self-center rounded-full" style={{ background: s.color }} />
                    <span className="text-muted">{s.name}</span>
                    <span className="font-mono tabular-nums">{paneValue(s.values[on] ?? null, pane.unit)}</span>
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
                      <g key={m.at}>
                        <line className="cross" x1={x} x2={x} y1={0} y2={plot.h} strokeDasharray="1 3" />
                        <text className="tick" x={x + (isLate ? -6 : 6)} y={9 + k * 12} textAnchor={isLate ? "end" : "start"} stroke="var(--card)" strokeWidth={3} paintOrder="stroke">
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
                      <circle key={r.from} cx={left(r.from)} cy={plot.y(s.values[r.from]!)} r={1.5} fill={s.color} />
                    ) : (
                      <g key={r.from}>
                        {s.hasWash ? <path d={r.area} fill={s.color} fillOpacity={0.08} /> : null}
                        <path className="line" d={r.path} strokeDasharray={r.dashed ? "3 5" : undefined} />
                      </g>
                    ),
                  )}
                  {(s.values[on] ?? null) === null ? null : <circle className="end" cx={left(on)} cy={plot.y(s.values[on]!)} r={4} />}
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
