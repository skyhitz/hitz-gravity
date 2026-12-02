/**
 * /admin/: the Admin tab, the protocol's privileged and edge-case tools
 * (components/AdminPanel.tsx). The tools load only for the token admin's
 * wallet; anyone else gets a note saying so.
 *
 * House style: no em-dashes. Use commas or periods.
 */

import type { Metadata } from "next";
import AdminPanel from "../../../components/AdminPanel";
import { pageMetadata } from "../../../lib/seo";

export const metadata: Metadata = pageMetadata({
  title: "HITZ admin tools",
  description: "The HITZ token admin's tools: Sovereign Vault status, deposits, registry and the protocol's edge cases.",
  path: "/admin/",
  index: false,
});

export default function AdminPage() {
  return (
    <>
      <h1 className="sr-only">HITZ admin tools</h1>
      <AdminPanel />
    </>
  );
}
