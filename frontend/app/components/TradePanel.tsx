"use client";

/**
 * TradePanel: the Trade tab, on the home page and at /trade/. The swap
 * (components/VaultSwap.tsx) and, on screens wide enough to hold a second
 * column, the HITZ price and the account's orbit beside it.
 *
 * The side column is its own chunk and is only fetched on a wide screen, so a
 * phone loads the swap and nothing else, as before.
 */

import dynamic from "next/dynamic";
import Link from "next/link";
import VaultSwap from "./VaultSwap";
import { useMediaQuery } from "../lib/useMediaQuery";

/** The width from which the price and the orbit sit beside the swap (globals.css, .trade-layout). */
const WIDE = "(min-width: 1024px)";

const TradeAside = dynamic(() => import("./TradeAside"), {
  loading: () => <div className="side-card shimmer" style={{ height: 320 }} role="status" aria-label="Loading" />,
});

export default function TradePanel() {
  const wide = useMediaQuery(WIDE);
  return (
    <div className="trade-layout">
      <div className="trade-main">
        <VaultSwap />
        <p className="trade-integrate">
          Trading from a bot or an AI agent? <Link href="/integrate/">Use the API or the MCP server →</Link>
        </p>
      </div>
      {wide && (
        <aside className="trade-aside" aria-label="HITZ price and your orbit">
          <TradeAside />
        </aside>
      )}
    </div>
  );
}
