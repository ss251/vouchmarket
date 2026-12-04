// A Bloxchain treasury's charter as CharterSettlement stores it, and the plain sentences that describe
// it. The API serves these sentences and the agent's ENSIP-26 agent-context quotes them, so both say
// the same thing about the same charter.

import type { Address } from "viem";

export const QUOTE_DECIMALS = 6;

/** CharterSettlement.charterOf(treasury). Amounts are in the quote token's 6 decimals. */
export interface RawCharter {
  guardian: Address;
  expiry: bigint;
  maxTradeQuote: bigint;
  dailyLimitQuote: bigint;
  maxWeightBps: number;
  bandBpsOpen: number;
  bandBpsClosed: number;
  maxPriceAge: number;
  navFloorPerShare: bigint;
  assets: readonly Address[];
}

export const SPONSOR_RULE =
  "The sponsor holds no permission to withdraw the treasury. As the account's owner it could grant itself one in a single transaction, which is public on-chain but takes effect at once.";

/** Whole USDC with thousands separators: 1000000000n -> "1,000". */
export const usdcWhole = (value: bigint) => (value / 10n ** BigInt(QUOTE_DECIMALS)).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");

/** A USDC amount with every significant decimal and at least two: 850000n -> "0.85", 956249n -> "0.956249". */
export function usdcExact(value: bigint): string {
  const s = value.toString().padStart(QUOTE_DECIMALS + 1, "0");
  const whole = s.slice(0, -QUOTE_DECIMALS);
  const frac = s.slice(-QUOTE_DECIMALS).replace(/0+$/, "").padEnd(2, "0");
  return `${whole}.${frac}`;
}

export function charterSentences(c: RawCharter, symbols: string[]): string[] {
  return [
    `May hold only ${symbols.join(", ")} and USDC.`,
    `Trades up to ${usdcWhole(c.maxTradeQuote)} USDC settle at once. Bigger trades wait for the guardian.`,
    `At most ${usdcWhole(c.dailyLimitQuote)} USDC of trades a day.`,
    `No stock above ${c.maxWeightBps / 100} % of the portfolio.`,
    `Trades only within ${c.bandBpsOpen / 100} % of the reporter's price while the US market is open, ${c.bandBpsClosed / 100} % while it is closed.`,
    `Delisted if NAV per share falls below ${usdcExact(c.navFloorPerShare)} USDC.`,
    SPONSOR_RULE,
  ];
}
