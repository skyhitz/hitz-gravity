/**
 * The Stellar DeFi card's totals line. The map grows as protocols are measured (Blend first, the DEXs from
 * Nov 29, 2026), and a protocol joining it must not read as growth: the line counts only days on which every
 * protocol in the latest day's table was measured, and says from when. Days on which the data worker says a protocol
 * was short of one of its pools (Blend V2 while V2.1 was not read, December 2026) are left out for the same reason.
 *
 * Pure and erasable TypeScript, run in Node by tests/terminal-defi.test.mjs. House style: no em-dashes.
 */

export interface DefiDayRow {
  day: string;
  protocol: string;
  held_usd: number | null;
}

/** Days, first to last, on which a protocol's figures are short of one of its pools. */
export interface ShortDays {
  protocol: string;
  from: string;
  to: string;
}

/** Daily held dollars of the latest day's protocols, on days all of them were measured in full; `from` is set when
 *  earlier days were left out, `short` when days were left out because a protocol was short of a pool. */
export function comparableTotals(rows: DefiDayRow[], incomplete: ShortDays[] = []): { points: [number, number][]; from: string | null; short: { from: string; to: string } | null } {
  if (!rows.length) return { points: [], from: null, short: null };
  const latest = rows.reduce((m, r) => (r.day > m ? r.day : m), "");
  const listed = new Set(rows.filter((r) => r.day === latest).map((r) => r.protocol));
  const days = new Map<string, { protocols: Set<string>; usd: number }>();
  for (const r of rows) {
    const d = days.get(r.day) ?? { protocols: new Set<string>(), usd: 0 };
    d.protocols.add(r.protocol);
    if (listed.has(r.protocol)) d.usd += r.held_usd ?? 0;
    days.set(r.day, d);
  }
  const all = [...days.keys()].sort();
  const measured = all.filter((day) => [...listed].every((p) => days.get(day)!.protocols.has(p)));
  const isShort = (day: string) => incomplete.some((s) => listed.has(s.protocol) && day >= s.from && day <= s.to);
  const kept = measured.filter((day) => !isShort(day));
  const left = measured.filter(isShort);
  const first = measured[0];
  return {
    short: left.length ? { from: left[0], to: left[left.length - 1] } : null,
    points: kept.map((day): [number, number] => [Date.parse(`${day}T00:00:00Z`) / 1000, days.get(day)!.usd]),
    from: first !== undefined && all.some((day) => day < first) ? first : null,
  };
}
