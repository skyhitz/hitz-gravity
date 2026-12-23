"use client";
/**
 * The activity tape: what wallets put into and took out of the lending pools, net by wallet, asset and day, the newest
 * day first. The server lists moves of $10,000 or more.
 *
 * House style: no em-dashes.
 */
import { Body, Panel, usePoll } from "./Panels";
import { day, short, timeUtc, usd } from "./format";
import { activityWords, byDay, type ActivityRow } from "./onchainRows";
import { Account, LabelNote, Note, OnLedger } from "./onchainUi";

const ACTIVITY_READ = 100;

export function ActivityPanel({ version, className }: { version: number; className?: string }) {
  const res = usePoll<{ rows: ActivityRow[]; truncated?: boolean }>("activity", { limit: ACTIVITY_READ }, 120_000, version);
  return (
    <Panel title="Activity" sub="Moves of $10k and up, net by wallet and day (UTC)" meta={res?.ok ? res.meta : undefined} className={className}>
      <Body res={res} what="Large deposits, withdrawals, loans and repayments as they happen">
        {(d) =>
          d.rows.length ? (
            <div className="flex h-full flex-col gap-2">
              <div className="xl:relative xl:min-h-[320px] xl:flex-1">
                <div
                  tabIndex={0}
                  role="region"
                  aria-label="Activity, newest first"
                  className="max-h-[380px] overflow-y-auto rounded outline-none focus-visible:ring-1 focus-visible:ring-accent xl:absolute xl:inset-0 xl:max-h-none"
                >
                  {byDay(d.rows).map((g) => (
                    <section key={g.day}>
                      <h4 className="sticky top-0 z-10 border-b border-border-soft bg-card py-1 font-mono text-[10px] uppercase tracking-[0.14em] text-muted">{day(g.day)}</h4>
                      <ul className="divide-y divide-border-soft">
                        {g.rows.map((r) => {
                          const [did, what] = activityWords(r);
                          return (
                            <li key={`${r.pool}-${r.account}-${r.asset}-${r.action}`} className="space-y-0.5 py-2">
                              <div className="flex items-baseline justify-between gap-3 text-[12px]">
                                <span className="min-w-0 truncate">
                                  {did} <span className="text-muted">{what}</span>
                                </span>
                                <span className="shrink-0 font-mono tabular-nums">{usd(r.net_usd)}</span>
                              </div>
                              <div className="flex items-baseline justify-between gap-3 text-[11px] text-muted">
                                <span className="min-w-0 truncate">
                                  {r.pool_name ?? short(r.pool)} ·{" "}
                                  <span className="font-mono">
                                    <Account id={r.account} label={r.label} />
                                  </span>
                                  {r.moves > 1 ? ` · ${r.moves} moves` : ""}
                                </span>
                                <span className="shrink-0 font-mono tabular-nums">
                                  {r.tx_hash ? (
                                    <OnLedger id={r.tx_hash} tx>
                                      {timeUtc(r.t)}
                                    </OnLedger>
                                  ) : (
                                    timeUtc(r.t)
                                  )}
                                </span>
                              </div>
                            </li>
                          );
                        })}
                      </ul>
                    </section>
                  ))}
                </div>
              </div>
              {d.truncated ? <Note>The {ACTIVITY_READ} newest.</Note> : null}
              <LabelNote labels={d.rows.map((r) => r.label)} />
            </div>
          ) : (
            <p className="text-xs text-muted">No move of $10,000 or more recorded in the last 7 days.</p>
          )
        }
      </Body>
    </Panel>
  );
}
