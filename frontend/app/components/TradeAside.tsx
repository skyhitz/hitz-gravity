"use client";

/**
 * TradeAside: what sits beside the swap on a wide screen, the HITZ price
 * chart and the connected account's orbit. The same cards as on the Monitor
 * tab. Loaded by components/TradePanel.tsx only when there is room for it.
 */

import HitzPriceCard from "./HitzPriceCard";
import AccountPulse from "./AccountPulse";

export default function TradeAside() {
  return (
    <div className="stack-lg">
      <HitzPriceCard />
      <AccountPulse />
    </div>
  );
}
