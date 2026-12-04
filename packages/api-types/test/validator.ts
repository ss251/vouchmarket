import { getAddress } from "viem";

/**
 * A small runtime validator whose type parameter ties it to an API type: a schema built for `T` only
 * compiles when it names every field of `T` with a validator of the same type, so a type change
 * breaks the schema at typecheck time and a changed example breaks it at test time.
 */
export interface V<T> {
  readonly _out?: T;
  readonly _in?: (x: T) => void;
  check(x: unknown, path: string, errs: string[]): void;
}

const mk = <T>(check: V<T>["check"]): V<T> => ({ check });
const kind = (x: unknown) => (x === null ? "null" : Array.isArray(x) ? "array" : typeof x);

const pattern = (re: RegExp, what: string): V<string> =>
  mk((x, path, errs) => {
    if (typeof x !== "string") errs.push(path + ": expected a string, got " + kind(x));
    else if (!re.test(x)) errs.push(path + ": " + JSON.stringify(x) + " is not " + what);
  });

export const str: V<string> = mk((x, path, errs) => {
  if (typeof x !== "string") errs.push(path + ": expected a string, got " + kind(x));
});
export const num: V<number> = mk((x, path, errs) => {
  if (typeof x !== "number" || !Number.isFinite(x)) errs.push(path + ": expected a finite number, got " + kind(x));
});
export const int: V<number> = mk((x, path, errs) => {
  if (!Number.isInteger(x)) errs.push(path + ": expected an integer, got " + JSON.stringify(x));
});
export const bool: V<boolean> = mk((x, path, errs) => {
  if (typeof x !== "boolean") errs.push(path + ": expected a boolean, got " + kind(x));
});

/** A percentage or ratio in percent, rounded to 2 places. */
export const pctNum: V<number> = mk((x, path, errs) => {
  if (typeof x !== "number" || !Number.isFinite(x) || Math.round(x * 100) / 100 !== x) errs.push(path + ": expected a number with at most 2 places, got " + JSON.stringify(x));
});

/** A probability from 0 to 1. */
export const unit: V<number> = mk((x, path, errs) => {
  if (typeof x !== "number" || x < 0 || x > 1) errs.push(path + ": expected a number from 0 to 1, got " + JSON.stringify(x));
});

/** A change over a period as a fraction from -1 to 1. */
export const fraction: V<number> = mk((x, path, errs) => {
  if (typeof x !== "number" || x < -1 || x > 1) errs.push(path + ": expected a number from -1 to 1, got " + JSON.stringify(x));
});

/** USD in human units with 6 places, optionally negative. */
export const usd = pattern(/^-?\d+\.\d{6}$/, "a USD string with 6 places");
/** A share or stock quantity: up to 18 places, trailing zeros trimmed. */
export const qty = pattern(/^(0|[1-9]\d*)(\.\d{0,17}[1-9])?$/, "a quantity string without trailing zeros");
/** A request amount: a plain decimal string. */
export const dec = pattern(/^\d+(\.\d+)?$/, "a decimal string");
export const isoTime = pattern(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/, "an ISO 8601 UTC time with a Z");
export const hash32 = pattern(/^0x[0-9a-f]{64}$/, "a lower-case 32-byte hex string");
export const hex = pattern(/^0x[0-9a-fA-F]*$/, "hex");
export const url = pattern(/^https:\/\/\S+$/, "an https URL");
export const agentName = pattern(/^[a-z0-9-]+\.vouchmarket\.eth$/, "a full agent name");
export const approvalId = pattern(/^apr_\d+$/, "an approval id");
export const address: V<string> = mk((x, path, errs) => {
  if (typeof x !== "string" || !/^0x[0-9a-fA-F]{40}$/.test(x)) errs.push(path + ": " + JSON.stringify(x) + " is not an address");
  else if (getAddress(x.toLowerCase()) !== x) errs.push(path + ": " + x + " is not EIP-55 checksummed");
});

export const lit = <const L extends readonly string[]>(values: L): V<L[number]> =>
  mk((x, path, errs) => {
    if (typeof x !== "string" || !values.includes(x)) errs.push(path + ": " + JSON.stringify(x) + " is not one of " + values.join(", "));
  });
export const exact = <const L extends string | number | boolean | null>(value: L): V<L> =>
  mk((x, path, errs) => {
    if (x !== value) errs.push(path + ": expected " + JSON.stringify(value) + ", got " + JSON.stringify(x));
  });
export const nullable = <T>(v: V<T>): V<T | null> => mk((x, path, errs) => (x === null ? undefined : v.check(x, path, errs)));
export const opt = <T>(v: V<T>): V<T | undefined> => mk((x, path, errs) => (x === undefined ? undefined : v.check(x, path, errs)));
export const arr = <T>(v: V<T>): V<T[]> =>
  mk((x, path, errs) => {
    if (!Array.isArray(x)) errs.push(path + ": expected an array, got " + kind(x));
    else x.forEach((item, i) => v.check(item, path + "[" + i + "]", errs));
  });
export const rec = <T>(v: V<T>): V<Record<string, T>> =>
  mk((x, path, errs) => {
    if (typeof x !== "object" || x === null || Array.isArray(x)) errs.push(path + ": expected an object, got " + kind(x));
    else for (const [k, item] of Object.entries(x)) v.check(item, path + "." + k, errs);
  });
export const unknownObj: V<Record<string, unknown>> = mk((x, path, errs) => {
  if (typeof x !== "object" || x === null || Array.isArray(x)) errs.push(path + ": expected an object, got " + kind(x));
});
export const oneOf = <A, B>(a: V<A>, b: V<B>): V<A | B> =>
  mk((x, path, errs) => {
    const all: string[][] = [a, b].map((v) => {
      const e: string[] = [];
      v.check(x, path, e);
      return e;
    });
    if (!all.some((e) => e.length === 0)) errs.push(path + ": matches none of the variants: " + all.map((e) => e[0]).join(" | "));
  });

/** An object with exactly the fields of `T`: a missing field and an extra field are both errors. */
export const obj = <T extends object>(fields: { [K in keyof T]-?: V<T[K]> }): V<T> =>
  mk((x, path, errs) => {
    if (typeof x !== "object" || x === null || Array.isArray(x)) {
      errs.push(path + ": expected an object, got " + kind(x));
      return;
    }
    const record = x as Record<string, unknown>;
    const spec = fields as Record<string, V<unknown>>;
    for (const key of Object.keys(spec)) {
      if (!(key in record) && !isOptional(spec[key]!)) errs.push(path + "." + key + ": missing");
      else spec[key]!.check(record[key], path + "." + key, errs);
    }
    for (const key of Object.keys(record)) if (!(key in spec)) errs.push(path + "." + key + ": not in the type");
  });

const isOptional = (v: V<unknown>) => {
  const e: string[] = [];
  v.check(undefined, "", e);
  return e.length === 0;
};

/** An object whose `type` field picks the variant. */
export const tagged = <T extends { type: string }>(variants: { [K in T["type"]]: V<Extract<T, { type: K }>> }): V<T> =>
  mk((x, path, errs) => {
    const t = (x as { type?: unknown } | null)?.type;
    const spec = variants as Record<string, V<unknown>>;
    if (typeof t !== "string" || !(t in spec)) errs.push(path + ".type: " + JSON.stringify(t) + " is not a known type");
    else spec[t]!.check(x, path, errs);
  });

export function validate<T>(v: V<T>, x: unknown): string[] {
  const errs: string[] = [];
  v.check(x, "$", errs);
  return errs;
}
