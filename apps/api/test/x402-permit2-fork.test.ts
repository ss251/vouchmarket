import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { x402Client } from "@x402/core/client";
import { decodePaymentRequiredHeader, decodePaymentResponseHeader } from "@x402/core/http";
import type { FacilitatorClient } from "@x402/core/server";
import { ExactEvmScheme } from "@x402/evm/exact/client";
import { wrapFetchWithPayment } from "@x402/fetch";
import { createPublicClient, createWalletClient, erc20Abi, http, parseAbi, type Address, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { sepolia } from "viem/chains";
import deployments from "../../../deployments/sepolia.json";
import { BASE_SEPOLIA, ETH_SEPOLIA, localFacilitator, X402_PERMIT2_PROXY } from "../src/x402.ts";
import { startTestServer, type TestServer } from "./harness.ts";

// The Permit2 method end to end on a fork of Ethereum Sepolia: the market's own tUSDC, the
// canonical Permit2 and the x402 Permit2 proxy as deployed there, an x402 client paying from a
// fresh wallet, and the facilitator this API runs, broadcasting the settlement on the fork. Runs
// when SEPOLIA_FORK_RPC_URL (or SEPOLIA_RPC_URL) names a Sepolia RPC and anvil is installed;
// skipped otherwise. https://ethereum-sepolia-rpc.publicnode.com works.

const RPC = process.env["SEPOLIA_FORK_RPC_URL"] || process.env["SEPOLIA_RPC_URL"];
const ANVIL = Bun.which("anvil");
const run = RPC && ANVIL ? describe : describe.skip;

const TUSDC = deployments.market.tUSDC as Address;
const ISSUER = deployments.market.deployer as Address;
const PERMIT2 = "0x000000000022D473030F116dDEE9F6B43aC78BA3" as Address;
const PAY_TO = "0x00000000000000000000000000000000000Fee01" as Address;
/** anvil's first default account, funded on every fork. */
const FACILITATOR_KEY = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80" as Hex;

let anvil: ReturnType<typeof Bun.spawn> | undefined;
let url = "";
let s: TestServer;
const payer = privateKeyToAccount(generatePrivateKey());
const unapproved = privateKeyToAccount(generatePrivateKey());

const rpc = async (method: string, params: unknown[]) => {
  const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
  const body = (await res.json()) as { result?: unknown; error?: { message: string } };
  if (body.error) throw new Error(body.error.message);
  return body.result;
};

const neverBase: FacilitatorClient = {
  getSupported: async () => ({ kinds: [{ x402Version: 2, scheme: "exact", network: BASE_SEPOLIA }], extensions: [], signers: {} }) as never,
  verify: async () => Promise.reject(new Error("this test pays on Sepolia")),
  settle: async () => Promise.reject(new Error("this test pays on Sepolia")),
};

function payingFetch(account: typeof payer) {
  const client = x402Client.fromConfig({
    schemes: [{ network: "eip155:*", client: new ExactEvmScheme(account) }],
    spendControls: { allowedAssets: [{ network: ETH_SEPOLIA, asset: TUSDC, maxAmountPerPayment: "10000" }] },
    paymentRequirementsSelector: (_v, reqs) => reqs.find((r) => r.network === ETH_SEPOLIA)!,
  });
  return wrapFetchWithPayment(fetch, client);
}

run("x402 Permit2 with the market's tUSDC, on a Sepolia fork", () => {
  beforeAll(async () => {
    const port = 18545 + Math.floor(Math.random() * 1000);
    url = `http://127.0.0.1:${port}`;
    anvil = Bun.spawn([ANVIL!, "--fork-url", RPC!, "--port", String(port), "--silent", "--chain-id", "11155111"], { stdout: "ignore", stderr: "ignore" });
    for (let i = 0; i < 100; i++) {
      try {
        await rpc("eth_chainId", []);
        break;
      } catch {
        await Bun.sleep(200);
      }
    }
    const transport = http(url);
    const pub = createPublicClient({ chain: sepolia, transport });
    for (const who of [payer.address, unapproved.address, ISSUER]) await rpc("anvil_setBalance", [who, "0xDE0B6B3A7640000"]);
    await rpc("anvil_impersonateAccount", [ISSUER]);
    const issuer = createWalletClient({ chain: sepolia, transport, account: ISSUER });
    for (const who of [payer.address, unapproved.address]) {
      const hash = await issuer.writeContract({ address: TUSDC, abi: parseAbi(["function mint(address to, uint256 amount)"]), functionName: "mint", args: [who, 5_000_000n] });
      await pub.waitForTransactionReceipt({ hash });
    }
    const wallet = createWalletClient({ chain: sepolia, transport, account: payer });
    await pub.waitForTransactionReceipt({ hash: await wallet.writeContract({ address: TUSDC, abi: erc20Abi, functionName: "approve", args: [PERMIT2, 2n ** 256n - 1n] }) });
    s = startTestServer({ rateLimit: { ratePerSecond: 1000, burst: 10_000 }, x402: { payTo: PAY_TO, priceUsd: "0.001", facilitator: neverBase, sepolia: { facilitator: localFacilitator(FACILITATOR_KEY, url, ETH_SEPOLIA), tusdc: TUSDC } } });
  }, 60_000);

  afterAll(() => {
    s?.stop();
    anvil?.kill();
  });

  test("the proxy and Permit2 are deployed on Sepolia", async () => {
    expect(((await rpc("eth_getCode", [X402_PERMIT2_PROXY, "latest"])) as string).length).toBeGreaterThan(2);
    expect(((await rpc("eth_getCode", [PERMIT2, "latest"])) as string).length).toBeGreaterThan(2);
  });

  test("402 offers tUSDC through Permit2 next to Base Sepolia USDC", async () => {
    const required = decodePaymentRequiredHeader((await s.get("/v1/x402/signals")).headers.get("payment-required")!);
    expect(required.accepts.map((a) => a.network)).toEqual([BASE_SEPOLIA, ETH_SEPOLIA]);
    expect(required.accepts[1]).toMatchObject({ asset: TUSDC, amount: "1000", payTo: PAY_TO, extra: { assetTransferMethod: "permit2" } });
  });

  test("a paid call moves 0.001 tUSDC from the payer to payTo on chain, and the answer carries the transaction", async () => {
    const pub = createPublicClient({ chain: sepolia, transport: http(url) });
    const balance = (who: Address) => pub.readContract({ address: TUSDC, abi: erc20Abi, functionName: "balanceOf", args: [who] });
    const [payerBefore, payToBefore] = [await balance(payer.address), await balance(PAY_TO)];
    const res = await payingFetch(payer)(`${s.base}/v1/x402/signals`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(await (await s.get("/v1/signals")).json());
    const settlement = decodePaymentResponseHeader(res.headers.get("payment-response")!);
    expect(settlement).toMatchObject({ success: true, network: ETH_SEPOLIA, payer: payer.address });
    const receipt = await pub.getTransactionReceipt({ hash: settlement.transaction as Hex });
    expect(receipt.status).toBe("success");
    expect(receipt.to?.toLowerCase()).toBe(X402_PERMIT2_PROXY.toLowerCase());
    expect(await balance(payer.address)).toBe(payerBefore - 1000n);
    expect(await balance(PAY_TO)).toBe(payToBefore + 1000n);
  }, 60_000);

  test("a wallet that never approved Permit2 is refused and nothing is served", async () => {
    const res = await payingFetch(unapproved)(`${s.base}/v1/x402/signals`);
    expect(res.status).not.toBe(200);
    expect(res.headers.get("payment-response")).toBeNull();
  }, 60_000);
});
