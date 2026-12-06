/**
 * page-markdown.ts: each content page written as markdown, for agents that ask
 * skyhitz.io for `Accept: text/markdown`. scripts/page-markdown.mjs writes the
 * files into out/ after the build, and functions/_lib/markdown.ts serves them.
 *
 * The words come from the modules the pages render (about.ts, faq.ts,
 * integrate.ts, terminal.ts, terminal/plans.ts, WHITEPAPER.md), so a page and
 * its markdown can't disagree on a fact. Live numbers stay out: they would be
 * stale from the moment of the build, so the markdown points to the API that
 * serves them. The few sentences that connect the lists on /integrate/ and
 * /terminal/ are written here a second time; those pages say so beside theirs.
 *
 * House style: no em-dashes. Use commas or periods.
 */

import { LICENSE, publicPlans } from "../../functions/_lib/terminal/plans.ts";
import { ABOUT_CARDS, ABOUT_LEDE, ABOUT_LINKS, KEY_FACTS, LOOP_CLOSING, LOOP_STEPS, type RichText } from "./about.ts";
import { FAQS } from "./faq.ts";
import {
  API_ENDPOINTS,
  API_URL,
  CLAUDE_CODE,
  CONTRACT_ADDRESSES,
  CONTRACT_GUIDE_URL,
  CURL_QUOTE,
  CURL_SWAP,
  JS_FLOW,
  MCP_JSON,
  MCP_TOOLS,
  MCP_URL,
} from "./integrate.ts";
import { DOCS_URL, GITHUB_URL, MARKDOWN_PAGES, PAGE_TEXT, PROTOCOL_NAME, SITE_URL, TAGLINE, explorerContract, pageUrl } from "./site.ts";
import { TERMINAL_API_URL, TERMINAL_CURL, TERMINAL_ENDPOINTS, TERMINAL_HEADLINE, TERMINAL_INTRO } from "./terminal.ts";

type Page = keyof typeof PAGE_TEXT;

/** Where the whitepaper's links to other files in the repository go, as on /whitepaper/. */
const REPO_FILES = `${GITHUB_URL}/blob/main`;

/** A link an agent can follow from outside the site: site paths get the site's origin. */
const absolute = (href: string) => (href.startsWith("/") ? `${SITE_URL}${href}` : href);
const link = (label: string, href: string) => `[${label}](${absolute(href)})`;
const rich = (text: RichText) => text.map((part) => (typeof part === "string" ? part : link(part.label, part.href))).join("");
const contract = (id: string) => `[\`${id}\`](${explorerContract(id)})`;
const fence = (lang: string, code: string) => `\`\`\`${lang}\n${code}\n\`\`\``;
const list = (items: string[]) => items.map((item) => `- ${item}`).join("\n");
/** Blocks separated by a blank line, ending with a newline. */
const blocks = (...parts: string[]) => `${parts.join("\n\n")}\n`;

function frontMatter(page: Page): string {
  const { title, description } = PAGE_TEXT[page];
  return `---\ntitle: ${JSON.stringify(title)}\ndescription: ${JSON.stringify(description)}\nurl: ${JSON.stringify(pageUrl(page))}\n---\n\n`;
}

function home(): string {
  return blocks(
    `# ${PROTOCOL_NAME}: ${TAGLINE.charAt(0).toLowerCase()}${TAGLINE.slice(1)}`,
    ABOUT_LEDE,
    "## Trade",
    "The page opens on the swap: HITZ, XLM and USDC in the Sovereign Vault, with a Stellar wallet or by email. Code and AI agents trade the same vault without an API key:",
    list([
      `MCP server for AI agents (Streamable HTTP): \`${MCP_URL}\``,
      `HTTP API for bots and apps: \`${API_URL}\`, described in ${link("openapi.json", `${API_URL}/openapi.json`)}`,
      `The vault's pools, prices, fees and Event Horizon, live: ${link(`${API_URL}/vault`, `${API_URL}/vault`)}`,
      `How to connect, with examples: ${link("Integrate", "/integrate/")}`,
    ]),
    ...ABOUT_CARDS.flatMap((card) => [`## ${card.title}`, card.text]),
    "## How the loop works",
    LOOP_STEPS.map((step, i) => `${i + 1}. **${step.title}** ${step.text}`).join("\n"),
    rich(LOOP_CLOSING),
    "## Key facts",
    list(KEY_FACTS.map(([label, value]) => `${label}: ${typeof value === "string" ? value : contract(value.contract)}`)),
    "## Questions",
    ...FAQS.flatMap((faq) => [`### ${faq.question}`, faq.more ? `${faq.answer} ${link(faq.more.label, faq.more.href)}` : faq.answer]),
    `## More about ${PROTOCOL_NAME}`,
    list(ABOUT_LINKS.map((about) => link(about.label, about.href))),
  );
}

