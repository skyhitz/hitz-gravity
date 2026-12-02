"use client";

/**
 * MonitorPanel: everything on the Monitor tab (/monitor/): the holder
 * ecosystem, price, liquidity, traction, the protocol's numbers and the
 * registry.
 *
 * One column on a phone. On a wide screen the stage, traction, the numbers
 * and the registry run the full width, and price and liquidity, then the
 * account's orbit and the inspector, sit side by side (globals.css,
 * .monitor-layout).
 *
 * Its own page, so none of it, charts and the 3D scene's data code included,
 * loads with the Trade tab.
 */

import HolderEcosystem from "./ecosystem/HolderEcosystem";
import HitzPriceCard from "./HitzPriceCard";
import LiquidityCard from "./LiquidityCard";
import TractionCard from "./TractionCard";
import MonitorStatCards from "./MonitorStatCards";
import AccountPulse from "./AccountPulse";
import RegistryCardPair from "./Registry";
import AccountInspector from "./AccountInspector";

export default function MonitorPanel() {
  return (
    <div className="monitor-layout">
      <div className="span-all">
        <HolderEcosystem />
      </div>
      <HitzPriceCard />
      <LiquidityCard />
      <div className="span-all">
        <TractionCard />
      </div>
      <div className="span-all">
        <MonitorStatCards />
      </div>
      <AccountPulse />
      <div className="side-card">
        <h4>Inspect Account</h4>
        <AccountInspector />
      </div>
      <div className="span-all">
        <RegistryCardPair />
      </div>
    </div>
  );
}
