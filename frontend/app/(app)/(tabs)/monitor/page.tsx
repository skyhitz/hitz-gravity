/**
 * /monitor/: the Monitor tab. The holder ecosystem, the HITZ price, the
 * vault's liquidity, traction, Total Mass and the Event Horizon, and the
 * registry, live from the chain (components/MonitorPanel.tsx).
 *
 * House style: no em-dashes. Use commas or periods.
 */

import type { Metadata } from "next";
import JsonLd from "../../../components/JsonLd";
import MonitorPanel from "../../../components/MonitorPanel";
import { breadcrumb, graph, organization, website } from "../../../lib/schema";
import { pageMetadata } from "../../../lib/seo";

const PATH = "/monitor/";

export const metadata: Metadata = pageMetadata({
  title: "HITZ Monitor. Price, liquidity, holders and the Event Horizon",
  description:
    "Live HITZ Protocol data from Stellar: every holder in orbit around the Sovereign Vault, the HITZ price, vault liquidity, traction, Total Mass and the Event Horizon.",
  path: PATH,
});

const structuredData = graph(organization, website, breadcrumb("HITZ Monitor", PATH));

export default function MonitorPage() {
  return (
    <>
      <JsonLd data={structuredData} />
      <h1 className="sr-only">HITZ Monitor: price, liquidity, holders and the Event Horizon</h1>
      <MonitorPanel />
    </>
  );
}
