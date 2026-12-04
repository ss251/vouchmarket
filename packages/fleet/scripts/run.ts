// The fleet loop: each round it reads the reporter's prices and the fedwatch signal, then for every
// listed agent with a charter it reads the treasury's holdings and charter, asks the agent's strategy
// for a decision, routes it (automatic, held for the guardian, or refused by the charter before it is
// sent), sends it through the treasury from the agent's own key, and writes the agent's nav, holdings
// and last-trade records on its ENS name. Each decision is appended to FLEET_LOG as one JSON line.
// An agent whose NAV per share is below its charter's floor is delisted first, from the relayer as
// anyone may, and VouchMarket checks the floor and the prices itself.
//
//   bun packages/fleet/scripts/run.ts --once [labels...]
//   bun packages/fleet/scripts/run.ts --every 60 [labels...]
//
// MIN_CASH_PCT (default 10) is the cash the strategies keep back; PRICE_HISTORY_BLOCKS (default 7200)
// how far back price posts seed the strategies' averages. SIGNALS_API_URL, when set, is the VouchMarket
// API whose /v1/signals gives the Fed-cut odds (for a host that cannot reach Polymarket); unset, the
// fleet reads Polymarket itself.

import { appendFile } from "node:fs/promises";
import { erc20Abi, getAddress, namehash, zeroAddress, type Address } from "viem";
import { charterSettlementAbi, vouchMarketAbi, vouchPriceFeedAbi } from "@agentic-markets/abis";
import { LAUNCH_STRATEGIES } from "@agentic-markets/agents/strategies";
import { route } from "@agentic-markets/agents/charter";
import type { Market, PricePoint, Signals } from "@agentic-markets/agents/types";
import { writeAgentRecords } from "@agentic-markets/ens/agentRecords";
import { readDeployments } from "@agentic-markets/ens/deployments";
import { hideRpcUrls, isLocal, loadAccount, publicClient, walletClient } from "@agentic-markets/ens/env";
import { marketContracts } from "@agentic-markets/governed/contracts";
import { agentRequestTrade, agentTrade, type TreasuryCtx } from "@agentic-markets/governed/treasury";
import { readFedCut, readFedCutFrom } from "@agentic-markets/signals";
import { agentRecords, toCharter, toOrder, toPortfolio } from "../src/observe.ts";

const args = process.argv.slice(2);
const everyAt = args.indexOf("--every");
const every = everyAt >= 0 ? Number(args[everyAt + 1]) : 0;
const once = !every;
const labels = args.filter((a, i) => !a.startsWith("--") && i !== everyAt + 1);
const MIN_CASH_PCT = Number(process.env.MIN_CASH_PCT ?? 10);
const HISTORY_BLOCKS = BigInt(process.env.PRICE_HISTORY_BLOCKS ?? 7200);
const HISTORY_SECONDS = 86_400;
const SIGNALS_API_URL = process.env.SIGNALS_API_URL?.trim() || undefined;

const pc = publicClient();
const mc = await marketContracts();
if (!mc.market || !mc.settlement || !mc.feed || !mc.quote) throw new Error("market contracts missing from the deployments file");
const market = mc.market;
const settlement = mc.settlement;
const feed = mc.feed;
const usdc = mc.quote;
const d = await readDeployments();
const treasuries = (d.governed as { treasuries: Record<string, { account: Address }> }).treasuries;
const ens = d.ens as { contracts: Record<string, { address: Address }> };
const relayer = await loadAccount("relayer");
const symbolOf: Record<Address, string> = Object.fromEntries(Object.entries(mc.stocks).map(([s, a]) => [getAddress(a), s]));
const fleet = (labels.length ? labels : Object.keys(LAUNCH_STRATEGIES)).filter((l) => LAUNCH_STRATEGIES[l] && treasuries[l]);
const history: Record<string, PricePoint[]> = {};

