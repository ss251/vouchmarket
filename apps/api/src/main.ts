import { resolve } from "node:path";
import { LAUNCH_STRATEGIES } from "@agentic-markets/agents/strategies";
import { hideRpcUrls } from "@agentic-markets/ens/env";
import { readFedCut } from "@agentic-markets/signals";
import { connect } from "./chain.ts";
import { ChainPreparer } from "./chainPreparer.ts";
import { intervalScheduler, systemClock } from "./clock.ts";
import { loadConfig } from "./config.ts";
import { loadDeployments } from "./deployments.ts";
import { RingEventBus } from "./events.ts";
import { Indexer } from "./indexer.ts";
import { permissionServiceFromEnv } from "./permissions.ts";
import { IndexerRunner } from "./runner.ts";
import { SignalPoller } from "./signals.ts";
import { startServer } from "./server.ts";
import { ponderChain, postgresRows } from "./ponder.ts";
import { MemoryMarketStore } from "./store.ts";
import { loadX402 } from "./x402.ts";

const log = (message: string) => console.log(`${new Date().toISOString()} ${message}`);

const config = loadConfig(process.env);
const secrets = [...config.rpcUrls, ...(config.ponder ? [config.ponder.databaseUrl] : []), ...(config.webKey ? [config.webKey] : [])];
const hide = (text: string) => hideRpcUrls(text, secrets);
const deploymentsFile = config.deploymentsFile ?? resolve(import.meta.dir, "../../../deployments/sepolia.json");
const store = new MemoryMarketStore();
const bus = new RingEventBus();

const deployments = await loadDeployments(deploymentsFile).catch((error: Error) => {
  log(`Could not read the deployments file: ${hide(error.message)}`);
  return null;
});
const chain = config.rpcUrls.length > 0 ? connect(config.rpcUrls) : null;
const firstBlock = config.startBlock ?? deployments?.firstBlock ?? null;
if (config.ponder && (!deployments?.market || firstBlock === null)) throw new Error("INDEXER_SOURCE=ponder needs a deployments file with a market section and a first block.");
const history =
  chain && deployments?.market && config.ponder && firstBlock !== null
    ? ponderChain({ rpc: chain, rows: postgresRows(config.ponder.databaseUrl, config.ponder.schema), chainId: deployments.chainId, maxLagBlocks: BigInt(config.ponder.maxLagBlocks), expect: { market: deployments.market.market, firstBlock } })
    : chain;
const x402 = loadX402(process.env, { tusdc: deployments?.market?.quote, rpcUrls: config.rpcUrls });

const server = startServer({
  store,
  bus,
  port: config.port,
  hostname: config.host,
  allowedOrigins: config.allowedOrigins,
  trustProxy: config.trustProxy,
  redact: hide,
  ...(config.clientIpHeader ? { clientIpHeader: config.clientIpHeader } : {}),
  ...(config.webKey ? { webKey: config.webKey } : {}),
  ...(chain ? { chain } : {}),
  x402,
  ...(chain && deployments ? { preparer: new ChainPreparer({ chain, store, deployments, clock: systemClock }) } : {}),
  ...(chain && deployments ? { permissions: permissionServiceFromEnv(process.env, { rpcUrls: config.rpcUrls, store, market: deployments.market, clock: systemClock }) } : {}),
});
log(`VouchMarket API listening on ${config.host}:${server.port}`);
log(`x402: /v1/x402 routes cost ${x402.priceUsd} USDC, paid to ${x402.payTo} in Base Sepolia USDC${x402.sepolia ? " or Sepolia tUSDC through Permit2" : ""}.`);

if (!chain) log("RPC_URL is not set: serving without chain data.");
else if (deployments) {
  const indexer = new Indexer({ chain: history ?? chain, deployments, store, bus, clock: systemClock, ...(config.startBlock === undefined ? {} : { startBlock: config.startBlock }), ...(config.publicOrigin ? { publicOrigin: config.publicOrigin } : {}) });
  new IndexerRunner({ tick: () => indexer.tick(), store, clock: systemClock, scheduler: intervalScheduler, intervalMs: config.indexIntervalMs, log, redact: secrets }).start();
  log(config.ponder ? `Reading chain history from the Ponder indexer's tables (schema ${config.ponder.schema}).` : "Reading chain history with eth_getLogs and block reads.");
  log(`Indexing ${deployments.treasuries.length} treasuries${deployments.market ? " and the market contracts" : " (the deployments file has no market section yet)"} every ${Math.round(config.indexIntervalMs / 1000)} s.`);
}

const usedBy = (deployments?.agents ?? []).filter((a) => LAUNCH_STRATEGIES[a.label]?.signals?.includes("polymarket-fed-cut")).map((a) => a.name);
new SignalPoller({ read: () => readFedCut(), store, usedBy, clock: systemClock, scheduler: intervalScheduler, log }).start();
log(`Reading Polymarket's Fed odds every 60 s for ${usedBy.length ? usedBy.join(", ") : "no agent"}.`);
