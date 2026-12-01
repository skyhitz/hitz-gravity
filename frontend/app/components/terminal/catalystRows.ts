/**
 * The catalyst calendar's rows for its panel: what is ahead by date, then the latest stories newest first, each at
 * its first publication with the other sources that carried it. Pure and erasable TypeScript, tested by
 * tests/terminal-catalysts.test.mjs. House style: no em-dashes.
 */

// format.ts's day, dayYear and stamp, repeated here: a tested module of the page imports nothing, since Node needs
// the ".ts" extension and the page's build refuses it.
const md = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const mdy = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
const mdhm = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: "UTC" });
const day = (ms: number | null) => (ms === null ? "n/a" : md.format(new Date(ms)));
const dayYear = (ms: number | null) => (ms === null ? "n/a" : mdy.format(new Date(ms)));
const stamp = (ms: number | null) => (ms === null ? "n/a" : `${mdhm.format(new Date(ms))} UTC`);

export interface CatalystSource {
  source: string;
  url: string;
  published_at: number | null;
}

export interface Catalyst {
  id: string;
  kind: string;
  title: string;
  url: string;
  source: string;
  published_at: number | null;
  precision: string | null;
  scheduled: boolean;
  event_at: number | null;
  event_precision: string | null;
  event_note: string | null;
  sources: CatalystSource[];
  version?: number;
  ledger?: number;
}

export interface AheadRow {
  key: string;
  when: string;
  title: string;
  source: string;
  url: string;
}

export interface LatestRow {
  key: string;
  when: string;
  label: string;
  title: string;
  source: string;
  also: string[];
  url: string;
}

const LABEL: Record<string, string> = {
  sdf_press: "SDF press release",
  sdf_blog: "SDF blog",
  wire: "PR Newswire",
  filing: "SEC filing",
  notice: "Federal Register",
  upgrade: "Upgrade",
  meridian: "Meridian",
};

function label(c: Catalyst): string {
  if (c.kind === "partner") return c.source === "dtcc.com" ? "DTCC" : "Partner";
  return LABEL[c.kind] ?? c.kind;
}

const timeOf = (c: Catalyst) => (c.scheduled ? c.event_at : c.published_at) ?? 0;
/** Only an https link reaches the page; anything else shows as plain text. */
const safeUrl = (u: string) => (/^https:\/\//.test(u) ? u : "");

export function catalystRows(view: { upcoming: Catalyst[]; rows: Catalyst[] }): { ahead: AheadRow[]; latest: LatestRow[] } {
  const ahead = [...view.upcoming]
    .sort((a, b) => (a.event_at ?? 0) - (b.event_at ?? 0))
    .map((c) => ({ key: c.id, when: dayYear(c.event_at), title: c.title, source: c.source, url: safeUrl(c.url) }));
  const latest = [...view.rows]
    .sort((a, b) => timeOf(b) - timeOf(a))
    .map((c) => {
      const t = timeOf(c);
      const minute = (c.scheduled ? c.event_precision : c.precision) === "minute";
      const title = c.kind === "upgrade" && c.ledger !== undefined ? `Protocol ${c.version} went live on mainnet` : c.title;
      const also = [...new Set(c.sources.map((s) => s.source))].filter((s) => s !== c.source);
      return { key: c.id, when: minute ? stamp(t) : day(t), label: label(c), title, source: c.source, also, url: safeUrl(c.url) };
    });
  return { ahead, latest };
}
