#!/usr/bin/env bun
/**
 * Parity proof for the Ponder cut-over. Builds the store twice at one pinned Sepolia block, once from
 * eth_getLogs and block reads (INDEXER_SOURCE=rpc) and once from the Ponder indexer's tables
 * (INDEXER_SOURCE=ponder), serves each through the real HTTP server, requests every GET endpoint for
 * every agent, IPO, approval, price and portfolio either store knows, and diffs the responses. An agent's
 * history is the one exception: eth_getLogs samples only the pinned block, the indexer every block since
 * listing, so there each point the rpc side holds must equal the indexer's point in effect at that time.
 *
 *   PARITY_RPC_URL=<archive-capable Sepolia RPC> PONDER_DATABASE_URL=postgres://... PONDER_SCHEMA=vouch \
 *     bun apps/api/scripts/ponder-parity.ts [--block <n>] [--out <dir>]
 *
 * Contract reads go through a transport that answers every "latest" read at the pinned block, so both
 * stores see the same chain state. Exits 1 when any response differs.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createPublicClient, custom, getAddress, toHex, type PublicClient } from "viem";
import { sepolia } from "viem/chains";
import { viemChain, type Chain } from "../src/chain.ts";
import { ChainPreparer } from "../src/chainPreparer.ts";
import type { Clock } from "../src/clock.ts";
import { loadDeployments } from "../src/deployments.ts";
import { RingEventBus } from "../src/events.ts";
import { Indexer } from "../src/indexer.ts";
import { ponderChain, postgresRows, type PonderRows } from "../src/ponder.ts";
import { startServer } from "../src/server.ts";
import { MemoryMarketStore } from "../src/store.ts";

const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const need = (name: string) => {
  const v = process.env[name]?.trim();
  if (!v) throw new Error(`Set ${name}.`);
  return v;
};

const rpcUrl = need("PARITY_RPC_URL");
const databaseUrl = need("PONDER_DATABASE_URL");
const schema = process.env["PONDER_SCHEMA"]?.trim() || "vouch";
const out = resolve(arg("out") ?? "parity-out");
const deployments = await loadDeployments(process.env["DEPLOYMENTS_FILE"]?.trim() || resolve(import.meta.dir, "../../../deployments/sepolia.json"));
const startBlock = process.env["INDEXER_START_BLOCK"]?.trim() ? BigInt(process.env["INDEXER_START_BLOCK"]!) : undefined;
const publicOrigin = process.env["PUBLIC_API_URL"]?.trim() || undefined;

/** Counts requests by method, and answers every "latest" read at `block`. */
function pinnedTransport(url: string, block: bigint, counts: Map<string, number>) {
  const tag = toHex(block);
  let id = 0;
  return custom({
    async request({ method, params }: { method: string; params?: unknown[] }) {
      counts.set(method, (counts.get(method) ?? 0) + 1);
      if (method === "eth_blockNumber") return tag;
      let p = (params ?? []).map((x) => (x === "latest" || x === "pending" || x === "safe" || x === "finalized" ? tag : x));
      if ((method === "eth_call" || method === "eth_getBalance" || method === "eth_getCode") && p.length === 1) p = [...p, tag];
      for (let attempt = 0; ; attempt++) {
        const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params: p }) });
        if ((res.status === 429 || res.status >= 500) && attempt < 6) {
          await Bun.sleep(500 * 2 ** attempt);
          continue;
        }
        const body = (await res.json()) as { result?: unknown; error?: { code: number; message: string; data?: unknown } };
        if (body.error) {
          if (/rate|limit|timeout|busy/i.test(body.error.message) && attempt < 6) {
            await Bun.sleep(500 * 2 ** attempt);
            continue;
          }
          throw Object.assign(new Error(body.error.message), { code: body.error.code, data: body.error.data });
        }
        return body.result;
      }
    },
  });
}

