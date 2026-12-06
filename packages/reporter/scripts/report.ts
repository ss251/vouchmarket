// The price reporter: reads the real Robinhood Chain pools and Hyperliquid, then posts the fresh
// prices to VouchPriceFeed and marks stale ones stale, as the reporter key. Each call carries what the
// round read for its tokens after its own arguments (feedReadingsSuffix), which the API serves as each
// price's sources. Runs once or on a loop.
//
//   bun packages/reporter/scripts/report.ts --once
//   bun packages/reporter/scripts/report.ts --every 60
//
// Addresses come from the `market` key of the deployments file (DEPLOYMENTS_FILE for a fork).

import { readAll } from "@agentic-markets/prices";
import { feedReadingsSuffix, vouchPriceFeedAbi } from "@agentic-markets/abis";
import { hideRpcUrls, loadAccount, publicClient, rpcUrls, walletClient } from "@agentic-markets/ens/env";
import { marketContracts } from "@agentic-markets/governed/contracts";
import { planFeed } from "../src/plan.ts";

const args = process.argv.slice(2);
const every = Number(args[args.indexOf("--every") + 1]) || 0;
const once = args.includes("--once") || !every;

const pc = publicClient();
const reporter = await loadAccount("reporter");
const wc = walletClient(reporter);
const mc = await marketContracts();
if (!mc.feed) throw new Error("No VouchPriceFeed in the deployments file's market key.");
const feed = mc.feed;
console.log(`RPC ${hideRpcUrls(rpcUrls().join(", "))}; feed ${feed}; reporter ${reporter.address}`);

async function round() {
  const reports = await readAll();
  const plan = planFeed(reports, mc.stocks);
  const now = BigInt(Math.floor(Date.now() / 1000));
  const head = (await pc.getBlock()).timestamp;
  const observedAt = now > head ? head : now;
  if (plan.post) {
    const hash = await wc.writeContract({
      account: reporter,
      chain: wc.chain,
      address: feed,
      abi: vouchPriceFeedAbi,
      functionName: "post",
      args: [plan.post.tokens, plan.post.prices, observedAt, plan.marketOpen],
      dataSuffix: feedReadingsSuffix(plan.post.readings),
    });
    const r = await pc.waitForTransactionReceipt({ hash });
    const shown = plan.post.symbols.map((s, i) => `${s} ${Number(plan.post!.prices[i]) / 1e6}`).join(", ");
    console.log(`${new Date().toISOString()} posted ${shown} (market ${plan.marketOpen ? "open" : "closed"}) ${r.status} ${hash}`);
  }
  if (plan.markStale) {
    const hash = await wc.writeContract({ account: reporter, chain: wc.chain, address: feed, abi: vouchPriceFeedAbi, functionName: "markStale", args: [plan.markStale.tokens], dataSuffix: feedReadingsSuffix(plan.markStale.readings) });
    const r = await pc.waitForTransactionReceipt({ hash });
    const why = reports.filter((x) => plan.markStale!.symbols.includes(x.symbol)).map((x) => `${x.symbol} (${(x as { staleReasons?: string[] }).staleReasons?.join("; ") ?? "stale"})`);
    console.log(`${new Date().toISOString()} marked stale ${why.join(", ")} ${r.status} ${hash}`);
  }
  if (plan.skipped.length) console.log(`  not listed on this market: ${plan.skipped.join(", ")}`);
}

for (;;) {
  try {
    await round();
  } catch (e) {
    console.error(`${new Date().toISOString()} round failed: ${hideRpcUrls((e as Error).message)}`);
    if (once) process.exit(1);
  }
  if (once) break;
  await Bun.sleep(every * 1000);
}
