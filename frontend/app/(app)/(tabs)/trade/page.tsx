/**
 * /trade/: the Trade tab at its own address, for a link or a bookmark. The
 * same page as home (../page.tsx), so its canonical URL is the home page's
 * and it stays out of the sitemap: a search engine sees one page, not two.
 *
 * House style: no em-dashes. Use commas or periods.
 */

import type { Metadata } from "next";
import About from "../../../components/About";
import TradePanel from "../../../components/TradePanel";
import { pageMetadata } from "../../../lib/seo";
import { HOME_DESCRIPTION, HOME_TITLE } from "../../../lib/site";

export const metadata: Metadata = pageMetadata({ title: HOME_TITLE, description: HOME_DESCRIPTION, path: "/" });

export default function TradePage() {
  return (
    <>
      <TradePanel />
      <About />
    </>
  );
}
