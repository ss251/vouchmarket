#!/usr/bin/env bun
/**
 * Checks the NAV history the API builds from the Ponder indexer's samples against the history a running API
 * collected in memory (the old store: one sample of its head each pass). For every point the running API
 * holds, the indexer's point in effect at that time should carry the same NAV per share, share price and SPY
 * index. The old store stamps a point with its pass's head time but reads the contracts at "latest" after
 * scanning, so a point can hold newer state than its stamp: a block or two in a normal pass, minutes in the
 * first pass after a restart (the scan from the first block), longer while its head stalls. Such a point is
 * counted apart when it equals an indexer point after its stamp, with the largest gap reported.
 *
 *   RPC_URL=<Sepolia RPC> PONDER_DATABASE_URL=postgres://... PONDER_SCHEMA=vouch \
 *     bun apps/api/scripts/history-check.ts --against <API origin> [--against <API origin>]
 *
 * Exits 1 when a point equals no indexer point at or after its stamp.
 */
import { resolve } from "node:path";
import type { HistoryPoint } from "@agentic-markets/api-types";
import { connect } from "../src/chain.ts";
import { loadDeployments } from "../src/deployments.ts";
import { RingEventBus } from "../src/events.ts";
import { Indexer } from "../src/indexer.ts";
import { ponderChain, postgresRows } from "../src/ponder.ts";
import { MemoryMarketStore } from "../src/store.ts";
import { systemClock } from "../src/clock.ts";

const args = (name: string) => process.argv.flatMap((a, i) => (a === `--${name}` && process.argv[i + 1] ? [process.argv[i + 1]!] : []));
const need = (name: string) => {
  const v = process.env[name]?.trim();
  if (!v) throw new Error(`Set ${name}.`);
  return v;
};
const against = args("against").map((u) => u.replace(/\/$/, ""));
if (against.length === 0) throw new Error("Pass --against <API origin>, the API whose in-memory history to check.");

const deployments = await loadDeployments(process.env["DEPLOYMENTS_FILE"]?.trim() || resolve(import.meta.dir, "../../../deployments/sepolia.json"));
const rows = postgresRows(need("PONDER_DATABASE_URL"), process.env["PONDER_SCHEMA"]?.trim() || "vouch");
const rpc = connect(need("RPC_URL").split(",").map((u) => u.trim()).filter(Boolean));
const chain = ponderChain({ rpc, rows, chainId: deployments.chainId, maxLagBlocks: 1_000_000n, expect: { market: deployments.market!.market, firstBlock: deployments.firstBlock! } });
const store = new MemoryMarketStore();
const indexer = new Indexer({ chain, deployments, store, bus: new RingEventBus(), clock: systemClock });
await indexer.tick().catch((e: Error) => console.log(`(the indexer's pass reported: ${e.message})`));
await rows.close();

const same = (p: HistoryPoint, q: HistoryPoint) => p.navPerShareUsd === q.navPerShareUsd && p.sharePriceUsd === q.sharePriceUsd && p.spyIndex === q.spyIndex;
const seconds = (t: string) => Date.parse(t) / 1000;
let failed = 0;
console.log(`Indexer history built to block ${indexer.scanned}.\n`);
console.log("| API | Agent | Its points | Indexer points since listing | In effect at its stamp | Newer than its stamp (largest gap) | No match |");
console.log("| --- | --- | --- | --- | --- | --- | --- |");
const misses: string[] = [];
for (const origin of against) {
  for (const agent of await store.agents()) {
    const mine = (await store.history(agent.name, "all")).points;
    const res = await fetch(`${origin}/v1/agents/${agent.label}/history?range=all`);
    if (!res.ok) continue;
    const theirs = ((await res.json()) as { data: { points: HistoryPoint[] } }).data.points.filter((p) => seconds(p.time) <= seconds(mine[mine.length - 1]?.time ?? p.time));
    let exact = 0;
    let later = 0;
    let gap = 0;
    for (const p of theirs) {
      const i = mine.findLastIndex((q) => q.time <= p.time);
      const after = mine.findIndex((q, j) => j > i && same(p, q));
      if (i >= 0 && same(p, mine[i]!)) exact++;
      else if (after >= 0) (later++, (gap = Math.max(gap, seconds(mine[after]!.time) - seconds(p.time))));
      else misses.push(`${origin} ${agent.label} ${p.time}: ${JSON.stringify(p)} vs ${JSON.stringify(i >= 0 ? mine[i] : null)}`);
    }
    const bad = theirs.length - exact - later;
    failed += bad;
    console.log(`| ${origin} | ${agent.label} | ${theirs.length} | ${mine.length}${mine[0] ? ` (from ${mine[0].time})` : ""} | ${exact} | ${later}${later ? ` (${gap} s)` : ""} | ${bad} |`);
  }
}
if (misses.length) console.log(`\nNo match:\n${misses.join("\n")}`);
process.exit(failed > 0 ? 1 : 0);
