"use client";

/**
 * SendToEmail — the "send anything to anyone" card.
 *
 * Despite the name it takes TWO kinds of recipient AND multiple asset
 * types in the same form:
 *
 *   Recipient (sniffed from input):
 *     (a) An email address: we look up the Stellar address derived for
 *         it, transfer, then mail an auto-signin claim link. Nothing is
 *         created on chain for the recipient: HITZ doesn't need an
 *         account to be received.
 *     (b) A Stellar public key (G…) — direct transfer to the address.
 *
 *   Asset (chosen from a dropdown):
 *     - HITZ                — sent via the HITZ contract's `transfer`.
 *     - Native XLM          — sent via the native asset's SAC `transfer`.
 *     - Any classic trustline the sender holds (USDC, etc.) — via that
 *       asset's deterministic SAC contract id.
 *
 * The dropdown is populated from the sender's actual on-chain balances
 * (Horizon, via /api/gateway/balances). Nothing is hard-coded except
 * HITZ — that's the protocol's own token, always available.
 *
 * Per-asset transfer goes through the same `callContract` plumbing —
 * each SAC's `transfer(from, to, amount)` shape is identical to the HITZ
 * contract's, so we don't branch on asset type at submit time.
 *
 * Caveats:
 *   - What a recipient with no Stellar account yet can be sent: HITZ in
 *     any amount (its balances live in the token contract), and XLM when
 *     the transfer carries 1 XLM or more, which opens the account. USDC
 *     and other classic assets need the recipient's trustline, so those
 *     fail at simulation for an email that has never used its account or
 *     an unfunded G-address. The card says which it is
 *     (lib/tx-errors.ts), and the sender can send HITZ instead.
 *   - Native XLM uses its SAC, NOT a classic Payment op. The fee-bump
 *     gateway only signs Soroban inner txs, so going through the SAC
 *     keeps the email and wallet paths symmetric.
 */

import { useEffect, useMemo, useState } from "react";
import * as StellarSdk from "@stellar/stellar-sdk";
import { useWallet } from "../contexts/WalletContext";
import { useProtocol } from "../contexts/ProtocolContext";
import { NETWORK_PASSPHRASE } from "../lib/stellar";
import { HITZ_ADDRESS } from "../lib/tokens";
import {
  type BalanceLine,
  getBalances,
  isValidEmail,
  resolveEmail,
} from "../lib/gateway";
import { fmtFixed, truncAddr } from "../lib/format";
import { formatStroops, parseAmount, typedAmount } from "../lib/swap";
import { unsent } from "../lib/tx-errors";
import { useTransaction } from "../lib/useTransaction";
import TxNote from "./TxNote";

// ─── Asset model ─────────────────────────────────────────────────────────

/**
 * A row in the asset dropdown. `contractId` is the SAC the `transfer`
 * call will land on — for HITZ that's the HITZ contract itself, for
 * classic assets it's the deterministic SAC contract id derived from
 * (code, issuer) via `Asset.contractId(networkPassphrase)`.
 *
 * `balanceUnits` is the i128 amount in stroops (10^decimals); we use
 * that directly when building the transfer args.
 */
interface AssetOption {
  /** Stable key for React + select value. */
  key: string;
  /** Short symbol shown in the dropdown ("HITZ", "XLM", "USDC", etc.). */
  symbol: string;
  /** Asset issuer — undefined for native + HITZ. */
  issuer?: string;
  /** SAC contract id used in the transfer call. */
  contractId: string;
  /** Decimals for amount parsing. Stellar classic + HITZ both use 7. */
  decimals: number;
  /** On-chain balance, stroops. */
  balanceUnits: bigint;
}

const HITZ_KEY = "hitz";
const NATIVE_KEY = "native";

/** SAC contract id for a given classic Asset on the configured network. */
function classicSacContractId(asset: StellarSdk.Asset): string {
  return asset.contractId(NETWORK_PASSPHRASE);
}

/** Parse a Horizon-style decimal balance string into stroops at `decimals`. */
function balanceToUnits(display: string, decimals: number): bigint {
  const trimmed = (display || "0").trim();
  const sign = trimmed.startsWith("-") ? -1n : 1n;
  const normalized = trimmed.replace(/^[+-]/, "");
  const [whole, frac = ""] = normalized.split(".");
  const padded = frac.padEnd(decimals, "0").slice(0, decimals);
  const stroops = BigInt(whole || "0") * BigInt(10 ** decimals) + BigInt(padded || "0");
  return sign * stroops;
}

/**
 * What the sender can send. HITZ is synthetic: it's a Soroban contract token,
 * not a classic trustline, so it doesn't appear in Horizon's `balances`. We
 * always surface it (the connected user is "in HITZ" by definition). Other
 * entries come from Horizon: native XLM and any classic trustlines the
 * sender holds (USDC, plus anything they added themselves).
 */