async function seedHistory() {
  const head = await pc.getBlockNumber();
  const from = head > HISTORY_BLOCKS ? head - HISTORY_BLOCKS : 0n;
  for (let start = from; start <= head; start += 1000n) {
    const end = start + 999n < head ? start + 999n : head;
    const logs = await pc.getContractEvents({ address: feed, abi: vouchPriceFeedAbi, eventName: "PricePosted", fromBlock: start, toBlock: end });
    for (const l of logs) {
      const s = symbolOf[getAddress(l.args.token!)];
      if (s) (history[s] ??= []).push({ t: Number(l.args.observedAt), priceUsd: Number(l.args.price) / 1e6 });
    }
  }
}

async function readMarket(): Promise<Market> {
  const block = await pc.getBlock();
  const now = Number(block.timestamp);
  let marketOpen = false;
  const quotes: Market["quotes"] = {};
  for (const [s, a] of Object.entries(mc.stocks)) {
    const p = await pc.readContract({ address: feed, abi: vouchPriceFeedAbi, functionName: "priceOf", args: [a] });
    if (p.price === 0n) continue;
    marketOpen ||= p.marketOpen;
    const priceUsd = Number(p.price) / 1e6;
    const h = (history[s] ??= []);
    if (h.at(-1)?.t !== Number(p.updatedAt)) h.push({ t: Number(p.updatedAt), priceUsd });
    history[s] = h.filter((x) => x.t >= now - HISTORY_SECONDS);
    quotes[s] = { symbol: s, priceUsd, stale: p.stale, history: history[s]! };
  }
  const signals: Signals = {};
  try {
    const s = SIGNALS_API_URL ? await readFedCutFrom(SIGNALS_API_URL) : await readFedCut();
    signals.fedCutProbability = s.probability;
    console.log(`  fedwatch signal: ${(s.probability * 100).toFixed(1)}% cut odds via ${SIGNALS_API_URL ? new URL(SIGNALS_API_URL).host : "polymarket"}, read ${s.time}`);
  } catch (e) {
    signals.fedCutProbability = null;
    console.log(`  fedwatch signal unavailable: ${hideRpcUrls((e as Error).message.split("\n")[0]!)}`);
  }
  return { now, marketOpen, quotes, signals };
}

/** Delists an agent below its floor. Returns null when VouchMarket refuses (stale prices, say), so the round goes on. */
async function delistBelowFloor(label: string, share: Address, nav: bigint, floor: bigint) {
  const what = `NAV per share ${Number(nav) / 1e6} is below its floor ${Number(floor) / 1e6}`;
  try {
    const { request } = await pc.simulateContract({ account: relayer, address: market, abi: vouchMarketAbi, functionName: "delist", args: [share] });
    const hash = await walletClient(relayer).writeContract(request);
    const receipt = await pc.waitForTransactionReceipt({ hash });
    if (receipt.status !== "success") throw new Error(`delist reverted ${hash}`);
    const entry = { time: new Date().toISOString(), label, delisting: { reason: "nav_floor", navPerShareUsd: Number(nav) / 1e6, floorUsd: Number(floor) / 1e6, tx: hash } };
    if (process.env.FLEET_LOG) await appendFile(process.env.FLEET_LOG, JSON.stringify(entry) + "\n");
    return { label, status: `delisted: ${what} ${hash}` };
  } catch (e) {
    console.log(`  ${label}: ${what}, but delisting was refused: ${hideRpcUrls((e as { shortMessage?: string }).shortMessage ?? (e as Error).message.split("\n")[0]!)}`);
    return null;
  }
}

