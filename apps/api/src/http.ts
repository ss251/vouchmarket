import { getAddress } from "viem";
import { ApiException, badRequest } from "./errors.ts";

export const JSON_HEADERS = { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" };

export const json = (body: unknown, status = 200, headers: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(body), { status, headers: { ...JSON_HEADERS, ...headers } });

/** Parses a comma list and checks each entry against the allowed values. */
export function csvParam<T extends string>(params: URLSearchParams, name: string, allowed: readonly T[], fallback: readonly T[]): T[] {
  const raw = params.get(name);
  if (raw === null || raw === "") return [...fallback];
  const out: T[] = [];
  for (const part of raw.split(",")) {
    const value = part.trim() as T;
    if (!allowed.includes(value)) throw badRequest(name, `"${part}" is not a valid ${name}; use ${allowed.join(", ")}.`);
    out.push(value);
  }
  return out;
}

export function enumParam<T extends string>(params: URLSearchParams, name: string, allowed: readonly T[], fallback: T): T {
  const raw = params.get(name);
  if (raw === null || raw === "") return fallback;
  if (!allowed.includes(raw as T)) throw badRequest(name, `"${raw}" is not a valid ${name}; use ${allowed.join(", ")}.`);
  return raw as T;
}

export function intParam(params: URLSearchParams, name: string, fallback: number, min: number, max: number): number {
  const raw = params.get(name);
  if (raw === null || raw === "") return fallback;
  const value = Number(raw);
  if (!/^\d+$/.test(raw) || value < min || value > max) throw badRequest(name, `${name} must be a whole number from ${min} to ${max}.`);
  return value;
}

const encodeCursor = (key: string, offset: number) => Buffer.from(JSON.stringify({ k: key, o: offset })).toString("base64url");

function decodeCursor(raw: string): { k: string; o: number } {
  try {
    const value = JSON.parse(Buffer.from(raw, "base64url").toString("utf8")) as { k?: unknown; o?: unknown };
    if (typeof value.k === "string" && Number.isInteger(value.o) && (value.o as number) >= 0) return { k: value.k, o: value.o as number };
  } catch {
    // falls through to the error below
  }
  throw badRequest("cursor", "The cursor is not one this server issued.");
}

/** Cuts one page out of an ordered list; the cursor names the last item returned. */
export function paginate<T>(items: T[], keyOf: (item: T) => string, params: URLSearchParams): { page: T[]; nextCursor: string | null } {
  const limit = intParam(params, "limit", 25, 1, 100);
  const raw = params.get("cursor");
  let start = 0;
  if (raw !== null && raw !== "") {
    const cursor = decodeCursor(raw);
    const at = items.findIndex((item) => keyOf(item) === cursor.k);
    start = at >= 0 ? at + 1 : cursor.o;
  }
  const page = items.slice(start, start + limit);
  const end = start + page.length;
  return { page, nextCursor: end < items.length ? encodeCursor(keyOf(page[page.length - 1]!), end) : null };
}

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;

/** Checks an address is 20 bytes of hex and returns it checksummed. */
export function parseAddress(value: unknown, field: string): string {
  if (typeof value !== "string" || !ADDRESS.test(value)) {
    throw new ApiException("invalid_address", `${typeof value === "string" ? value : "That value"} is not a 20-byte hex address.`, { field });
  }
  return getAddress(value.toLowerCase());
}

/** Checks a decimal string is positive and has no more than `decimals` places. */
export function parseAmount(value: unknown, field: string, decimals: number): string {
  if (typeof value !== "string" || !/^\d+(\.\d+)?$/.test(value)) {
    throw new ApiException("invalid_amount", "The amount must be a positive decimal string such as \"2000\" or \"1.25\".", { field });
  }
  const places = value.split(".")[1]?.length ?? 0;
  if (places > decimals) throw new ApiException("invalid_amount", `The amount has more than ${decimals} decimal places.`, { field, decimals });
  if (!/[1-9]/.test(value)) throw new ApiException("invalid_amount", "The amount must be above zero.", { field });
  return value;
}

/** Reads a JSON object body, at most 64 KiB. */
export async function readBody(req: Request): Promise<Record<string, unknown>> {
  const text = await req.text();
  if (text.length > 65536) throw badRequest("body", "The request body is too large.");
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw badRequest("body", "The request body is not valid JSON.");
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw badRequest("body", "The request body must be a JSON object.");
  return value as Record<string, unknown>;
}

export function requireString(body: Record<string, unknown>, field: string): string {
  const value = body[field];
  if (value === undefined || value === null) throw badRequest(field, `${field} is required.`);
  if (typeof value !== "string" || value === "") throw badRequest(field, `${field} must be a non-empty string.`);
  return value;
}

export function requireChoice<T extends string>(body: Record<string, unknown>, field: string, allowed: readonly T[]): T {
  const value = requireString(body, field);
  if (!allowed.includes(value as T)) throw badRequest(field, `${field} must be one of ${allowed.join(", ")}.`);
  return value as T;
}

export function requireHex(body: Record<string, unknown>, field: string): string {
  const value = requireString(body, field);
  if (!/^0x[0-9a-fA-F]*$/.test(value)) throw badRequest(field, `${field} must be a 0x-prefixed hex string.`);
  return value;
}

/** Keeps at most `max` points, evenly spaced, always including the first and the last. */
export function downsample<T>(points: T[], max: number): T[] {
  if (points.length <= max) return points;
  return Array.from({ length: max }, (_, i) => points[Math.round((i * (points.length - 1)) / (max - 1))]!);
}

/** An agent's full name from a path or query value: the label or the whole name; `null` when it cannot be one. */
export function normalizeAgentName(raw: string, parent: string): string | null {
  const value = raw.trim().toLowerCase();
  const label = value.endsWith("." + parent) ? value.slice(0, -(parent.length + 1)) : value;
  return /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/.test(label) ? label + "." + parent : null;
}
