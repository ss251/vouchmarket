// Exits every bid of an agent's auction that has not exited yet and claims its shares for the bid's owner,
// from the relayer (anyone may). A bid at exactly the final clearing price was filled only in part and
// exits through exitPartiallyFilledBid. Run it after an IPO whose gate stopped before every bid was
// settled; it is safe to run again.
//
//   bun packages/fleet/scripts/settle-bids.ts momentum

import { erc20Abi, namehash } from "viem";
import { continuousClearingAuctionAbi, vouchMarketAbi } from "@agentic-markets/abis";
import { isLocal, loadAccount, publicClient } from "@agentic-markets/ens/env";
import { marketContracts } from "@agentic-markets/governed/contracts";
import { settleBid } from "../src/ipo.ts";

const label = process.argv[2];
if (!label) throw new Error("usage: settle-bids.ts <label>");
const pc = publicClient();
const tx = (h: string) => (isLocal() ? h : `https://sepolia.etherscan.io/tx/${h}`);
const mc = await marketContracts();
if (!mc.market) throw new Error("no VouchMarket in the deployments file");
const share = await pc.readContract({ address: mc.market, abi: vouchMarketAbi, functionName: "shareOfNode", args: [namehash(`${label}.vouchmarket.eth`)] });
const { auction } = await pc.readContract({ address: mc.market, abi: vouchMarketAbi, functionName: "listingOf", args: [share] });
const relayer = await loadAccount("relayer");
const count = await pc.readContract({ address: auction, abi: continuousClearingAuctionAbi, functionName: "nextBidId" });
console.log(`${label}: auction ${auction}, ${count} bids`);
for (let id = 0n; id < count; id++) {
  const exit = await settleBid(pc, relayer, auction, id);
  if (!exit) {
    console.log(`   bid ${id}: outbid, left alone`);
    continue;
  }
  const held = await pc.readContract({ address: share, abi: erc20Abi, functionName: "balanceOf", args: [exit.owner] });
  console.log(`   bid ${id} (${exit.owner}): ${exit.how}${exit.exitTx ? ` ${tx(exit.exitTx)}` : ""}; ${exit.claimTx ? `claimed ${(Number(exit.tokensFilled) / 1e18).toFixed(2)} shares ${tx(exit.claimTx)}` : "nothing left to claim"}; owner holds ${(Number(held) / 1e18).toFixed(2)}`);
}