function assetsOf(lines: BalanceLine[], hitzUnits: bigint | null): AssetOption[] {
  const decimals = 7; // Stellar classic uses 7 decimals across the board, and so does HITZ.
  const out: AssetOption[] = [
    { key: HITZ_KEY, symbol: "HITZ", contractId: HITZ_ADDRESS, decimals, balanceUnits: hitzUnits ?? 0n },
  ];

  const native = lines.find((b) => b.asset_type === "native");
  if (native) {
    out.push({
      key: NATIVE_KEY,
      symbol: "XLM",
      contractId: classicSacContractId(StellarSdk.Asset.native()),
      decimals,
      balanceUnits: balanceToUnits(native.balance, decimals),
    });
  }

  for (const line of lines) {
    if (
      line.asset_type !== "credit_alphanum4" &&
      line.asset_type !== "credit_alphanum12"
    ) {
      continue;
    }
    if (!line.asset_code || !line.asset_issuer) continue;
    out.push({
      key: `${line.asset_code}:${line.asset_issuer}`,
      symbol: line.asset_code,
      issuer: line.asset_issuer,
      contractId: classicSacContractId(new StellarSdk.Asset(line.asset_code, line.asset_issuer)),
      decimals,
      balanceUnits: balanceToUnits(line.balance, decimals),
    });
  }

  return out;
}

// What the user typed in the "recipient" field resolves to one of these.
type RecipientKind = "email" | "address" | "invalid";

function classifyRecipient(raw: string): RecipientKind {
  const trimmed = raw.trim();
  if (!trimmed) return "invalid";
  if (isValidEmail(trimmed)) return "email";
  if (StellarSdk.StrKey.isValidEd25519PublicKey(trimmed)) return "address";
  return "invalid";
}

/** What a transfer is remembered by. */
interface Transfer {
  /** "5 XLM" */
  amount: string;
  /** An email address, or a short G-address. */
  to: string;
}

// ─── Component ───────────────────────────────────────────────────────────

