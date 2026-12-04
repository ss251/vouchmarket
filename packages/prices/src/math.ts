const Q96 = 2 ** 96;

export function stockIsToken0(stock: string, quote: string): boolean {
  return BigInt(stock) < BigInt(quote);
}

export function tickToPrice(tick: number, decimals0: number, decimals1: number): number {
  return 1.0001 ** tick * 10 ** (decimals0 - decimals1);
}

export function sqrtPriceX96ToPrice(sqrtPriceX96: bigint, decimals0: number, decimals1: number): number {
  const root = Number(sqrtPriceX96) / Q96;
  return root * root * 10 ** (decimals0 - decimals1);
}

// Uniswap's OracleLibrary.consult: the mean tick over the window, rounded toward negative infinity.
export function meanTick(cumulativeThen: bigint, cumulativeNow: bigint, seconds: number): number {
  const delta = cumulativeNow - cumulativeThen;
  const window = BigInt(seconds);
  let tick = delta / window;
  if (delta < 0n && delta % window !== 0n) tick -= 1n;
  return Number(tick);
}

// token1 per token0 in whole-token units -> USD per whole stock token, with the quote token worth usdPerQuote.
export function stockUsd(token1PerToken0: number, isToken0: boolean, usdPerQuote: number): number {
  return (isToken0 ? token1PerToken0 : 1 / token1PerToken0) * usdPerQuote;
}

export function usd6(value: number): string {
  return value.toFixed(6);
}

export function bpsBetween(a: number, b: number): number {
  return (Math.abs(a - b) / a) * 10_000;
}