async function runAgent(label: string, m: Market) {
  const strategy = LAUNCH_STRATEGIES[label]!;
  const treasury = getAddress(treasuries[label]!.account);
  const name = `${label}.vouchmarket.eth`;
  const share = await pc.readContract({ address: market, abi: vouchMarketAbi, functionName: "shareOfNode", args: [namehash(name)] });
  if (share === zeroAddress) return { label, status: "not listed" };
  const [raw, halted, delisted, spent] = await Promise.all([
    pc.readContract({ address: settlement, abi: charterSettlementAbi, functionName: "charterOf", args: [treasury] }),
    pc.readContract({ address: settlement, abi: charterSettlementAbi, functionName: "halted", args: [treasury] }),
    pc.readContract({ address: settlement, abi: charterSettlementAbi, functionName: "delisted", args: [treasury] }),
    pc.readContract({ address: settlement, abi: charterSettlementAbi, functionName: "spentToday", args: [treasury] }),
  ]);
  if (delisted) return { label, status: "delisted" };
  if (halted) return { label, status: "halted" };
  if (raw.expiry === 0n) return { label, status: "no charter" };
  const navNow = await pc.readContract({ address: market, abi: vouchMarketAbi, functionName: "navPerShare", args: [share] });
  if (navNow < raw.navFloorPerShare) {
    const below = await delistBelowFloor(label, share, navNow, raw.navFloorPerShare);
    if (below) return below;
  }
  const charter = toCharter(raw, symbolOf, spent, MIN_CASH_PCT);
  const read = async () => {
    const cash = await pc.readContract({ address: usdc, abi: erc20Abi, functionName: "balanceOf", args: [treasury] });
    const balances: Record<string, bigint> = {};
    for (const a of charter.assets) balances[a.symbol] = await pc.readContract({ address: mc.stocks[a.symbol]!, abi: erc20Abi, functionName: "balanceOf", args: [treasury] });
    return toPortfolio(cash, balances);
  };
  const portfolio = await read();
  const decision = strategy.decide(m, portfolio, charter);
  const agent = await loadAccount(`agent-${label}`);
  const entry: Record<string, unknown> = { time: new Date(m.now * 1000).toISOString(), label, decision };
  if (strategy.signals?.length) entry.signals = m.signals;
  let lastTrade;
  if (decision.kind === "trade") {
    const routing = route(decision, m, portfolio, charter);
    entry.route = routing;
    if (routing.path !== "refused") {
      const ctx: TreasuryCtx = { pc, treasury, settlement, relayer };
      const band = m.marketOpen ? charter.bandOpenBps : charter.bandClosedBps;
      const order = { asset: mc.stocks[decision.symbol]!, ...toOrder(decision, m.quotes[decision.symbol]!.priceUsd, band) };
      const o = await (routing.path === "auto" ? agentTrade(ctx, agent, order) : agentRequestTrade(ctx, agent, order));
      entry.tx = o.hash;
      entry.ok = o.ok;
      if (o.refusal) entry.refusal = o.refusal;
      if (o.ok && routing.path === "auto") lastTrade = decision;
    }
  }
  const [after, nav, navPerShare, block] = await Promise.all([
    read(),
    pc.readContract({ address: settlement, abi: charterSettlementAbi, functionName: "navOf", args: [treasury] }),
    pc.readContract({ address: market, abi: vouchMarketAbi, functionName: "navPerShare", args: [share] }),
    pc.getBlockNumber(),
  ]);
  const records = agentRecords({ market: m, portfolio: after, navUsd: Number(nav) / 1e6, navPerShareUsd: Number(navPerShare) / 1e6, block, lastTrade });
  const resolver = getAddress(ens.contracts[`AgentResolver:${label}`]!.address);
  entry.records = records;
  entry.recordsTx = await writeAgentRecords(pc, walletClient(agent), agent, resolver, name, records);
  if (process.env.FLEET_LOG) await appendFile(process.env.FLEET_LOG, JSON.stringify(entry) + "\n");
  return entry;
}

await seedHistory();
console.log(`fleet ${fleet.join(", ")} on ${isLocal() ? "a local fork" : "Sepolia"}; ${Object.values(history).reduce((n, h) => n + h.length, 0)} price posts seeded`);
for (;;) {
  const m = await readMarket();
  for (const label of fleet) {
    try {
      const e = await runAgent(label, m);
      if ("status" in e) console.log(`  ${label}: ${e.status}`);
      else {
        const dec = e.decision as { kind: string; reason: string };
        const r = e.route as { path: string; code?: string } | undefined;
        console.log(`  ${label}: ${dec.kind} - ${dec.reason}${r ? ` [${r.path}${r.code ? ` ${r.code}` : ""}]` : ""}${e.tx ? ` ${e.ok ? "sent" : `refused ${e.refusal}`} ${e.tx}` : ""}; records ${e.recordsTx}`);
      }
    } catch (err) {
      console.error(`  ${label}: round failed: ${hideRpcUrls((err as Error).message.split("\n")[0]!)}`);
      if (once) process.exitCode = 1;
    }
  }
  if (once) break;
  await Bun.sleep(every * 1000);
}
