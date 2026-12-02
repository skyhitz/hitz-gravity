/**
 * Layout of the app's tabs: the home page and /trade/ (the Trade tab, the
 * same page at two addresses), /vault/, /monitor/ and /admin/. A route group,
 * so the URLs carry no "(tabs)".
 *
 * The shell (components/AppShell.tsx) stays mounted while a visitor moves
 * between tabs: the nav, the pulse bar and the wallet session carry over and
 * only the page below the tab bar changes.
 */

import AppShell from "../../components/AppShell";

export default function TabsLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <AppShell>{children}</AppShell>;
}
