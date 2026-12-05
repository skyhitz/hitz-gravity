/**
 * integrate.ts: what /integrate/ lists (the MCP server's tools, the API's
 * endpoints, the contract addresses) and its code samples, in a module with
 * no React or Next.js imports, so a build script can read them too.
 *
 * House style: no em-dashes. Use commas or periods.
 */

import { DOCS_URL, HITZ_CONTRACT, SITE_URL, USDC_SAC, VAULT_CONTRACT, XLM_SAC } from "./site.ts";

/** The Sovereign Vault API (functions/api/v1.ts). */
export const API_URL = `${SITE_URL}/api/v1`;
/** The MCP server (functions/api/mcp.ts). */
export const MCP_URL = `${SITE_URL}/mcp`;
/** The contract guide on docs.skyhitz.io (contracts/sovereign-vault/INTEGRATION.md). */
export const CONTRACT_GUIDE_URL = `${DOCS_URL}/vault/integration`;

export const MCP_TOOLS: [name: string, what: string][] = [
  ["get_vault", "Pools, prices, fees, USD values and the Event Horizon."],
  ["get_account", "An account's balances, trustlines, and how much HITZ it can buy before being vaulted."],
  ["quote", "Exact quote from the contract's math. Sell an amount, or ask for an amount out."],
  ["build_swap", "An unsigned transaction for the user's account, with a link to sign it in their wallet."],
  ["submit_transaction", "Submits the signed transaction and returns what was bought."],
  ["get_transaction", "Status of a transaction, with the swap decoded."],
];

/** Routes relative to API_URL. */
export const API_ENDPOINTS: [route: string, what: string][] = [
  ["GET /vault", "Pools, prices, fees, the Event Horizon"],
  ["GET /quote?sell=XLM&buy=HITZ&amount=100", "Exact quote; buy_amount= instead finds the input, account= adds checks"],
  ["POST /swap", "{account, sell, buy, amount, slippage_bps?} → unsigned transaction"],
  ["POST /submit", "{xdr} → submits a signed vault transaction, waits for the result"],
  ["GET /tx?hash=…", "Transaction status, swap decoded"],
  ["GET /account?address=G…", "Balances, trustlines, room under the Event Horizon"],
];

export const CONTRACT_ADDRESSES: [name: string, address: string][] = [
  ["Sovereign Vault", VAULT_CONTRACT],
  ["HITZ", HITZ_CONTRACT],
  ["XLM (asset contract)", XLM_SAC],
  ["USDC (Circle, asset contract)", USDC_SAC],
];

export const CURL_QUOTE = `curl "${API_URL}/quote?sell=XLM&buy=HITZ&amount=100"`;

export const CURL_SWAP = `curl -X POST ${API_URL}/swap \\
  -H "content-type: application/json" \\
  -d '{"account":"G…YOUR_ACCOUNT","sell":"XLM","buy":"HITZ","amount":"100","slippage_bps":100}'`;

export const JS_FLOW = `import { Networks, TransactionBuilder } from "@stellar/stellar-sdk";

const post = (path, body) =>
  fetch("${API_URL}" + path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  }).then((r) => r.json());

// 1. Build: the API quotes, simulates and assembles the transaction.
const built = await post("/swap", {
  account: keypair.publicKey(),
  sell: "XLM",
  buy: "HITZ",
  amount: "100",
});
if (built.error) throw new Error(built.error);
console.log(built.buy.expected, built.warnings);

// 2. Sign it yourself. The API never sees a key.
const tx = TransactionBuilder.fromXDR(built.xdr, Networks.PUBLIC);
tx.sign(keypair);

// 3. Submit and wait for the result.
const result = await post("/submit", { xdr: tx.toXDR() });
console.log(result.status, result.call?.bought, result.explorer);`;

export const CLAUDE_CODE = `claude mcp add --transport http hitz-vault ${MCP_URL}`;

export const MCP_JSON = `{
  "mcpServers": {
    "hitz-vault": { "url": "${MCP_URL}" }
  }
}`;
