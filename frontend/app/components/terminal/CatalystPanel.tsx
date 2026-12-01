"use client";
/**
 * The HITZ Terminal's catalyst calendar: scheduled XLM catalysts still ahead (mainnet upgrades, Meridian), then the
 * latest announcements, each at the time its first source published it, with the other sources that carried it.
 * The data worker records them from the SDF, DTCC, PR Newswire, the SEC, the Federal Register and the ledger. Data,
 * never a call: no study's verdict is shown. Nothing here decides access; the server does.
 *
 * House style: no em-dashes.
 */
import { Body, Panel, usePoll } from "./Panels";
import { catalystRows, type Catalyst } from "./catalystRows";

const DAY_MS = 86_400_000;

export function CatalystPanel({ version }: { version: number }) {
  const res = usePoll<{ upcoming: Catalyst[]; rows: Catalyst[] }>("catalysts", { limit: 60 }, 120_000, version, 30 * DAY_MS);
  return (
    <Panel title="Catalysts" sub="What is coming, and where each announcement was published first" meta={res?.ok ? res.meta : undefined}>
      <Body res={res} what="The catalyst calendar">
        {(d) => {
          const { ahead, latest } = catalystRows(d);
          return (
            <div className="grid gap-3 md:grid-cols-[minmax(0,1fr)_minmax(0,2fr)] text-[11px]">
              <div className="min-w-0">
                <h4 className="text-[10px] uppercase tracking-[0.14em] text-muted mb-1">Coming up</h4>
                {ahead.length ? (
                  <ul className="divide-y divide-border-soft">
                    {ahead.map((r) => (
                      <li key={r.key} className="py-1 grid grid-cols-[6.5rem_1fr] gap-2">
                        <span className="text-muted tabular-nums">{r.when}</span>
                        {r.url ? (
                          <a href={r.url} target="_blank" rel="noopener noreferrer" className="truncate hover:underline" title={`${r.title} (${r.source})`}>
                            {r.title}
                          </a>
                        ) : (
                          <span className="truncate">{r.title}</span>
                        )}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-muted">Nothing scheduled ahead.</p>
                )}
              </div>
              <div className="min-w-0">
                <h4 className="text-[10px] uppercase tracking-[0.14em] text-muted mb-1">Latest, at first publication</h4>
                {latest.length ? (
                  <ul className="divide-y divide-border-soft max-h-[260px] overflow-y-auto">
                    {latest.map((r) => (
                      <li key={r.key} className="py-1 grid grid-cols-[7.5rem_1fr] sm:grid-cols-[7.5rem_7.5rem_1fr] gap-2">
                        <span className="text-muted tabular-nums">{r.when}</span>
                        <span className="hidden sm:block text-muted truncate">{r.label}</span>
                        <span className="min-w-0">
                          {r.url ? (
                            <a href={r.url} target="_blank" rel="noopener noreferrer" className="hover:underline">
                              {r.title}
                            </a>
                          ) : (
                            r.title
                          )}
                          <span className="text-muted">{` (${r.source}${r.also.length ? `, also ${r.also.join(", ")}` : ""})`}</span>
                        </span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-muted">Nothing announced in this window.</p>
                )}
              </div>
            </div>
          );
        }}
      </Body>
    </Panel>
  );
}
