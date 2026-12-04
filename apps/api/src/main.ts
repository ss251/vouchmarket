import { resolve } from "node:path";
import { connect } from "./chain.ts";
import { ChainPreparer } from "./chainPreparer.ts";
import { intervalScheduler, systemClock } from "./clock.ts";
import { loadConfig } from "./config.ts";
import { loadDeployments } from "./deployments.ts";
import { RingEventBus } from "./events.ts";
import { Indexer } from "./indexer.ts";
import { IndexerRunner } from "./runner.ts";
import { startServer } from "./server.ts";
import { MemoryMarketStore } from "./store.ts";

const log = (message: string) => console.log(`${new Date().toISOString()} ${message}`);
const hide = (text: string, secrets: string[]) => secrets.reduce((t, s) => t.split(s).join("[hidden]"), text);

const config = loadConfig(process.env);
const secrets = config.rpcUrl ? [config.rpcUrl] : [];
const deploymentsFile = config.deploymentsFile ?? resolve(import.meta.dir, "../../../deployments/sepolia.json");
const store = new MemoryMarketStore();
const bus = new RingEventBus();

const deployments = await loadDeployments(deploymentsFile).catch((error: Error) => {
  log(`Could not read the deployments file: ${hide(error.message, secrets)}`);
  return null;
});
const chain = config.rpcUrl ? connect([config.rpcUrl]) : null;

const server = startServer({
  store,
  bus,
  port: config.port,
  hostname: config.host,
  allowedOrigins: config.allowedOrigins,
  trustProxy: config.trustProxy,
  ...(config.clientIpHeader ? { clientIpHeader: config.clientIpHeader } : {}),
  ...(chain && deployments ? { preparer: new ChainPreparer({ chain, store, deployments, clock: systemClock }) } : {}),
});
log(`VouchMarket API listening on ${config.host}:${server.port}`);

if (!chain) log("RPC_URL is not set: serving without chain data.");
else if (deployments) {
  const indexer = new Indexer({ chain, deployments, store, bus, clock: systemClock, ...(config.startBlock === undefined ? {} : { startBlock: config.startBlock }) });
  new IndexerRunner({ tick: () => indexer.tick(), store, clock: systemClock, scheduler: intervalScheduler, intervalMs: config.indexIntervalMs, log, redact: secrets }).start();
  log(`Indexing ${deployments.treasuries.length} treasuries${deployments.market ? " and the market contracts" : " (the deployments file has no market section yet)"} every ${Math.round(config.indexIntervalMs / 1000)} s.`);
}
