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


/**
 * A decimal string rounded half up to `places` with thousands separators, the way the dashboard writes
 * numbers (web/lib/format.ts). Trailing zeros are trimmed down to `minPlaces`.
 */
export function pretty(decimal: string, places: number, minPlaces = places): string {
  const negative = decimal.startsWith("-");
  const [whole = "0", frac = ""] = (negative ? decimal.slice(1) : decimal).split(".");
  const digits = frac.padEnd(places + 1, "0");
  const scaled = BigInt(whole + digits.slice(0, places)) + (digits.charCodeAt(places) >= 53 ? 1n : 0n);
  const text = scaled.toString().padStart(places + 1, "0");
  let fraction = text.slice(text.length - places);
  while (fraction.length > minPlaces && fraction.endsWith("0")) fraction = fraction.slice(0, -1);
  const grouped = text.slice(0, text.length - places).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return (negative && /[1-9]/.test(grouped + fraction) ? "-" : "") + grouped + (fraction ? "." + fraction : "");
}

/** USD as the dashboard's fmtUsd writes it, without the dollar sign: `1,000.00`. */
export const usdText = (decimal: string): string => pretty(decimal, 2);

/** A share or token quantity to four places with the trailing zeros trimmed: `6.9583`. */
export const sharesText = (decimal: string): string => pretty(decimal, 4, 0);

/** A price as the dashboard's fmtSharePrice writes it: four places under 10, two from there: `0.8420`, `143.71`. */
export const priceText = (decimal: string): string => pretty(decimal, Number(decimal) < 10 ? 4 : 2);
