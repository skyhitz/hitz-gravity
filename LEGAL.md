# HITZ Protocol: Legal Disclosure

**Effective Date:** November 13, 2026 (first published April 2026)  
**Protocol:** HITZ Protocol: the HITZ token and the HITZ Sovereign Vault (together, the "Protocol")  
**Jurisdiction:** Applicable laws of the user's country of residence

> This document governs all interactions with the HITZ token contract (on-chain name "Gravity HITZ") and the HITZ Sovereign Vault contract deployed on the Stellar Network. By connecting a wallet or executing any transaction, you accept every term below in full.

---

## I. The Gravity Law Acknowledgment

The HITZ token enforces a dynamic, mathematically-derived holding limit called the **Event Horizon**, denoted **L**, defined as:

```
L = floor( sqrt( S × 10⁷ ) )
```

where **S** (Total Mass) is the real-time sum of HITZ token balances held by admin-registered pools: the Sovereign Vault and the treasury account (the admin's own account).

**The following consequences are intentional, designed behaviors, not bugs, errors, or malfunctions:**

1. Any account whose HITZ balance exceeds **L** is **automatically and immediately Vaulted** by the smart contract. A Vaulted account can send HITZ only to a registered pool, such as by selling it into the Sovereign Vault; every other outbound transfer is blocked at the protocol level.
2. L is dynamic. It rises as HITZ enters registered pools and falls as HITZ leaves them, including whenever anyone buys HITZ from the Sovereign Vault. An account that is free today may become Vaulted tomorrow if the ecosystem contracts.
3. A purchase from the Sovereign Vault is judged against the L that the purchase itself leaves behind. Buying HITZ can Vault the buyer.
4. No one can set or clear an account's Vaulted state directly: the contract decides it from the account's balance and L. While the token has an admin, however, the admin can change which addresses are registered pools and routers, with immediate effect (Section 4.6). A registered address is never Vaulted, and adding or removing a pool changes S and therefore L for every account.
5. Ghost Vaulting, the passive Vaulting of accounts that never exceeded L at any single point but whose balance now exceeds a reduced L, is an expected emergent property of the model.

The developers make no warranty that any specific balance will remain below L at any future time.

---

## II. Releasing a Vaulted Account

A Vaulted balance can be reduced in two ways, both of which move HITZ into a registered pool:

1. **A sale into the Sovereign Vault.** You swap HITZ for an asset the vault lists (XLM or USDC at launch). You receive what the vault pays at that moment, minus its fee (Section III), and your HITZ joins the vault's reserves.
2. **A Sacrifice.** An intentional, voluntary transfer of HITZ from the Vaulted account to a registered pool, with nothing received in return.

**Terms of release:**

- A sale or a Sacrifice is a permanent, irreversible on-chain transaction. Tokens sent to a pool do not return to the sender under any circumstances.
- A Sacrifice constitutes a voluntary, irrevocable loss of property in exchange for potential restoration of transfer rights, subject to the updated L calculation. HITZ transferred directly to the Sovereign Vault outside a swap or deposit is not added to any pool's reserves and can never be recovered.
- There is no guarantee that a sale or Sacrifice of any specific amount will reduce the account's balance below L, as L changes in real time. Amounts shown in the interface are previews.
- The developers have no ability to reverse, refund, or compensate for any sale or Sacrifice, regardless of user intent, error, or system behavior.

By releasing an account this way, you confirm that you understand the consequences above and that you are not acting under duress, mistake, or misrepresentation.

---

## III. The Sovereign Vault

The Sovereign Vault is HITZ's own exchange: a smart contract holding one constant-product pool per listed asset, each against HITZ. By trading with or depositing into it you acknowledge that:

1. **Fees are dynamic.** Every pass through a pool pays a fee of at least 1%, which rises exponentially while a trade leaves one listed asset dislocated against another, up to 10%. A two-asset trade (for example XLM to USDC) passes through two pools and pays two fees. The fee depends on the size of your trade, on other trades, and on time; it is withheld from what you receive and stays in the vault.
2. **Prices are the vault's own.** The vault's prices can differ from other markets, and they can move between the moment you see a quote and the moment your transaction executes. A quote is an estimate, not an offer; the minimum you accept (your slippage tolerance) is the only bound.
3. **Deposits cannot be withdrawn.** Anyone may add liquidity at a pool's current ratio. Depositors receive no shares, no claim on the vault's assets, and no share of fees. Deposited assets leave the vault only as other people's swap outputs.
4. **Liquidity can be thin.** The vault's depth determines its prices and fees. In a shallow pool even small trades can pay the maximum fee. Nothing guarantees any level of liquidity, or that you can sell at any price.
5. **Listed assets carry their issuers' risk.** Each listed asset is controlled by its own issuer, who may be able to freeze, claw back or alter it. Such an action can stop or impair that asset's pool. HITZ's liquidity depends on every listed asset at once.
6. **The vault has an administrator.** The admin seeds each listed asset's pool once, can list a new asset after a public 7-day timelock, and can upgrade the vault's code after a public 7-day timelock. The admin may give up upgrades (`renounce_upgrades`) or every power (`renounce`), irreversibly.
7. **Skyhitz trades the vault too.** Skyhitz runs an arbitrage bot with its own funds, from a dedicated account published at [skyhitz.io/api/v1/bot](https://skyhitz.io/api/v1/bot) with every trade it makes. When the vault pays more for an asset than it costs on the Stellar DEX, on Aquarius or through XOXNO's aggregator, the bot buys that asset there and sells it into the vault. It pays the same fees and follows the same rules as everyone, and its code is public: it has no access to anything other traders don't, but it may take a price gap before you do.
8. **HITZ Terminal payments are vault swaps.** A paid plan of the HITZ Terminal is paid in USDC or XLM through one vault swap that buys HITZ and sends it to the treasury. You receive access to the Terminal's data, not HITZ, and the vault keeps its fee as on any other trade. The swap is final once it lands on chain. Terminal data, the line of least resistance included, is for the subscriber's own use, may not be redistributed or resold, and is information only, not advice (Section VI).

---

## IV. Assumption of Risk

Interacting with the Protocol exposes you to material risks, which you irrevocably accept:

**4.1 Smart Contract Risk**  
This software is experimental and has not been formally audited by an independent third party. Unknown vulnerabilities may exist in the token, the vault, or their interaction. Bugs, exploits, or unintended behaviors may result in partial or total loss of tokens or deposited assets with no possibility of recovery.

**4.2 Soroban and Stellar Infrastructure Risk**  
The Protocol runs on the Stellar Network using the Soroban smart contract platform. Network outages, protocol upgrades, validator failures, state archival, or deprecation of the Soroban VM are beyond the developers' control and may render the Protocol inaccessible or non-functional.

**4.3 Market and Liquidity Risk**  
HITZ tokens may have little or no market value. The Protocol does not guarantee any liquidity, price stability, or ability to exchange HITZ for any other asset. Token value may go to zero. Arbitrage, by anyone, is an intended part of how the vault's prices follow other markets.

**4.4 Regulatory Risk**  
The legal classification of digital tokens varies by jurisdiction. You are solely responsible for determining the legality of acquiring, holding, transferring, trading, depositing and sacrificing HITZ tokens in your jurisdiction and for fulfilling any applicable tax obligations.

**4.5 Key Management Risk**  
Loss of access to your private key means permanent, irrecoverable loss of your HITZ balance and any other assets in the account. The developers have no ability to recover accounts.

**4.6 Upgrade and Admin Risk**  
The token and the vault each have an admin; today both roles, and the treasury, are held by the same account. The token's admin can mint up to the fixed 100,000,000 HITZ cap, change which addresses count as pools and routers, hand the admin role to another account, and upgrade the token's code; the vault's admin holds the powers in Section III. Code upgrades of either contract, and new vault listings, take effect only after a public 7-day timelock enforced by the contracts. Changes to the token's registered pools and routers, mints and admin handovers take effect immediately; removing a pool from the registry lowers L and can Vault accounts. Beyond that, the developers make no binding commitment regarding future changes to contract logic, registered pools, or listed assets.

---

## V. Class Action Waiver

**BY USING THIS SOFTWARE, YOU IRREVOCABLY AND UNCONDITIONALLY WAIVE YOUR RIGHT TO PARTICIPATE IN ANY CLASS ACTION LAWSUIT, CLASS-WIDE ARBITRATION, OR REPRESENTATIVE PROCEEDING OF ANY KIND.**

All disputes, claims, or controversies arising from or relating to the Protocol, these terms, or any transaction executed on the Protocol must be brought and resolved on an **individual basis only**.

You agree that:
- You will not bring any claim as a plaintiff or class member in any purported class action, collective action, private attorney general action, or other representative proceeding.
- You will not seek to consolidate any individual claim with any other person's or entity's claim.
- Any arbitrator, judge, or tribunal shall not have the authority to conduct class-wide proceedings or award class-wide relief.

If this waiver is found unenforceable for any reason, you agree that any dispute shall be resolved exclusively through binding individual arbitration under applicable rules.

---

## VI. No Financial Advice

The **Event Horizon (L)** displayed in the HITZ Protocol interfaces (the app, the HITZ Terminal, the API and the MCP server), along with any other protocol metrics (Total Mass, vault status, safety indicators, prices, quotes, fees, liquidity, volume, and price impact) and the HITZ Terminal's market data, are **technical figures** derived from live on-chain data, market data and estimates.

These values are not, and shall not be interpreted as:

- Investment advice or financial guidance of any kind
- A recommendation to acquire, hold, transfer, trade, deposit, or sacrifice any tokens
- A guarantee of financial return, token value, execution price, or protocol stability
- Legal advice regarding the regulatory status of digital assets

The Protocol is provided "as is," without warranty of any kind, express or implied. The developers expressly disclaim all warranties including fitness for a particular purpose, merchantability, and non-infringement.

### The line of least resistance

The HITZ Terminal also shows XLM's **line of least resistance**. Once a day, a fixed and published rule combines five sources (a trend rule, the 200-day average, a stretch reading, short squeezes, and leverage and order-flow readings) into one call for the next 72 hours: up, down or neutral, with a price level each way. Because it is a call and not only data, the following also applies to it:

- **It is an experiment, not a validated signal.** It is recorded as a paper test whose registered score runs after February 7, 2027. It may fail that test, and it may be wrong for any length of time.
- **It is information only.** It is one call for everyone, made by a fixed rule, and takes no account of anyone's circumstances or goals. It is not a recommendation to buy, sell or hold XLM, HITZ or any other asset, and not a forecast of any asset's value. Its levels mark what the test scores, not a price anyone should expect or trade at. Any decision you make with it is yours alone.
- **Its record is a hit rate, not a return.** Every call is shown with its outcome, misses included: whether the level in the call's direction was touched before the other one. No profit, loss or return is computed, shown or implied, and a past hit rate does not predict the next call.
- **A plan buys timing, not advice.** Free visitors see each call 72 hours after it is made; paid plans see it as it is made. Payment buys that access and nothing more: no advice, no management of any asset, and no share of any result.
- **The rule can change.** A new version of the rule is tested and recorded apart from the old one, and the old one's record stays published.

---

## VII. Acknowledgment

By connecting a wallet to a HITZ Protocol interface, you confirm that:

1. You have read and understood this entire disclosure.
2. You are of legal age in your jurisdiction to enter into binding agreements.
3. You are not accessing this Protocol from a jurisdiction where doing so is prohibited.
4. You accept all risk of loss associated with your use of this Protocol.
5. You waive your right to class action participation as described above.
6. You are not relying on any representation, warranty, or statement made by the developers beyond what is expressly stated herein.

---

*HITZ Protocol is experimental software.*
