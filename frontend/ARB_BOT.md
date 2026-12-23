# Arbitrage bot

Skyhitz trades the Sovereign Vault itself, with its own funds, so that the
vault's prices stay in line with the rest of Stellar. The code is public, and
anyone can run the same bot with their own account.

## What it does

The vault prices XLM against USDC through HITZ: an XLM to USDC swap goes XLM →
HITZ in the XLM pool, then HITZ → USDC in the USDC pool. It has no oracle, so
when XLM moves against USDC elsewhere, the vault's rate lags until someone
trades it back. The bot is that someone. Every five minutes it:

1. Reads the vault's pools, its own balances, and the market: the order book
   of the Stellar DEX (SDEX), and the prices of Soroban's pools from Aquarius,
   the largest exchange there, and from XOXNO, an aggregator that looks
   through Soroswap, Phoenix, SushiSwap and others too.
2. Sizes the round trip that earns the most: sell XLM into the vault and buy
   it back on the market, or the mirror image with USDC. It runs the exact port
   of the contract's math ([`vaultMath.ts`](app/lib/vaultMath.ts)) over a
   log-spaced scan refined by a golden-section search, as the
   [integration guide](../contracts/sovereign-vault/INTEGRATION.md#arbitrage)
   describes.
3. Picks where to buy back: on the SDEX, on Aquarius or through XOXNO,
   whichever returns the most for that exact size after its network fee.
4. Simulates the vault swap, which also says what the network will charge. It
   goes ahead only if the profit after fees is at least 0.02 XLM and 0.3% of
   the trade. The swap's compute budget is the simulation's count plus 500,000
   instructions (about 19%): it runs a ledger or two after it was simulated,
   and once needed 4% more.
5. **Buys back on the market first**: a leg that must return what the vault
   leg will sell, plus the fees.
6. **Then swaps in the vault**, with a minimum equal to what the market leg
   spent.

Both minimums are enforced on chain, so a round trip that finishes is a
profit, in both assets, whatever happened in between. The exceptions, both
below, are a fee surge and a router that breaks its word.

### Three markets

The buy-back goes to whichever market returns the most for it after fees: the
SDEX, Aquarius, or the pools XOXNO finds. That is usually the SDEX. At a
random moment the three are close: in quotes taken every minute for half an
hour on Dec 23, 2026, at three sizes each way, the SDEX paid the most 53% of
the time, Aquarius 28% and XOXNO 19%. On average Aquarius added 0.06% to what
the SDEX alone paid, and XOXNO another 0.01%. But the bot trades when the price
has just moved, and the SDEX moves first: of its 53 trades of Dec 15 to 22,
2026, Aquarius's main pool would have paid more for one, and XOXNO's routes for
two, going by what its real swaps paid that week.

- **The SDEX** is read as its order book, 50 offers a side, and the leg goes
  straight from one asset to the other. Horizon's path finder also offers
  routes through a third asset, at prices that look better and mostly aren't
  there when the payment lands. From Nov 16 to Dec 22, 2026, 11 of the 47 legs
  that took one failed, against 3 of 261 direct ones, and the ones that landed
  got no better price. When the classic liquidity pool of XLM and USDC pays
  more than the book, the network fills the payment from it on its own.
- **Aquarius and XOXNO** each have a server that finds a route, which can cross
  several pools, and a contract, the router, that trades along it. What the
  server says is only a suggestion: the simulation of the route says what it
  pays and what the network charges for it. That is usually 0.003 to 0.005
  XLM, now and then far more, against 0.00001 on the SDEX, and the comparison
  counts it. Both are extras, never a dependency: each server gets three
  seconds to answer, and without them the run goes on with the SDEX.

A router holds the bot's money for one swap, so the bot trusts it with no more
than that:

- The bot writes the authorization itself: one transfer, of the amount being
  sold, to the router. The network refuses anything else.
- It writes its own minimum into the call, in XOXNO's case into the route
  itself. That minimum is the router's to enforce, though, not the network's
  as on the SDEX, and the owners of both routers can change their code: a
  fault or a bad update could cost the bot what it sends there.
- So what a swap paid is read from the asset's own record of the transfer,
  never from what the router says. A router that kept the money shows as a
  loss, and Skyhitz's guards (below) pause the bot.

XOXNO can split a swap between several paths. The bot asks for one: at its
sizes a split paid no more once its dearer call was paid for. Soroswap's own
aggregator is left out: it needs a key and takes 0.1% of every swap, about
twice what the SDEX's spread costs the bot. XOXNO's needs no key, takes nothing
from a swap made without a partner, and goes through Soroswap's pools too.

### Why the market leg goes first

The two legs are separate transactions (one transaction holds one contract
call, and an SDEX payment can't share one with it), so one of them lands
first. The market's price is the one that can move in the seconds between, or
turn out not to be there at all; the vault's price is fixed by its reserves
and moves only when someone trades it. So the uncertain leg goes first, while
failing is cheap:

- If the buy-back doesn't go through, the bot has lost that leg's network fee
  at most: usually 0.00001 XLM on the SDEX, 0.003 to 0.005 through a router.
  Nothing reached the vault, so its fee (2% at least) was never paid on a quote
  that vanished. The next run tries again.
- If the buy-back lands and the vault leg doesn't (it expires unseen, or
  fails on chain), the bot simulates the vault leg again and sends it once
  more, with the same minimum. If that fails too, or the vault now pays less
  than the market leg spent (someone else traded it in those seconds), the bot
  is left with a plain conversion at the market's price, which costs about a
  tenth of a percent. It never sends the vault leg again when it can't tell
  whether the first one landed: two could sell the asset twice.

The other order would put the 2% fee at risk on every trade for no gain.

### Fees when the network is busy

A transaction names the most it will pay to be included, and the network
charges everyone the going rate, whatever they named: usually 0.00001 or
0.00002 XLM. In a surge the rate climbs, and a transaction that named less
waits outside until it expires. Between Nov 16 and Dec 22, 2026 the bot lost
six buy-backs that way, all of them naming 0.001 XLM.

So what it names follows what the trade is worth: up to a quarter of the
expected profit for the market leg, up to half of what is left for the vault
leg, and never more than 0.5 XLM. The least is 0.001 XLM on the SDEX and 0.01
for a contract call. On a normal day this changes nothing. Of the six, it
would have got the two worth most in (0.14 and 0.68 XLM). Two others met rates
of up to 0.12 XLM, more than they were worth, and two were no trade at all at
the SDEX's real price.

The market leg's minimum counts all it may be charged. What a surge adds to
the vault leg is only known afterwards: a round trip whose first leg landed at
its bare minimum can then end about 0.01 XLM down.

### When a server doesn't answer

The bot knows three public Soroban RPC servers. When one is busy, broken or
silent for ten seconds it asks the next at once, and it goes through the whole
list again twice, a second or two apart. Horizon, which has no backup, is asked
again the same way. That includes sending a signed transaction: the network
applies it once, however many copies arrive.

### What it holds

It holds both XLM and USDC, since a round trip spends one on the market before
the vault pays it back. When one side falls under a fifth of the total value
and there is nothing to trade, the bot converts back toward half and half on
the better market, unless that size would sell more than 1% under the going
price. It never holds HITZ: XLM ↔ USDC swaps leave all the HITZ inside the
vault.

Limits: a trade is at most 150 XLM (or its value in USDC), and 5 XLM stay in
the account for fees on top of its reserve.

## What it earns, and what it does for the vault

Little for itself, by design. The vault's fee is 1% per hop when calm and
climbs exponentially as a trade dislocates XLM against USDC, then relaxes
over a couple of hours, so each profitable trade is small and the next one
closes a bit more of the gap.

The bot's own planner was [replayed](../research/arb-bot-replay/README.md) on
the SDEX's real prices from Jun 12 to Nov 11, 2026, at the vault's depth of
Nov 11 (about $5,800):

| | No bot | With the bot |
|---|---|---|
| Vault's XLM price off the SDEX, on average | 8.6% | 2.1% |
| Time spent more than 5% off | 64% | 3% |
| Round trips a day | 0 | 7.5 |
| Typical trade | | 4.6 XLM, earning 0.58% of it |
| Fees paid into the vault in five months | $0 | $37.72 |
| Bot's profit in five months | $0 | $6.78 (35 XLM) |

The profit floor decides who keeps the arbitrage. A bot that waits for a
larger profit keeps more for itself and pays less into the vault; one that
trades as soon as its costs are covered keeps the price closer and pays
more. Skyhitz runs the bot to keep the vault's prices honest and to give it
steady activity, not for the profit, so the floor is low: 0.02 XLM after
fees, about nine times what a round trip costs in network fees when it buys
back on the SDEX, three or four times through a router. Everything scales with
the vault's depth: at ten times today's, the same bot would make about 12 round
trips a day, $50 for itself and $400 in fees for the vault over the same months.

Live, from Nov 16 to Dec 22, 2026, it finished 296 round trips and made
10.4 XLM, about what the
[replay of those days](../research/arb-bot-replay/README.md#against-the-live-bot)
gives when every trade lands. So a trade that fails costs little: the next run
finds the same gap. A better price on the market leg adds little too, 3.5% if
every one were 0.1% better than the SDEX's middle price. A vault twice as deep
adds 67%.

## Run your own

You need Node 22.6 or later, this repository, and a Stellar account with XLM.
About 150 XLM is plenty today: the largest trade in the replay was 16 XLM.
On its first live runs the bot adds the trustline to Circle's USDC
(`GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN`) and converts
half its XLM to USDC on the market.

```bash
git clone https://github.com/skyhitz/hitz-gravity && cd hitz-gravity/frontend
pnpm install

# Dry run: plans and simulates for any funded account, sends nothing.
node --experimental-strip-types scripts/arb-bot.mjs --address G...

# Live, every 5 minutes, with your account's secret key in the environment.
ARB_BOT_SECRET=S... node --experimental-strip-types scripts/arb-bot.mjs --live --every 300
```

Options: `--min-profit <xlm>` (default 0.02) and `--max-trade <xlm>` (default
150). `RPC_URL` (one server, or several separated by commas) and `HORIZON_URL`
change the endpoints. Each run prints a JSON report: the vault's rate, the bid
and ask of the SDEX, Aquarius and XOXNO, the gap, the plan, the `venue` of the
market leg (`sdex`, `aquarius` or `xoxno`), and both transactions. Its `action`
is one of:

| Action | What happened |
|---|---|
| `none` | Nothing worth doing; `reason` says why |
| `would-trade` | A dry run found a trade |
| `trade` | Both legs done; `profitXlm` is what it made after fees |
| `missed` | The market leg didn't go through; nothing changed but its fee |
| `trade-incomplete` | The market leg ran and the vault leg didn't, even sent a second time |
| `rebalance` | Converted back toward half XLM, half USDC |
| `setup` | Added the USDC trustline |
| `skip`, `error` | Couldn't run; `reason` or `error` says why |

When a run was charged fees and finished no trade, `profitXlm` is what they
came to, below zero.

Running it is at your own risk. The market can move between the two legs,
network fees are paid even when a leg fails, a key kept on a server can leak
(keep in the account only what the bot needs), and the contracts carry the
risks described in the [legal disclosure](../LEGAL.md). Several bots compete
for the same gap: whoever trades first takes it.

### Try it without funds

Two scripts check the bot before real money does:

```bash
# The live path on testnet: deploys the vault's mainnet bytecode with test
# assets, plays the SDEX with a market maker's offers, and runs the bot live
# through a trustline, a rebalance, a round trip each way and a bad quote.
# With @stellar/stellar-sdk 16 (older ones can't read Aquarius's testnet
# contracts), also through a pool on Aquarius, by Aquarius's router and by
# XOXNO's: with each, a leg that fails and one that lands.
node --experimental-strip-types scripts/arb-testnet-rehearsal.mjs

# The strategy on past prices: what any setting would have done.
node --experimental-strip-types scripts/arb-replay.mjs --fetch 2026-06-12 2026-11-12 > sdex.csv
node --experimental-strip-types scripts/arb-replay.mjs sdex.csv --min-profit 0.05
```

`pnpm test` runs the bot against a simulated network that decodes and applies
its real transactions ([`tests/arb.test.mjs`](tests/arb.test.mjs)): the
round trip both ways, every way either leg can fail, and the guards below.

## Skyhitz's own deployment

The bot runs in the skyhitz.io Worker on its own cron (`2-59/5 * * * *`),
offset from the data cron. Its account and every trade are public at
[`/api/v1/bot`](https://skyhitz.io/api/v1/bot).

- `ARB_BOT_MODE`: `off`, `dry-run` (plans and simulates, sends nothing) or
  `live`. `ARB_BOT_ADDRESS` is the bot's account.
- `ARB_BOT_SECRET` is a Worker secret, set with
  `npx wrangler secret put ARB_BOT_SECRET`. Live mode refuses a key for any
  other account, and runs dry without one.
- `ARB_BOT_MIN_PROFIT_XLM` and `ARB_BOT_MAX_TRADE_XLM` override the floor and
  the cap; `/api/v1/bot` shows the settings in force.
- `AQUARIUS_API` with `AQUARIUS_ROUTER` switches Aquarius on, and `XOXNO_API`
  with `XOXNO_ROUTER` XOXNO; without them the bot trades on the SDEX alone.
  `RPC_BACKUP_URLS` lists the Soroban RPC servers it asks when `RPC_URL`
  doesn't answer.
- Every action is logged in D1 (`arb_runs`, [migration 0004](migrations/0004_arb_bot.sql))
  and the last run in KV.
- Guards: the bot pauses itself for 24 hours after three round trips in a day
  that stopped after their first leg, a loss of more than 2 XLM in a day
  (failed legs' fees included), or an hour of failing runs, and emails the
  operator. It also emails when its funds run low (under 30 XLM or 5 USDC to
  spend) and when the key doesn't match the account.
- The daily health check
  ([`data-health.yml`](../.github/workflows/data-health.yml)) fails when the
  bot is switched on and hasn't run for two hours.
- Its account counts as protocol infrastructure in the Monitor's traction
  numbers, never as a person.

Going live: set `ARB_BOT_ADDRESS` and watch the dry runs at `/api/v1/bot`;
fund the account; set the secret; switch `ARB_BOT_MODE` to `live`. The first
live run adds the trustline, the second converts half the XLM to USDC, and
the third trades.

Source: [`functions/_lib/arb.ts`](functions/_lib/arb.ts) (the strategy and
the two legs), [`functions/_lib/arb-ops.ts`](functions/_lib/arb-ops.ts) (the
cron run, log, guards and status),
[`functions/_lib/arb-worker.ts`](functions/_lib/arb-worker.ts) (the Worker's
bindings) and [`scripts/arb-bot.mjs`](scripts/arb-bot.mjs) (the runner).