/**
 * WHITEPAPER.md as /whitepaper/ shows it: without the note to maintainers, and
 * with links to other files in the repository pointing at them on GitHub.
 */
function whitepaper(text: string): string {
  return text
    .replace(/\n> \*\*Note\.\*\* This markdown is the canonical text[\s\S]*?\n(?!>)/, "")
    .replace(/\]\((?!https?:|#)([^)\s]+)\)/g, (_, target: string) =>
      target.startsWith("/") ? `](${SITE_URL}${target})` : `](${REPO_FILES}/${target.replace(/^\.\//, "")})`,
    );
}

function integrate(): string {
  return blocks(
    "# Trade HITZ from code",
    "HITZ trades on its own exchange on Stellar, the Sovereign Vault. Your bot, app or AI agent can quote it, get a transaction ready to sign, and submit it, without an API key, an SDK or contract code. You always sign with your own wallet.",
    `The vault's pools, prices, fees and Event Horizon, live: ${link(`${API_URL}/vault`, `${API_URL}/vault`)}`,
    "## The MCP server",
    "For AI agents. Add the vault to any MCP client as a remote server. No key, no install. Ask your agent things like “how much HITZ do I get for 50 XLM?” or “build a swap of 20 USDC into HITZ for my account”.",
    "Server URL (Streamable HTTP):",
    fence("text", MCP_URL),
    "**Claude**: Settings, Connectors, Add custom connector, then paste the URL.",
    "Claude Code:",
    fence("bash", CLAUDE_CODE),
    "Cursor and similar clients (mcp.json):",
    fence("json", MCP_JSON),
    "The tools:",
    list(MCP_TOOLS.map(([name, what]) => `\`${name}\`: ${what}`)),
    "The agent never holds your key. `build_swap` returns the transaction and a link to `skyhitz.io/sign`, where you check what it does and sign it with your own wallet.",
    "## The HTTP API",
    `For bots and apps. JSON over HTTPS at \`${API_URL}\`, open to any origin. Amounts are decimal strings in token units (7 decimals), with the raw integer alongside. The full description is in ${link("openapi.json", `${API_URL}/openapi.json`)}.`,
    list(API_ENDPOINTS.map(([route, what]) => `\`${route}\`: ${what}`)),
    "Quote:",
    fence("bash", CURL_QUOTE),
    "Build a swap:",
    fence("bash", CURL_SWAP),
    "Build, sign and submit (JavaScript):",
    fence("js", JS_FLOW),
    "Errors come back as `{error, code}` with a matching HTTP status: `insufficient_balance`, `no_trustline`, `slippage`, `trade_too_small`, `account_not_found`. A `409 restore_required` means the account's contract data was archived after a long idle time: sign and submit the `restore_xdr` it carries, then build again.",
    "## What to know",
    list([
      "**The fee.** 1% per hop while the vault is calm. A trade that moves one pool's price away from the other pays more, up to 10%, and the fee eases back over the next couple of hours. XLM to USDC is two hops through HITZ. Quotes show each hop's fee.",
      `**The Event Horizon.** An account holding more HITZ than the Event Horizon (live at ${link(`${API_URL}/vault`, `${API_URL}/vault`)}) is vaulted: it can still receive HITZ and sell it back into the vault, but can't send it anywhere else. Quotes and builds warn before a trade does that.`,
      "**Trustlines.** To receive USDC an account needs a USDC trustline. HITZ needs none.",
      `**Arbitrage.** The vault has no oracle: when XLM moves against USDC elsewhere, the vault's rate between them lags, and closing that gap is the trade. The ${link("arbitrage section", `${CONTRACT_GUIDE_URL}#arbitrage`)} of the contract guide shows how to size it. Skyhitz runs this trade itself with a ${link("public bot", `${DOCS_URL}/vault/arbitrage-bot`)} (its trades: ${link("/api/v1/bot", `${API_URL}/bot`)}), and you can run the same code with your own account.`,
    ]),
    "## Directly on the contract",
    `One call does a trade: \`swap(from, to, token_in, token_out, amount_in, min_out)\`. Quote it with \`quote\`, read the pools with \`pools\`. The ${link("integration guide", CONTRACT_GUIDE_URL)} covers the fee math, events, calling from another contract, and arbitrage sizing.`,
    list(CONTRACT_ADDRESSES.map(([name, address]) => `${name}: ${contract(address)}`)),
    "## Everything else",
    list([
      `${link("llms.txt", "/llms.txt")}: the project in one page, for language models.`,
      `${link("openapi.json", `${API_URL}/openapi.json`)}: the API, for tools and agent frameworks.`,
      `${link("stellar.toml", "/.well-known/stellar.toml")}: the token's Stellar metadata.`,
      `${link("docs.skyhitz.io", DOCS_URL)}: whitepaper, security review, contract guide.`,
      `${link("GitHub", GITHUB_URL)}: the contracts, this site, the API and the MCP server.`,
    ]),
    `Trading is at your own risk. Read the ${link("legal disclosure", `${DOCS_URL}/legal`)}.`,
  );
}

function terminal(): string {
  const plans = publicPlans().flatMap((plan) => {
    const price =
      plan.usd_per_30_days === 0
        ? "$0"
        : `$${plan.usd_per_30_days.toLocaleString("en-US")} per 30 days, $${plan.usd_per_year.toLocaleString("en-US")} a year`;
    return [`### ${plan.name}: ${price}`, `${plan.tagline}.`, list(plan.features)];
  });
  return blocks(
    `# ${TERMINAL_HEADLINE}`,
    TERMINAL_INTRO,
    "## Plans",
    `Pay in USDC or XLM: one transaction swaps your payment for HITZ in the Sovereign Vault and sends it to the treasury. You never hold HITZ. The free plan needs no sign-in. Read the ${link("legal disclosure", `${REPO_FILES}/LEGAL.md`)} before paying.`,
    ...plans,
    "## The same data, from your code",
    `Every panel is an endpoint under \`${TERMINAL_API_URL}\`. Without a key you get the free shape (an hour behind, hourly bins, a week, and each line of least resistance call once its 72 hours are over). Pro and Institutional keys get live data at the plan's resolution and history. Times are ISO dates or milliseconds; answers carry a \`meta\` block saying exactly what window you got.`,
    fence("bash", TERMINAL_CURL),
    list(TERMINAL_ENDPOINTS.map(([route, what]) => `\`${route}\`: ${what}`)),
    `How an agent registers for a key and uses it: ${link(`${SITE_URL}/auth.md`, "/auth.md")}`,
    LICENSE,
  );
}

function monitor(): string {
  return blocks(
    "# HITZ Monitor: price, liquidity, holders and the Event Horizon",
    PAGE_TEXT["/monitor/"].description,
    "The page reads these live from Stellar mainnet in the browser, so this file carries no numbers. The same numbers, as JSON:",
    list([
      `${link(`${API_URL}/vault`, `${API_URL}/vault`)}: the pools, prices, fees, Total Mass and the Event Horizon`,
      `\`${API_URL}/account?address=G…\`: an account's balances, trustlines and room under the Event Horizon`,
      `${link(`${API_URL}/bot`, `${API_URL}/bot`)}: the arbitrage bot's address, last run, totals and recent trades`,
      `The MCP server at \`${MCP_URL}\`, whose tools \`get_vault\` and \`get_account\` answer the same, described on ${link("Integrate", "/integrate/")}`,
    ]),
    "## What the page shows",
    list([
      "**Holder ecosystem.** Every HITZ account as a body in orbit around the Sovereign Vault. Distance from the core is proximity to the Event Horizon; accounts past it are vaulted.",
      "**HITZ / USD.** The price over 24 hours, 7 days, 30 days or all time, as a chart or a table.",
      "**Vault liquidity.** The vault's pools over 7 or 30 days, as a chart or a table.",
      "**Traction.** Accounts active over the last 30 days, new and returning, how they arrived, the months before, and where the supply sits.",
      "**Total Mass (S).** HITZ held by registered pools: the Sovereign Vault and the treasury. It grows when HITZ is sold or deposited into the vault, and shrinks when it is bought out.",
      "**Event Horizon (L).** √(S × 10⁷), the per-account cap. Accounts holding more are vaulted: they can only send HITZ to a registered pool, such as by selling into the vault, until they are back under L.",
      "**Account pulse and inspect.** With a wallet connected, your orbit, headroom and vault status; any other account by its address.",
      "**Registered pools and routers.** HITZ in a registered pool is Total Mass, and vaulted accounts can still send HITZ there. Routers are pass-through infrastructure, never counted as mass.",
    ]),
  );
}

/**
 * Every markdown file, keyed by its path in out/ ("/index.md"), from the
 * whitepaper's markdown (WHITEPAPER.md at the repository root).
 */
export function pageMarkdown(whitepaperText: string): Record<string, string> {
  const bodies: Record<Page, string> = {
    "/": home(),
    "/monitor/": monitor(),
    "/whitepaper/": whitepaper(whitepaperText),
    "/integrate/": integrate(),
    "/terminal/": terminal(),
  };
  const files: Record<string, string> = {};
  for (const [page, file] of Object.entries(MARKDOWN_PAGES)) {
    if (page in bodies && !(file in files)) files[file] = frontMatter(page as Page) + bodies[page as Page];
  }
  return files;
}
