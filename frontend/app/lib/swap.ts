/**
 * swap.ts: physics helpers + shared units.
 *
 * Quoting lives in `./vaultMath.ts` (the vault's exact fee math) and
 * `./vault.ts` (the contract calls). This file stays dumb: it owns the
 * token-amount utilities, so the UI can import from one place without
 * pulling in the stellar-sdk when it just needs to do arithmetic.
 */

// ─── Event Horizon physics ────────────────────────────────────────────────────

/**
 * Returns true if (currentBalance + expectedOutput) > eventHorizon.
 * Matches the on-chain check: `balance_after > L` triggers vaulting.
 */
export function willCrossEventHorizon(
  currentBalance: bigint,
  expectedOutput: bigint,
  eventHorizon: bigint
): boolean {
  return currentBalance + expectedOutput > eventHorizon;
}

/** Ratio of (balance + output) / L, expressed as a percentage (0–∞). */
export function pressureRatio(
  currentBalance: bigint,
  expectedOutput: bigint,
  eventHorizon: bigint
): number {
  if (eventHorizon <= 0n) return 0;
  const numerator = Number(currentBalance + expectedOutput);
  const denominator = Number(eventHorizon);
  return (numerator / denominator) * 100;
}

// ─── Stroop utilities ─────────────────────────────────────────────────────────

/** Converts a human amount (e.g. "1.5") to stroops (7-decimal fixed-point). */
export function parseAmount(human: string, decimals = 7): bigint {
  const trimmed = human.trim();
  if (!trimmed) return 0n;
  const [whole = "0", frac = ""] = trimmed.split(".");
  const fracPadded = frac.padEnd(decimals, "0").slice(0, decimals);
  return BigInt(whole) * BigInt(10 ** decimals) + BigInt(fracPadded || "0");
}

/** Legacy alias — kept for any caller that already imports `parseXlm`. */
export const parseXlm = parseAmount;

/**
 * What was typed or pasted into an amount field, ready for `parseAmount`: digits,
 * and a point before the decimals. A comma is one too, as many phones have it on
 * their number pad and no point: leaving it out would make 5 of 0,5. What stands
 * between thousands goes, which only a pasted amount has. No more decimals than
 * the asset has can be typed.
 */
export function typedAmount(raw: string, decimals = 7): string {
  const text = raw.replace(/[^\d.,]/g, "");
  const marks = text.match(/[.,]/g) ?? [];
  if (!marks.length) return text;
  const mixed = new Set(marks).size > 1;
  // 1,234,567 or 1.234.567: more than one of a kind, before every third digit.
  if (marks.length > 1 && !mixed && /^\d{1,3}([.,]\d{3})+$/.test(text)) return text.replace(/[.,]/g, "");
  // 1,234.56 or 1.234,56: the last one. Otherwise the first, and a second one typed by mistake does nothing.
  const at = mixed ? text.lastIndexOf(marks[marks.length - 1]) : text.search(/[.,]/);
  const digits = (part: string) => part.replace(/[.,]/g, "");
  return `${digits(text.slice(0, at)) || "0"}.${digits(text.slice(at)).slice(0, decimals)}`;
}

/** An amount to put in such a field: without separators between thousands, which could be taken for a decimal point. */
export function fieldAmount(stroops: bigint, decimals = 7): string {
  return formatStroops(stroops, decimals).replaceAll(",", "");
}

/** Formats stroops to a human-readable string, trimming trailing zeros. Reads the same in every browser: the decimals come after a point. */
export function formatStroops(stroops: bigint, decimals = 7): string {
  const divisor = BigInt(10 ** decimals);
  const negative = stroops < 0n;
  const abs = negative ? -stroops : stroops;
  const whole = abs / divisor;
  const frac = abs % divisor;
  const prefix = negative ? "-" : "";
  if (frac === 0n) return prefix + whole.toLocaleString("en-US");
  const fracStr = frac.toString().padStart(decimals, "0").replace(/0+$/, "");
  return `${prefix}${whole.toLocaleString("en-US")}.${fracStr}`;
}

/** Applies slippage-in-bps to an expected output and returns the minOut floor. */
export function applySlippage(amount: bigint, slippageBps: number): bigint {
  if (slippageBps <= 0) return amount;
  const bps = BigInt(Math.min(10_000, Math.max(0, Math.floor(slippageBps))));
  return (amount * (10_000n - bps)) / 10_000n;
}