const rows = postgresRows(databaseUrl, schema);
const checkpoint = await rows.checkpoint(deployments.chainId);
if (!checkpoint) throw new Error("The Ponder indexer has not indexed any block yet.");
const block = arg("block") ? BigInt(arg("block")!) : checkpoint.block;
if (block > checkpoint.block) throw new Error(`Ponder has indexed up to block ${checkpoint.block}; pick a block at or below it.`);

const counts = { rpc: new Map<string, number>(), ponder: new Map<string, number>() };
const client = (c: Map<string, number>) => createPublicClient({ chain: sepolia, transport: pinnedTransport(rpcUrl, block, c) }) as PublicClient;
const rpcOnly = viemChain(client(counts.rpc));
const ponderRpc = viemChain(client(counts.ponder));
const blockTime = await rpcOnly.time(block);
const clock: Clock = { now: () => (blockTime + 30) * 1000 };
const pinnedRows: PonderRows = { ...rows, checkpoint: async () => ({ block, time: blockTime }) };
const fromPonder = ponderChain({ rpc: ponderRpc, rows: pinnedRows, chainId: deployments.chainId, maxLagBlocks: 0n, expect: { market: deployments.market!.market, firstBlock: startBlock ?? deployments.firstBlock! } });

async function build(label: string, chain: Chain) {
  const store = new MemoryMarketStore();
  const bus = new RingEventBus();
  const indexer = new Indexer({ chain, deployments, store, bus, clock, ...(startBlock === undefined ? {} : { startBlock }), ...(publicOrigin ? { publicOrigin } : {}) });
  const started = performance.now();
  await indexer.tick();
  const ms = Math.round(performance.now() - started);
  console.log(`${label}: indexed to block ${indexer.scanned} in ${ms} ms`);
  const server = startServer({ store, bus, port: 0, hostname: "127.0.0.1", clock, rateLimit: { ratePerSecond: 100_000, burst: 100_000 }, preparer: new ChainPreparer({ chain: label === "rpc" ? rpcOnly : ponderRpc, store, deployments, clock }) });
  return { store, bus, server, ms };
}

const a = await build("rpc", rpcOnly);
const b = await build("ponder", fromPonder);
await rows.close();

const paths = new Set<string>(["/v1/health", "/v1/ready", "/v1/market", "/v1/fleet", "/v1/signals", "/v1/prices", "/v1/delistings", "/v1/events?limit=200"]);
for (const sort of ["return", "alpha", "nav", "premium", "listed"]) paths.add(`/v1/agents?sort=${sort}&limit=100`);
paths.add("/v1/agents?limit=100");
paths.add("/v1/ipos?limit=100");
paths.add("/v1/ipos?status=scheduled,auction,ended,listed,failed&limit=100");
paths.add("/v1/approvals?limit=100");
paths.add("/v1/approvals?status=pending,approved,denied,expired&limit=100");
const addresses = new Set<string>();
for (const store of [a.store, b.store]) {
  for (const s of await store.agents()) {
    const label = s.label;
    for (const p of ["", "/holdings", "/charter", "/ens", "/avatar.svg", "/delisting", "/trades?limit=100", "/trades?status=filled,held,approved,denied,expired,refused&limit=100", "/refusals?limit=100"]) paths.add(`/v1/agents/${label}${p}`);
    for (const r of ["1h", "1d", "7d", "all"]) paths.add(`/v1/agents/${label}/history?range=${r}`);
    paths.add(`/v1/agents/${s.name}`);
    paths.add(`/v1/events?agent=${label}&limit=200`);
    const agent = (await store.agent(s.name))!;
    for (const x of [agent.operator, agent.treasury.address, agent.treasury.sponsor, agent.treasury.guardian]) addresses.add(x);
  }
  for (const ipo of await store.ipos()) {
    const label = ipo.agent.split(".")[0];
    paths.add(`/v1/ipos/${label}`);
    paths.add(`/v1/ipos/${label}/bids?limit=100`);
    for (const bid of await store.bids(ipo.agent)) {
      addresses.add(bid.bidder);
      paths.add(`/v1/ipos/${label}/bids?bidder=${bid.bidder}&limit=100`);
    }
  }
  for (const ap of await store.approvals()) {
    paths.add(`/v1/approvals/${ap.id}`);
    for (const x of ap.approvers) addresses.add(x);
  }
  for (const p of await store.prices()) {
    paths.add(`/v1/prices/${p.symbol}`);
    for (const r of ["1h", "1d", "7d", "all"]) paths.add(`/v1/prices/${p.symbol}/history?range=${r}`);
  }
}
addresses.delete("0x0000000000000000000000000000000000000000");
for (const x of addresses) paths.add(`/v1/portfolio/${getAddress(x)}`);
paths.add("/v1/agents/no-such-agent");
paths.add("/v1/ipos/no-such-agent");
paths.add("/v1/approvals/apr_999999");

