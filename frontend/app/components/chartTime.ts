/**
 * Axis labels for the shared charts (TimeSeriesChart.tsx, terminal/TimePanes.tsx): the Monitor cards and the
 * HITZ Terminal's panels. Times are Unix seconds, shown in UTC.
 *
 * Pure and erasable TypeScript, run in Node by tests/chart-time.test.mjs.
 */

const dateFmt = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const dateTimeFmt = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
  timeZone: "UTC",
});
const dayFmt = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
const monthFmt = new Intl.DateTimeFormat("en-US", { month: "short", year: "numeric", timeZone: "UTC" });

/** `Sep 21` (UTC). */
export const fmtDate = (unixSeconds: number) => dateFmt.format(unixSeconds * 1000);
/** `Sep 21, 14:00 UTC`. */
export const fmtDateTime = (unixSeconds: number) => `${dateTimeFmt.format(unixSeconds * 1000)} UTC`;
/** `Sep 21, 2026` (UTC): a day, with its year. */
export const fmtDay = (unixSeconds: number) => dayFmt.format(unixSeconds * 1000);

/** Spans longer than this many seconds name the month and year on the axis. */
export const LONG_SPAN_S = 300 * 86_400;

/** The axis label for a tick at `t` on a chart spanning `spanS` seconds with `count` points; a daily series never shows a time. */
export function axisLabel(t: number, spanS: number, count: number, daily = false): string {
  if (spanS > LONG_SPAN_S) return monthFmt.format(t * 1000);
  if (daily || count > 48 || spanS > 2 * 86_400) return fmtDate(t);
  return dateTimeFmt.format(t * 1000);
}

/** How many time labels fit a plot `innerWidth` pixels wide: one per 130 pixels, two to four. */
export function tickCount(innerWidth: number): number {
  return Math.max(2, Math.min(4, Math.floor(innerWidth / 130)));
}

/** Round values between `lo` and `hi`, about `count` of them. */
export function niceTicks(lo: number, hi: number, count: number): number[] {
  const step = (hi - lo) / count;
  const mag = 10 ** Math.floor(Math.log10(step));
  const nice = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= step) ?? step;
  const out: number[] = [];
  for (let v = Math.ceil(lo / nice) * nice; v <= hi + nice * 1e-9; v += nice) out.push(v);
  return out;
}

/** A daily series' labels sit on its own days: up to `n` of them, spread evenly, first and last included. */
export function dailyTicks(days: number[], n: number): number[] {
  if (days.length <= n) return days;
  const picked = Array.from({ length: n }, (_, i) => days[Math.round((i * (days.length - 1)) / (n - 1))]);
  return [...new Set(picked)];
}
