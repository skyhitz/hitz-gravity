/**
 * about.ts: the text of the home page's About section (components/About.tsx),
 * in a module with no React or Next.js imports, so a build script can read
 * the same words the page shows.
 *
 * Every statement restates the whitepaper (WHITEPAPER.md). The questions are
 * in faq.ts.
 *
 * House style: no em-dashes. Use commas or periods.
 */

import { DOCS_URL, GITHUB_URL, HITZ_CONTRACT, ORG_NAME, PROTOCOL_SUMMARY, VAULT_CONTRACT } from "./site.ts";

/** Text with links in it: plain strings, and links as label and href. */
export type RichText = (string | { label: string; href: string })[];

export const ABOUT_LEDE = `${PROTOCOL_SUMMARY} Two contracts form a closed loop.`;

export const ABOUT_CARDS: { title: string; text: string }[] = [
  {
    title: "The Sovereign Vault",
    text: "HITZ's own exchange owns its liquidity: no LP shares, no withdrawals. Its prices follow the market through arbitrage instead of an oracle, and its fee keeps part of every arbitrage profit in its pools, so the liquidity compounds.",
  },
  {
    title: "The HITZ token",
    text: "The token bounds concentration per account. An account holding more than the Event Horizon L = √S, where S is the HITZ in the protocol's pools, can send HITZ only back into a pool. L grows as the vault deepens.",
  },
];

export const LOOP_STEPS: { title: string; text: string }[] = [
  {
    title: "The protocol owns the liquidity.",
    text: "The vault keeps one constant-product pool per trusted asset, XLM and USDC today, against HITZ. The protocol seeded them, anyone can add to them at the pool's ratio, and nothing leaves them except swap outputs. There are no LP shares to redeem.",
  },
  {
    title: "Arbitrage replaces the oracle.",
    text: "When XLM moves against USDC elsewhere, the vault's rate between them falls behind until someone trades it back. Anyone can. Skyhitz runs an open-source bot that does it every five minutes from a public account.",
  },
  {
    title: "The fee keeps the arbitrage profit.",
    text: "Every hop pays 1%, rising exponentially to 10% while a trade leaves one asset dislocated against another, and the fee stays in the pool it was taken from. In a replay on five months of real Stellar DEX prices, the vault's fees were 67% to 89% of what the arbitrage made.",
  },
  {
    title: "Large balances flow back to the vault.",
    text: "The HITZ in the protocol's pools is Total Mass S, and L = √S is the most HITZ one account can hold and still send anywhere. Above L an account is vaulted: it can send HITZ only to a registered pool, such as by selling it into the vault, which adds to S.",
  },
];

export const LOOP_CLOSING: RichText = [
  "The loop needs no price feed and no liquidity provider who can leave. What it needs is trading: arbitrage to keep the price honest, and flow for the fee to compound on. The ",
  { label: "whitepaper", href: "/whitepaper/" },
  " has the derivation, the fee math and the evidence.",
];

/** A fact's value: text, or a contract address the page links to Stellar Expert. */
export type FactValue = string | { contract: string };

export const KEY_FACTS: [label: string, value: FactValue][] = [
  ["Network", "Stellar mainnet (Soroban smart contracts)"],
  ["HITZ token", { contract: HITZ_CONTRACT }],
  ["Sovereign Vault", { contract: VAULT_CONTRACT }],
  ["Token standard", "SEP-41, 7 decimals"],
  ["Supply", "100,000,000 HITZ at most, fully minted"],
  ["Listed assets", "XLM and USDC (Circle), each in its own pool against HITZ"],
  ["Swap fee", "1% per hop when the vault is calm, up to 10% while one asset is dislocated against another"],
  ["Price source", "No oracle. Prices follow the market through arbitrage"],
  ["Liquidity", "Owned by the protocol. No LP shares, no withdrawals"],
  ["Changes", "Code upgrades and new listings wait 7 days in public"],
  ["Built by", ORG_NAME],
];

/** Where to read more. Site paths are pages; only the source code opens in a new tab. */
export const ABOUT_LINKS: { label: string; href: string; newTab?: true }[] = [
  { label: "Whitepaper", href: "/whitepaper/" },
  { label: "Documentation", href: `${DOCS_URL}/` },
  { label: "API and MCP server", href: "/integrate/" },
  { label: "HITZ Terminal", href: "/terminal/" },
  { label: "Security review", href: `${DOCS_URL}/security/audit` },
  { label: "Legal disclosure", href: `${DOCS_URL}/legal` },
  { label: "Source code", href: GITHUB_URL, newTab: true },
];