type Result = { path: string; status: [number, number]; bytes: [number, number]; same: boolean; diffs: string[]; note?: string };
type Point = { time: string; navPerShareUsd: string; sharePriceUsd: string | null; spyIndex: string };

/** Each rpc-side point against the indexer's latest point at or before its time: the values in effect then. */
async function historyDiffs(path: string): Promise<{ diffs: string[]; note: string } | null> {
  const m = /^\/v1\/agents\/([^/?]+)\/history\?range=(\w+)$/.exec(path);
  if (!m) return null;
  const known = [...(await a.store.agents()), ...(await b.store.agents())].find((s) => s.label === m[1] || s.name === m[1]);
  if (!known) return null;
  const name = known.name;
  const range = m[2] as "1h" | "1d" | "7d" | "all";
  const [x, y] = [(await a.store.history(name, range)).points as Point[], (await b.store.history(name, range)).points as Point[]];
  const diffs: string[] = [];
  for (const p of x) {
    const at = [...y].reverse().find((q) => q.time <= p.time);
    if (!at) diffs.push(`no indexer point at or before ${p.time}`);
    else for (const k of ["navPerShareUsd", "sharePriceUsd", "spyIndex"] as const) if (p[k] !== at[k]) diffs.push(`${p.time} ${k}: ${p[k]} != ${at[k]} (indexer point ${at.time})`);
  }
  return { diffs, note: `rpc ${x.length} point(s), indexer ${y.length} since listing${y[0] ? ` (from ${y[0].time})` : ""}` };
}
function diff(x: unknown, y: unknown, at = "$", outList: string[] = []): string[] {
  if (outList.length >= 20) return outList;
  if (typeof x !== typeof y || Array.isArray(x) !== Array.isArray(y) || (x === null) !== (y === null)) {
    outList.push(`${at}: ${JSON.stringify(x)?.slice(0, 160)} != ${JSON.stringify(y)?.slice(0, 160)}`);
  } else if (Array.isArray(x)) {
    const ya = y as unknown[];
    if (x.length !== ya.length) outList.push(`${at}: length ${x.length} != ${ya.length}`);
    for (let i = 0; i < Math.min(x.length, ya.length); i++) diff(x[i], ya[i], `${at}[${i}]`, outList);
  } else if (x && typeof x === "object") {
    const keys = new Set([...Object.keys(x), ...Object.keys(y as object)]);
    for (const k of keys) diff((x as Record<string, unknown>)[k], (y as Record<string, unknown>)[k], `${at}.${k}`, outList);
  } else if (x !== y) outList.push(`${at}: ${JSON.stringify(x)} != ${JSON.stringify(y)}`);
  return outList;
}

