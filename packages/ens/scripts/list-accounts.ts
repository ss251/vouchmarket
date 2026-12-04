// ENSIP-28 on each listed agent's name: the agent's own key is listed under accounts[<chain>] with
// its EIP-712 consent beside it. The agent key signs; the market key, which administers the
// resolver, writes both data records in one multicall. The treasury itself is not listed: its
// Bloxchain account cannot validate a signature under ERC-1271, so it cannot consent. A listing whose
// consent is valid for another 30 days is left alone. Safe to re-run.
//
//   bun packages/ens/scripts/list-accounts.ts ai-bull fedwatch          # plan
//   bun packages/ens/scripts/list-accounts.ts --yes ai-bull fedwatch    # send

import { encodeFunctionData, getAddress, namehash, type Address, type Hex } from "viem";
import { permissionedResolverAbi } from "@agentic-markets/abis";
import { readDeployments, writeEnsSection } from "../src/deployments.ts";
import { accountsKey, checkConsent, decodeAccounts, encodeAccounts, encodeProof, proofKey, signConsent } from "../src/ensip28.ts";
import { hideRpcUrls, isLocal, loadAccount, publicClient, rpcUrls, walletClient } from "../src/env.ts";
import { dnsEncode } from "../src/names.ts";
import { readRecords } from "../src/read.ts";

const YEAR = 365n * 24n * 3600n;
const MONTH = 30n * 24n * 3600n;

const args = process.argv.slice(2);
const send = args.includes("--yes");
const labels = args.filter((a) => !a.startsWith("--"));
if (!labels.length) throw new Error("name the agent labels, such as ai-bull fedwatch momentum-v2");
if (isLocal() && !process.env.DEPLOYMENTS_FILE) throw new Error("Against a local node, set DEPLOYMENTS_FILE.");
const pc = publicClient();
const chainId = await pc.getChainId();
const ens = (await readDeployments()).ens as {
  owner: Address;
  contracts: Record<string, { address: Address }>;
  transactions: { step: string; hash: Hex; block: string; gasUsed: string; status: string }[];
};
const market = await loadAccount("deployer");
if (getAddress(ens.owner) !== market.address) throw new Error("the deployments file belongs to a different market key");
const listingKey = accountsKey(chainId);
console.log(`RPC: ${hideRpcUrls(rpcUrls().join(", "))}`);

for (const label of labels) {
  const name = `${label}.vouchmarket.eth`;
  const node = namehash(name);
  const resolver = ens.contracts[`AgentResolver:${label}`]?.address;
  if (!resolver) throw new Error(`${name} has no AgentResolver in the deployments file`);
  const agent = await loadAccount(`agent-${label}`);
  const key = proofKey(chainId, agent.address);
  console.log(`\n${name}: list ${agent.address}`);
  const read = async () => {
    const r = await readRecords(pc, name, { coinTypes: [60n], datas: [listingKey, key] });
    if (getAddress(r.resolver) !== getAddress(resolver)) throw new Error(`${name} resolves through ${r.resolver}, not its AgentResolver`);
    return r;
  };
  const now = BigInt(Math.floor(Date.now() / 1000));
  const have = await read();
  const forward = have.addresses["60"];
  if (!forward || getAddress(forward) !== agent.address) throw new Error(`${name} resolves to ${forward || "nothing"}, not the agent key`);
  const listed = have.datas[listingKey] && have.datas[listingKey] !== "0x" ? decodeAccounts(have.datas[listingKey] as Hex) : [];
  const current = await checkConsent({ node, accountChainId: BigInt(chainId), account: agent.address, proof: have.datas[key] as Hex, recordsChainId: chainId, nowSeconds: now + MONTH });
  if (listed.length === 1 && listed[0] === agent.address && current.ok) {
    console.log(`  already listed, with consent valid until ${new Date(Number(current.expiresAt) * 1000).toISOString().slice(0, 10)}`);
    continue;
  }
  const expiresAt = now + YEAR;
  console.log(`  would write ${listingKey} = [${agent.address}] and its consent, valid until ${new Date(Number(expiresAt) * 1000).toISOString().slice(0, 10)}`);
  if (!send) continue;
  const signature = await signConsent(agent, { node, accountChainId: BigInt(chainId), account: agent.address, expiresAt }, chainId);
  const dns = dnsEncode(name);
  const calls = [
    encodeFunctionData({ abi: permissionedResolverAbi, functionName: "setData", args: [dns, listingKey, encodeAccounts([agent.address])] }),
    encodeFunctionData({ abi: permissionedResolverAbi, functionName: "setData", args: [dns, key, encodeProof(expiresAt, signature)] }),
  ];
  const wc = walletClient(market);
  const hash = await wc.writeContract({ account: market, chain: wc.chain, address: resolver, abi: permissionedResolverAbi, functionName: "multicall", args: [calls] });
  const receipt = await pc.waitForTransactionReceipt({ hash, timeout: 300_000 });
  ens.transactions.push({ step: `ENSIP-28 accounts ${label}`, hash, block: receipt.blockNumber.toString(), gasUsed: receipt.gasUsed.toString(), status: receipt.status });
  await writeEnsSection(ens);
  if (receipt.status !== "success") throw new Error(`${name}: accounts reverted ${hash}`);
  console.log(`  ok  ${isLocal() ? hash : `https://sepolia.etherscan.io/tx/${hash}`}  gas ${receipt.gasUsed}`);
  let back: Awaited<ReturnType<typeof checkConsent>> | null = null;
  for (let attempt = 0; attempt < 4 && !back?.ok; attempt++) {
    if (attempt) await Bun.sleep(4_000);
    const r = await read();
    back = await checkConsent({ node, accountChainId: BigInt(chainId), account: agent.address, proof: r.datas[key] as Hex, recordsChainId: chainId, nowSeconds: now });
  }
  if (!back?.ok) throw new Error(`${name}: the consent does not verify on read-back`);
  console.log("  read back through the Universal Resolver: the listed key's consent verifies");
}
