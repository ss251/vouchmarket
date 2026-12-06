import { concatHex, decodeFunctionData, encodeFunctionData, hexToString, stringToHex, type Address, type Hex } from "viem";
import { vouchPriceFeedAbi } from "./market/vouchPriceFeed.ts";

/**
 * What the price reporter saw for one token in the round behind a VouchPriceFeed post or markStale call. A
 * source it could not read is null, and so is the divergence when either source is missing.
 */
export interface FeedReading {
  robinhood: { priceUsd: string; kind: string; pool: string; time: string } | null;
  hyperliquid: { priceUsd: string; time: string } | null;
  divergenceBps: number | null;
}

/** Opens the readings after a call's arguments: "VMR1", VouchMarket readings, version 1. */
export const FEED_READINGS_TAG = "0x564d5231" as const;

/**
 * The bytes the reporter appends to a post or markStale call: the tag, then the readings as UTF-8 JSON, one
 * per token in the call's order. The contract decodes only its own arguments, so the call behaves as before
 * and the readings stay in the transaction's input for anyone to read.
 */
export function feedReadingsSuffix(readings: readonly FeedReading[]): Hex {
  return concatHex([FEED_READINGS_TAG, stringToHex(JSON.stringify(readings))]);
}

/**
 * The readings a VouchPriceFeed transaction carries, keyed by lower-cased token. Null when the input is not a
 * post or markStale call, carries nothing after its arguments, or carries something that is not one reading
 * per token of the call.
 */
export function feedReadingsOf(input: Hex): Map<string, FeedReading> | null {
  let call: { functionName: string; args: readonly unknown[] };
  try {
    call = decodeFunctionData({ abi: vouchPriceFeedAbi, data: input }) as typeof call;
  } catch {
    return null;
  }
  if (call.functionName !== "post" && call.functionName !== "markStale") return null;
  const own = encodeFunctionData({ abi: vouchPriceFeedAbi, functionName: call.functionName, args: call.args } as never).toLowerCase();
  const data = input.toLowerCase();
  if (!data.startsWith(own) || !data.startsWith(FEED_READINGS_TAG.slice(2), own.length)) return null;
  let readings: unknown;
  try {
    readings = JSON.parse(hexToString(`0x${data.slice(own.length + FEED_READINGS_TAG.length - 2)}`));
  } catch {
    return null;
  }
  const tokens = call.args[0] as readonly Address[];
  if (!Array.isArray(readings) || readings.length !== tokens.length || !readings.every(isReading)) return null;
  return new Map(tokens.map((token, i) => [token.toLowerCase(), readings[i] as FeedReading]));
}

const text = (v: unknown): v is string => typeof v === "string";
const record = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function isReading(v: unknown): v is FeedReading {
  if (!record(v)) return false;
  const { robinhood: r, hyperliquid: h, divergenceBps: d } = v;
  const robinhood = r === null || (record(r) && [r["priceUsd"], r["kind"], r["pool"], r["time"]].every(text));
  const hyperliquid = h === null || (record(h) && [h["priceUsd"], h["time"]].every(text));
  return robinhood && hyperliquid && (d === null || (typeof d === "number" && Number.isFinite(d)));
}
