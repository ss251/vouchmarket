import type { Decimal } from "@agentic-markets/api-types";

const TEN = 10n;

/** An integer amount in `decimals` places as a decimal string with exactly `places` places. */
export function fixed(value: bigint, decimals: number, places: number): Decimal {
  const negative = value < 0n;
  const abs = negative ? -value : value;
  const scaled = decimals >= places ? abs / TEN ** BigInt(decimals - places) : abs * TEN ** BigInt(places - decimals);
  const text = scaled.toString().padStart(places + 1, "0");
  const whole = text.slice(0, text.length - places);
  const frac = text.slice(text.length - places);
  return (negative && scaled > 0n ? "-" : "") + (places === 0 ? whole : whole + "." + frac);
}

/** USD with 6 places, as the API writes every dollar amount. */
export const usd = (value: bigint, decimals = 6): Decimal => fixed(value, decimals, 6);

/** A quantity with up to `decimals` places and the trailing zeros trimmed. */
export function quantity(value: bigint, decimals: number): Decimal {
  const text = fixed(value, decimals, decimals);
  return text.includes(".") ? text.replace(/\.?0+$/, "") : text;
}

/** A Q96 auction price (currency units per share unit) as USD per whole share, rounded to the nearest micro-dollar: auction ticks are floored in Q96, so truncating would show a 0.97 price as 0.969999. */
export const q96ToUsd = (price: bigint, shareDecimals = 18, quoteDecimals = 6): Decimal => {
  const divisor = 2n ** 96n * TEN ** BigInt(quoteDecimals);
  const scaled = (price * TEN ** BigInt(shareDecimals) * TEN ** 6n + divisor / 2n) / divisor;
  return fixed(scaled, 6, 6);
};

/** Divides two non-negative integers and returns the quotient as a percent rounded to 2 places. */
export const percentChange = (now: bigint, base: bigint): number | null => {
  if (base === 0n) return null;
  return Math.round(Number(((now - base) * 1_000_000n) / base) / 100) / 100;
};

/** USD value of `amount` of an asset at `price` (quote units per whole asset), in quote units. */
export const valueOf = (amount: bigint, price: bigint, assetDecimals: number): bigint => (amount * price) / TEN ** BigInt(assetDecimals);

