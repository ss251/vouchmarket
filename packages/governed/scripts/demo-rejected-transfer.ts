// Demo step 4: the buyer agent asks its governed account to send test USDC to a rogue address.
// The agent signs a one-shot request; the relayer broadcasts it with an explicit gas limit so the
// refusal is mined and visible on the explorer. BUYER_AGENT holds no permission on transfer(), so
// the account's policy reverts the call before any token moves.
//
//   bun packages/governed/scripts/demo-rejected-transfer.ts --yes

import { TxAction, decodeRevert, extractRevertData } from "@bloxchain/sdk";
import { basicAccountAbi } from "@bloxchain/sdk/abi";
import { encodeAbiParameters, encodeFunctionData, erc20Abi, getAddress, keccak256, parseUnits, stringToBytes, type Address } from "viem";
import { ensTestUsdcAddress } from "@agentic-markets/abis";
import { isLocal, loadAccount, publicClient, walletClient } from "@agentic-markets/ens/env";
import { readDeployments, writeSection } from "@agentic-markets/ens/deployments";
import { explorerTx, guard, signMeta } from "../src/blox.ts";
import { SEL } from "../src/policy.ts";

const send = process.argv.includes("--yes");
if (isLocal() && !process.env.DEPLOYMENTS_FILE) throw new Error("Against a local node, set DEPLOYMENTS_FILE.");

const pc = publicClient();
const gov = (await readDeployments()).governed as { account: Address } | undefined;
if (!gov?.account) throw new Error("No governed account recorded; run mint-account.ts first.");
const account = getAddress(gov.account);
const buyer = await loadAccount("buyer");
const relayer = await loadAccount("relayer");
const rogue = await loadAccount("rogue");
const token = getAddress(ensTestUsdcAddress);
const amount = parseUnits("1", 6);

const balance = await pc.readContract({ address: token, abi: erc20Abi, functionName: "balanceOf", args: [account] });
console.log(`Account ${account} holds ${balance} test USDC base units; rogue ${rogue.address}`);

const g = guard(pc, account);
const params = await g.createMetaTxParams(account, SEL.requestAndApprove, TxAction.SIGN_META_REQUEST_AND_APPROVE, 600n, 0n, buyer.address);
const unsigned = await g.generateUnsignedMetaTransactionForNew(
  buyer.address,
  token,
  0n,
  200_000n,
  keccak256(stringToBytes("ERC20_TRANSFER")),
  SEL.transfer,
  encodeAbiParameters([{ type: "address" }, { type: "uint256" }], [rogue.address, amount]),
  params,
);
const signed = await signMeta(pc, account, unsigned, buyer);
const data = encodeFunctionData({ abi: basicAccountAbi, functionName: "requestAndApproveExecution", args: [signed as never] });

// Dry call first, to name the refusal.
let reason = "none";
try {
  await pc.call({ account: relayer.address, to: account, data });
  throw new Error("the account accepted the agent's transfer: policy is not applied");
} catch (e) {
  const raw = extractRevertData(e);
  const decoded = raw ? decodeRevert(raw, basicAccountAbi) : undefined;
  if (!decoded) throw e;
  reason = decoded.message;
  console.log(`Dry call refused: ${reason}`);
}
if (!send) process.exit(0);

const hash = await walletClient(relayer).sendTransaction({ account: relayer, chain: undefined, to: account, data, gas: 2_000_000n });
const receipt = await pc.waitForTransactionReceipt({ hash });
if (receipt.status !== "reverted") throw new Error(`expected an on-chain refusal, got ${receipt.status}: ${hash}`);
const after = await pc.readContract({ address: token, abi: erc20Abi, functionName: "balanceOf", args: [rogue.address] });
console.log(`Mined and reverted: ${hash} (gas ${receipt.gasUsed}). Rogue balance still ${after}.`);
console.log(explorerTx(hash));

const prior = ((await readDeployments()).governed as Record<string, unknown>) ?? {};
await writeSection("governed", {
  ...prior,
  demo: { ...((prior.demo as Record<string, unknown>) ?? {}), rejectedTransfer: { tx: hash, reason, to: rogue.address, amount: amount.toString() } },
});
