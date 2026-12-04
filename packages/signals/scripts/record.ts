// Records live Gamma and CLOB responses into test/fixtures/capture.json, which the tests replay. Read only.
//
//   bun packages/signals/scripts/record.ts

import { join } from "node:path";
import { readFedCut, type FetchLike } from "../src/index.ts";

const calls: { url: string; status: number; body: unknown }[] = [];
const recording: FetchLike = async (url) => {
  const res = await fetch(url, { signal: AbortSignal.timeout(15_000) });
  const body = await res.json();
  calls.push({ url, status: res.status, body });
  return { ok: res.ok, status: res.status, json: async () => body };
};

const now = new Date();
const signal = await readFedCut({ fetch: recording, now });
await Bun.write(join(import.meta.dir, "..", "test", "fixtures", "capture.json"), JSON.stringify({ capturedAt: now.toISOString(), calls }) + "\n");
console.log(JSON.stringify(signal, null, 2));
