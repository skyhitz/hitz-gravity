/**
 * The Stellar DeFi card's totals line. The map grows as protocols are measured (Blend first, the DEXs from
 * Nov 29, 2026), and a protocol joining it must not read as growth: the line counts only days on which every
 * protocol in the latest day's table was measured, and says from when.
 *
 * Pure and erasable TypeScript, run in Node by tests/terminal-defi.test.mjs. House style: no em-dashes.
 */

export interface DefiDayRow {
  day: string;
  protocol: string;
  held_usd: number | null;
}

/** Daily held dollars of the latest day's protocols, on days all of them were measured; `from` is set when earlier days were left out. */
export function comparableTotals(rows: DefiDayRow[]): { points: [number, number][]; from: string | null } {
  if (!rows.length) return { points: [], from: null };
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
  const kept = all.filter((day) => [...listed].every((p) => days.get(day)!.protocols.has(p)));
  const first = kept[0];
  return {
    points: kept.map((day): [number, number] => [Date.parse(`${day}T00:00:00Z`) / 1000, days.get(day)!.usd]),
    from: first !== undefined && all.some((day) => day < first) ? first : null,
  };
}