export default function SendToEmail() {
  const { publicKey, callContract } = useWallet();
  const { balance: hitzBalance, refresh } = useProtocol();

  const [recipient, setRecipient] = useState("");
  const [amount, setAmount] = useState("");
  const [sentCount, setSentCount] = useState(0);
  const transfer = useTransaction<Transfer>("send", () => {
    void refresh();
    setSentCount((n) => n + 1);
  });

  // Live balances: read on connect, after each transfer, and when the
  // protocol context's HITZ balance ticks (its poll already keeps that fresh).
  // A read that fails leaves the list as it was: an asset that dropped off it
  // would leave its amount to another one.
  const [held, setHeld] = useState<{ account: string; lines: BalanceLine[] } | null>(null);
  useEffect(() => {
    if (!publicKey) return;
    let cancelled = false;
    void getBalances(publicKey).then((res) => {
      if (cancelled) return;
      setHeld((now) =>
        res.ok ? { account: publicKey, lines: res.data.balances } : now?.account === publicKey ? now : { account: publicKey, lines: [] }
      );
    });
    return () => {
      cancelled = true;
    };
  }, [publicKey, hitzBalance, sentCount]);
  const lines = held && held.account === publicKey ? held.lines : null;
  const loadingAssets = !!publicKey && lines === null;
  const assetOptions = useMemo(() => assetsOf(lines ?? [], hitzBalance), [lines, hitzBalance]);

  const [selectedAssetKey, setSelectedAssetKey] = useState<string>(HITZ_KEY);
  const selected = assetOptions.find((a) => a.key === selectedAssetKey) ?? assetOptions[0];

  const recipientKind = classifyRecipient(recipient);
  const amountUnits = parseAmount(amount, selected.decimals);
  const insufficient = amountUnits > selected.balanceUnits;
  const canSend =
    !!publicKey &&
    recipientKind !== "invalid" &&
    amountUnits > 0n &&
    !insufficient &&
    !transfer.busy;

  // ── Submit ────────────────────────────────────────────────────────────

  const send = async () => {
    if (!publicKey || recipientKind === "invalid") return;
    const typed = recipient.trim();
    const email = recipientKind === "email" ? typed.toLowerCase() : undefined;

    const { success } = await transfer.run(
      { amount: `${formatStroops(amountUnits, selected.decimals)} ${selected.symbol}`, to: email ?? truncAddr(typed) },
      async (report) => {
        // (1) Resolve the recipient. For an email that is a lookup of its
        //     derived address; nothing is created on chain. HITZ lands either
        //     way, and so does 1 XLM or more. USDC and other classic assets
        //     need the recipient's trustline to exist already; without it the
        //     simulation fails and we say why.
        let toAddr = typed;
        if (email) {
          const resolved = await resolveEmail(email);
          if (!resolved.ok) return unsent(resolved.error);
          toAddr = resolved.data.publicKey;
        }
        if (toAddr === publicKey) return unsent("That's your own account.");

        // (2) Transfer via the asset's SAC. Same call shape for HITZ, native,
        //     and any classic: the gas-station path on the email side wraps
        //     this in a sponsor fee bump, the wallet path signs locally.
        return callContract(
          selected.contractId,
          "transfer",
          [
            StellarSdk.Address.fromString(publicKey).toScVal(),
            StellarSdk.Address.fromString(toAddr).toScVal(),
            StellarSdk.nativeToScVal(amountUnits, { type: "i128" }),
          ],
          report
        );
      },
      // (3) Once it went through, mail them the claim link that logs them in to
      //     the account that just received the asset. The server reads the
      //     amount, asset and sender from the transaction.
      email
    );
    if (success) {
      setAmount("");
      setRecipient("");
    }
  };

  const recipientHint: { text: string; tone: "muted" | "accent" | "warn" } =
    recipient.trim().length === 0
      ? { text: "Email or Stellar G-address", tone: "muted" }
      : recipientKind === "email"
      ? { text: "Email — we'll mail a claim link", tone: "accent" }
      : recipientKind === "address"
      ? { text: "Stellar address — direct transfer", tone: "accent" }
      : { text: "Not a valid email or Stellar address", tone: "warn" };
  const hintColor =
    recipientHint.tone === "warn"
      ? "var(--red)"
      : recipientHint.tone === "accent"
      ? "var(--accent)"
      : "var(--muted)";

  // Display balance for the selected asset — formatted with up to 7
  // decimals trimmed to 4 to match the pre-existing HITZ display style.
  const selectedBalanceDisplay = fmtFixed(selected.balanceUnits, 4, selected.decimals);

  return (
    <div className="side-card" style={{ textAlign: "left" }}>
      <h4 style={{ margin: "0 0 4px", fontSize: 14 }}>Send</h4>
      <p
        style={{
          margin: "0 0 14px",
          fontSize: 12,
          color: "var(--muted)",
          lineHeight: 1.5,
        }}
      >
        Send any asset on your account to anyone. For emails we derive the
        recipient&apos;s Stellar account and mail them a claim link: they
        sign in and it is already there.
      </p>

      <fieldset disabled={!!transfer.busy} className="min-w-0 transition-opacity disabled:opacity-60">
        <div className="field-group" style={{ marginBottom: 10 }}>
          <div className="field-label">Recipient</div>
          <input
            type="text"
            placeholder="friend@example.com or G…"
            className="inp"
            value={recipient}
            onChange={(e) => {
              setRecipient(e.target.value);
              transfer.clear();
            }}
            autoComplete="off"
            spellCheck={false}
          />
          <div style={{ fontSize: 11, color: hintColor, marginTop: 6 }}>
            {recipientHint.text}
          </div>
        </div>

        <div className="field-group" style={{ marginBottom: 10 }}>
          <div className="field-label">Asset</div>
          <select
            className="inp"
            value={selected.key}
            onChange={(e) => {
              setSelectedAssetKey(e.target.value);
              transfer.clear();
            }}
            disabled={loadingAssets}
          >
            {assetOptions.map((opt) => (
              <option key={opt.key} value={opt.key}>
                {opt.symbol} · {fmtFixed(opt.balanceUnits, 4, opt.decimals)}
              </option>
            ))}
          </select>
          {loadingAssets && (
            <div style={{ fontSize: 11, color: "var(--muted)", marginTop: 6 }}>
              Loading balances…
            </div>
          )}
        </div>

        <div className="field-group" style={{ marginBottom: 14 }}>
          <div
            className="field-label"
            style={{ display: "flex", justifyContent: "space-between" }}
          >
            <span>Amount ({selected.symbol})</span>
            <span style={{ color: "var(--muted)", fontWeight: 400 }}>
              Balance: <span className="mono">{selectedBalanceDisplay}</span>
            </span>
          </div>
          <input
            type="text"
            inputMode="decimal"
            placeholder="0.0"
            className="inp mono"
            value={amount}
            onChange={(e) => {
              setAmount(typedAmount(e.target.value, selected.decimals));
              transfer.clear();
            }}
          />
          {insufficient && (
            <div style={{ fontSize: 11, color: "var(--red)", marginTop: 6 }}>
              Amount exceeds your {selected.symbol} balance.
            </div>
          )}
        </div>
      </fieldset>

      <button
        onClick={send}
        disabled={!canSend}
        className="w-full py-3 rounded-xl text-sm font-semibold transition-colors bg-accent hover:bg-accent-hover text-white disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
      >
        {!publicKey ? "Connect to send" : transfer.busy ?? `Send ${selected.symbol} →`}
      </button>

      <TxNote
        of={transfer}
        doing={({ amount, to }) => `Sending ${amount} to ${to}`}
        done={({ amount, to }) => (
          <>
            You sent {amount} to {to}
            <ClaimMail state={transfer.tx?.mail} again={transfer.mailAgain} />
          </>
        )}
      />
    </div>
  );
}

/** The rest of that sentence: whether the recipient has been told. Undefined when they gave no email address. */
function ClaimMail({ state, again }: { state?: "sending" | "sent" | "failed"; again: () => void }) {
  if (state === "sending") return <>. Emailing them a link to claim it…</>;
  if (state === "sent") return <>. We emailed them a link to claim it.</>;
  if (state !== "failed") return <>.</>;
  return (
    <>
      , but we couldn&apos;t email them. It&apos;s theirs all the same: they sign in at skyhitz.io with that address to find it.{" "}
      <button type="button" className="btn ghost btn-sm" style={{ marginBlock: 10 }} onClick={again}>
        Send the email again
      </button>
    </>
  );
}