async function fetchAll(base: string, path: string): Promise<{ status: number; text: string }> {
  const pages: unknown[] = [];
  let url = base + path;
  let status = 0;
  let text = "";
  for (let page = 0; page < 50; page++) {
    const res = await fetch(url);
    status = res.status;
    text = await res.text();
    let body: { nextCursor?: string | null; cursor?: string | null } | null = null;
    try {
      body = JSON.parse(text);
    } catch {
      return { status, text };
    }
    pages.push(body);
    const next = body?.nextCursor ?? null;
    if (!next) break;
    url = base + path + (path.includes("?") ? "&" : "?") + "cursor=" + encodeURIComponent(next);
  }
  return { status, text: pages.length > 1 ? JSON.stringify(pages) : text };
}

mkdirSync(join(out, "rpc"), { recursive: true });
mkdirSync(join(out, "ponder"), { recursive: true });
const results: Result[] = [];
const baseA = `http://127.0.0.1:${a.server.port}`;
const baseB = `http://127.0.0.1:${b.server.port}`;
for (const path of [...paths].sort()) {
  const [x, y] = await Promise.all([fetchAll(baseA, path), fetchAll(baseB, path)]);
  const file = path.replace(/[^A-Za-z0-9._-]+/g, "_").slice(1) + ".json";
  writeFileSync(join(out, "rpc", file), x.text);
  writeFileSync(join(out, "ponder", file), y.text);
  const history = await historyDiffs(path);
  if (history) {
    results.push({ path, status: [x.status, y.status], bytes: [x.text.length, y.text.length], same: x.status === y.status && history.diffs.length === 0, diffs: history.diffs, note: history.note });
    continue;
  }
  let diffs: string[] = [];
  if (x.text !== y.text) {
    try {
      diffs = diff(JSON.parse(x.text), JSON.parse(y.text));
    } catch {
      diffs = ["bodies differ"];
    }
    if (diffs.length === 0) diffs = ["same JSON, different bytes"];
  }
  results.push({ path, status: [x.status, y.status], bytes: [x.text.length, y.text.length], same: x.status === y.status && x.text === y.text, diffs });
}
a.server.stop();
b.server.stop();

const differing = results.filter((r) => !r.same);
const total = (m: Map<string, number>) => [...m.values()].reduce((s, n) => s + n, 0);
const summary = (m: Map<string, number>) => [...m.entries()].sort((p, q) => q[1] - p[1]).map(([k, v]) => `${k} ${v}`).join(", ");
const lines = [
  `# Ponder parity at Sepolia block ${block}`,
  "",
  `Pinned block ${block} (${new Date(blockTime * 1000).toISOString()}); Ponder had indexed to ${checkpoint.block}. Start block ${startBlock ?? deployments.firstBlock}.`,
  "",
  `- Endpoints compared: ${results.length}; identical: ${results.length - differing.length}; different: ${differing.length}. History endpoints count as identical when every rpc-side point equals the indexer's point in effect at its time.`,
  `- Events published: rpc ${a.bus.last()}, ponder ${b.bus.last()}.`,
  `- Build time to the pinned block: rpc ${a.ms} ms, ponder ${b.ms} ms.`,
  `- RPC requests: rpc ${total(counts.rpc)} (${summary(counts.rpc)}); ponder ${total(counts.ponder)} (${summary(counts.ponder)}).`,
  "",
  "| Endpoint | Status (rpc / ponder) | Bytes (rpc / ponder) | Identical |",
  "| --- | --- | --- | --- |",
  ...results.map((r) => `| \`${r.path}\` | ${r.status[0]} / ${r.status[1]} | ${r.bytes[0]} / ${r.bytes[1]} | ${r.same ? (r.note ? `yes: ${r.note}` : "yes") : "**no**"} |`),
  ...(differing.length ? ["", "## Differences", "", ...differing.flatMap((r) => [`### \`${r.path}\``, "", ...r.diffs.map((d) => `- \`${d}\``), ""])] : []),
];
writeFileSync(join(out, "parity.md"), lines.join("\n") + "\n");
console.log(lines.slice(0, 9).join("\n"));
if (differing.length) {
  for (const r of differing) console.log(`DIFF ${r.path}\n  ${r.diffs.join("\n  ")}`);
  process.exit(1);
}
process.exit(0);
