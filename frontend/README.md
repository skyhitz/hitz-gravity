# HITZ Frontend

skyhitz.io, the app of HITZ Protocol: a Next.js 16 app (static export) + a
Cloudflare Worker for the email-based gas-sponsoring gateway, the public API
and MCP server, the HITZ Terminal, the arbitrage bot and the on-chain data
cron. Deployed as a single Worker with the Static Assets binding,
Cloudflare's recommended successor to Pages.

The app trades through the HITZ Sovereign Vault
(`CDEISYZM526FZJ4PDWNVKD7UHXFO4ATT46K47YTUQAOLWZQV64ANNBWU`): `app/lib/vault.ts`
talks to it, `app/lib/vaultMath.ts` is an exact port of its fee math (run
`node --experimental-strip-types scripts/check-vault-math.mjs` to replay the
contract's golden vectors against it), and `app/components/VaultSwap.tsx` /
`ReleaseCard.tsx` are the Trade tab and the sell-to-release card. The Trade
tab offers to split a large purchase of HITZ in two swaps, one through each
pool (`splitPurchase` in `vaultMath.ts`), when that gets at least 2% more. The
Worker cron (`functions/_lib/ingest.ts`) turns the vault's events into the
Monitor's price and liquidity snapshots.

## Layout

```
app/                      Next.js App Router — all routes static ( output: "export" )
app/(app)/                The app pages ( /, /sign, /terminal, /ecosystem ): wallet + protocol providers
app/(app)/(tabs)/         The app's tabs, one page each ( / and /trade, /vault, /monitor, /admin ): one shared shell
public/_headers           Response headers for the static pages and files
public/wallets/           The wallets' logos, for the sign-in sheet
functions/worker.ts       Worker entrypoint — routes /api/* and /mcp
functions/api/            Handlers (plain async (req, env) => Response)
functions/_lib/           Shared helpers (email, derive, jwt, stellar, …)
out/                      Build output ( created by `next build` )
wrangler.toml             Worker config ( assets + KV + send_email + vars )
```

Two tsconfigs: the root one for the Next app, `functions/tsconfig.json`
for the Workers runtime. ESLint ignores `functions/` (covered by the
functions tsconfig instead). Modules that Node also runs, because a test or
a build script imports them (`node --experimental-strip-types`), import each
other with the `.ts` extension, which both tsconfigs allow
(`allowImportingTsExtensions`).

## Pages, load time and what crawlers read

**Two kinds of page.** The app pages (`app/(app)/`: the tabs, `/sign`,
`/terminal`, `/ecosystem`) need an account, so their layout mounts the wallet
and protocol providers, which restore a session, read the chain and poll it.
Everything else (`/whitepaper`, `/integrate`, the sign-in landing page, the
404) is a document: no providers, no background requests, only the
JavaScript it takes to show it.

**The Stellar SDK is loaded on demand.** It is about 1 MB. Client code never
imports it for values at the top of a module: `app/lib/sdk.ts` exports
`loadSdk()`, and the libraries (`stellar.ts`, `vault.ts`, `tokens.ts`,
`holders.ts`) await it inside the functions that use it, so a page hydrates
first and the SDK arrives as its own chunk. Types come from
`import type * as StellarSdk`. The wallet kit is fetched when there is a
wallet session to restore or the visitor asks to connect; WalletConnect too,
on a phone only (see "Connection modes" below). The tabs are
pages (`app/(app)/(tabs)/`): the home page and `/trade` are the Trade tab,
and `/vault`, `/monitor` and `/admin` are fetched when first opened, or when
the pointer reaches their link (`app/components/AppShell.tsx`).

**One width.** Every page sits in the same frame as the terminal, 1400px
wide (`--frame-max` and `.frame` in `app/globals.css`). On a wide screen the
tabs spread into columns (the swap beside the price, Monitor's cards two by
two) and the whitepaper and integrate pages keep a reading width with their
contents beside the text.

**What a search engine or an assistant reads.**

| File | What it is |
| --- | --- |
| `app/lib/site.ts` | Names, URLs and contract ids shared by pages, metadata and structured data |
| `app/lib/seo.ts` | `pageMetadata()`: a page's title, description, canonical URL, Open Graph and Twitter card. Every page uses it, because Next merges metadata shallowly |
| `app/lib/schema.ts`, `app/components/JsonLd.tsx` | schema.org structured data |
| `app/components/About.tsx`, `app/lib/about.ts`, `app/lib/faq.ts` | The written part of the home page, its text and its questions; all restate `WHITEPAPER.md` |
| `app/lib/page-markdown.ts`, `scripts/page-markdown.mjs` | Each content page in markdown for agents (`/index.md`, `/monitor.md`, `/whitepaper.md`, `/integrate.md`, `/terminal.md`), written by `pnpm build` from the modules the pages render and from `WHITEPAPER.md`. See "Markdown for agents" below |
| `app/sitemap.ts`, `public/robots.txt`, `public/llms.txt` | The sitemap (indexed pages only), the crawler rules (everyone welcome, AI crawlers by name, and a `Content-Signal` line allowing search, AI input and AI training) and the summary for language models |
| `public/.well-known/api-catalog` | The API catalog (RFC 9727): the HTTP API and the MCP server, with the API's OpenAPI description and the docs of both |
| `public/auth.md` | How an agent gets a credential, a HITZ Terminal API key: with its own Stellar account, or from the user. Agent-readiness scanners read it too (the [auth.md](https://github.com/workos/auth.md) convention). `tests/auth-md.test.mjs` sends every request it shows to the terminal's router |
| `public/og.png`, `scripts/og-image.mjs` | The link-preview image and the script that draws it |

**Response headers.** `public/_headers` gives every static page a content
security policy (no framing, no eval, scripts from this site only,
connections to this site's API, the Stellar RPC and WalletConnect's relay
only), HSTS and the usual hardening headers, and lets browsers keep the hashed files under
`/_next/static/` for a year. The Worker sets its own headers on `/api/*` and
`/mcp` (`functions/_lib/guard.ts`). A new endpoint the browser calls has to
be added to `connect-src`; `tests/site-files.test.mjs` fails if the RPC's or
the relay's URL in the code isn't there. The home page also sends `Link` headers (RFC 8288)
that point agents to the API catalog, the OpenAPI description, `/integrate/`
and `llms.txt`; the same tests fail if one of them leads to something the
site doesn't serve. Markdown files (`auth.md` and the pages' markdown) go
out as `text/markdown; charset=utf-8`, readable from any origin, with the
same `Content-Signal` as `robots.txt`.

**Markdown for agents.** An agent that asks `/`, `/trade/`, `/monitor/`,
`/whitepaper/`, `/integrate/` or `/terminal/` for `Accept: text/markdown`,
ranked at least as high as HTML, gets the page as markdown, with
`Content-Type: text/markdown; charset=utf-8`, `Vary: Accept`,
`x-markdown-tokens` and a `Content-Location` naming the file. Browsers,
`curl`'s `*/*` and requests with no `Accept` get the HTML as before, plus
`Vary: Accept` and a `Link` to the markdown. Cloudflare's own Markdown for
Agents needs a Pro zone, so the Worker does this (`functions/_lib/markdown.ts`):
`run_worker_first` in `wrangler.toml` lists the six pages next to `/api/*`
and `/mcp`, and a test keeps that list equal to `MARKDOWN_PAGES` in
`app/lib/site.ts`. Views of those pages count as Worker requests. The text
comes from the modules the pages render, so a page and its markdown can't
disagree; the few sentences that `/integrate/` and the Terminal's API and
pricing sections repeat are marked in both places. Live numbers stay out of
the files, which point to `/api/v1/vault` and the other endpoints instead.
To check a deploy:

```bash
curl -sI -H 'Accept: text/markdown' https://skyhitz.io/
```

## Dev

```bash
pnpm dev            # next dev on :3000
pnpm build          # static export → out/, then the pages' markdown into it
pnpm test           # Logic tests (Node 22.15+): sign-in and claims against the whole Worker, gateway policy, rate limits, reserves, jobs
```

## Deploy

Every push to `main` that touches `frontend/`, `WHITEPAPER.md` (the build
writes it into the site as `/whitepaper.md`) or the wrangler pinned in
[`tools/wrangler`](../tools/wrangler) deploys itself.
`.github/workflows/deploy-frontend.yml` runs the tests and builds the site in
one job. Another one bundles the Worker, applies pending D1 migrations and
runs `wrangler deploy`. Only that job gets the Cloudflare token: the bundling
does without it, and no package but wrangler runs there. Start the workflow by
hand from the Actions tab ("Deploy frontend", Run workflow) to redeploy
`main`. It needs
two secrets in the repository's "Cloudflare" environment: `CLOUDFLARE_API_TOKEN`, a token from the "Edit
Cloudflare Workers" template with Account, D1, Edit added, and
`CLOUDFLARE_ACCOUNT_ID`.

The same steps from a machine:

```bash
pnpm build                                        # next build → out/
npx wrangler d1 migrations apply hitz-data --remote   # only when migrations/ changed
npx wrangler deploy                               # bundles worker + uploads assets
```

Apply new D1 migrations before deploying a Worker that reads the new
schema.

Single deploy ships the Worker and the static site together. The
`[assets]` binding in `wrangler.toml` points at `out/`, and the Worker
runs first only for `/api/*`, `/mcp` and the six pages with a markdown
version (via `run_worker_first`); everything else is served straight from
the assets.

The Worker answers on skyhitz.io only, always with the version deployed last:
`workers_dev` and `preview_urls` are `false` in `wrangler.toml`, and a test
keeps them so. To look at a change before it ships, run `npx wrangler dev`.

## One-time Cloudflare setup

The gateway depends on a KV namespace, the native `send_email` binding,
and a single secret. Everything else is deterministic:

```bash
# 1. KV namespace for magic-link tokens
npx wrangler kv namespace create MAGIC_LINKS
# → copy the returned id into wrangler.toml

# 2. Enable Email Routing on skyhitz.io (Cloudflare dashboard → Email →
#    Email Routing → Enable) and verify at least one destination address.
#    This is Cloudflare's gate for outbound send_email; without it the
#    binding refuses to deliver. Already done on skyhitz.io.

# 3. Generate a 32-byte master secret (keep this somewhere safe — rotating
#    it resets every derived user account AND the gas-sponsor address).
node -e 'console.log(require("crypto").randomBytes(32).toString("hex"))'

# 4. Set it as a Worker secret
npx wrangler secret put MASTER_SECRET

# 5. Look up the gas-sponsor Stellar address (deterministic from MASTER_SECRET)
curl https://hitz.skyhitz.io/api/gateway/sponsor
#   → { "publicKey": "G..." }

# 6. Fund that G-address with XLM. It is a hot wallet behind public
#    endpoints: keep in it what a few weeks of use need (see "Gateway
#    guards" below) and let the low-balance alert ask for more.

# 7. Create token used by /api/admin/legacy-reparation
npx wrangler secret put LEGACY_REPARATION_TOKEN

```

That's it. One secret, one funded account, and you're live. Apply the D1
migrations too (`npx wrangler d1 migrations apply hitz-data --remote`): the
gateway's rate limits and account registry live there.

### What the secret produces

`MASTER_SECRET` (32+ bytes of hex) is domain-separated inside
`functions/_lib/derive.ts` into three independent materials:

| Derivation                             | Use                                   |
| -------------------------------------- | ------------------------------------- |
| `SHA-256("hitz:v1:users" ‖ master)`    | Root for per-email Stellar keypairs   |
| `SHA-256("hitz:v1:sponsor" ‖ master)`  | The gas-sponsor Stellar Keypair       |
| `SHA-256("hitz:v1:jwt" ‖ master)`      | HMAC key for session JWTs             |

Keys are computed once per Worker isolate and cached in memory.

## DNS / Email

Outbound mail uses Cloudflare's native `send_email` Workers binding — no
third-party service, no API key. Requirements on the sender domain
(`skyhitz.io`):

- Email Routing enabled on the zone
- At least one verified destination address
- SPF / DKIM records Cloudflare auto-provisions when Email Routing is
  turned on (nothing to do manually)

Configured in `wrangler.toml` as `[[send_email]] name = "SEND_EMAIL"` with
no destination restrictions so the gateway can mail arbitrary recipients
(magic links, claim notifications).

## Endpoints

| Method | Path                       | What it does                                       |
| ------ | -------------------------- | -------------------------------------------------- |
| POST   | `/api/auth/login`          | Email a single-use magic-link token                |
| POST   | `/api/auth/verify`         | Use the token → set session cookie, pay a claim if one waits |
| GET    | `/api/auth/me`             | Current session ( 401 if none )                    |
| GET    | `/api/auth/session`        | Current session, 200 with nulls if none (the app)  |
| POST   | `/api/auth/logout`         | End the session, every copy of it                  |
| POST   | `/api/gateway/resolve`     | email → derived Stellar address ( lookup only )    |
| POST   | `/api/gateway/sign`        | Signs a transfer or vault swap for the page to send ( session req. ) |
| POST   | `/api/gateway/notify`      | Mail a claim link for a transfer found on chain    |
| POST   | `/api/admin/legacy-reparation` | Send legacy migration email with claim magic-link |
| GET    | `/api/gateway/sponsor`     | Ops — returns the gas-sponsor public key           |

### Public vault API and MCP server

Keyless, CORS-open, for bots, apps and AI agents (`functions/api/v1.ts`,
`functions/api/mcp.ts`, logic in `functions/_lib/vault-api.ts`). Nothing
here holds a key: `POST /api/v1/swap` returns an unsigned transaction for the
caller's own account. The user-facing guide is the
[Integrate page](https://skyhitz.io/integrate/) (`app/integrate/`), and
`/sign` (`app/components/SignTransaction.tsx`) signs a built swap with the
user's wallet.

| Method | Path                       | What it does                                       |
| ------ | -------------------------- | -------------------------------------------------- |
| GET    | `/api/v1/vault`            | Pools, prices, fees, USD values, the Event Horizon |
| GET    | `/api/v1/quote`            | Exact quote (`sell`, `buy`, `amount` or `buy_amount`, optional `account`) |
| POST   | `/api/v1/swap`             | Unsigned, simulated swap transaction (base64 XDR) and sign links |
| POST   | `/api/v1/submit`           | Relays a signed vault transaction, waits for the result |
| GET    | `/api/v1/tx`               | Transaction status, swap decoded                   |
| GET    | `/api/v1/account`          | Balances, trustlines, room under the Event Horizon |
| GET    | `/api/v1/openapi.json`     | OpenAPI 3.1 description                            |
| GET    | `/api/v1/bot`              | Our arbitrage bot: address, mode, last run, totals, recent trades |
| POST   | `/mcp`                     | MCP server (Streamable HTTP, stateless): `get_vault`, `get_account`, `quote`, `build_swap`, `submit_transaction`, `get_transaction` |

Quotes run `app/lib/vaultMath.ts` (the exact port of the contract math) on
`pools()`, and `swap` simulates the transaction it returns, so both match
the contract to the stroop. USD values come from the cron's liquidity
snapshot. `/mcp` is listed in `run_worker_first` next to `/api/*`.

### Arbitrage bot

Skyhitz's own arbitrage of the vault runs in the Worker on a second cron
(`2-59/5 * * * *`): `functions/_lib/arb.ts` is the strategy and its two legs
(the buy-back first, on the Stellar DEX, on Aquarius or through XOXNO's
aggregator, whichever returns the most, then the vault swap),
`functions/_lib/arb-ops.ts` the cron run around it (D1 log in `arb_runs`,
guards, alerts, status), `functions/_lib/arb-worker.ts` the Worker's bindings,
and `scripts/arb-bot.mjs` runs the same strategy from Node for anyone.
`ARB_BOT_MODE` (`off` / `dry-run` / `live`) and `ARB_BOT_ADDRESS` are vars;
the key is a secret (`npx wrangler secret put ARB_BOT_SECRET`);
`ARB_BOT_MIN_PROFIT_XLM` and `ARB_BOT_MAX_TRADE_XLM` are optional overrides,
`AQUARIUS_API` with `AQUARIUS_ROUTER` and `XOXNO_API` with `XOXNO_ROUTER` the
markets next to the Stellar DEX, `RPC_BACKUP_URLS` the RPC servers it falls
back to.

Before changing the bot's live path, run `pnpm test` (it trades against a
simulated network in `tests/arb.test.mjs` and `tests/arb-ops.test.mjs`) and
`node --experimental-strip-types scripts/arb-testnet-rehearsal.mjs` (it trades
for real on testnet). `scripts/arb-replay.mjs` replays the planner on past
SDEX prices. Strategy, numbers, limits and guards:
[`ARB_BOT.md`](./ARB_BOT.md).

### HITZ Terminal

XLM's line of least resistance, and XLM market, leverage and on-chain flow
data, sold by plan at [skyhitz.io/terminal](https://skyhitz.io/terminal/)
(`app/terminal/`, `app/components/terminal/`) and as an API under
`/api/terminal/*` (`functions/api/terminal.ts`, logic in
`functions/_lib/terminal/`).

- **The line of least resistance** (`ResistanceCard.tsx`, its pure helpers
  in `resistance.ts`): the Terminal's one call, XLM up, down or neutral for
  the next 72 hours, recorded daily as the data worker's paper test H55. A
  meter, what carries the call (each source's weight and reading), and its
  accuracy through time: every call with its outcome, misses included, the
  hit rate next to a coin flip, the trend rule alone and the base rate. Hit
  rates only, never returns. Free sees each call 72 hours after it is made
  (`callDelayHours` in `plans.ts`); paid plans see it as it is made, the
  vote now, and a webhook for each call and outcome. Information only, not
  advice, and not a validated signal.

- **On-chain lending and leverage** (`OnchainPanels.tsx`): what every pool
  of Blend, BLNT, Templar and XOXNO holds and lends, the debt XLM backs by
  day since May 2024 beside the perpetuals, large moves, liquidations,
  borrowers and the Stellar DeFi map by day (Blend since May 2024, the DEXs
  since Nov 29, 2026, the other lenders since Dec 23, 2026). The data worker
  measures all of it from the ledgers, and the cards say what it could not
  read, or match to a borrower. A part the visitor's plan does not open asks
  for nothing and is named at the end of the section with the plan that opens
  it (`planReach.ts` reads the plan table; the gate decides). A line that
  steps because a lender or a pool joined is marked there, so it does not read
  as growth.

- **Data:** read on every request from the data worker's read-only
  `MarketData` entry point through the `MARKET` service binding
  (`wrangler.toml`). Nothing it returns is stored here; free answers are
  edge-cached for a minute, paid ones never.
- **Plans** (`plans.ts`, the one table the page, the gate and checkout
  read): Free (an hour behind, the line of least resistance 72 hours
  behind), Trader $29, Pro $99 (API keys),
  Institutional $499, per 30 days; a year costs ten periods. `gate.ts`
  turns a plan and a query into the exact call: datasets, delay, history,
  bins, sizes.
- **Payment:** `POST /api/terminal/checkout` builds one vault swap selling
  USDC or XLM for HITZ sent to the treasury (the token's admin, a
  registered pool, checked on chain; `TERMINAL_TREASURY` overrides it).
  The payer hands the signed swap to `POST /api/terminal/checkout/confirm`,
  which writes down its hash, sends it and checks what it did on chain, so a
  fee bump or the email gateway's own transaction pays too; a transaction
  pays one checkout once, by whichever of its hashes. Purchases are an
  append-only ledger (`terminal_purchases`) folded into the current plan by
  `billing.ts`. A page that closes too early costs nobody their plan: the cron
  confirms the payment, and so does the account's next checkout, which answers
  409 `already_paid` instead of selling the same plan twice.
- **Payment emails:** the cron emails `SUPPORT_EMAIL` once for every
  payment, with the plan, the price, what was paid, the account and the
  transaction (`notify.ts`). It sends the payments after the last one
  emailed, oldest first (a cursor in `terminal_state`); a send that fails
  is tried again on the next run, five minutes later.
- **Access:** wallets sign a challenge transaction that can never be
  submitted (sequence 0, an HMAC'd nonce burnt after use) and stay signed in
  for 30 days, or until they disconnect; email accounts use their session.
  With both in one browser the email account counts: its session ends when a
  wallet connects. API keys (`htz_…`) are shown once and stored as SHA-256; a
  key reads data and cannot pay, make keys or change webhooks.
- **Grants:** a plan given, not bought: the operator's own account for
  testing, a partner's trial (`terminal_grants`, migration
  `0007_terminal_grants.sql`). While a grant runs, the account has the
  higher of its grant and what it bought (`planWith` in `billing.ts`). A
  grant is not a payment: it stays out of the ledger and the payment emails.
  Nothing public writes grants; the commands are below.
- **Alerts:** the cron pushes each alert once to every subscriber's
  webhooks (paid or granted), the line of least resistance's calls and
  outcomes with them (`webhookAlerts` in `webhooks.ts`; the free alert feed
  never carries a call), signed `X-Skyhitz-Signature: t=…,v1=…`
  (HMAC-SHA256 of `t.body`) with a per-webhook secret derived from
  `MASTER_SECRET`.

| Method | Path | What it does |
| ------ | ---- | ------------ |
| GET  | `/api/terminal/plans` | Plans, prices, what each sees (public) |
| GET  | `/api/terminal/data/<dataset>` | `resistance`, `overview`, `spreads`, `liquidations`, `liquidation_feed`, `leverage`, `books`, `flows`, `transfers`, `sdf`, `alerts`, `labels`, `status`, `defi`, `lending`, `ladder`, `auctions`, `borrowers`, `onchain_leverage`, `activity`, `catalysts` |
| GET  | `/api/terminal/me` | The caller's plan, keys, webhooks, payments |
| POST | `/api/terminal/auth/challenge`, `/auth/verify`, `/auth/logout` | Wallet sign-in |
| POST | `/api/terminal/checkout`, `/checkout/confirm` | Pay for a plan |
| POST | `/api/terminal/keys`, `/keys/revoke` | API keys |
| POST | `/api/terminal/webhooks`, `/webhooks/delete`, `/webhooks/test` | Alert webhooks |

Deploy the data worker first (the binding calls its methods by name), then
`npx wrangler d1 migrations apply hitz-data --remote` (migrations
`0006_terminal.sql` and `0007_terminal_grants.sql`), then this Worker.
`tests/terminal-*.test.mjs` run whole requests, payments and deliveries
against SQLite with the real migrations.

Give or change a grant (plan `trader`, `pro` or `institutional`; `until` in
ms, or `NULL` for no end), and end one:

```bash
npx wrangler d1 execute hitz-data --remote --command "INSERT INTO terminal_grants (account, plan, until, note, created_at) VALUES ('G...', 'institutional', NULL, 'why', unixepoch() * 1000) ON CONFLICT (account) DO UPDATE SET plan = excluded.plan, until = excluded.until, note = excluded.note"
npx wrangler d1 execute hitz-data --remote --command "DELETE FROM terminal_grants WHERE account = 'G...'"
```

## Guards on every request

Before a request reaches a handler, `functions/worker.ts` runs it through
`functions/_lib/guard.ts` (page requests, which reach the Worker only to be
answered in markdown or HTML, skip these, as they did when the assets binding
served them alone):

- **Edge rate limits** (`[[ratelimits]]` in `wrangler.toml`), per caller
  address and per Cloudflare location: 300 requests a minute to anything, and
  60 a minute for requests that write, send or sign (every `POST`, and the
  routes under `/api/auth`, `/api/gateway` and `/api/admin`). They are
  approximate and cheap: floods are turned away before they reach D1, the
  Stellar RPC or the mailer. The exact limits on what costs money are the
  ones below.
- **Request bodies** are read through a 256 KB cap, whether or not the
  request declares its length. JSON is read only from a request that says it
  is JSON, which another site's page can't send without asking first.
- **Other sites.** The gateway's own routes (`/api/auth`, `/api/gateway`,
  `/api/admin`) act for whoever is signed in, so they answer 403 to a request
  a browser made from any other origin, docs.skyhitz.io included. Programs
  that call them say nothing about an origin and are let through. The public
  API stays open to every origin.
- **Every answer** carries `nosniff`, `X-Frame-Options: DENY`, a
  `default-src 'none'` content security policy, HSTS, and `no-store` unless
  the route set a cache policy of its own.
- **Anything a handler didn't catch** becomes a plain JSON 500. The cause
  goes to the Worker's log, never to the caller.
- **Cached public routes** key on the query parameters they read, so a
  made-up parameter can't get past the cache, and `/mcp` answers at most 10
  messages per request.

**Signing in by email** (`functions/_lib/magic-token.ts`, `session.ts`):

- **A link works once**, for 10 minutes (claim emails: 7 or 30 days). Using it
  up is a write to D1 that only the first request wins; KV can't promise that.
- **KV holds the token's SHA-256**, never the token, under a prefix of its own.
  What a caller sends is checked to be a token and hashed, so it can't name
  another record in the namespace.
- **A link signs in without a question only the browser that asked for it.**
  Anywhere else the page first says whose account it is. Without that, a
  person could be sent somebody else's link and end up in their account.
- **Opening a link changes nothing by itself**, so a mail scanner that fetches
  it can't use it up. The page posts the token and takes it out of the URL.
  Only while it asks whose account it is does it stay there, so that the link
  can still be moved to the browser that asked for it.
- **Sessions** last 30 days and end for every copy of the cookie when their
  owner signs out (`spent`, in D1). The cookies are `__Host-`, `HttpOnly`,
  `Secure` and `SameSite=Strict`.
- **An address is one plain mailbox** (`app/lib/emailAddress.ts`, the same
  check in the app and the Worker). Errors and logs never contain one.

To report a security problem, see [`SECURITY.md`](../SECURITY.md).

## Gateway guards

The sponsor is a hot wallet behind public endpoints, so the gateway is built
to give nothing away and to bound what anyone can make it spend.

- **No gifts.** An email account is created with a zero balance. The sponsor
  holds its reserve (1 XLM, and 0.5 XLM more for a USDC trustline) and pays
  its fees; that XLM is locked, not spent, and comes back when the account is
  merged. Every account the gateway creates, and every trustline it sponsors
  for an account it didn't create, is recorded in D1 first
  (`gateway_accounts`, with the digest the account's key derives from;
  `functions/_lib/gateway-accounts.ts`), so the Worker can always open the
  account again.
- **Accounts only when needed.** Signing in and resolving an email create
  nothing. An account is created the first time its owner makes a call that
  simulates successfully (they have something to move), or claims a legacy
  reparation. The USDC trustline is added the first time they swap into USDC.
  HITZ can be sent to an email that has no account: its balances live in the
  token contract. So can 1 XLM or more, which opens the account with the
  sender's XLM. USDC needs the recipient's trustline first.
- **`sign` is an allowlist** (`functions/_lib/gateway-policy.ts`): a
  `transfer` of the account's own HITZ, XLM or USDC, or a vault `swap` of its
  own funds. The simulation must need no signature but the account's own, and
  its resource fee must be under 0.5 XLM. The sponsor's fee bid is 0.001 XLM
  per operation. What it signs is good for 60 seconds.
- **`notify` needs the transfer.** It mails a claim link only for a recent,
  successful transfer to the address derived from that email, once per
  transfer, and takes the amount and asset from the transaction.
- **Rate limits** in D1 (`functions/_lib/limits.ts`), per caller address
  (an IPv6 /64 counts as one), per email or account, and overall:

  | What | Per caller / email / account | Overall |
  |---|---|---|
  | Sign-in emails | 5 per 10 min and 30 a day per address; 3 per 10 min and 10 a day per mailbox | 300 an hour |
  | Claim emails | 10 requests an hour per address; 5 emails a day per mailbox | 200 an hour |
  | Lookups (`resolve`) | 60 per 10 min per address | |
  | Sponsored transactions | 30 attempts an hour and 100 a day per account | 500 sent a day |
  | New email accounts | 5 a day per address | `GATEWAY_MAX_NEW_ACCOUNTS_PER_DAY` (30) |

  `name+anything@` counts as the mailbox `name@`, and so does the name with
  dots in it at Gmail. The caller's own limits are checked first, and a
  request they refuse is not counted against the overall ones, so one caller
  can't use up what everyone shares. The overall totals are charged only for
  what is really done: a claim email for a transfer found on chain, a
  transaction that simulated successfully.

- **A floor.** Below `GATEWAY_MIN_SPONSOR_XLM` (5) of spendable XLM the
  sponsor stops sponsoring and `sign` answers 503.
- **Alerts** to `SUPPORT_EMAIL`, at most one a day each, from the cron: the
  sponsor's *spendable* balance under `LOW_BALANCE_THRESHOLD_XLM` (50), 15 or
  more new email accounts in 24 hours, and an overall limit being reached.

### Operator jobs

Privileged actions on the sponsor are not HTTP endpoints. They are rows in D1
(`admin_jobs`) that the cron runs one at a time and writes the result back
to (`functions/_lib/admin-jobs.ts`, `sponsor-ops.ts`):

```bash
npx wrangler d1 execute hitz-data --remote --command \
  "INSERT INTO admin_jobs (command) VALUES ('{\"type\":\"recovery-plan\"}')"
npx wrangler d1 execute hitz-data --remote --command \
  "SELECT id, status, result FROM admin_jobs ORDER BY id DESC LIMIT 3"
```

| Job | What it does |
|---|---|
| `{"type":"recovery-plan"}` | Counts the email accounts that were never used and whose reserve the sponsor can take back (`functions/_lib/recovery.ts`). Sends nothing. |
| `{"type":"recovery-run","limit":N}` | Revokes the sponsorship of up to N (99 at most) of those accounts and pays the XLM that frees to the HITZ contract's admin, in one transaction. |

## Legacy Reparation Campaign (one-time run)

The campaign runs a **lazy claim** flow: emails kick off magic links, and the
payouts only move when a user actually clicks. Un-claimed rows cost zero
on-chain.

The v6+ campaign (`reparation_program_v6_xlm_49.csv`) splits each user's
payout across two assets:
- **HITZ** via SAC `transfer(sponsor → user)` (Soroban tx)
- **XLM** via classic native `Payment(sponsor → user)` (separate tx — Soroban
  + classic ops cannot share a transaction)

The two legs are submitted one after the other, and each is paid once,
whatever goes wrong on the way: see "Paid once" below.

### Campaign totals (v6 — `reparation_program_v6_xlm_49.csv`)

- Total rows: **825** (805 email rows + 20 on-chain rows)
- HITZ pool to fund the sponsor: **46,149.3881937 HITZ**
- XLM payouts to fund the sponsor: **3,708.0183674 XLM**
- Account reserves (1 XLM locked per email row that claims, 805 at most;
  sponsored, not given away): **up to ~805 XLM**
- Operational buffer (fees + base reserve + slack): **~50 XLM**
- **Sponsor XLM if every row claimed: ~4,565 XLM** (3,708 + 805 + 50). Claims
  are lazy, so fund what the next weeks need and top up on the alert, rather
  than parking it all in the hot wallet.

The 20 on-chain rows in the v6 CSV have `reparation_xlm_amount = 0`, so the
on-chain branch only sends HITZ for those rows. (Only the email-magic-link
branch needs bootstrap reserves.)

### Pre-flight (run once before sending any emails)

The sponsor account holds the entire reparation pool. Two on-chain ops the
contract admin runs from a wallet (these are NOT in code, do them by hand):

1. **Register the sponsor as a router on the HITZ contract.** Routers are
   exempt from vault rules as senders and don't affect TotalMass, so the
   sponsor can hold the pool without becoming Vaulted.

   ```
   register_router_address(<sponsor G-address>)
   ```

2. **Transfer the full HITZ reparation pool to the sponsor.**

   ```
   transfer(admin, <sponsor>, 46149.3881937)
   ```

3. **Fund sponsor XLM.** Required total =
   `sum(reparation_xlm_amount)` (user payouts)
   `+ 1 XLM × email rows that claim` (account reserves, locked not spent)
   `+ buffer` (fees + base reserve + slack).

   For the v6 CSV: **~4,565 XLM** total. Sponsor address comes from
   `GET /api/gateway/sponsor`.

4. **Set operator notification config.** The sponsor will email
   `SUPPORT_EMAIL` on every successful claim (HITZ + XLM legs both shown
   in the notification) and once per 24h when XLM drops below
   `LOW_BALANCE_THRESHOLD_XLM` (defaults to "50"). Both are declared in
   `wrangler.toml` `[vars]`; override either by editing the file before
   `wrangler deploy`.

### Run the campaign

1. Pass the v6 CSV via `--file /Users/alejomendoza/Desktop/reparation_program_v6_xlm_49.csv`
   (or your own path). Leading title lines without commas are auto-skipped;
   the parser locates the header by the first comma-bearing line.
2. Script behavior:
   - **email present:** POST `{ email, amount, xlmAmount? }` to the admin
     endpoint. Endpoint records a pending reparation in KV (1-year TTL) and
     sends the magic-link email. Both legs move only when the user opens
     the link and signs in: `/api/auth/verify` redeems the record (account
     creation, sponsored and with a zero balance, + HITZ transfer + optional
     XLM Payment, all inline within the verify request). A claim that was
     paid already is answered with 409, and the script skips it.
   - **email empty:** transfer `new_hitz_amount` HITZ directly from the
     sponsor to `publicKey`, then (if `reparation_xlm_amount > 0`) submit
     a separate native Payment for the XLM amount. Both require the
     classic account to already exist on-chain. Driven by `--sponsor-secret`.
3. Dry run the full campaign (no network calls, but still validates that
   every row parses cleanly):
   ```bash
   pnpm send:legacy-reparation -- \
     --file /Users/alejomendoza/Desktop/reparation_program_v6_xlm_49.csv \
     --endpoint https://skyhitz.io/api/admin/legacy-reparation \
     --token "$LEGACY_REPARATION_TOKEN" \
     --contract-id "$HITZ_CONTRACT_ID" \
     --rpc-url "https://soroban-mainnet.stellar.org" \
     --network-passphrase "Public Global Stellar Network ; September 2015" \
     --sponsor-secret "$SPONSOR_SECRET" \
     --dry-run
   ```
4. Live run (drop `--dry-run`):
   ```bash
   pnpm send:legacy-reparation -- \
     --file /Users/alejomendoza/Desktop/reparation_program_v6_xlm_49.csv \
     --endpoint https://skyhitz.io/api/admin/legacy-reparation \
     --token "$LEGACY_REPARATION_TOKEN" \
     --contract-id "$HITZ_CONTRACT_ID" \
     --rpc-url "https://soroban-mainnet.stellar.org" \
     --network-passphrase "Public Global Stellar Network ; September 2015" \
     --sponsor-secret "$SPONSOR_SECRET"
   ```
5. Optional throttling (defaults to 250 ms between rows):
   ```bash
   pnpm send:legacy-reparation -- ... --delay-ms 500
   ```

### Paid once

The claim record in KV says what is owed. Whether it was paid is decided in
D1 (`claim_payouts`, `functions/_lib/claim-ledger.ts`), one row per leg:

- One request at a time pays a leg. A second sign-in at the same moment is
  told to come back later.
- The transaction's hash is written down before it is sent. If nobody hears
  what became of it, the next sign-in looks it up on Horizon first: it pays
  again only when the transaction failed, or expired without ever landing.
- A row outlives the claim's record. Re-running the script's email branch
  with the same CSV is safe: a paid claim is skipped, even if its record in KV
  is gone, and an unpaid one gets the latest amounts and another email.
- Re-running the on-chain branch is **not** idempotent (no record to
  short-circuit on). Leave it out with `--skip-onchain`, or remove the rows
  that were paid from the CSV.

If a payment fails, the record says why (`status: "failed"`, `error`) and the
next sign-in tries again. A payment nobody heard back from has to run out
first, so the page tells people to wait ten minutes.

Don't roll the Worker back to a version from before the ledger while claims
are open: it doesn't ask the ledger and could pay a claim again. Fix forward.

```bash
npx wrangler d1 execute hitz-data --remote --command "SELECT * FROM claim_payouts ORDER BY updated_at DESC LIMIT 10"
```

### Claims that wait for a check

Opening a mailbox proves who somebody is only where mailboxes are private and
never become somebody else's. A public inbox can be read by anyone, a
company's domain can lapse and be registered by somebody else, a mistyped
provider name can belong to a stranger, and some providers give an address
that was deleted, or unused for a year, to the next person who asks. So a
claim pays itself only at the mail providers listed in
`functions/_lib/claim-providers.ts`, each with the page where it says what
becomes of a deleted address. At any other domain the user signs in as usual,
is told that the claim is checked by hand, and `SUPPORT_EMAIL` gets one email
a day with who it is, what is owed and the command that releases it:

```bash
npx wrangler d1 execute hitz-data --remote --command "INSERT INTO claim_releases (address, note) VALUES ('G...', 'how it was checked')"
```

`address` is the email's account, which the email names. The claim is paid the
next time its owner signs in. Trust a whole domain by adding it to the list,
after the two checks its first lines name. The list is public, so don't add a
domain only because it has claims.

## Connection modes

The UI supports two interchangeable connection types:

- **Wallet** — Stellar Wallets Kit. Users sign locally; fees paid in XLM
  from their own account.
- **Email** — Magic-link sign-in. The Worker derives a Stellar keypair
  from the email + MASTER_SECRET, signs on the user's behalf, and wraps
  the tx in a FeeBumpTransaction paid by the sponsor. Users never hold
  XLM or see a seed phrase. The page sends the transaction, as it does one
  from a wallet.

`callContract(contractId, method, args)` in `WalletContext` routes
transparently to whichever mode is active. Components don't branch on
connection type — they just call it.

### After the signature

Someone who reads that a swap failed does it again, so the page only says so
when it is certain. `app/lib/send.ts` sends the signed transaction and follows
it until Stellar has decided. A line that drops decides nothing: the same
transaction is sent again, which is safe, because it can only go through once.
If nobody can say what became of it, the page says that, with a link to look it
up and a button to check again. The words for every failure, and whether
anything was spent, are in `app/lib/tx-errors.ts`.

`app/lib/transactions.ts` keeps the last transaction of each card outside the
card, and an unfinished one in `sessionStorage` too, so it is still there after
a visit to another tab of the site or a reload. A card gets it from
`useTransaction` and shows it with `TxNote`. An account makes one transaction
at a time, because two would carry the same sequence number.

### The sign-in sheet and its wallets

`app/components/ConnectModal.tsx` is the one way in: an email field, then a
row per wallet. The kit's own wallet window isn't used, because it can't open
a phone app. `app/lib/wallets.ts` lists the wallets, every one the kit
supports without extra set-up, and orders them for the visitor's browser:
those that work there first, the others under "More wallets" with a link to
their site.

| Wallet | On a computer | In a phone's browser |
| --- | --- | --- |
| Varial (formerly Freighter), LOBSTR | Their extension | Their app, through WalletConnect |
| Albedo, xBull, GHOSTSIG | A window of their own | The same |
| The others | Their extension | Only in the wallet's own browser |

GHOSTSIG's own site calls it beta software that hasn't been audited. Its row
says so, and comes after the other two.

After a kit update, `tests/wallets.test.mjs` fails if a wallet came, went or
changed its name. A new one needs a line in `wallets.ts` and a logo in
`public/wallets/`.

A signature can wait outside the page, in an app or another window.
`app/lib/wallet-request.ts` keeps what is waiting, and
`app/components/WalletNotice.tsx` shows it with a button that opens the
wallet: Safari opens a window only straight from a tap, and by the time a
swap is prepared the tap is over. A transaction stays valid for 5 minutes, so
there is time to switch apps (`SIGNING_WINDOW_S` in `app/lib/stellar.ts`).

### Phone apps (WalletConnect)

`app/lib/wallet-app.ts` opens Varial and LOBSTR from a phone's browser. A link
opens the app on the request, and the answer comes back through
WalletConnect's relay, encrypted end to end. The page picks it up when the
visitor returns, even if the phone cut its connection meanwhile. If the phone
dropped the whole page, the next load still finishes connecting, but a
signature is lost with the page: it then says that nothing was sent. A
connection lasts 7 days.

The relay only takes a site with a Project ID, and only from the domains its
project allows. Ours is `PROJECT_ID` in `app/lib/wallet-app.ts`. It is public:
what keeps other sites from using it is the list of domains at
[dashboard.walletconnect.com](https://dashboard.walletconnect.com/)
(Configurations → Domains), which has `skyhitz.io` alone. A site at another
address needs its domain on that list. `localhost` works without. With an empty
`PROJECT_ID` the two apps aren't offered, and a phone shows the wallets that
work without them.

WalletConnect's library has a licence of its own, not an open-source one: free
up to 500 monthly active users and 2.5 million requests a month, a commercial
licence above that. Only visitors who connect a phone app can count: nobody
else's browser ever contacts WalletConnect. Its maker, Reown, does the counting
and can change the limits. The licence asks for this notice, and for a copy of it
([`public/licenses/walletconnect.txt`](public/licenses/walletconnect.txt)):
Portions © 2025 Reown, Inc. All Rights Reserved.

### Soroban TTL — transparent state restoration

Soroban persistent storage has a ~30 day TTL. State belonging to a user
who has been dormant for that long is **archived** to cold storage and
can't be read or written without first submitting a `RestoreFootprintOp`.

Both paths handle this inline:

- **Email (custodial):** `signSponsoredCall` in
  `functions/_lib/stellar.ts` inspects `simulateTransaction`'s
  `restorePreamble`. If present, it submits a sponsor-signed restore tx
  (the sponsor pays, since `RestoreFootprintOp` doesn't require Soroban
  auth from the data owner) and re-simulates before assembling the real
  call.
- **Wallet (non-custodial):** `callSigned` in
  `app/lib/stellar.ts` performs the equivalent restore, signed and paid
  by the user via Stellar Wallets Kit. The wallet asks twice then, and the
  button says so ("1 of 2").

No scenario component, page, or hook branches on archival. A dormant
holder clicking Send after 90 days sees the same flow as a daily user.
