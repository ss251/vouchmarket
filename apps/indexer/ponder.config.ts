import { createConfig, factory } from "ponder";
import { auctionEvents, feedEvents, marketEvents, poolManagerEvents, registryEvents, settlementEvents } from "@agentic-markets/api/abi";
import { loadDeployments, registriesOf } from "./src/deployments.ts";
import { indexerPollingInterval, indexerRpc, indexerStartBlock } from "./src/env.ts";
import { swapEvent } from "./src/nav.ts";

const deployments = loadDeployments(process.env);
const market = deployments.market;

const startBlock = indexerStartBlock(process.env, deployments.firstBlock);
const agentListed = marketEvents.find((e) => e.name === "AgentListed")!;
const registries = registriesOf(deployments);

/**
 * Every source the API's getLogs indexer read, from the same start block: the market, settlement and
 * price feed contracts, each listing's auction and treasury (found from AgentListed), the PoolManager's
 * pool initializations, the ENS registries, and every transaction sent to a treasury, reverted ones
 * included (patches/ponder@0.18.9.patch: Ponder skips reverted transactions, which are the refusals). The
 * PoolManager's swaps mark the blocks where a share pool's price moved, for the NAV history (src/nav.ts).
 */
export default createConfig({
  chains: {
    sepolia: {
      id: deployments.chainId,
      rpc: indexerRpc(process.env),
      pollingInterval: indexerPollingInterval(process.env),
      ...(process.env["PONDER_GETLOGS_BLOCK_RANGE"] ? { ethGetLogsBlockRange: Number(process.env["PONDER_GETLOGS_BLOCK_RANGE"]) } : {}),
    },
  },
  contracts: {
    VouchMarket: { chain: "sepolia", abi: marketEvents, address: market.market, startBlock },
    CharterSettlement: { chain: "sepolia", abi: settlementEvents, address: market.settlement, startBlock },
    VouchPriceFeed: { chain: "sepolia", abi: feedEvents, address: market.feed, startBlock },
    Auction: { chain: "sepolia", abi: auctionEvents, address: factory({ address: market.market, event: agentListed, parameter: "auction" }), startBlock },
    ...(market.poolManager ? { PoolManager: { chain: "sepolia", abi: [...poolManagerEvents, swapEvent], address: market.poolManager, startBlock } } : {}),
    ...(registries.length > 0 ? { Registry: { chain: "sepolia", abi: registryEvents, address: registries, startBlock } } : {}),
  },
  accounts: {
    ...(deployments.treasuries.length > 0 ? { Treasury: { chain: "sepolia", address: deployments.treasuries.map((t) => t.account), startBlock } } : {}),
    ListedTreasury: { chain: "sepolia", address: factory({ address: market.market, event: agentListed, parameter: "treasury" }), startBlock },
  },
});
